import { createHash } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { redisGet, redisSet } from "@/lib/redis";

const UPSTREAM_FETCH_TIMEOUT_MS = 15_000;

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    a >= 224
  );
}

export function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  const version = isIP(ip);
  if (version === 4) return isPrivateIpv4(ip);
  if (version !== 6) return true;

  if (ip === "::" || ip === "::1") return true;
  if (ip.startsWith("::ffff:")) {
    const mapped = ip.slice(7);
    if (isIP(mapped) === 4) return isPrivateIpv4(mapped);
    const hexMatch = mapped.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      return isPrivateIpv4(`${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`);
    }
    return true;
  }
  const firstHex = parseInt(ip.split(":")[0] || "0", 16);
  // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast)
  return (
    (firstHex & 0xfe00) === 0xfc00 ||
    (firstHex & 0xffc0) === 0xfe80 ||
    (firstHex & 0xff00) === 0xff00
  );
}

type LookupFn = (hostname: string) => Promise<Array<{ address: string }>>;

export async function validateProxyUrl(
  rawUrl: string,
  lookupFn: LookupFn = (host) => dnsLookup(host, { all: true }),
): Promise<{ ok: true; url: URL } | { ok: false; reason: string }> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "Invalid url parameter" };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, reason: "Only http and https URLs are allowed" };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (
    !host ||
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return { ok: false, reason: "Blocked internal host" };
  }

  if (isIP(host)) {
    if (isBlockedIp(host)) {
      return { ok: false, reason: "Blocked private IP address" };
    }
    return { ok: true, url: parsed };
  }

  try {
    const records = await lookupFn(host);
    if (!records.length || records.some((r) => isBlockedIp(r.address))) {
      return { ok: false, reason: "Blocked internal host resolution" };
    }
  } catch {
    return { ok: false, reason: "Unable to resolve upstream host" };
  }

  return { ok: true, url: parsed };
}

function hasFlixImageHeader(buf: Uint8Array): boolean {
  const isWebp =
    buf.length >= 12 &&
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50;
  const isPng =
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  return isWebp || isPng;
}

export function rewriteM3u8Manifest(
  manifestText: string,
  targetUrl: string,
  origin: string,
  proxyPathPrefix: string,
  referer: string,
  headersParam: string,
  playlistKey: string,
): string {
  const urlWithoutQuery = targetUrl.split("?")[0];
  const baseUrl = urlWithoutQuery.substring(0, urlWithoutQuery.lastIndexOf("/") + 1);

  const buildProxyUrl = (absUrl: string, includePlaylistKey: boolean = false) => {
    const params = new URLSearchParams();
    params.set("url", absUrl);
    if (referer) params.set("referer", referer);
    if (headersParam) params.set("headers", headersParam);
    if (includePlaylistKey && playlistKey) params.set("playlist_key", playlistKey);
    return `${proxyPathPrefix}?${params.toString()}`;
  };

  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        if (
          trimmed.startsWith("#EXT-X-KEY:") ||
          trimmed.startsWith("#EXT-X-MAP:") ||
          trimmed.startsWith("#EXT-X-MEDIA:")
        ) {
          return trimmed.replace(/URI="([^"]+)"/g, (_match, uriStr) => {
            const absoluteUri = uriStr.startsWith("http")
              ? uriStr
              : new URL(uriStr, baseUrl).toString();
            const isChildManifest =
              absoluteUri.split("?")[0].endsWith(".m3u8") ||
              trimmed.startsWith("#EXT-X-MEDIA:");
            return `URI="${buildProxyUrl(absoluteUri, isChildManifest)}"`;
          });
        }
        return line;
      }

      let segmentUrl = trimmed;
      if (!segmentUrl.startsWith("http://") && !segmentUrl.startsWith("https://")) {
        if (segmentUrl.startsWith("/")) {
          segmentUrl = `${origin}${segmentUrl}`;
        } else {
          segmentUrl = new URL(segmentUrl, baseUrl).toString();
        }
      }

      const isChildPlaylist =
        segmentUrl.split("?")[0].endsWith(".m3u8") ||
        manifestText.includes("#EXT-X-STREAM-INF");
      return buildProxyUrl(segmentUrl, isChildPlaylist);
    })
    .join("\n");
}

export const CORS_PNA_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Private-Network": "true",
};

const PROXY_CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_REDIS_CACHE_BYTES = 256 * 1024; // 256 KB cap: caches manifests/subtitles/keys without OOMing on video segments

interface CachedProxyPayload {
  contentType: string;
  cacheControl: string;
  bodyBase64: string;
}

const proxyInflight = new Map<string, Promise<{ status: number; headers: Record<string, string>; body: Uint8Array }>>();

