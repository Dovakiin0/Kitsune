import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSubtitleToVtt,
  pickDefaultSubtitle,
  toVttTime,
} from "../src/lib/subtitles";
import {
  decryptFlixManifest,
  fetchValidatedUpstream,
  isBlockedIp,
  rewriteM3u8Manifest,
  unwrapFlixImageSegment,
  validateProxyUrl,
} from "../src/lib/hls-proxy";
import {
  applyCorsHeaders,
  getCorsHeaders,
  isOriginAllowed,
  isRequestCrossSiteForbidden,
} from "../src/lib/cors";
import {
  signProxyUrl,
  signWatchPayload,
  verifyProxySignature,
} from "../src/lib/proxy-signature";

describe("subtitle normalization", () => {
  it("normalizes timestamps with 1-digit hours and 1-2 digit ms", () => {
    assert.equal(toVttTime("0:01:02.34"), "00:01:02.340");
    assert.equal(toVttTime("1:2:3,5"), "01:02:03.500");
  });

  it("converts ASS/SSA including layer >= 10, Marked=0, override tags, and escapes", () => {
    const ass = [
      "[Script Info]",
      "Title: Test",
      "[Events]",
      "Dialogue: 12,0:01:02.34,0:01:05.5,Default,,0,0,0,,{\\an8}Hello,\\hworld!\\NLine 2",
      "Dialogue: Marked=0,0:02:00.00,0:02:03.10,Default,,0,0,0,,Second line",
    ].join("\n");

    const vtt = normalizeSubtitleToVtt(ass);
    assert.ok(vtt.startsWith("WEBVTT\n\n"));
    assert.ok(vtt.includes("00:01:02.340 --> 00:01:05.500\nHello, world!\nLine 2"));
    assert.ok(vtt.includes("00:02:00.000 --> 00:02:03.100\nSecond line"));
  });

  it("converts BOM-prefixed SRT with comma timestamps and style tags", () => {
    const srt = "\uFEFF1\r\n00:00:01,5 --> 00:00:03,25\r\n{\\i1}Italic{\\i0}\r\n";
    const vtt = normalizeSubtitleToVtt(srt);
    assert.equal(vtt, "WEBVTT\n\n1\n00:00:01.500 --> 00:00:03.250\n<i>Italic</i>\n");
  });

  it("repairs VTT with BOM, missing blank line, and comma milliseconds", () => {
    const broken = "\uFEFFWEBVTT\n00:00:01,000 --> 00:00:02,500\nTest";
    const vtt = normalizeSubtitleToVtt(broken);
    assert.equal(vtt, "WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nTest");
  });

  it("prioritizes English default track and excludes thumbnails", () => {
    const picked = pickDefaultSubtitle([
      { lang: "Thumbnails", url: "https://cdn.example/thumbnails.vtt", default: true },
      { lang: "Spanish", url: "https://cdn.example/es.vtt", default: true },
      { lang: "English", url: "https://cdn.example/en.vtt" },
    ]);
    assert.equal(picked?.url, "https://cdn.example/en.vtt");
  });
});

