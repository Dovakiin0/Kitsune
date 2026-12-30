import { getCorsHeaders, isOriginAllowed } from "@/lib/cors";
import { handleHlsProxyRequest } from "@/lib/hls-proxy";
import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return handleHlsProxyRequest(request.url, "/api/proxy", request);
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
