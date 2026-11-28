/*
 * A small fetch client for the PS-ACCESS API, shared by the web version and the phone app
 * (plain TypeScript: fetch, AbortController, FormData and timers only, so it runs in browsers
 * and in React Native). Source: webapp/src/api/http.ts, copied by `npm run sync:webapp`.
 *
 * It adds the standard headers, times out slow calls, retries a GET once after a network
 * failure, refreshes an expired access token once (one refresh for many waiting calls), and
 * turns every failure into an ApiError with a code the screens can put into plain words.
 */
import type { ApiErrorBody, ApiErrorCode, AuthTokens } from "./contract";

/** Network-level failures have their own codes (they never come from the server). */
export type ErrorCode = ApiErrorCode | "network" | "timeout";

export class ApiError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;
  readonly messageFil?: string;
  readonly requestId?: string;
  constructor(status: number, code: ErrorCode, message: string, extra: { details?: Record<string, unknown>; messageFil?: string; requestId?: string } = {}) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = extra.details ?? {};
    this.messageFil = extra.messageFil;
    this.requestId = extra.requestId;
  }
  /** The server or the network could not be reached (a retry later may work). */
  get offline() {
    return this.code === "network" || this.code === "timeout" || this.code === "core_unavailable";
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

/** Where tokens live. The web keeps them for the browser session; the phone in its own storage. */
export interface TokenStore {
  access(): string | null;
  refresh(): string | null;
  set(tokens: AuthTokens): void;
  clear(): void;
}

export interface HttpConfig {
  /** Read on every call, so a changed server address applies at once. No trailing slash needed. */
  baseUrl: () => string;
  tokens: TokenStore;
  deviceId: () => string;
  /** For example "member-web/0.1.0" or "member-app/0.1.0 (android)". */
  client: string;
  lang: () => "en" | "fil";
  /** Called when the session cannot be refreshed: the app signs the member out. */
  onAuthLost: () => void;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RequestOptions {
  /** Send without the access token (sign-in, enrolment, reference data). */
  anonymous?: boolean;
  /** Adds an Idempotency-Key header. Pass a key to reuse it across retries of one user action. */
  idempotencyKey?: string | true;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface ResponseMeta {
  status: number;
  requestId?: string;
  asOf?: string;
  stale: boolean;
}

/** A random id without crypto.randomUUID (missing in Hermes). Good for request ids, not secrets. */
export function randomId(prefix = "") {
  const hex = () => Math.floor(Math.random() * 0x100000000).toString(16).padStart(8, "0");
  return `${prefix}${hex()}${hex()}-${Date.now().toString(16)}`;
}

const join = (base: string, path: string) => `${base.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;

export function createHttp(cfg: HttpConfig) {
  const doFetch = cfg.fetchImpl ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init));
  let refreshing: Promise<boolean> | null = null;

  async function send(method: string, path: string, body: unknown, opts: RequestOptions, form: boolean): Promise<Response> {
    const headers: Record<string, string> = {
      Accept: "application/json",
      "Accept-Language": cfg.lang(),
      "X-Client": cfg.client,
      "X-Device-Id": cfg.deviceId(),
      "X-Request-Id": randomId("req-"),
    };
    if (body !== undefined && !form) headers["Content-Type"] = "application/json";
    const token = opts.anonymous ? null : cfg.tokens.access();
    if (token) headers.Authorization = `Bearer ${token}`;
    if (opts.idempotencyKey) headers["Idempotency-Key"] = opts.idempotencyKey === true ? randomId("idem-") : opts.idempotencyKey;

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? cfg.timeoutMs ?? 15_000);
    const onAbort = () => controller.abort();
    opts.signal?.addEventListener("abort", onAbort);
    try {
      return await doFetch(join(cfg.baseUrl(), path), {
        method,
        headers,
        body: body === undefined ? undefined : form ? (body as FormData) : JSON.stringify(body),
        signal: controller.signal,
      });
    } catch (e) {
      if (controller.signal.aborted && !opts.signal?.aborted) throw new ApiError(0, "timeout", "The server took too long to answer.");
      throw new ApiError(0, "network", e instanceof Error ? e.message : "The server could not be reached.");
    } finally {
      clearTimeout(timeout);
      opts.signal?.removeEventListener("abort", onAbort);
    }
  }

  async function toError(res: Response): Promise<ApiError> {
    const requestId = res.headers.get("x-request-id") ?? undefined;
    let body: ApiErrorBody | null = null;
    try {
      body = (await res.json()) as ApiErrorBody;
    } catch {
      body = null;
    }
    const err = body?.error;
    if (err?.code) return new ApiError(res.status, err.code, err.message, { details: err.details, messageFil: err.messageFil, requestId: err.requestId ?? requestId });
    const code: ErrorCode = res.status === 401 ? "unauthenticated" : res.status === 404 ? "not_found" : res.status === 429 ? "rate_limited" : res.status >= 500 ? "internal" : "validation_failed";
    return new ApiError(res.status, code, `The server answered ${res.status}.`, { requestId });
  }

  /** One refresh at a time; every call that hit an expired token waits for it. */
  function refreshTokens(): Promise<boolean> {
    if (!refreshing) {
      refreshing = (async () => {
        const refreshToken = cfg.tokens.refresh();
        if (!refreshToken) return false;
        try {
          const res = await send("POST", "/v1/auth/refresh", { refreshToken }, { anonymous: true }, false);
          if (!res.ok) return false;
          cfg.tokens.set((await res.json()) as AuthTokens);
          return true;
        } catch {
          return false;
        }
      })().finally(() => {
        refreshing = null;
      });
    }
    return refreshing;
  }

  async function request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}, form = false): Promise<{ data: T; meta: ResponseMeta }> {
    // After a reload or relaunch only the refresh token is left: get a new access token first
    // instead of making a call that is sure to come back 401.
    if (!opts.anonymous && !cfg.tokens.access() && cfg.tokens.refresh()) await refreshTokens();
    let res: Response;
    try {
      res = await send(method, path, body, opts, form);
    } catch (e) {
      // A GET is safe to repeat once after a dropped connection.
      if (method === "GET" && isApiError(e) && e.code === "network") res = await send(method, path, body, opts, form);
      else throw e;
    }
    if (res.status === 401 && !opts.anonymous) {
      const refreshed = await refreshTokens();
      if (refreshed) res = await send(method, path, body, opts, form);
      if (!refreshed || res.status === 401) {
        cfg.tokens.clear();
        cfg.onAuthLost();
        throw await toError(res);
      }
    }
    if (!res.ok) throw await toError(res);
    const meta: ResponseMeta = {
      status: res.status,
      requestId: res.headers.get("x-request-id") ?? undefined,
      asOf: res.headers.get("x-data-as-of") ?? undefined,
      stale: res.headers.get("x-data-stale") === "1",
    };
    if (res.status === 204) return { data: undefined as T, meta };
    const type = res.headers.get("content-type") ?? "";
    const data = (type.includes("application/json") ? await res.json() : await res.text()) as T;
    return { data, meta };
  }

  return {
    request,
    get: <T>(path: string, opts?: RequestOptions) => request<T>("GET", path, undefined, opts).then((r) => r.data),
    post: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("POST", path, body ?? {}, opts).then((r) => r.data),
    put: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PUT", path, body ?? {}, opts).then((r) => r.data),
    patch: <T>(path: string, body?: unknown, opts?: RequestOptions) => request<T>("PATCH", path, body ?? {}, opts).then((r) => r.data),
    del: <T>(path: string, opts?: RequestOptions) => request<T>("DELETE", path, undefined, opts).then((r) => r.data),
    /** Multipart upload (FormData built by the platform: a Blob on the web, { uri, name, type } on the phone). */
    upload: <T>(path: string, form: FormData, opts?: RequestOptions) => request<T>("POST", path, form, { timeoutMs: 60_000, ...opts }, true).then((r) => r.data),
  };
}

export type Http = ReturnType<typeof createHttp>;