const FLIX_IMAGE_SEGMENT_XOR_KEY = Uint8Array.from([
  157, 42, 241, 71, 179, 142, 92, 112,
  166, 25, 228, 59, 216, 98, 15, 197,
]);

export function decryptFlixManifest(bodyBuffer: Buffer, playlistKey?: string): string {
  const trimmed = bodyBuffer.toString("utf8").trim();
  if (trimmed.startsWith("#EXTM3U") || !playlistKey) return trimmed;

  try {
    const key = Buffer.from(playlistKey, "base64");
    const payload = Buffer.from(trimmed, "base64");
    const out = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) {
      out[i] = payload[i] ^ key[i % key.length];
    }
    const text = out.toString("utf8").trim();
    if (text.startsWith("#EXTM3U")) return text;
  } catch {
    // Fall back to raw text if decryption fails
  }
  return trimmed;
}

export function unwrapFlixImageSegment(bodyBuffer: Buffer): {
  body: Buffer;
  unwrapped: boolean;
} {
  let offset = 0;
  let needsXor = false;

  const isWebp =
    bodyBuffer.length > 12 &&
    bodyBuffer[0] === 0x52 &&
    bodyBuffer[1] === 0x49 &&
    bodyBuffer[2] === 0x46 &&
    bodyBuffer[3] === 0x46 &&
    bodyBuffer[8] === 0x57 &&
    bodyBuffer[9] === 0x45 &&
    bodyBuffer[10] === 0x42 &&
    bodyBuffer[11] === 0x50;

  const isPng =
    bodyBuffer.length > 8 &&
    bodyBuffer[0] === 0x89 &&
    bodyBuffer[1] === 0x50 &&
    bodyBuffer[2] === 0x4e &&
    bodyBuffer[3] === 0x47 &&
    bodyBuffer[4] === 0x0d &&
    bodyBuffer[5] === 0x0a &&
    bodyBuffer[6] === 0x1a &&
    bodyBuffer[7] === 0x0a;

  if (isWebp) {
    offset = 12;
    needsXor = bodyBuffer[offset] !== 0x47;
  } else if (isPng) {
    offset = 8;
    needsXor = bodyBuffer[offset] !== 0x47;
  }

  if (!offset) return { body: bodyBuffer, unwrapped: false };

  const out = Buffer.from(bodyBuffer.subarray(offset));
  if (needsXor) {
    for (let i = 0; i < out.length; i++) {
      out[i] ^= FLIX_IMAGE_SEGMENT_XOR_KEY[i % FLIX_IMAGE_SEGMENT_XOR_KEY.length];
    }
  }
  return { body: out, unwrapped: true };
}

