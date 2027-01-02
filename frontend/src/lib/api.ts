/**
 * Static frontend client for the Munjuttu Worker API.
 *
 * Contract sources: api/src/index.ts, api/src/routes/health.ts,
 * api/src/routes/entries.ts, api/src/routes/posts.ts,
 * api/src/middleware/cors.ts, api/src/lib/errors.ts, api/README.md.
 *
 * The frontend never sends a user/owner ID: the Worker derives the owner
 * principal from a verified Clerk session token or a Worker-issued disposable session token.
 */

import { logFrontendWarning } from "./sentry";

export type Visibility = "private" | "public";

export type EntryAttachment = {
  id: string;
  media_type: string;
  byte_size: number;
  created_at: string;
};

export type PublicAttachment = {
  id: string;
};

/** Sanitized projection of a public entry. Never contains private fields or user IDs. */
export type PublicPost = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  published_at: string;
  attachments: PublicAttachment[];
  authorUsername?: string | null;
};

export type Entry = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  visibility: Visibility;
  show_author?: boolean;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  attachments: EntryAttachment[];
  /** Present only on friend-readable rows; never an owner or Clerk ID. */
  authorUsername?: string;
};

/** Worker entry JSON. Ownership stays on the server; the UI never stores clerkUserId. */
type WorkerAttachment = {
  id: string;
  mediaType?: string;
  byteSize?: number;
  createdAt?: string;
};

type WorkerEntry = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  visibility?: Visibility;
  showAuthor?: boolean;
  publishedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  attachments?: WorkerAttachment[];
  authorUsername?: string;
};

type WorkerPublicPost = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  publishedAt: string;
  attachments?: { id: string }[];
  authorUsername?: string | null;
};

type WorkerEntryWrite = {
  title?: string;
  body?: string;
  mood?: string | null;
  visibility?: Visibility;
  showAuthor?: boolean;
};

export type EntryListResponse = {
  items: Entry[];
  nextCursor: string | null;
};

export type FriendPrincipal = {
  username: string;
};

export type FriendListResponse = {
  outgoing: FriendPrincipal[];
  incoming: FriendPrincipal[];
};

export type PublicPostListResponse = {
  items: PublicPost[];
  nextCursor: string | null;
};

export type CreateEntryInput = {
  title: string;
  body: string;
  mood?: string | null;
  visibility?: Visibility;
  showAuthor?: boolean;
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
  | "validation_error"
  | "payload_too_large"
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
  /** Returns a fresh Clerk or Worker disposable session token, or null when signed out. */
  getToken: () => Promise<string | null>;
  /** Called with the token used by an authenticated request rejected with 401. */
  onUnauthorized?: (token: string) => void;
};

export type ListEntriesOptions = {
  limit?: number;
  cursor?: string;
};

export type GuestSession = {
  token: string;
  sessionId: string;
  expiresAt: string;
  username?: string;
  accountExpiresAt?: string;
};

export type DisposableRandomSession = GuestSession & {
  username: string;
  password: string;
  accountExpiresAt: string;
};

export type DisposableRegistration = GuestSession & {
  username: string;
  accountExpiresAt: string;
};

export type AccountProfile = {
  username: string | null;
  kind: "disposable" | "linked";
  accountExpiresAt: string | null;
  needsUsername: boolean;
};

