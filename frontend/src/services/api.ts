/**
 * Thin fetch wrapper.
 * - Access token lives in memory (auth store); refresh token is an HttpOnly cookie the JS never sees.
 * - On 401 the request is retried once after a single-flight refresh.
 * - All errors are normalised to ApiError with optional field errors for forms.
 */
import type { ApiErrorBody } from "@/types/api";

const BASE = "/api/v1";

export class ApiError extends Error {
  status: number;
  code: string;
  fields: Record<string, string[]>;

  constructor(status: number, code: string, message: string, fields: Record<string, string[]> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }

  /** First human-readable message, preferring field-level details. */
  get summary(): string {
    const nonField = this.fields.non_field_errors?.[0];
    if (nonField) return nonField;
    const first = Object.entries(this.fields)[0];
    if (first && this.code === "validation_error") return `${first[0]}: ${first[1][0]}`;
    return this.message;
  }
}

type TokenAccessors = {
  get: () => string | null;
  set: (token: string | null) => void;
  onSessionExpired: () => void;
};

let tokens: TokenAccessors = { get: () => null, set: () => undefined, onSessionExpired: () => undefined };
export function bindTokenAccessors(t: TokenAccessors) {
  tokens = t;
}

let refreshing: Promise<string | null> | null = null;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Exchanges the HttpOnly refresh cookie for an access token (single-flight).
 * Only a 401 means the session is over; 429/5xx/network errors are transient and retried with
 * backoff (honouring Retry-After), so a burst of page loads or a blip never logs the user out.
 */
export function refreshAccessToken(maxAttempts = 4): Promise<string | null> {
  if (!refreshing) {
    refreshing = (async () => {
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        let res: Response | null = null;
        try {
          res = await fetch(`${BASE}/auth/refresh/`, { method: "POST", credentials: "same-origin" });
        } catch {
          res = null;
        }
        if (res?.ok) return ((await res.json()) as { access: string }).access;
        if (res && res.status < 500 && res.status !== 429) return null; // 401/400: no valid session
        if (attempt === maxAttempts) return null;
        const retryAfter = Number(res?.headers.get("Retry-After"));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 10) * 1000 : 400 * 2 ** attempt);
      }
      return null;
    })()
      .then((access) => {
        tokens.set(access);
        return access;
      })
      .finally(() => {
        refreshing = null;
      });
  }
  return refreshing;
}

function flattenFields(fields: ApiErrorBody["error"]["fields"]): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!fields) return out;
  for (const [k, v] of Object.entries(fields)) {
    if (Array.isArray(v)) out[k] = v.map(String);
    else if (v && typeof v === "object") out[k] = [JSON.stringify(v)];
  }
  return out;
}

async function toError(res: Response): Promise<ApiError> {
  try {
    const body = (await res.json()) as ApiErrorBody;
    if (body?.error) {
      return new ApiError(res.status, body.error.code, body.error.message, flattenFields(body.error.fields));
    }
  } catch {
    /* non-JSON */
  }
  return new ApiError(res.status, "server_error", res.statusText || "Request failed");
}

export type Query = Record<string, string | number | boolean | null | undefined>;

export function buildUrl(path: string, query?: Query): string {
  const url = `${BASE}${path.startsWith("/") ? path : `/${path}`}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) {
    if (v !== undefined && v !== null && v !== "") params.set(k, String(v));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

export async function request<T>(
  method: string,
  path: string,
  options: { body?: unknown; query?: Query; auth?: boolean } = {},
): Promise<T> {
  const { body, query, auth = true } = options;
  const send = (token: string | null) =>
    fetch(buildUrl(path, query), {
      method,
      credentials: "same-origin",
      headers: {
        Accept: "application/json",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(auth && token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  let res = await send(tokens.get());
  if (res.status === 401 && auth) {
    const fresh = await refreshAccessToken();
    if (fresh) res = await send(fresh);
    else tokens.onSessionExpired();
  }
  if (!res.ok) throw await toError(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

/** Multipart request (file uploads such as logos), with the same token refresh and error handling. */
export async function sendForm<T>(method: string, path: string, form: FormData): Promise<T> {
  const send = (token: string | null) =>
    fetch(buildUrl(path), { method, body: form, credentials: "same-origin", headers: { Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) } });
  let res = await send(tokens.get());
  if (res.status === 401) {
    const fresh = await refreshAccessToken();
    if (fresh) res = await send(fresh);
    else tokens.onSessionExpired();
  }
  if (!res.ok) throw await toError(res);
  return (await res.json()) as T;
}

/** Authenticated fetch of a private file as a Blob (e.g. to preview a ticket attachment). */
export async function fetchBlob(path: string): Promise<Blob> {
  const send = (token: string | null) =>
    fetch(buildUrl(path), { credentials: "same-origin", headers: token ? { Authorization: `Bearer ${token}` } : {} });
  let res = await send(tokens.get());
  if (res.status === 401) {
    const fresh = await refreshAccessToken();
    if (fresh) res = await send(fresh);
  }
  if (!res.ok) throw await toError(res);
  return res.blob();
}

/** Authenticated binary download (invoice PDFs, CSV exports): opens or saves the file. */
export async function downloadFile(path: string, filename: string, query?: Query): Promise<void> {
  const send = (token: string | null) =>
    fetch(buildUrl(path, query), { credentials: "same-origin", headers: token ? { Authorization: `Bearer ${token}` } : {} });
  let res = await send(tokens.get());
  if (res.status === 401) {
    const fresh = await refreshAccessToken();
    if (fresh) res = await send(fresh);
  }
  if (!res.ok) throw await toError(res);
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

export const api = {
  get: <T>(path: string, query?: Query, auth = true) => request<T>("GET", path, { query, auth }),
  post: <T>(path: string, body?: unknown, auth = true) => request<T>("POST", path, { body, auth }),
  put: <T>(path: string, body?: unknown) => request<T>("PUT", path, { body }),
  patch: <T>(path: string, body?: unknown) => request<T>("PATCH", path, { body }),
  delete: (path: string) => request<void>("DELETE", path),
};
