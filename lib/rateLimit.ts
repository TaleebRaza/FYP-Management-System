import RateLimit from '../models/RateLimit';
import { createHash } from 'node:crypto';

type HeaderSource = Pick<Headers, 'get'>;
const WINDOW_MS = 15 * 60 * 1000;

type Counter = { count: number; createdAt: Date };

type RateLimitResult = {
  allowed: boolean;
  count: number;
  remaining: number;
  maxRequests: number;
  windowStartedAt: Date;
  resetAt: number;
};

type LoginRateLimitStatus = {
  accountExceeded: boolean;
  ipExceeded: boolean;
  resetAt: number;
  account: Counter | undefined;
};

function normalizeRateLimitIdentifier(identifier: string) {
  return identifier.trim().toLowerCase();
}

export function hashRateLimitIdentifier(identifier: string) {
  return createHash('sha256').update(normalizeRateLimitIdentifier(identifier)).digest('hex');
}

export function getTrustedClientIp(headers: HeaderSource) {
  const vercelAddress = headers.get('x-vercel-forwarded-for')?.split(',', 1)[0]?.trim();
  if (vercelAddress) return vercelAddress;
  if (process.env.NODE_ENV !== 'production') {
    return headers.get('x-real-ip')?.trim() || 'local';
  }
  return null;
}

export async function consumeRateLimit(identifier: string, maxRequests: number): Promise<RateLimitResult> {
  const normalizedIdentifier = normalizeRateLimitIdentifier(identifier);

  if (!normalizedIdentifier) {
    throw new Error('Rate limit identifier is required.');
  }

  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new Error('Rate limit maxRequests must be a positive integer.');
  }

  const now = new Date();
  const cutoff = new Date(now.getTime() - WINDOW_MS);
  const expired = { $lte: [{ $ifNull: ['$createdAt', cutoff] }, cutoff] };
  const previousCount = { $ifNull: ['$count', 0] };
  const previous = await RateLimit.findOneAndUpdate(
    { identifier: normalizedIdentifier },
    [{ $set: {
      createdAt: { $cond: [expired, now, '$createdAt'] },
      count: { $cond: [
        expired, 1, { $cond: [
          { $lt: [previousCount, maxRequests] }, { $add: [previousCount, 1] }, previousCount,
        ] },
      ] },
    } }],
    { upsert: true, returnDocument: 'before', updatePipeline: true, setDefaultsOnInsert: false }
  ).lean<Counter>();
  const active = previous?.createdAt && previous.createdAt > cutoff ? previous : null;
  const used = active?.count ?? 0;
  const allowed = used < maxRequests;
  const count = allowed ? used + 1 : used;
  const windowStartedAt = active?.createdAt ?? now;

  return {
    allowed,
    count,
    remaining: Math.max(maxRequests - count, 0),
    maxRequests,
    windowStartedAt,
    resetAt: windowStartedAt.getTime() + WINDOW_MS,
  };
}

export async function getLoginRateLimitStatus(
  accountIdentifier: string,
  accountLimit: number,
  ipIdentifier: string | null,
  ipLimit: number
): Promise<LoginRateLimitStatus> {
  const accountKey = normalizeRateLimitIdentifier(accountIdentifier);
  const ipKey = ipIdentifier ? normalizeRateLimitIdentifier(ipIdentifier) : null;
  if (!accountKey) throw new Error('Rate limit identifier is required.');
  if (![accountLimit, ipLimit].every((limit) => Number.isInteger(limit) && limit > 0)) {
    throw new Error('Rate limit maxRequests must be a positive integer.');
  }

  const cutoff = new Date(Date.now() - WINDOW_MS);
  const records = await RateLimit.find({
    identifier: { $in: ipKey ? [accountKey, ipKey] : [accountKey] },
    createdAt: { $gt: cutoff },
  }).select('identifier count createdAt').lean<Array<Counter & { identifier: string }>>();
  const account = records.find((record) => record.identifier === accountKey);
  const ip = records.find((record) => record.identifier === ipKey);
  const accountReset = account && account.count >= accountLimit ? account.createdAt.getTime() + WINDOW_MS : 0;
  const ipReset = ip && ip.count >= ipLimit ? ip.createdAt.getTime() + WINDOW_MS : 0;

  return {
    accountExceeded: accountReset > 0,
    ipExceeded: ipReset > 0,
    resetAt: Math.max(accountReset, ipReset),
    account,
  };
}

export async function isRateLimitExceeded(identifier: string, maxRequests: number) {
  const normalizedIdentifier = normalizeRateLimitIdentifier(identifier);
  if (!normalizedIdentifier) throw new Error('Rate limit identifier is required.');
  if (!Number.isInteger(maxRequests) || maxRequests < 1) {
    throw new Error('Rate limit maxRequests must be a positive integer.');
  }
  return Boolean(await RateLimit.exists({
    identifier: normalizedIdentifier,
    count: { $gte: maxRequests },
    createdAt: { $gt: new Date(Date.now() - WINDOW_MS) },
  }));
}

export async function refundRateLimit(identifier: string, windowStartedAt: Date) {
  const normalizedIdentifier = normalizeRateLimitIdentifier(identifier);

  if (!normalizedIdentifier) return;

  await RateLimit.updateOne(
    {
      identifier: normalizedIdentifier,
      createdAt: windowStartedAt,
      count: { $gt: 0 },
    },
    {
      $inc: { count: -1 },
    }
  );
}

export async function clearRateLimit(identifier: string, counter: Counter | undefined) {
  const normalizedIdentifier = normalizeRateLimitIdentifier(identifier);
  if (!normalizedIdentifier || !counter) return;
  await RateLimit.deleteOne({ identifier: normalizedIdentifier, createdAt: counter.createdAt, count: counter.count });
}

export function rateLimitRejection(error: string, resetAt: number) {
  const serverTime = Date.now();
  const retryAfterSeconds = Math.max(0, Math.ceil((resetAt - serverTime) / 1000));
  return {
    body: { error, code: 'RATE_LIMITED', resetAt, serverTime, retryAfterSeconds },
    status: 429,
    headers: { 'Retry-After': String(retryAfterSeconds), 'Cache-Control': 'no-store' },
  };
}

export function rateLimitResponse(error: string, resetAt: number) {
  const { body, ...init } = rateLimitRejection(error, resetAt);
  return Response.json(body, init);
}

export async function consumeRateLimitDimensions(
  scope: string,
  accountIdentifier: string,
  headers: HeaderSource,
  maxRequests: number,
  ipMaxRequests = maxRequests
) {
  const accountKey = `${scope}:account:${hashRateLimitIdentifier(accountIdentifier)}`;
  const clientIp = getTrustedClientIp(headers);
  const ipKey = clientIp ? `${scope}:ip:${hashRateLimitIdentifier(clientIp)}` : null;
  const [account, ip] = await Promise.all([
    consumeRateLimit(accountKey, maxRequests),
    ipKey ? consumeRateLimit(ipKey, ipMaxRequests) : Promise.resolve(null),
  ]);

  return {
    allowed: account.allowed && (ip?.allowed ?? true),
    account,
    ip,
    resetAt: Math.max(account.allowed ? 0 : account.resetAt, ip && !ip.allowed ? ip.resetAt : 0),
  };
}