describe("HLS proxy SSRF protection and manifest/segment transforms", () => {
  it("blocks private, loopback, metadata, and IPv4-mapped IPv6 addresses", () => {
    for (const ip of [
      "127.0.0.1",
      "10.0.0.5",
      "172.16.0.1",
      "192.168.1.10",
      "169.254.169.254",
      "0.0.0.0",
      "100.64.0.1",
      "::1",
      "fc00::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
    ]) {
      assert.equal(isBlockedIp(ip), true, `expected ${ip} to be blocked`);
    }
    assert.equal(isBlockedIp("8.8.8.8"), false);
    assert.equal(isBlockedIp("1.1.1.1"), false);
    assert.equal(isBlockedIp("2606:4700:4700::1111"), false);
  });

  it("rejects non-http schemes, localhost, and hostnames resolving to private IPs", async () => {
    assert.equal((await validateProxyUrl("file:///etc/passwd")).ok, false);
    assert.equal((await validateProxyUrl("http://localhost:8090/api")).ok, false);
    assert.equal((await validateProxyUrl("http://169.254.169.254/latest/meta-data")).ok, false);

    const internalRes = await validateProxyUrl("http://redis:6379/", async () => [
      { address: "172.18.0.2" },
    ]);
    assert.equal(internalRes.ok, false);

    const publicRes = await validateProxyUrl("https://cdn.example.com/master.m3u8", async () => [
      { address: "93.184.216.34" },
    ]);
    assert.equal(publicRes.ok, true);
  });

  it("rewrites relative segments, EXT-X-KEY, and EXT-X-MEDIA URIs", () => {
    const manifest = [
      "#EXTM3U",
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXT-X-MEDIA:TYPE=AUDIO,URI="/audio/jp.m3u8"',
      "seg-001.ts",
    ].join("\n");

    const out = rewriteM3u8Manifest(
      manifest,
      "https://cdn.example.com/hls/ep1/index.m3u8",
      "https://cdn.example.com",
      "/api/proxy",
      "https://embed.example.com/",
      "",
      "",
    );

    assert.ok(out.includes('URI="/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fep1%2Fkey.bin'));
    assert.ok(out.includes('URI="/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Faudio%2Fjp.m3u8'));
    assert.ok(out.includes("/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fep1%2Fseg-001.ts"));
  });

  it("decrypts XOR-encrypted Flix manifests and unwraps PNG-disguised TS segments", () => {
    const plain = "#EXTM3U\n#EXTINF:6.0,\nseg1.ts";
    const key = Buffer.from("secretkey");
    const plainBuf = Buffer.from(plain, "utf8");
    const enc = Buffer.alloc(plainBuf.length);
    for (let i = 0; i < plainBuf.length; i++) enc[i] = plainBuf[i] ^ key[i % key.length];

    const dec = decryptFlixManifest(
      Buffer.from(enc.toString("base64"), "utf8"),
      key.toString("base64"),
    );
    assert.equal(dec, plain);

    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const tsPayload = Buffer.from([0x47, 0x40, 0x00, 0x10]); // starts with TS sync byte 0x47 (no XOR)
    const unwrapped = unwrapFlixImageSegment(Buffer.concat([pngHeader, tsPayload]));
    assert.equal(unwrapped.unwrapped, true);
    assert.deepEqual(unwrapped.body, tsPayload);
  });

  it("blocks upstream redirects pointing to private IPs", async () => {
    const blocked = await fetchValidatedUpstream(
      "https://cdn.example.com/start.m3u8",
      {},
      {
        fetchFn: async () =>
          new Response(null, {
            status: 302,
            headers: { Location: "http://127.0.0.1:8090/api/secret" },
          }),
        lookupFn: async () => [{ address: "127.0.0.1" }],
      },
    );
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.status, 403);

    let calls = 0;
    const allowed = await fetchValidatedUpstream(
      "https://cdn.example.com/start.m3u8",
      {},
      {
        fetchFn: async (url) => {
          calls++;
          if (calls === 1) {
            return new Response(null, {
              status: 302,
              headers: { Location: "https://edge.example.com/final.m3u8" },
            });
          }
          assert.equal(url, "https://edge.example.com/final.m3u8");
          return new Response("#EXTM3U", { status: 200 });
        },
        lookupFn: async () => [{ address: "93.184.216.34" }],
      },
    );
    assert.equal(allowed.ok, true);
    assert.equal(calls, 2);
  });
});

