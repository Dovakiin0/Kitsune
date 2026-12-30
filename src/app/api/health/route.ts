import { getCorsHeaders, isOriginAllowed } from "@/lib/cors";
import { NextRequest, NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return NextResponse.json(
    {
      ok: true,
      mode: "server",
      version: "2.3.0",
      providers: [
        "mkissa",
        "reanime",
        "anikoto",
        "animegg",
        "animenosub",
        "anizone",
        "aniwaves",
        "senshi",
        "kaa",
        "animedunya",
        "animeonsen",
        "anipm",
      ],
    },
    { headers: getCorsHeaders(request) },
  );
}

export async function OPTIONS(request: NextRequest) {
  const origin = request.headers.get("origin");
  const headers = getCorsHeaders(request);
  if (origin && !isOriginAllowed(origin)) {
    return new Response("Origin not allowed", { status: 403, headers });
  }
  return new Response(null, {
    status: 204,
    headers,
  });
}
