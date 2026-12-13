import NextAuth from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import connectToDatabase from "../../../../lib/mongodb";
import User from "../../../../models/User";
import { buildRollNoRegex, normalizeRollNo } from "../../../../lib/rollNo";
import { hashPassword, verifyPassword } from "../../../../lib/security/password";
import { decryptAuthenticatorSecret, matchAuthenticatorStep } from "../../../../lib/auth/authenticator";
import {
  clearRateLimit,
  consumeRateLimit,
  getLoginRateLimitStatus,
  getTrustedClientIp,
  hashRateLimitIdentifier,
  refundRateLimit,
} from "../../../../lib/rateLimit";
import {
  isPortalActivityActorRole,
  recordPortalActivity,
} from '../../../../lib/portalActivityLog';
import { getPortalPause } from '../../../../lib/portalPause';
import { PORTAL_TIME_ZONE } from '../../../../config/appSettings';
import {
  isVivaSessionAccessRestricted,
  VIVA_ACTIVE_SESSION_ACCESS_ERROR,
} from '../../../../lib/vivaAccessRestriction';

const LOGIN_ATTEMPT_LIMIT = 5;
const LOGIN_IP_ATTEMPT_LIMIT = 25;

function loginCooldownError(resetAt: number) {
  const seconds = Math.max(0, Math.ceil((resetAt - Date.now()) / 1000));
  return new Error(`LOGIN_RATE_LIMITED:${seconds}`);
}

async function measureLoginPhase<T>(
  phases: Record<string, number>,
  name: string,
  operation: () => Promise<T>
) {
  const startedAt = performance.now();
  try {
    return await operation();
  } finally {
    phases[name] = (phases[name] || 0) + performance.now() - startedAt;
  }
}

function logLoginPhases(startedAt: number, phases: Record<string, number>, outcome: string) {
  if (process.env.LOGIN_PHASE_TIMINGS !== '1') return;
  console.info('login_phase_timing', JSON.stringify({
    outcome,
    totalMs: Number((performance.now() - startedAt).toFixed(2)),
    phases: Object.fromEntries(
      Object.entries(phases).map(([name, duration]) => [name, Number(duration.toFixed(2))])
    ),
  }));
}

