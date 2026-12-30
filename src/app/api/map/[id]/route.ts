import providerWorker from "@/lib/providers/index.js";
import { applyCorsHeaders } from "@/lib/cors";
import { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  const targetUrl = new URL(`/map/${id}`, req.url);
  const res = await providerWorker.fetch(new Request(targetUrl.toString(), { headers: req.headers }), {});
  return applyCorsHeaders(req, res);
}