export async function handleHlsProxyRequest(
  requestUrl: string,
  proxyPathPrefix: string = "/api/proxy",
): Promise<Response> {
  const parsedReqUrl = new URL(requestUrl, "http://localhost");
  const searchParams = parsedReqUrl.searchParams;

  let targetUrl = searchParams.get("url") || "";
  if (!targetUrl) {
    const urlMatch = requestUrl.match(/[?&]url=([^&]+(?:&(?!(?:referer|headers|playlist_key)=)[^&]+)*)/);
    if (urlMatch?.[1]) {
      try {
        targetUrl = decodeURIComponent(urlMatch[1]);
      } catch {
        targetUrl = urlMatch[1];
      }
    }
  }

  const refererParam = searchParams.get("referer") || "";
  const headersParam = searchParams.get("headers") || "";
  const playlistKey = searchParams.get("playlist_key") || "";

  if (!targetUrl) {
    return new Response("Missing url parameter", {
      status: 400,
      headers: CORS_PNA_HEADERS,
    });
  }

  const validation = await validateProxyUrl(targetUrl);
  if (!validation.ok) {
    return new Response(validation.reason, {
      status: 403,
      headers: CORS_PNA_HEADERS,
    });
  }

  const targetUri = validation.url;
  const origin = targetUri.origin;
  const urlWithoutQuery = targetUrl.split("?")[0];
  const lowerPath = urlWithoutQuery.toLowerCase();
  const isSubtitleUrl =
    lowerPath.endsWith(".vtt") ||
    lowerPath.endsWith(".srt") ||
    lowerPath.endsWith(".ass") ||
    lowerPath.endsWith(".ssa");
  const isLikelyManifest = Boolean(playlistKey) || lowerPath.endsWith(".m3u8");
  const isCacheableTarget = isLikelyManifest || isSubtitleUrl;

  const cacheKey = `proxy:v1:${createHash("sha1")
    .update(`${proxyPathPrefix}|${targetUrl}|${refererParam}|${headersParam}|${playlistKey}`)
    .digest("hex")}`;

  if (isCacheableTarget) {
    const cachedRaw = await redisGet(cacheKey);
    if (cachedRaw) {
      try {
        const parsed = JSON.parse(cachedRaw) as CachedProxyPayload;
        if (parsed?.bodyBase64 && parsed?.contentType) {
          return new Response(new Uint8Array(Buffer.from(parsed.bodyBase64, "base64")), {
            status: 200,
            headers: {
              ...CORS_PNA_HEADERS,
              "Content-Type": parsed.contentType,
              "Cache-Control": parsed.cacheControl || "public, max-age=1800",
            },
          });
        }
      } catch {
        // Fall through on malformed cache entry
      }
    }

    if (proxyInflight.has(cacheKey)) {
      try {
        const shared = await proxyInflight.get(cacheKey)!;
        return new Response(new Uint8Array(shared.body), {
          status: shared.status,
          headers: shared.headers,
        });
      } catch {
        // Fall through if shared request failed
      }
    }
  }

  let customHeaders: Record<string, string> = {};
  if (headersParam) {
    try {
      const parsed = JSON.parse(headersParam);
      if (parsed && typeof parsed === "object") {
        customHeaders = parsed;
      }
    } catch {
      // Ignore malformed headers JSON
    }
  }

  let referer =
    refererParam ||
    customHeaders.Referer ||
    customHeaders.referer ||
    "";
  if (
    !referer ||
    referer.includes("localhost") ||
    referer.includes("127.0.0.1") ||
    referer.includes("0.0.0.0")
  ) {
    referer = `${origin}/`;
  }

  let refererOrigin = origin;
  try {
    refererOrigin = new URL(referer).origin;
  } catch {
    refererOrigin = origin;
  }

  const baseHeaders: Record<string, string> = {
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    ...customHeaders,
  };

  const fetchHeaders: Record<string, string> = {
    ...baseHeaders,
    Referer: referer,
    Origin: customHeaders.Origin || customHeaders.origin || refererOrigin,
  };

  const fetchUpstream = async (): Promise<Response> => {
    let res = await fetch(targetUrl, {
      headers: fetchHeaders,
      redirect: "follow",
      signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
    });

    if (!res.ok && (res.status === 404 || res.status === 403)) {
      res = await fetch(targetUrl, {
        headers: baseHeaders,
        redirect: "follow",
        signal: AbortSignal.timeout(UPSTREAM_FETCH_TIMEOUT_MS),
      });
    }
    return res;
  };

  // Fast streaming path for regular video segments: peek first >=12 bytes to detect
  // Flix image-wrapped segments, otherwise stream directly without full RAM buffering.
  if (!isCacheableTarget) {
    try {
      const response = await fetchUpstream();
      if (!response.ok) {
        return new Response(
          `Proxy target returned status: ${response.status} ${response.statusText}`,
          { status: response.status, headers: CORS_PNA_HEADERS },
        );
      }

      const contentType = (response.headers.get("content-type") || "").toLowerCase();
      const isActualM3u8 =
        contentType.includes("mpegurl") ||
        contentType.includes("x-mpegurl") ||
        contentType.includes("vnd.apple.mpegurl");

      if (!isActualM3u8 && response.body) {
        const reader = response.body.getReader();
        const peekChunks: Uint8Array[] = [];
        let peekLen = 0;
        let done = false;

        while (peekLen < 12 && !done) {
          const next = await reader.read();
          done = next.done;
          if (next.value && next.value.byteLength > 0) {
            peekChunks.push(next.value);
            peekLen += next.value.byteLength;
          }
        }

        const headBuf = Buffer.concat(peekChunks);
        if (!hasFlixImageHeader(headBuf)) {
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              for (const chunk of peekChunks) {
                controller.enqueue(chunk);
              }
              if (done) controller.close();
            },
            async pull(controller) {
              if (done) return;
              const next = await reader.read();
              if (next.done) {
                done = true;
                controller.close();
              } else if (next.value) {
                controller.enqueue(next.value);
              }
            },
            cancel() {
              reader.cancel().catch(() => {});
            },
          });

          const outHeaders: Record<string, string> = {
            ...CORS_PNA_HEADERS,
            "Content-Type": contentType || "application/octet-stream",
            "Cache-Control": "public, max-age=3600",
          };
          const contentLen = response.headers.get("content-length");
          if (contentLen) outHeaders["Content-Length"] = contentLen;

          return new Response(stream, { status: 200, headers: outHeaders });
        }

        // Flix image-wrapped segment: collect remaining chunks and unwrap
        const restChunks: Uint8Array[] = [headBuf];
        while (!done) {
          const next = await reader.read();
          done = next.done;
          if (next.value && next.value.byteLength > 0) restChunks.push(next.value);
        }
        const { body: unwrappedBody } = unwrapFlixImageSegment(Buffer.concat(restChunks));
        return new Response(new Uint8Array(unwrappedBody), {
          status: 200,
          headers: {
            ...CORS_PNA_HEADERS,
            "Content-Type": "video/mp2t",
            "Cache-Control": "public, max-age=3600",
          },
        });
      }

      // Upstream turned out to be an m3u8 manifest without .m3u8 extension
      const rawBuffer = Buffer.from(await response.arrayBuffer());
      const manifestText = decryptFlixManifest(rawBuffer, playlistKey || undefined);
      const rewritten = rewriteM3u8Manifest(
        manifestText,
        targetUrl,
        origin,
        proxyPathPrefix,
        referer,
        headersParam,
        playlistKey,
      );
      return new Response(rewritten, {
        status: 200,
        headers: {
          ...CORS_PNA_HEADERS,
          "Content-Type": "application/vnd.apple.mpegurl",
          "Cache-Control": "no-cache",
        },
      });
    } catch (error: any) {
      return new Response(`Proxy server error: ${error?.message || "Unknown"}`, {
        status: 500,
        headers: CORS_PNA_HEADERS,
      });
    }
  }

  const workPromise = (async (): Promise<{
    status: number;
    headers: Record<string, string>;
    body: Uint8Array;
  }> => {
    const response = await fetchUpstream();
    if (!response.ok) {
      return {
        status: response.status,
        headers: CORS_PNA_HEADERS,
        body: new TextEncoder().encode(
          `Proxy target returned status: ${response.status} ${response.statusText}`,
        ),
      };
    }

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const rawBuffer = Buffer.from(await response.arrayBuffer());

    const isM3u8Candidate =
      isLikelyManifest ||
      contentType.includes("mpegurl") ||
      contentType.includes("x-mpegurl") ||
      contentType.includes("vnd.apple.mpegurl");

    if (isM3u8Candidate) {
      const manifestText = decryptFlixManifest(rawBuffer, playlistKey || undefined);

      if (manifestText.startsWith("#EXTM3U") || lowerPath.endsWith(".m3u8")) {
        const rewrittenManifest = rewriteM3u8Manifest(
          manifestText,
          targetUrl,
          origin,
          proxyPathPrefix,
          referer,
          headersParam,
          playlistKey,
        );

        const manifestBuf = Buffer.from(rewrittenManifest, "utf8");
        if (manifestBuf.byteLength <= MAX_REDIS_CACHE_BYTES) {
          const payload: CachedProxyPayload = {
            contentType: "application/vnd.apple.mpegurl",
            cacheControl: "no-cache",
            bodyBase64: manifestBuf.toString("base64"),
          };
          void redisSet(cacheKey, JSON.stringify(payload), PROXY_CACHE_TTL_MS);
        }

        return {
          status: 200,
          headers: {
            ...CORS_PNA_HEADERS,
            "Content-Type": "application/vnd.apple.mpegurl",
            "Cache-Control": "no-cache",
          },
          body: new Uint8Array(manifestBuf),
        };
      }
    }

    const { body: finalBody, unwrapped } = unwrapFlixImageSegment(rawBuffer);

    let finalContentType = unwrapped ? "video/mp2t" : contentType;
    if (lowerPath.endsWith(".vtt") || contentType.includes("vtt")) {
      finalContentType = "text/vtt; charset=utf-8";
    } else if (lowerPath.endsWith(".srt")) {
      finalContentType = "text/plain; charset=utf-8";
    } else if (lowerPath.endsWith(".ass") || lowerPath.endsWith(".ssa")) {
      finalContentType = "text/x-ssa; charset=utf-8";
    } else if (!finalContentType) {
      finalContentType = "application/octet-stream";
    }

    // Cache subtitles & small assets (<= 256KB) in Redis; skip large video segments to avoid OOM
    if (!unwrapped && finalBody.byteLength <= MAX_REDIS_CACHE_BYTES && !finalContentType.includes("video/")) {
      const payload: CachedProxyPayload = {
        contentType: finalContentType,
        cacheControl: "public, max-age=3600",
        bodyBase64: finalBody.toString("base64"),
      };
      void redisSet(cacheKey, JSON.stringify(payload), PROXY_CACHE_TTL_MS);
    }

    return {
      status: 200,
      headers: {
        ...CORS_PNA_HEADERS,
        "Content-Type": finalContentType,
        "Cache-Control": "public, max-age=3600",
      },
      body: new Uint8Array(finalBody),
    };
  })();

  proxyInflight.set(cacheKey, workPromise);
  try {
    const result = await workPromise;
    return new Response(new Uint8Array(result.body), {
      status: result.status,
      headers: result.headers,
    });
  } catch (error: any) {
    return new Response(
      `Proxy server error: ${error?.message || "Unknown"}`,
      {
        status: 500,
        headers: CORS_PNA_HEADERS,
      },
    );
  } finally {
    proxyInflight.delete(cacheKey);
  }
}
