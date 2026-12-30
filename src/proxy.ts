import { NextRequest, NextResponse } from "next/server";
import {
  getCorsHeaders,
  hasStrictOriginOrReferer,
  isOriginAllowed,
  isRequestCrossSiteForbidden,
} from "@/lib/cors";
import { checkRateLimit } from "@/lib/rate-limit";

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/api/health") {
    return NextResponse.next();
  }

  const corsHeaders = getCorsHeaders(request);

  if (request.method === "OPTIONS") {
    const origin = request.headers.get("origin");
    if (origin && !isOriginAllowed(origin)) {
      return new NextResponse("Origin not allowed", {
        status: 403,
        headers: corsHeaders,
      });
    }
    return new NextResponse(null, {
      status: 204,
      headers: corsHeaders,
    });
  }

  const crossSite = isRequestCrossSiteForbidden(request);
  if (crossSite.blocked) {
    return NextResponse.json(
      { error: crossSite.reason || "Forbidden" },
      { status: 403, headers: corsHeaders },
    );
  }

  if (
    process.env.STRICT_ORIGIN_CHECK === "true" &&
    (pathname === "/api/proxy" || pathname.startsWith("/api/proxy/")) &&
    !hasStrictOriginOrReferer(request)
  ) {
    return NextResponse.json(
      { error: "Missing allowed Origin or Referer" },
      { status: 403, headers: corsHeaders },
    );
  }

  const rl = await checkRateLimit(pathname, request.headers);
  const rateHeaders: Record<string, string> = {
    "X-RateLimit-Limit": String(rl.limit),
    "X-RateLimit-Remaining": String(rl.remaining),
    "X-RateLimit-Reset": String(rl.resetSec),
  };

  if (!rl.allowed) {
    return NextResponse.json(
      { error: "Too many requests" },
      {
        status: 429,
        headers: {
          ...corsHeaders,
          ...rateHeaders,
          "Retry-After": String(rl.resetSec),
        },
      },
    );
  }

  const response = NextResponse.next();
  for (const [k, v] of Object.entries(corsHeaders)) {
    response.headers.set(k, v);
  }
  for (const [k, v] of Object.entries(rateHeaders)) {
    response.headers.set(k, v);
  }
  return response;
}

export const config = {
  matcher: ["/api/:path*"],
};