describe("CORS allowlist and proxy URL signing", () => {
  it("reflects only configured ALLOWED_ORIGINS and strips wildcard headers", () => {
    const prevOrigins = process.env.ALLOWED_ORIGINS;
    const prevEnv = process.env.NODE_ENV;
    process.env.ALLOWED_ORIGINS = "https://kitsune.example.com, https://www.kitsune.example.com/";
    try {
      assert.equal(isOriginAllowed("https://kitsune.example.com"), true);
      assert.equal(isOriginAllowed("https://www.kitsune.example.com"), true);
      assert.equal(isOriginAllowed("https://evil.example.com"), false);
      assert.equal(isOriginAllowed("*"), false);

      const allowedReq = new Request("https://kitsune.example.com/api/search", {
        headers: { Origin: "https://kitsune.example.com" },
      });
      const allowedHeaders = getCorsHeaders(allowedReq);
      assert.equal(allowedHeaders["Access-Control-Allow-Origin"], "https://kitsune.example.com");
      assert.equal(allowedHeaders.Vary, "Origin");

      const evilReq = new Request("https://kitsune.example.com/api/search", {
        headers: { Origin: "https://evil.example.com" },
      });
      const evilHeaders = getCorsHeaders(evilReq);
      assert.equal(evilHeaders["Access-Control-Allow-Origin"], undefined);
      assert.equal(isRequestCrossSiteForbidden(evilReq).blocked, true);

      const crossSiteReq = new Request("https://kitsune.example.com/api/proxy", {
        headers: { "Sec-Fetch-Site": "cross-site" },
      });
      assert.equal(isRequestCrossSiteForbidden(crossSiteReq).blocked, true);

      const upstreamRes = new Response("ok", {
        headers: {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Private-Network": "true",
        },
      });
      const sanitized = applyCorsHeaders(evilReq, upstreamRes);
      assert.equal(sanitized.headers.get("access-control-allow-origin"), null);
      assert.equal(sanitized.headers.get("access-control-allow-private-network"), null);
    } finally {
      if (prevOrigins === undefined) delete process.env.ALLOWED_ORIGINS;
      else process.env.ALLOWED_ORIGINS = prevOrigins;
      (process.env as any).NODE_ENV = prevEnv;
    }
  });

  it("signs, verifies, and rejects tampered or expired proxy URLs", () => {
    const prevSecret = process.env.PROXY_SECRET;
    process.env.PROXY_SECRET = "test-secret-for-unit-tests";
    try {
      const target = "https://cdn.example.com/hls/master.m3u8";
      const { exp, sig } = signProxyUrl(target, 60_000, 1_000_000_000);
      assert.equal(verifyProxySignature(target, exp, sig, 1_000_000).ok, true);
      assert.equal(
        verifyProxySignature("https://cdn.example.com/hls/other.m3u8", exp, sig, 1_000_000).ok,
        false,
      );
      assert.equal(verifyProxySignature(target, exp, sig, 1_000_120).ok, false);
      assert.equal(verifyProxySignature(target, null, null, 1_000_000).ok, false);

      const signed = signWatchPayload<any>({
        streams: [
          {
            url: target,
            type: "hls",
            subtitles: [{ url: "https://cdn.example.com/sub.vtt" }],
          },
        ],
        subtitles: [{ file: "https://cdn.example.com/en.vtt", url: "https://cdn.example.com/en.vtt" }],
      });
      assert.ok(signed.streams[0].proxySig && signed.streams[0].proxyExp);
      assert.ok(signed.streams[0].subtitles[0].proxySig);
      assert.ok(signed.subtitles[0].proxySig);

      const manifestOut = rewriteM3u8Manifest(
        "#EXTM3U\nseg-001.ts",
        "https://cdn.example.com/hls/ep1/index.m3u8",
        "https://cdn.example.com",
        "/api/proxy",
        "",
        "",
        "",
        (url) => signProxyUrl(url, 60_000, 1_000_000_000),
      );
      assert.ok(manifestOut.includes("&exp=") && manifestOut.includes("&sig="));
    } finally {
      if (prevSecret === undefined) delete process.env.PROXY_SECRET;
      else process.env.PROXY_SECRET = prevSecret;
    }
  });
});