export type ApiClient = {
  createDisposableRandomSession: () => Promise<DisposableRandomSession>;
  loginDisposableSession: (username: string, password: string) => Promise<GuestSession>;
  registerDisposableSession: (username: string, password: string) => Promise<DisposableRegistration>;
  getAccount: () => Promise<AccountProfile>;
  claimUsername: (username: string) => Promise<AccountProfile>;
  linkDisposableAccount: (clerkToken: string, disposableToken: string) => Promise<AccountProfile>;
  revokeCurrentSession: (token?: string) => Promise<void>;
  exportDiary: () => Promise<Blob>;
  listEntries: (options?: ListEntriesOptions) => Promise<EntryListResponse>;
  listFriends: () => Promise<FriendListResponse>;
  grantFriend: (username: string) => Promise<FriendPrincipal>;
  revokeFriend: (username: string) => Promise<void>;
  listFriendEntries: (options?: ListEntriesOptions) => Promise<EntryListResponse>;
  getFriendAttachmentObjectUrl: (entryId: string, attachmentId: string) => Promise<string>;
  listPublicPosts: (options?: ListEntriesOptions) => Promise<PublicPostListResponse>;
  getPublicPost: (id: string) => Promise<PublicPost>;
  createEntry: (input: CreateEntryInput, idempotencyKey?: string) => Promise<Entry>;
  updateEntry: (id: string, patch: PatchEntryInput) => Promise<Entry>;
  deleteEntry: (id: string) => Promise<void>;
  uploadAttachment: (entryId: string, image: Blob) => Promise<EntryAttachment>;
  deleteAttachment: (entryId: string, attachmentId: string) => Promise<void>;
  getOwnerAttachmentObjectUrl: (entryId: string, attachmentId: string) => Promise<string>;
  getPublicAttachmentSrc: (postId: string, attachmentId: string) => Promise<string>;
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
  "validation_error",
  "payload_too_large",
]);

function errorCodeFromStatus(status: number): ApiErrorCode {
  switch (status) {
    case 400: return "bad_request";
    case 401: return "unauthorized";
    case 403: return "forbidden";
    case 404: return "not_found";
    case 409: return "conflict";
    case 413: return "payload_too_large";
    case 429: return "rate_limited";
    case 405: return "method_not_allowed";
    case 501: return "not_implemented";
    default: return "internal_error";
  }
}

function newRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `req-${Date.now()}`;
}

function toAttachment(raw: WorkerAttachment): EntryAttachment {
  return {
    id: raw.id,
    media_type: raw.mediaType ?? "image/webp",
    byte_size: raw.byteSize ?? 0,
    created_at: raw.createdAt ?? "",
  };
}

function toEntry(raw: WorkerEntry): Entry {
  return {
    id: raw.id,
    title: raw.title,
    body: raw.body,
    mood: raw.mood ?? null,
    visibility: raw.visibility === "public" ? "public" : "private",
    show_author: raw.showAuthor === true,
    published_at: raw.publishedAt ?? null,
    created_at: raw.createdAt,
    updated_at: raw.updatedAt,
    attachments: (raw.attachments ?? []).map(toAttachment),
    ...(raw.authorUsername === undefined ? {} : { authorUsername: raw.authorUsername }),
  };
}

function toPublicPost(raw: WorkerPublicPost): PublicPost {
  return {
    id: raw.id,
    title: raw.title,
    body: raw.body,
    mood: raw.mood ?? null,
    published_at: raw.publishedAt,
    attachments: (raw.attachments ?? []).map((item) => ({ id: item.id })),
    ...(raw.authorUsername === undefined ? {} : { authorUsername: raw.authorUsername }),
  };
}

function toWorkerWrite(input: CreateEntryInput | PatchEntryInput): WorkerEntryWrite {
  const body: WorkerEntryWrite = {};
  if (input.title !== undefined) body.title = input.title;
  if (input.body !== undefined) body.body = input.body;
  if (input.mood !== undefined) body.mood = input.mood;
  if (input.visibility !== undefined) body.visibility = input.visibility;
  if (input.showAuthor !== undefined) body.showAuthor = input.showAuthor;
  return body;
}