const handler = NextAuth({
  providers: [
    CredentialsProvider({
      name: "Credentials",
      credentials: {
        rollNo: { label: "Roll No", type: "text" },
        password: { label: "Password", type: "password" },
        code: { label: "Authenticator code", type: "text" },
      },
      async authorize(credentials, request) {
        const startedAt = performance.now();
        const phases: Record<string, number> = {};
        let outcome = 'rejected';
        try {
          const normalizedRollNo = normalizeRollNo(credentials?.rollNo);
          const password = typeof credentials?.password === 'string' ? credentials.password : '';
          const code = typeof credentials?.code === 'string' ? credentials.code : '';
          const invalidCredential = code
            ? 'Invalid roll number or authenticator code.'
            : 'Invalid roll number or password.';

          if (!normalizedRollNo || Boolean(password) === Boolean(code)) throw new Error(invalidCredential);
          const loginRateLimitIdentifier = `login:account:${hashRateLimitIdentifier(normalizedRollNo)}`;
          const clientIp = getTrustedClientIp(new Headers(request.headers as HeadersInit));
          const loginIpRateLimitIdentifier = clientIp
            ? `login:ip:${hashRateLimitIdentifier(clientIp)}`
            : null;

          await measureLoginPhase(phases, 'connection', connectToDatabase);
          const rateLimitStatus = await measureLoginPhase(phases, 'limits', () =>
            getLoginRateLimitStatus(
              loginRateLimitIdentifier,
              LOGIN_ATTEMPT_LIMIT,
              loginIpRateLimitIdentifier,
              LOGIN_IP_ATTEMPT_LIMIT
            )
          );
          if (rateLimitStatus.accountExceeded || rateLimitStatus.ipExceeded) {
            throw loginCooldownError(rateLimitStatus.resetAt);
          }

          const reserveAttempt = async () => {
            const [account, ip] = await measureLoginPhase(phases, 'limits', () =>
              Promise.all([
                consumeRateLimit(loginRateLimitIdentifier, LOGIN_ATTEMPT_LIMIT),
                loginIpRateLimitIdentifier
                  ? consumeRateLimit(loginIpRateLimitIdentifier, LOGIN_IP_ATTEMPT_LIMIT)
                  : Promise.resolve(null),
              ])
            );
            if (!account.allowed || ip?.allowed === false) {
              throw loginCooldownError(Math.max(
                account.allowed ? 0 : account.resetAt,
                ip && !ip.allowed ? ip.resetAt : 0
              ));
            }
            return { account, ip };
          };
          const codeAttempt = code ? await reserveAttempt() : null;
          const refundCodeAttempt = () => codeAttempt && Promise.all([
            refundRateLimit(loginRateLimitIdentifier, codeAttempt.account.windowStartedAt),
            loginIpRateLimitIdentifier && codeAttempt.ip
              ? refundRateLimit(loginIpRateLimitIdentifier, codeAttempt.ip.windowStartedAt)
              : undefined,
          ]);
          const denyLogin = async (): Promise<never> => {
            if (!codeAttempt) await reserveAttempt();
            throw new Error(invalidCredential);
          };

          const projection = code
            ? '_id role isActive name rollNo sessionVersion +authenticatorEnrolledAt +authenticatorSecret'
            : '_id +password role isActive name rollNo sessionVersion';
          const [portal, user] = await Promise.all([
            measureLoginPhase(phases, 'portalStatus', getPortalPause),
            measureLoginPhase(phases, 'userLookup', async () => {
              let matchedUser = await User.findOne({ rollNo: normalizedRollNo })
                .select(projection).lean().exec();
              // Legacy lookup stays behind throttling because its regex can scan unrelated accounts.
              if (!matchedUser) {
                matchedUser = await User.findOne({ rollNo: buildRollNoRegex(normalizedRollNo) })
                  .select(projection).lean().exec();
              }
              return matchedUser;
            }),
          ]);

          if (code && portal.authenticatorEnabled === false) {
            await refundCodeAttempt();
            throw new Error('Authenticator sign-in is turned off. Use your password.');
          }

          if (!user) return denyLogin();

          if (portal.paused && user.role !== 'admin') {
            await refundCodeAttempt();
            throw new Error(portal.reason);
          }

          if (user.isActive === false) {
            await denyLogin();
          }

          const verifiedPasswordHash = user.password;
          const verifiedSessionVersion = Number(user.sessionVersion || 0);
          const passwordCheck = code ? null : await measureLoginPhase(phases, 'passwordVerification', () =>
            verifyPassword(password, verifiedPasswordHash)
          );
          if (passwordCheck && !passwordCheck.matches) return denyLogin();

          let codeStep: number | null = null;
          if (code) {
            const encryptedSecret = user.authenticatorSecret;
            if (user.role !== 'student' || !user.authenticatorEnrolledAt || !encryptedSecret) {
              return denyLogin();
            }
            try {
              codeStep = await measureLoginPhase(phases, 'authenticatorVerification', async () =>
                matchAuthenticatorStep(decryptAuthenticatorSecret(encryptedSecret, String(user._id)), code)
              );
            } catch {
              await refundCodeAttempt();
              throw new Error('Authenticator sign-in is temporarily unavailable. Use your password.');
            }
            if (codeStep === null) return denyLogin();
          }

          const vivaAccessRestricted = await measureLoginPhase(phases, 'restriction', () =>
            isVivaSessionAccessRestricted(user._id.toString())
          );
          if (vivaAccessRestricted) {
            await refundCodeAttempt();
            throw new Error(VIVA_ACTIVE_SESSION_ACCESS_ERROR);
          }

          await measureLoginPhase(phases, 'successfulLoginWrites', async () => {
            if (passwordCheck?.needsRehash) {
              const rehashedPassword = await hashPassword(password, { enforceLengthPolicy: false });
              await User.updateOne(
                {
                  _id: user._id,
                  password: verifiedPasswordHash,
                  sessionVersion: verifiedSessionVersion,
                },
                { $set: { password: rehashedPassword } }
              );
            }

            const currentMonth = { $dateToString: { format: '%Y-%m', date: '$$NOW', timezone: PORTAL_TIME_ZONE } };
            const updateLoginCounters = (step: number | null) => User.updateOne(
              step === null ? { _id: user._id } : {
                _id: user._id,
                role: 'student',
                isActive: true,
                sessionVersion: user.sessionVersion ?? null,
                authenticatorSecret: user.authenticatorSecret,
                authenticatorLastStep: { $lt: step },
              },
              [{
                $set: {
                  monthlyLoginCount: {
                    $cond: [
                      { $eq: ['$lastLoginMonth', currentMonth] },
                      { $add: [{ $ifNull: ['$monthlyLoginCount', 0] }, 1] },
                      1,
                    ],
                  },
                  lastLoginMonth: currentMonth,
                  ...(step === null ? {} : { authenticatorLastStep: step }),
                },
              }],
              { updatePipeline: true }
            );

            if (codeStep !== null && (await updateLoginCounters(codeStep)).matchedCount !== 1) {
              return denyLogin();
            }

            const activityWrite = isPortalActivityActorRole(user.role)
              ? recordPortalActivity({
                action: 'login',
                actorId: user._id.toString(),
                actorRole: user.role,
                actorName: user.name,
                actorRollNo: user.rollNo,
              })
              : Promise.resolve();

            await Promise.all(codeAttempt ? [
              refundCodeAttempt(),
              activityWrite,
            ] : [
              clearRateLimit(loginRateLimitIdentifier, rateLimitStatus.account),
              updateLoginCounters(null),
              activityWrite,
            ]);
          });
          outcome = 'accepted';
          return {
            id: user._id.toString(),
            name: user.name,
            rollNo: user.rollNo,
            role: user.role,
            sessionVersion: verifiedSessionVersion,
          };
        } finally {
          logLoginPhases(startedAt, phases, outcome);
        }
      }
    })
  ],
  callbacks: {
    async jwt({ token, user }) {
      if (user) {
        token.id = user.id;
        token.role = user.role;
        token.rollNo = user.rollNo;
        token.name = user.name;
        token.sessionVersion = user.sessionVersion;
      }
      return token;
    },
    async session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as string;
        session.user.rollNo = token.rollNo as string;
      }
      return session;
    }
  },
  session: {
    strategy: "jwt",
    maxAge: 8 * 60 * 60,
  },
  events: {
    async signOut(message) {
      const token = 'token' in message ? message.token : null;
      if (!token || typeof token.id !== 'string' || !isPortalActivityActorRole(token.role)) return;

      await recordPortalActivity({
        action: 'logout',
        actorId: token.id,
        actorRole: token.role,
        actorName: typeof token.name === 'string' ? token.name : undefined,
        actorRollNo: token.rollNo,
      });
    },
  },
  secret: process.env.NEXTAUTH_SECRET,
});

export { handler as GET, handler as POST };
