import { randomBytes } from 'node:crypto';
import type { NextRequest } from 'next/server';
import QRCode from 'qrcode';
import User from '../../../../models/User';
import { getPortalPause } from '../../../../lib/portalPause';
import {
  decryptAuthenticatorSecret, encryptAuthenticatorSecret, matchAuthenticatorStep, toBase32,
} from '../../../../lib/auth/authenticator';
import { consumeRateLimit, consumeRateLimitDimensions, rateLimitResponse, refundRateLimit } from '../../../../lib/rateLimit';
import { getCurrentUser, requireCurrentUser } from '../../../../lib/security/auth';
import { verifyPassword } from '../../../../lib/security/password';
import { JSON_BODY_LIMITS, readBoundedJson } from '../../../../lib/security/request';

function reply(body: object, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function currentAccount(student: { id: string; sessionVersion: number }) {
  return {
    _id: student.id,
    role: 'student',
    isActive: true,
    sessionVersion: student.sessionVersion === 0 ? { $in: [0, null] } : student.sessionVersion,
  };
}

export async function GET(req: NextRequest) {
  const student = await getCurrentUser(req, undefined, true);
  if (student?.role !== 'student') return reply({ error: 'Sign in as a student to continue.' }, 401);
  const { authenticatorEnabled } = await getPortalPause();
  return reply({
    enrolled: student.authenticatorEnrolled,
    required: authenticatorEnabled && !student.authenticatorEnrolled,
  });
}

export async function POST(req: NextRequest) {
  const student = await requireCurrentUser(req, ['student'], undefined, {
    allowUnenrolledStudent: true,
    allowIncompleteProfile: true,
  });
  if (!student) return reply({ error: 'Authenticator setup is unavailable for this session.' }, 403);
  if (!(await getPortalPause()).authenticatorEnabled) return reply({ error: 'Authenticator setup is turned off.' }, 403);
  const body = await readBoundedJson(req, JSON_BODY_LIMITS.control);
  if (!body.ok) return body.response;
  const { password } = (body.value ?? {}) as { password?: unknown };
  if (typeof password !== 'string' || !password || password.length > 128) {
    return reply({ error: 'Enter your current password.' }, 400);
  }

  const attempt = await consumeRateLimitDimensions('authenticator-setup', student.id, req.headers, 5, 25);
  if (!attempt.allowed) return rateLimitResponse('Too many setup attempts. Try again later.', attempt.resetAt);
  const account = currentAccount(student);
  const user = await User.findOne(account).select('_id +password').lean();
  if (!user || !(await verifyPassword(password, user.password)).matches) {
    return reply({ error: 'Incorrect password.' }, 400);
  }
  await Promise.all([
    refundRateLimit(attempt.accountKey, attempt.account.windowStartedAt),
    attempt.ip && attempt.ipKey ? refundRateLimit(attempt.ipKey, attempt.ip.windowStartedAt) : undefined,
  ]);

  const secret = randomBytes(20);
  const setupKey = toBase32(secret);
  const issuer = 'FYP Portal';
  const encodedIssuer = encodeURIComponent(issuer);
  const label = `${encodedIssuer}:${encodeURIComponent(student.rollNo)}`;
  let encrypted: string;
  let qrCode: string;
  try {
    encrypted = encryptAuthenticatorSecret(secret, student.id);
    qrCode = await QRCode.toDataURL(`otpauth://totp/${label}?secret=${setupKey}&issuer=${encodedIssuer}`, { width: 240 });
  } catch {
    return reply({ error: 'Authenticator setup is temporarily unavailable.' }, 503);
  }

  const saved = await User.updateOne({ ...account, password: user.password }, {
    $set: {
      pendingAuthenticator: {
        secret: encrypted,
        expiresAt: new Date(Date.now() + 10 * 60 * 1000),
        sessionVersion: student.sessionVersion,
      },
    },
  });
  if (saved.matchedCount !== 1) return reply({ error: 'Your account changed. Sign in again.' }, 409);
  return reply({ setupKey, qrCode });
}

export async function PUT(req: NextRequest) {
  const student = await requireCurrentUser(req, ['student'], undefined, {
    allowUnenrolledStudent: true,
    allowIncompleteProfile: true,
  });
  if (!student) return reply({ error: 'Authenticator setup is unavailable for this session.' }, 403);
  if (!(await getPortalPause()).authenticatorEnabled) return reply({ error: 'Authenticator setup is turned off.' }, 403);
  const body = await readBoundedJson(req, JSON_BODY_LIMITS.control);
  if (!body.ok) return body.response;
  const { code } = (body.value ?? {}) as { code?: unknown };
  if (typeof code !== 'string' || code.length !== 6 || !/^[0-9]{6}$/.test(code)) {
    return reply({ error: 'Enter the six-digit authenticator code.' }, 400);
  }

  const account = currentAccount(student);
  const user = await User.findOne(account).select('_id +pendingAuthenticator').lean();
  const pending = user?.pendingAuthenticator;
  if (!pending?.secret || !pending.expiresAt || pending.expiresAt <= new Date()
    || pending.sessionVersion !== student.sessionVersion) {
    return reply({ error: 'This setup has expired. Start again.' }, 409);
  }

  const limitKey = `authenticator-confirm:${student.id}`;
  const attempt = await consumeRateLimit(limitKey, 5);
  if (!attempt.allowed) return rateLimitResponse('Too many setup attempts. Try again later.', attempt.resetAt);

  let step: number | null;
  try {
    step = matchAuthenticatorStep(decryptAuthenticatorSecret(pending.secret, student.id), code);
  } catch {
    return reply({ error: 'Authenticator setup is temporarily unavailable.' }, 503);
  }
  if (step === null) return reply({ error: 'That code is incorrect or expired. Try the current code.' }, 400);

  const saved = await User.updateOne({
    ...account,
    'pendingAuthenticator.secret': pending.secret,
    'pendingAuthenticator.expiresAt': { $gt: new Date() },
  }, {
    $set: {
      authenticatorEnrolledAt: new Date(),
      authenticatorSecret: pending.secret,
      authenticatorLastStep: step,
    },
    $unset: { pendingAuthenticator: 1 },
  });
  if (saved.matchedCount !== 1) return reply({ error: 'This setup changed or expired. Start again.' }, 409);
  await refundRateLimit(limitKey, attempt.windowStartedAt);
  return reply({ enrolled: true });
}
