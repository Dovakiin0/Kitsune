import providerWorker from "@/lib/providers/index.js";
import { applyCorsHeaders } from "@/lib/cors";
import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string[] }> },
) {
  const { slug } = await context.params;
  const currentUrl = new URL(req.url);
  const targetUrl = new URL(`/episodes/${slug.join("/")}${currentUrl.search}`, req.url);
  const res = await providerWorker.fetch(new Request(targetUrl.toString(), { headers: req.headers }), {});
  return applyCorsHeaders(req, res);
}
