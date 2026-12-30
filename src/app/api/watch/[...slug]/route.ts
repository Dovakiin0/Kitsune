import providerWorker from "@/lib/providers/index.js";
import { applyCorsHeaders, getCorsHeaders } from "@/lib/cors";
import { signWatchPayload } from "@/lib/proxy-signature";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> },
) {
  const corsHeaders = getCorsHeaders(req);
  try {
    const { slug } = await context.params;
    const currentUrl = new URL(req.url);
    const targetUrl = new URL(`/watch/${slug.join("/")}${currentUrl.search}`, req.url);
    const res = await providerWorker.fetch(
      new Request(targetUrl.toString(), { headers: req.headers }),
      {},
    );
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      return NextResponse.json(
        {
          streams: [],
          subtitles: [],
          intro: { start: 0, end: 0 },
          outro: { start: 0, end: 0 },
          error: errBody?.error || `Provider returned ${res.status}`,
        },
        { status: 200, headers: corsHeaders },
      );
    }

    const contentType = res.headers.get("content-type") || "";
    if (contentType.includes("application/json")) {
      const data = await res.json().catch(() => null);
      if (data && typeof data === "object") {
        const signed = signWatchPayload(data);
        const out = NextResponse.json(signed, { status: 200, headers: corsHeaders });
        const cacheControl = res.headers.get("cache-control");
        if (cacheControl) out.headers.set("Cache-Control", cacheControl);
        return out;
      }
    }

    return applyCorsHeaders(req, res);
  } catch (error: any) {
    return NextResponse.json(
      {
        streams: [],
        subtitles: [],
        intro: { start: 0, end: 0 },
        outro: { start: 0, end: 0 },
        error: error?.message,
      },
      { status: 200, headers: corsHeaders },
    );
  }
}