export function createApiClient(config: ApiClientConfig): ApiClient {
  const baseUrl = (config.baseUrl ?? "").trim().replace(/\/+$/, "");

  async function request<T>(
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    options: {
      json?: unknown;
      idempotencyKey?: string;
      auth?: boolean;
      token?: string;
      headers?: Record<string, string>;
    } = {},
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
    if (options.headers) Object.assign(headers, options.headers);
    let requestToken: string | null = null;
    if (options.auth !== false) {
      const token = options.token ?? (await config.getToken());
      if (!token) {
        throw new ApiError(401, "unauthorized", "Sign in to continue.");
      }
      requestToken = token;
      headers["Authorization"] = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: options.json === undefined ? undefined : JSON.stringify(options.json),
        signal: AbortSignal.timeout(8_000),
      });
    } catch (error) {
      logFrontendWarning("api_network_error", { method, path });
      const timedOut =
        error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new ApiError(
        0,
        "network_error",
        timedOut
          ? "The request timed out. Check your connection and try again."
          : "Could not reach the API. Check your connection.",
      );
    }

    return parseResponse<T>(response, requestId, options.auth !== false, requestToken);
  }

  async function parseResponse<T>(
    response: Response,
    requestId: string,
    notifyUnauthorized = true,
    token: string | null = null,
  ): Promise<T> {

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

      if (response.status >= 500) {
        logFrontendWarning("api_server_error", {
          status: response.status,
          code,
          requestId: responseRequestId,
        });
      }
      if (response.status === 401 && notifyUnauthorized && token) {
        config.onUnauthorized?.(token);
      }
      throw new ApiError(response.status, code, message, details, responseRequestId);
    }

    if (response.status === 204) {
      return undefined as T;
    }
    return await response.json() as T;
  }

  async function authorizedFetch(
    method: "GET" | "POST" | "DELETE",
    path: string,
    options: { body?: Blob; contentType?: string; accept?: string; timeoutMs?: number; auth?: boolean } = {},
  ): Promise<Response> {
    const requestId = newRequestId();
    const headers: Record<string, string> = {
      "X-Request-Id": requestId,
    };
    if (options.contentType) headers["Content-Type"] = options.contentType;
    if (options.accept) headers.Accept = options.accept;
    let requestToken: string | null = null;
    if (options.auth !== false) {
      const token = await config.getToken();
      if (!token) {
        throw new ApiError(401, "unauthorized", "Sign in to continue.");
      }
      requestToken = token;
      headers["Authorization"] = `Bearer ${token}`;
    }

    let response: Response;
    try {
      response = await fetch(`${baseUrl}${path}`, {
        method,
        headers,
        body: options.body,
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch (error) {
      logFrontendWarning("api_network_error", { method, path });
      const timedOut =
        error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new ApiError(
        0,
        "network_error",
        timedOut
          ? "The request timed out. Check your connection and try again."
          : "Could not reach the API. Check your connection.",
      );
    }
    if (!response.ok) {
      await parseResponse(response, requestId, options.auth !== false, requestToken);
    }
    return response;
  }

  return {
    createDisposableRandomSession: () =>
      request<DisposableRandomSession>("POST", "/api/sessions/disposable/random", { auth: false }),
    loginDisposableSession: (username, password) =>
      request<GuestSession>("POST", "/api/sessions/disposable", {
        auth: false,
        json: { username, password },
      }),
    registerDisposableSession: (username, password) =>
      request<DisposableRegistration>("POST", "/api/sessions/disposable/register", {
        auth: false,
        json: { username, password },
      }),
    getAccount: () => request<AccountProfile>("GET", "/api/me"),
    claimUsername: (username) =>
      request<AccountProfile>("PUT", "/api/me/username", { json: { username } }),
    linkDisposableAccount: (clerkToken, disposableToken) =>
      request<AccountProfile>("POST", "/api/me/link", {
        token: clerkToken,
        headers: { "X-Disposable-Session": disposableToken },
      }),
    revokeCurrentSession: (token?: string) =>
      request<void>("DELETE", "/api/sessions/current", token ? { token } : {}),

    exportDiary: async () => {
      const response = await authorizedFetch("GET", "/api/export", {
        accept: "application/zip",
        timeoutMs: 30_000,
      });
      const contentType = response.headers.get("content-type")
        ?.split(";", 1)[0]
        ?.trim()
        .toLowerCase();
      if (contentType !== "application/zip" && contentType !== "application/x-zip-compressed") {
        throw new ApiError(
          response.status,
          "internal_error",
          "The API returned an invalid diary archive.",
        );
      }
      return response.blob();
    },

    listEntries: async (options = {}) => {
      const params = new URLSearchParams();
      if (options.limit !== undefined) params.set("limit", String(options.limit));
      if (options.cursor !== undefined) params.set("cursor", options.cursor);
      const query = params.toString();
      const data = await request<{ items: WorkerEntry[]; nextCursor: string | null }>(
        "GET",
        `/api/entries${query ? `?${query}` : ""}`,
      );
      return { items: data.items.map(toEntry), nextCursor: data.nextCursor };
    },

    listFriends: () => request<FriendListResponse>("GET", "/api/friends"),
    grantFriend: (username) =>
      request<FriendPrincipal>("PUT", `/api/friends/grants/${encodeURIComponent(username)}`),
    revokeFriend: (username) =>
      request<void>("DELETE", `/api/friends/grants/${encodeURIComponent(username)}`),

    listFriendEntries: async (options = {}) => {
      const params = new URLSearchParams();
      if (options.limit !== undefined) params.set("limit", String(options.limit));
      if (options.cursor !== undefined) params.set("cursor", options.cursor);
      const query = params.toString();
      const data = await request<{ items: WorkerEntry[]; nextCursor: string | null }>(
        "GET",
        `/api/friends/feed${query ? `?${query}` : ""}`,
      );
      return { items: data.items.map(toEntry), nextCursor: data.nextCursor };
    },

    getFriendAttachmentObjectUrl: async (entryId, attachmentId) => {
      const response = await authorizedFetch(
        "GET",
        `/api/friends/entries/${encodeURIComponent(entryId)}/attachments/${encodeURIComponent(attachmentId)}`,
      );
      return URL.createObjectURL(await response.blob());
    },

    listPublicPosts: async (options = {}) => {
      const params = new URLSearchParams();
      if (options.limit !== undefined) params.set("limit", String(options.limit));
      if (options.cursor !== undefined) params.set("cursor", options.cursor);
      const query = params.toString();
      const data = await request<{ items: WorkerPublicPost[]; nextCursor: string | null }>(
        "GET",
        `/api/posts${query ? `?${query}` : ""}`,
        { auth: false },
      );
      return { items: data.items.map(toPublicPost), nextCursor: data.nextCursor };
    },

    getPublicPost: async (id) =>
      toPublicPost(await request<WorkerPublicPost>("GET", `/api/posts/${encodeURIComponent(id)}`, { auth: false })),

    createEntry: async (input, idempotencyKey = newRequestId()) =>
      toEntry(await request<WorkerEntry>("POST", "/api/entries", {
        json: toWorkerWrite(input),
        idempotencyKey,
      })),

    updateEntry: async (id, patch) =>
      toEntry(await request<WorkerEntry>("PATCH", `/api/entries/${encodeURIComponent(id)}`, {
        json: toWorkerWrite(patch),
      })),

    deleteEntry: (id) =>
      request<void>("DELETE", `/api/entries/${encodeURIComponent(id)}`),

    uploadAttachment: async (entryId, image) => {
      const response = await authorizedFetch(
        "POST",
        `/api/entries/${encodeURIComponent(entryId)}/attachments`,
        { body: image, contentType: "image/webp" },
      );
      return toAttachment(await response.json() as WorkerAttachment);
    },

    deleteAttachment: async (entryId, attachmentId) => {
      await authorizedFetch(
        "DELETE",
        `/api/entries/${encodeURIComponent(entryId)}/attachments/${encodeURIComponent(attachmentId)}`,
      );
    },

    getOwnerAttachmentObjectUrl: async (entryId, attachmentId) => {
      const response = await authorizedFetch(
        "GET",
        `/api/entries/${encodeURIComponent(entryId)}/attachments/${encodeURIComponent(attachmentId)}`,
      );
      return URL.createObjectURL(await response.blob());
    },

    getPublicAttachmentSrc: async (postId, attachmentId) =>
      `${baseUrl}/api/posts/${encodeURIComponent(postId)}/attachments/${encodeURIComponent(attachmentId)}`,
  };
}
