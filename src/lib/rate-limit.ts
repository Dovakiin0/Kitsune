import { isRedisConfigured, redisIncrWithExpiry } from "@/lib/redis";

export type RateLimitTier = "proxy" | "provider" | "metadata";

interface TierConfig {
  limit: number;
  windowMs: number;
}

const TIER_CONFIG: Record<RateLimitTier, TierConfig> = {
  proxy: { limit: 240, windowMs: 60_000 },
  provider: { limit: 30, windowMs: 60_000 },
  metadata: { limit: 60, windowMs: 60_000 },
};

const MAX_MEM_KEYS = 10_000;
const memBuckets = new Map<string, { count: number; expiresAt: number }>();

function incrementMemBucket(key: string, windowMs: number): { count: number; ttlMs: number } {
  const now = Date.now();
  const existing = memBuckets.get(key);
  if (!existing || existing.expiresAt <= now) {
    if (memBuckets.size >= MAX_MEM_KEYS) {
      const oldest = memBuckets.keys().next().value;
      if (oldest !== undefined) memBuckets.delete(oldest);
    }
    memBuckets.set(key, { count: 1, expiresAt: now + windowMs });
    return { count: 1, ttlMs: windowMs };
  }
  existing.count += 1;
  return { count: existing.count, ttlMs: Math.max(0, existing.expiresAt - now) };
}

export function getRateLimitTier(pathname: string): RateLimitTier {
  if (pathname === "/api/proxy" || pathname.startsWith("/api/proxy/")) {
    return "proxy";
  }
  if (
    pathname.startsWith("/api/watch/") ||
    pathname.startsWith("/api/episodes/") ||
    pathname.startsWith("/api/map/")
  ) {
    return "provider";
  }
  return "metadata";
}

export function getClientIp(headers: Headers): string {
  const cfIp = headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

export interface RateLimitResult {
  allowed: boolean;
  tier: RateLimitTier;
  limit: number;
  remaining: number;
  resetSec: number;
}

export async function checkRateLimit(
  pathname: string,
  headers: Headers,
): Promise<RateLimitResult> {
  const tier = getRateLimitTier(pathname);
  const { limit, windowMs } = TIER_CONFIG[tier];
  const ip = getClientIp(headers);
  const key = `rl:${tier}:${ip}`;

  let count: number | null = null;
  let ttlMs = windowMs;

  if (isRedisConfigured()) {
    const redisRes = await redisIncrWithExpiry(key, windowMs);
    if (redisRes) {
      count = redisRes.count;
      ttlMs = redisRes.ttlMs;
    }
  }

  if (count === null) {
    const memRes = incrementMemBucket(key, windowMs);
    count = memRes.count;
    ttlMs = memRes.ttlMs;
  }

  return {
    allowed: count <= limit,
    tier,
    limit,
    remaining: Math.max(0, limit - count),
    resetSec: Math.max(1, Math.ceil(ttlMs / 1000)),
  };
}
