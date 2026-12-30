import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const PROXY_URL_TTL_MS = 4 * 60 * 60 * 1000; // 4 hours
const MAX_FUTURE_TTL_SEC = 24 * 60 * 60; // 24 hours sanity cap

const globalForSecret = globalThis as typeof globalThis & {
  __kitsuneProxySecret?: string;
  __kitsuneProxySecretWarned?: boolean;
};

export function getProxySecret(): string {
  const configured = process.env.PROXY_SECRET?.trim();
  if (configured) return configured;

  if (!globalForSecret.__kitsuneProxySecret) {
    globalForSecret.__kitsuneProxySecret = randomBytes(32).toString("hex");
    if (
      process.env.NODE_ENV === "production" &&
      !globalForSecret.__kitsuneProxySecretWarned
    ) {
      globalForSecret.__kitsuneProxySecretWarned = true;
      console.warn(
        "[kitsune] PROXY_SECRET is not set; using an ephemeral per-process secret. Set PROXY_SECRET in production for multi-instance and restart consistency.",
      );
    }
  }
  return globalForSecret.__kitsuneProxySecret;
}

function computeSignature(targetUrl: string, exp: string): string {
  return createHmac("sha256", getProxySecret())
    .update(`${exp}\n${targetUrl}`)
    .digest("base64url");
}

export function signProxyUrl(
  targetUrl: string,
  ttlMs: number = PROXY_URL_TTL_MS,
  nowMs: number = Date.now(),
): { exp: string; sig: string } {
  const exp = String(Math.floor((nowMs + ttlMs) / 1000));
  return { exp, sig: computeSignature(targetUrl, exp) };
}

export function verifyProxySignature(
  targetUrl: string,
  exp: string | null,
  sig: string | null,
  nowSec: number = Math.floor(Date.now() / 1000),
): { ok: true } | { ok: false; reason: string } {
  if (!exp || !sig) {
    return { ok: false, reason: "Missing proxy signature" };
  }
  if (!/^\d+$/.test(exp)) {
    return { ok: false, reason: "Invalid proxy signature expiry" };
  }
  const expSec = Number(exp);
  if (!Number.isSafeInteger(expSec) || expSec < nowSec) {
    return { ok: false, reason: "Proxy signature expired" };
  }
  if (expSec > nowSec + MAX_FUTURE_TTL_SEC) {
    return { ok: false, reason: "Invalid proxy signature expiry window" };
  }

  const expected = computeSignature(targetUrl, exp);
  const sigBuf = Buffer.from(sig, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (sigBuf.length !== expectedBuf.length || !timingSafeEqual(sigBuf, expectedBuf)) {
    return { ok: false, reason: "Invalid proxy signature" };
  }

  return { ok: true };
}

function signItemWithUrl<T extends Record<string, any>>(item: T): T {
  const target = typeof item?.url === "string" && item.url ? item.url : typeof item?.file === "string" && item.file ? item.file : "";
  if (!target || !/^https?:\/\//i.test(target)) return item;
  const { exp, sig } = signProxyUrl(target);
  return { ...item, proxyExp: exp, proxySig: sig };
}

export function signWatchPayload<T>(payload: T): T {
  if (!payload || typeof payload !== "object") return payload;
  const data = payload as Record<string, any>;
  const out: Record<string, any> = { ...data };

  if (Array.isArray(data.streams)) {
    out.streams = data.streams.map((stream: any) => {
      if (!stream || typeof stream !== "object") return stream;
      const signedStream = signItemWithUrl(stream);
      if (Array.isArray(stream.subtitles)) {
        signedStream.subtitles = stream.subtitles.map((sub: any) =>
          sub && typeof sub === "object" ? signItemWithUrl(sub) : sub,
        );
      }
      return signedStream;
    });
  }

  if (Array.isArray(data.subtitles)) {
    out.subtitles = data.subtitles.map((sub: any) =>
      sub && typeof sub === "object" ? signItemWithUrl(sub) : sub,
    );
  }

  return out as T;
}
