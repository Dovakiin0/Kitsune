export function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === "*") return null;

  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    const isLocal =
      candidate.startsWith("localhost") ||
      candidate.startsWith("127.0.0.1") ||
      candidate.startsWith("[::1]");
    candidate = `${isLocal ? "http" : "https"}://${candidate}`;
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

export function getAllowedOrigins(): Set<string> {
  const allowed = new Set<string>();
  const rawList = process.env.ALLOWED_ORIGINS;

  if (rawList !== undefined && rawList.trim() !== "") {
    for (const entry of rawList.split(",")) {
      const normalized = normalizeOrigin(entry);
      if (normalized) allowed.add(normalized);
    }
    return allowed;
  }

  const domainUrl = process.env.DOMAIN_URL?.trim();
  if (domainUrl) {
    const normalized = normalizeOrigin(domainUrl);
    if (normalized) allowed.add(normalized);
  }

  if (process.env.NODE_ENV !== "production") {
    allowed.add("http://localhost:3000");
    allowed.add("http://127.0.0.1:3000");
  }

  return allowed;
}

export function isOriginAllowed(origin: string | null | undefined): boolean {
  if (!origin) return false;
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return getAllowedOrigins().has(normalized);
}

export function getCorsHeaders(
  request?: Request | { headers: Headers },
): Record<string, string> {
  const headers: Record<string, string> = {
    Vary: "Origin",
  };
  const origin = request?.headers.get("origin");
  if (origin && isOriginAllowed(origin)) {
    headers["Access-Control-Allow-Origin"] = normalizeOrigin(origin)!;
    headers["Access-Control-Allow-Methods"] = "GET, OPTIONS";
    headers["Access-Control-Allow-Headers"] = "Content-Type, Range";
  }
  return headers;
}

const STRIPPED_CORS_HEADERS = [
  "access-control-allow-origin",
  "access-control-allow-methods",
  "access-control-allow-headers",
  "access-control-allow-private-network",
  "access-control-allow-credentials",
];

function mergeVary(headers: Headers, value: string): void {
  const existing = headers.get("vary");
  if (!existing) {
    headers.set("Vary", value);
    return;
  }
  const parts = existing
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.some((p) => p.toLowerCase() === value.toLowerCase())) {
    parts.push(value);
    headers.set("Vary", parts.join(", "));
  }
}

export function applyCorsHeaders(request: Request, response: Response): Response {
  const headers = new Headers(response.headers);
  for (const name of STRIPPED_CORS_HEADERS) {
    headers.delete(name);
  }
  const cors = getCorsHeaders(request);
  for (const [key, val] of Object.entries(cors)) {
    if (key.toLowerCase() === "vary") {
      mergeVary(headers, val);
    } else {
      headers.set(key, val);
    }
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function isRequestCrossSiteForbidden(
  request: Request | { headers: Headers },
): { blocked: boolean; reason?: string } {
  const origin = request.headers.get("origin");
  if (origin && !isOriginAllowed(origin)) {
    return { blocked: true, reason: "Origin not allowed" };
  }

  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "cross-site") {
    return { blocked: true, reason: "Cross-site requests are not allowed" };
  }

  return { blocked: false };
}

export function hasStrictOriginOrReferer(
  request: Request | { headers: Headers },
): boolean {
  const origin = request.headers.get("origin");
  if (origin && isOriginAllowed(origin)) return true;

  const referer = request.headers.get("referer");
  if (referer && isOriginAllowed(referer)) return true;

  const secFetchSite = request.headers.get("sec-fetch-site")?.toLowerCase();
  if (secFetchSite === "same-origin" || secFetchSite === "same-site") {
    return true;
  }

  return false;
}
