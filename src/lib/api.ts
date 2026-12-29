type RequestConfig = {
  params?: Record<string, unknown>;
  headers?: Record<string, string>;
  signal?: AbortSignal;
};

type ApiResponse<T> = {
  data: T;
  status: number;
};

function buildUrl(url: string, params?: Record<string, unknown>): string {
  const full = /^https?:\/\//i.test(url)
    ? url
    : `/api${url.startsWith("/") ? url : `/${url}`}`;

  if (!params) return full;

  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    search.set(k, String(v));
  }
  const qs = search.toString();
  if (!qs) return full;
  return `${full}${full.includes("?") ? "&" : "?"}${qs}`;
}

async function request<T>(
  method: "GET" | "POST",
  url: string,
  body?: unknown,
  config?: RequestConfig,
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = { ...(config?.headers || {}) };
  let payload: BodyInit | undefined;
  if (body !== undefined) {
    if (!headers["Content-Type"] && !headers["content-type"]) {
      headers["Content-Type"] = "application/json";
    }
    payload = typeof body === "string" ? body : JSON.stringify(body);
  }

  const res = await fetch(buildUrl(url, config?.params), {
    method,
    headers,
    body: payload,
    signal: config?.signal,
  });

  if (!res.ok) {
    throw new Error(`Request failed with status ${res.status}`);
  }

  const data = (await res.json()) as T;
  return { data, status: res.status };
}

export const api = {
  get: <T = any>(url: string, config?: RequestConfig) =>
    request<T>("GET", url, undefined, config),
  post: <T = any>(url: string, body?: unknown, config?: RequestConfig) =>
    request<T>("POST", url, body, config),
};
