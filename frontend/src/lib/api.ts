/**
 * Static frontend client for the Munjuttu Worker API.
 *
 * Contract sources: api/src/index.ts, api/src/routes/health.ts,
 * api/src/middleware/cors.ts, api/src/lib/errors.ts, project/BACKEND_PLAN.md.
 *
 * The frontend never sends a user/owner ID: the Worker derives clerk_user_id
 * from the verified Clerk session token.
 */

export type Visibility = "private" | "public";

/** Sanitized projection of a public entry. Never contains private fields or user IDs. */
export type PublicPost = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  published_at: string;
  author_label?: string | null;
};

export type Entry = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  visibility: Visibility;
  published_at: string | null;
  created_at: string;
  updated_at: string;
};

export type EntryListResponse = {
  items: Entry[];
  nextCursor: string | null;
};

export type HealthResponse = {
  status: string;
  ready?: boolean;
  service?: string;
  now?: string;
  checks?: Record<string, unknown>;
};

export type CreateEntryInput = {
  title: string;
  body: string;
  mood?: string | null;
  visibility?: Visibility;
};

export type PatchEntryInput = Partial<CreateEntryInput>;

export type ApiErrorCode =
  | "bad_request"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "internal_error"
  | "method_not_allowed"
  | "not_implemented"
  | "network_error";

export class ApiError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;
  readonly details?: unknown;
  readonly requestId?: string;

  constructor(
    status: number,
    code: ApiErrorCode,
    message: string,
    details?: unknown,
    requestId?: string,
  ) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
    this.requestId = requestId;
  }
}

export type ApiClientConfig = {
  /** API origin, e.g. "https://munjuttu-api.example.workers.dev". Empty means same-origin. */
  baseUrl?: string;
  /** Returns a fresh Clerk session token, or null when signed out. */
  getToken: () => Promise<string | null>;
};

export type ListEntriesOptions = {
  limit?: number;
  cursor?: string;
};

export type ApiClient = {
  healthLive: () => Promise<HealthResponse>;
  healthReady: () => Promise<HealthResponse>;
  listEntries: (options?: ListEntriesOptions) => Promise<EntryListResponse>;
  getEntry: (id: string) => Promise<Entry>;
  getRandomPersonalPost: () => Promise<Entry | null>;
  getRandomPublicPost: () => Promise<PublicPost | null>;
  getPublicPost: (id: string) => Promise<PublicPost>;
  createEntry: (input: CreateEntryInput, idempotencyKey?: string) => Promise<Entry>;
  updateEntry: (id: string, patch: PatchEntryInput) => Promise<Entry>;
  deleteEntry: (id: string) => Promise<void>;
};

const KNOWN_ERROR_CODES = new Set<ApiErrorCode>([
  "bad_request",
  "unauthorized",
  "forbidden",
  "not_found",
  "conflict",
  "rate_limited",
  "internal_error",
  "method_not_allowed",
  "not_implemented",
]);

function errorCodeFromStatus(status: number): ApiErrorCode {
  switch (status) {
    case 400: return "bad_request";
    case 401: return "unauthorized";
    case 403: return "forbidden";
    case 404: return "not_found";
    case 409: return "conflict";
    case 429: return "rate_limited";
    case 405: return "method_not_allowed";
    case 501: return "not_implemented";
    default: return "internal_error";
  }
}

function newRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `req-${Date.now()}`;
}

export function createApiClient(config: ApiClientConfig): ApiClient {
  const baseUrl = (config.baseUrl ?? "").trim().replace(/\/+$/, "");

  async function request<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    options: { json?: unknown; idempotencyKey?: string; auth?: boolean } = {},
  ): Promise<T> {
    const requestId = newRequestId();
    const headers: Record<string, string> = {
      // Subset of api/src/middleware/cors.ts ALLOW_HEADERS.
      "X-Request-Id": requestId,
    };

    if (options.json !== undefined) {
      headers["Content-Type"] = "application/json";
    }
    if (options.idempotencyKey) {
      headers["Idempotency-Key"] = options.idempotencyKey;
    }
    if (options.auth !== false) {
      const token = await config.getToken();
      if (!token) {
        throw new ApiError(401, "unauthorized", "Sign in to continue.");
      }
      headers["Authorization"] = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: options.json === undefined ? undefined : JSON.stringify(options.json),
      });
    } catch {
      throw new ApiError(0, "network_error", "Could not reach the API. Check your connection.");
    }

    const responseRequestId = response.headers.get("x-request-id") ?? requestId;

    if (!response.ok) {
      let code: ApiErrorCode = errorCodeFromStatus(response.status);
      let message = `Request failed (${response.status}).`;
      let details: unknown;

      try {
        const data = await response.json() as {
          error?: { code?: string; message?: string; details?: unknown };
        };
        if (data?.error?.code && KNOWN_ERROR_CODES.has(data.error.code as ApiErrorCode)) {
          code = data.error.code as ApiErrorCode;
        }
        if (typeof data?.error?.message === "string" && data.error.message) {
          message = data.error.message;
        }
        details = data?.error?.details;
      } catch {
        // Non-JSON error body: keep the safe status-derived message.
      }

      throw new ApiError(response.status, code, message, details, responseRequestId);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return await response.json() as T;
  }

  return {
    healthLive: () => request<HealthResponse>("GET", "/health/live", { auth: false }),
    healthReady: () => request<HealthResponse>("GET", "/health/ready", { auth: false }),

    listEntries: (options = {}) => {
      const params = new URLSearchParams();
      if (options.limit !== undefined) params.set("limit", String(options.limit));
      if (options.cursor) params.set("cursor", options.cursor);
      const query = params.toString();
      return request<EntryListResponse>("GET", `/api/entries${query ? `?${query}` : ""}`);
    },

    getEntry: (id) => request<Entry>("GET", `/api/entries/${encodeURIComponent(id)}`),

    getRandomPersonalPost: async () => {
      try {
        return await request<Entry | null>("GET", "/api/entries/random");
      } catch (error) {
        if (error instanceof ApiError && error.code === "not_found") return null;
        throw error;
      }
    },

    getRandomPublicPost: async () => {
      try {
        return await request<PublicPost | null>("GET", "/api/posts/random", { auth: false });
      } catch (error) {
        if (error instanceof ApiError && error.code === "not_found") return null;
        throw error;
      }
    },

    getPublicPost: (id) =>
      request<PublicPost>("GET", `/api/posts/${encodeURIComponent(id)}`, { auth: false }),

    createEntry: (input, idempotencyKey = newRequestId()) =>
      request<Entry>("POST", "/api/entries", { json: input, idempotencyKey }),

    updateEntry: (id, patch) =>
      request<Entry>("PATCH", `/api/entries/${encodeURIComponent(id)}`, { json: patch }),

    deleteEntry: (id) =>
      request<void>("DELETE", `/api/entries/${encodeURIComponent(id)}`),
  };
}
