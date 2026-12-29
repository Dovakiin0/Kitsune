import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  normalizeSubtitleToVtt,
  pickDefaultSubtitle,
  toVttTime,
} from "../src/lib/subtitles";
import {
  decryptFlixManifest,
  isBlockedIp,
  rewriteM3u8Manifest,
  unwrapFlixImageSegment,
  validateProxyUrl,
} from "../src/lib/hls-proxy";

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
});
