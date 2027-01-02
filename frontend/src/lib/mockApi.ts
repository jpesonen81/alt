/**
 * Browser-local mock implementation of the Munjuttu ApiClient.
 *
 * Used while the Worker API is deferred. It keeps the same request/response
 * shapes and error codes as src/lib/api.ts, stores entries in localStorage
 * (with an in-memory fallback), and never touches Clerk tokens or secrets.
 *
 * Public posts are sanitized projections of entries with visibility="public";
 * private entries are never returned by the public endpoints.
 */

import { ApiError } from "./api";
import type {
  AccountProfile,
  ApiClient,
  ApiErrorCode,
  CreateEntryInput,
  Entry,
  EntryAttachment,
  EntryListResponse,
  ListEntriesOptions,
  PatchEntryInput,
  PublicPost,
  PublicPostListResponse,
  DisposableRandomSession,
  DisposableRegistration,
  Visibility,
} from "./api";
import { createDiaryArchive } from "./export";
import { MAX_IMAGE_BYTES, MAX_IMAGES_PER_ENTRY } from "./image";
import { isValidUsername, normalizeUsername } from "./username";

export type MockApiOptions = {
  storageKey?: string;
  latencyMs?: number;
  seed?: boolean;
  /** Optional error injection for exercising UI error states. */
  forceError?: ApiErrorCode;
};

export type MockApiClient = ApiClient & {
  /** Remove all entries and restore seed data (when enabled). */
  reset: () => void;
  /** Remove all entries. */
  clear: () => void;
  /** Test/demo helper for an incoming grant and its author's entries. */
  seedIncomingFriend: (username: string, entries?: Entry[]) => void;
};

const DEFAULT_STORAGE_KEY = "munjuttu.mock.entries.v1";
const IMAGE_DB_NAME = "munjuttu.mock.images.v1";
const IMAGE_STORE = "images";
const DEFAULT_LATENCY_MS = 120;

const ERROR_STATUS: Partial<Record<ApiErrorCode, number>> = {
  bad_request: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  payload_too_large: 413,
  rate_limited: 429,
  method_not_allowed: 405,
  internal_error: 500,
  not_implemented: 501,
  network_error: 0,
};

function nowIso(): string {
  return new Date().toISOString();
}

function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `entry-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
}

function seedEntries(): Entry[] {
  return [
    {
      id: newId(),
      title: "A quiet morning",
      body: "Coffee by the window, rain tapping on the glass. Nothing urgent today, and for once that felt like enough.",
      mood: "calm",
      visibility: "private",
      published_at: null,
      created_at: hoursAgo(72),
      updated_at: hoursAgo(72),
      attachments: [],
    },
    {
      id: newId(),
      title: "Walk after work",
      body: "Took the long way home. The light was low and the air smelled like wet leaves. Remembered to call Mum.",
      mood: "grateful",
      visibility: "private",
      published_at: null,
      created_at: hoursAgo(26),
      updated_at: hoursAgo(25),
      attachments: [],
    },
    {
      id: newId(),
      title: "Small note to self",
      body: "Not every thought needs to become a plan. Some are just worth writing down and keeping.",
      mood: "reflective",
      visibility: "public",
      published_at: hoursAgo(2),
      created_at: hoursAgo(3),
      updated_at: hoursAgo(3),
      attachments: [],
    },
  ];
}

function normalizeAttachments(raw: unknown): EntryAttachment[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    if (typeof item !== "object" || item === null) return [];
    const attachment = item as Partial<EntryAttachment>;
    if (typeof attachment.id !== "string") return [];
    return [{
      id: attachment.id,
      media_type: typeof attachment.media_type === "string" ? attachment.media_type : "image/webp",
      byte_size: typeof attachment.byte_size === "number" ? attachment.byte_size : 0,
      created_at: typeof attachment.created_at === "string" ? attachment.created_at : "",
    }];
  });
}

function normalizeEntry(raw: unknown): Entry | null {
  if (typeof raw !== "object" || raw === null) return null;
  const item = raw as Partial<Entry>;
  if (
    typeof item.id !== "string" ||
    typeof item.title !== "string" ||
    typeof item.body !== "string" ||
    typeof item.created_at !== "string" ||
    typeof item.updated_at !== "string"
  ) {
    return null;
  }

  const visibility: Visibility = item.visibility === "public" ? "public" : "private";
  return {
    id: item.id,
    title: item.title,
    body: item.body,
    mood: typeof item.mood === "string" ? item.mood : null,
    visibility,
    show_author: item.show_author === true,
    published_at: visibility === "public"
      ? (typeof item.published_at === "string" ? item.published_at : item.updated_at)
      : null,
    created_at: item.created_at,
    updated_at: item.updated_at,
    attachments: normalizeAttachments(item.attachments),
    ...(typeof item.authorUsername === "string" ? { authorUsername: item.authorUsername } : {}),
  };
}

function readStorage(key: string): Entry[] | null {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.map(normalizeEntry).filter((item): item is Entry => item !== null);
  } catch {
    return null;
  }
}

function writeStorage(key: string, entries: Entry[]): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(entries));
  } catch {
    // Storage unavailable or full: keep the in-memory copy only.
  }
}

function sortEntries(entries: Entry[]): Entry[] {
  return [...entries].sort((a, b) =>
    b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id),
  );
}

function toPublicPost(entry: Entry): PublicPost {
  // Explicit allowlist: never expose private fields, timestamps other than
  // published_at, owner IDs, or storage keys.
  return {
    id: entry.id,
    title: entry.title,
    body: entry.body,
    mood: entry.mood,
    published_at: entry.published_at ?? entry.updated_at,
    attachments: entry.attachments.map((item) => ({ id: item.id })),
    ...(entry.show_author && entry.authorUsername ? { authorUsername: entry.authorUsername } : {}),
  };
}

const memoryImages = new Map<string, Blob>();

function openImageDb(): Promise<IDBDatabase | null> {
  if (!globalThis.indexedDB) return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = indexedDB.open(IMAGE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(IMAGE_STORE)) db.createObjectStore(IMAGE_STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
  });
}

async function putImage(id: string, blob: Blob): Promise<void> {
  memoryImages.set(id, blob);
  const db = await openImageDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(IMAGE_STORE, "readwrite");
    tx.objectStore(IMAGE_STORE).put(blob, id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

async function getImage(id: string): Promise<Blob | undefined> {
  const cached = memoryImages.get(id);
  if (cached) return cached;
  const db = await openImageDb();
  if (!db) return undefined;
  const blob = await new Promise<Blob | undefined>((resolve) => {
    const tx = db.transaction(IMAGE_STORE, "readonly");
    const request = tx.objectStore(IMAGE_STORE).get(id);
    request.onsuccess = () => resolve(request.result instanceof Blob ? request.result : undefined);
    request.onerror = () => resolve(undefined);
  });
  db.close();
  if (blob) memoryImages.set(id, blob);
  return blob;
}

async function deleteImage(id: string): Promise<void> {
  memoryImages.delete(id);
  const db = await openImageDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(IMAGE_STORE, "readwrite");
    tx.objectStore(IMAGE_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

async function clearImages(): Promise<void> {
  memoryImages.clear();
  const db = await openImageDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const tx = db.transaction(IMAGE_STORE, "readwrite");
    tx.objectStore(IMAGE_STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => resolve();
  });
  db.close();
}

function withVisibility(
  entry: Entry,
  visibility: Visibility | undefined,
): Pick<Entry, "visibility" | "published_at" | "show_author"> & { authorUsername?: string } {
  if (visibility === "public") {
    return {
      visibility: "public",
      published_at: entry.published_at ?? nowIso(),
      show_author: entry.show_author ?? false,
    };
  }
  return { visibility: "private", published_at: null, show_author: false, authorUsername: undefined };
}


type MockPersistedState = {
  account: AccountProfile;
  credentials: Record<string, string>;
  living: string[];
  outgoing: string[];
  incoming: string[];
  friendEntries: Entry[];
};

const DEFAULT_MOCK_ACCOUNT: AccountProfile = {
  username: null,
  kind: "linked",
  accountExpiresAt: null,
  needsUsername: true,
};

function normalizeMockAccount(raw: unknown): AccountProfile | null {
  if (typeof raw !== "object" || raw === null) return null;
  const account = raw as Partial<AccountProfile>;
  if (
    (account.username !== null && typeof account.username !== "string") ||
    (account.kind !== "linked" && account.kind !== "disposable") ||
    (account.accountExpiresAt !== null && typeof account.accountExpiresAt !== "string") ||
    typeof account.needsUsername !== "boolean"
  ) {
    return null;
  }
  return {
    username: account.username,
    kind: account.kind,
    accountExpiresAt: account.accountExpiresAt,
    needsUsername: account.needsUsername,
  };
}

function readMockState(key: string): MockPersistedState | null {
  try {
    const raw = globalThis.localStorage?.getItem(key);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    const account = normalizeMockAccount(record.account);
    if (!account) return null;
    const credentials: Record<string, string> = {};
    if (typeof record.credentials === "object" && record.credentials !== null) {
      for (const [name, value] of Object.entries(record.credentials as Record<string, unknown>)) {
        if (typeof value === "string") credentials[name] = value;
      }
    }
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    const friendEntries = Array.isArray(record.friendEntries)
      ? record.friendEntries.map(normalizeEntry).filter((item): item is Entry => item !== null)
      : [];
    return {
      account,
      credentials,
      living: strings(record.living),
      outgoing: strings(record.outgoing),
      incoming: strings(record.incoming),
      friendEntries,
    };
  } catch {
    return null;
  }
}

function writeMockState(key: string, state: MockPersistedState): void {
  try {
    globalThis.localStorage?.setItem(key, JSON.stringify(state));
  } catch {
    // Storage unavailable or full: keep the in-memory state only.
  }
}

async function hashSecret(value: string): Promise<string> {
  if (globalThis.crypto?.subtle) {
    const bytes = new TextEncoder().encode(value);
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return `fallback-${(hash >>> 0).toString(16)}`;
}

export function createMockApiClient(options: MockApiOptions = {}): MockApiClient {
  const storageKey = options.storageKey ?? DEFAULT_STORAGE_KEY;
  const latencyMs = options.latencyMs ?? DEFAULT_LATENCY_MS;
  const seed = options.seed ?? true;

  let entries: Entry[] = readStorage(storageKey) ?? (seed ? seedEntries() : []);
  if (readStorage(storageKey) === null) writeStorage(storageKey, entries);

  const stateKey = `${storageKey}.state.v1`;
  const persisted = readMockState(stateKey);
  const idempotency = new Map<string, Entry>();
  const credentials = new Map<string, string>(Object.entries(persisted?.credentials ?? {}));
  const livingUsernames = new Set<string>([
    ...credentials.keys(),
    ...(persisted?.living ?? []),
  ]);
  const outgoingFriends = new Set<string>(persisted?.outgoing ?? []);
  const incomingFriends = new Set<string>(persisted?.incoming ?? []);
  for (const name of incomingFriends) livingUsernames.add(name);
  let friendEntries: Entry[] = persisted?.friendEntries ?? [];
  let mockAccount: AccountProfile = persisted?.account ?? { ...DEFAULT_MOCK_ACCOUNT };

  function saveState(): void {
    writeMockState(stateKey, {
      account: mockAccount,
      credentials: Object.fromEntries(credentials),
      living: [...livingUsernames],
      outgoing: [...outgoingFriends],
      incoming: [...incomingFriends],
      friendEntries,
    });
  }

  function nextAccountExpiry(): string {
    return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
  }

  function isExpiredDisposableAccount(expiresAt = mockAccount.accountExpiresAt): boolean {
    return mockAccount.kind === "disposable" && Boolean(expiresAt) && Date.parse(expiresAt ?? "") <= Date.now();
  }

  function clearFriends(): void {
    outgoingFriends.clear();
    incomingFriends.clear();
    friendEntries = [];
  }

  function burnMockDisposable(): void {
    const name = mockAccount.username;
    if (name) {
      credentials.delete(name);
      livingUsernames.delete(name);
    }
    entries = [];
    idempotency.clear();
    clearFriends();
    mockAccount = { ...DEFAULT_MOCK_ACCOUNT };
    void clearImages();
    save();
    saveState();
  }

  function slideDisposableClock(): void {
    if (mockAccount.kind !== "disposable") return;
    mockAccount = { ...mockAccount, accountExpiresAt: nextAccountExpiry() };
    saveState();
  }

  async function mintDisposableSession(): Promise<DisposableRandomSession> {
    let username = `misty-mink-${10 + Math.floor(Math.random() * 90)}`;
    let attempt = 0;
    while (livingUsernames.has(username) && attempt < 8) {
      attempt += 1;
      username = `misty-mink-${10 + Math.floor(Math.random() * 90)}`;
    }
    const password = `ok-${newId().replaceAll("-", "").slice(0, 12)}`;
    const accountExpiresAt = nextAccountExpiry();
    credentials.set(username, await hashSecret(password));
    livingUsernames.add(username);
    mockAccount = {
      username,
      kind: "disposable",
      accountExpiresAt,
      needsUsername: false,
    };
    saveState();
    return {
      token: `mnj_anon_${newId()}`,
      sessionId: newId(),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      username,
      password,
      accountExpiresAt,
    };
  }

  async function wait(): Promise<void> {
    if (latencyMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, latencyMs));
    }
    if (options.forceError) {
      throw new ApiError(
        ERROR_STATUS[options.forceError] ?? 500,
        options.forceError,
        `Mock error: ${options.forceError}`,
      );
    }
  }

  function save(): void {
    entries = sortEntries(entries);
    writeStorage(storageKey, entries);
  }

  function findEntry(id: string): Entry | undefined {
    return entries.find((entry) => entry.id === id);
  }

  function canReadFriendEntry(entry: Entry): boolean {
    return Boolean(
      entry.authorUsername &&
      incomingFriends.has(entry.authorUsername) &&
      entry.visibility !== "public",
    );
  }

  function friendUsernames(names: Set<string>): { username: string }[] {
    return [...names].sort().map((username) => ({ username }));
  }

  function readableFriendEntries(): Entry[] {
    return sortEntries(friendEntries.filter(canReadFriendEntry));
  }

  function validateText(value: string, field: string): void {
    if (!value.trim()) {
      throw new ApiError(400, "bad_request", `${field} cannot be blank.`);
    }
  }

  const client: MockApiClient = {
    createDisposableRandomSession: async () => {
      await wait();
      return await mintDisposableSession();
    },

    loginDisposableSession: async (username, password) => {
      await wait();
      const name = normalizeUsername(username);
      const stored = credentials.get(name);
      if (mockAccount.username === name && isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "invalid username or password");
      }
      const candidate = await hashSecret(password);
      if (stored === undefined || stored !== candidate) {
        throw new ApiError(401, "unauthorized", "invalid username or password");
      }
      mockAccount = {
        username: name,
        kind: "disposable",
        accountExpiresAt: nextAccountExpiry(),
        needsUsername: false,
      };
      saveState();
      return {
        token: `mnj_anon_${newId()}`,
        sessionId: newId(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        username: name,
        accountExpiresAt: mockAccount.accountExpiresAt ?? nextAccountExpiry(),
      };
    },

    registerDisposableSession: async (username, password): Promise<DisposableRegistration> => {
      await wait();
      const name = normalizeUsername(username);
      if (!isValidUsername(name)) {
        throw new ApiError(400, "validation_error", "Choose a valid username and password.");
      }
      if (credentials.has(name) || livingUsernames.has(name)) {
        throw new ApiError(409, "conflict", "Username is already taken.");
      }
      const accountExpiresAt = nextAccountExpiry();
      const secret = password.length === 0 ? newId() : password;
      credentials.set(name, await hashSecret(secret));
      livingUsernames.add(name);
      mockAccount = {
        username: name,
        kind: "disposable",
        accountExpiresAt,
        needsUsername: false,
      };
      saveState();
      return {
        token: `mnj_anon_${newId()}`,
        sessionId: newId(),
        expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
        username: name,
        accountExpiresAt,
      };
    },

    getAccount: async () => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      return mockAccount;
    },

    claimUsername: async (username) => {
      await wait();
      const name = normalizeUsername(username);
      if (!isValidUsername(name)) {
        throw new ApiError(400, "validation_error", "Choose a username of 3–32 letters, numbers, or hyphens.");
      }
      if (mockAccount.username) {
        throw new ApiError(409, "conflict", "This account already has a username.");
      }
      if (credentials.has(name) || livingUsernames.has(name)) {
        throw new ApiError(409, "conflict", "That name is taken.");
      }
      livingUsernames.add(name);
      mockAccount = {
        ...mockAccount,
        username: name,
        needsUsername: false,
      };
      saveState();
      return mockAccount;
    },

    linkDisposableAccount: async () => {
      await wait();
      throw new ApiError(501, "not_implemented", "Account linking requires the Worker API.");
    },

    revokeCurrentSession: async () => {
      await wait();
    },

    exportDiary: async (): Promise<Blob> => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const images = new Map<string, Blob>();
      for (const entry of entries) {
        for (const attachment of entry.attachments) {
          const image = await getImage(attachment.id);
          if (!image) throw new ApiError(404, "not_found", "Image not found.");
          images.set(attachment.id, image);
        }
      }
      return createDiaryArchive(entries, images);
    },

    listEntries: async (listOptions: ListEntriesOptions = {}): Promise<EntryListResponse> => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const sorted = sortEntries(entries);
      const offset = listOptions.cursor ? Number.parseInt(listOptions.cursor, 10) : 0;
      const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
      const limit = listOptions.limit && listOptions.limit > 0
        ? Math.min(100, Math.floor(listOptions.limit))
        : 20;
      const page = sorted.slice(start, start + limit);
      const next = start + limit < sorted.length ? String(start + limit) : null;
      return { items: page, nextCursor: next };
    },

    listFriends: async () => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      return { outgoing: friendUsernames(outgoingFriends), incoming: friendUsernames(incomingFriends) };
    },

    grantFriend: async (username) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const name = normalizeUsername(username);
      if (!isValidUsername(name)) {
        throw new ApiError(400, "validation_error", "Choose a valid username.");
      }
      if (name === mockAccount.username) {
        throw new ApiError(400, "validation_error", "You cannot add yourself as a friend.");
      }
      if (!livingUsernames.has(name)) {
        throw new ApiError(404, "not_found", "Friend not found.");
      }
      outgoingFriends.add(name);
      saveState();
      return { username: name };
    },

    revokeFriend: async (username) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const name = normalizeUsername(username);
      if (!outgoingFriends.delete(name)) {
        throw new ApiError(404, "not_found", "Friend grant not found.");
      }
      saveState();
    },

    listFriendEntries: async (listOptions: ListEntriesOptions = {}): Promise<EntryListResponse> => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const sorted = readableFriendEntries();
      const offset = listOptions.cursor ? Number.parseInt(listOptions.cursor, 10) : 0;
      const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
      const limit = listOptions.limit && listOptions.limit > 0 ? listOptions.limit : 20;
      const page = sorted.slice(start, start + limit);
      const next = start + limit < sorted.length ? String(start + limit) : null;
      return { items: page, nextCursor: next };
    },

    getFriendAttachmentObjectUrl: async (entryId, attachmentId) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const entry = friendEntries.find((item) => item.id === entryId && canReadFriendEntry(item));
      if (!entry || !entry.attachments.some((item) => item.id === attachmentId)) {
        throw new ApiError(404, "not_found", "Image not found.");
      }
      const blob = await getImage(attachmentId);
      if (!blob) throw new ApiError(404, "not_found", "Image not found.");
      return URL.createObjectURL(blob);
    },

    listPublicPosts: async (listOptions: ListEntriesOptions = {}): Promise<PublicPostListResponse> => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
      }
      const publicPosts = sortEntries(entries)
        .filter((entry) => entry.visibility === "public")
        .sort((a, b) =>
          (b.published_at ?? b.updated_at).localeCompare(a.published_at ?? a.updated_at) ||
          b.id.localeCompare(a.id),
        )
        .map((entry) => toPublicPost(entry));
      const offset = listOptions.cursor ? Number.parseInt(listOptions.cursor, 10) : 0;
      const start = Number.isFinite(offset) && offset > 0 ? offset : 0;
      const limit = listOptions.limit && listOptions.limit > 0 ? listOptions.limit : 20;
      const page = publicPosts.slice(start, start + limit);
      const next = start + limit < publicPosts.length ? String(start + limit) : null;
      return { items: page, nextCursor: next };
    },

    getPublicPost: async (id) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        const entry = findEntry(id);
        burnMockDisposable();
        if (entry) throw new ApiError(404, "not_found", "Post not found.");
      }
      const entry = findEntry(id);
      if (!entry || entry.visibility !== "public") {
        throw new ApiError(404, "not_found", "Post not found.");
      }
      return toPublicPost(entry);
    },

    createEntry: async (input: CreateEntryInput, idempotencyKey?: string) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      validateText(input.title, "title");
      validateText(input.body, "body");
      if (input.showAuthor && input.visibility !== "public") {
        throw new ApiError(400, "validation_error", "Only public entries can show an author.");
      }
      if (input.showAuthor && !mockAccount.username) {
        throw new ApiError(400, "validation_error", "Claim a username before showing it on a public entry.");
      }

      if (idempotencyKey) {
        const existing = idempotency.get(idempotencyKey);
        if (existing) return existing;
      }

      const timestamp = nowIso();
      const base: Entry = {
        id: newId(),
        title: input.title.trim(),
        body: input.body.trim(),
        mood: input.mood?.trim() || null,
        visibility: "private",
        show_author: false,
        published_at: null,
        created_at: timestamp,
        updated_at: timestamp,
        attachments: [],
      };
      const entry: Entry = {
        ...base,
        ...withVisibility(base, input.visibility),
        show_author: input.showAuthor === true,
        ...(input.showAuthor === true && mockAccount.username
          ? { authorUsername: mockAccount.username }
          : {}),
      };
      entries = [entry, ...entries];
      save();
      if (idempotencyKey) idempotency.set(idempotencyKey, entry);
      slideDisposableClock();
      return entry;
    },

    updateEntry: async (id: string, patch: PatchEntryInput) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const entry = findEntry(id);
      if (!entry) throw new ApiError(404, "not_found", "Entry not found.");

      const next: Entry = { ...entry };
      if (patch.title !== undefined) {
        validateText(patch.title, "title");
        next.title = patch.title.trim();
      }
      if (patch.body !== undefined) {
        validateText(patch.body, "body");
        next.body = patch.body.trim();
      }
      if (patch.mood !== undefined) {
        next.mood = patch.mood?.trim() || null;
      }
      if (patch.visibility !== undefined) {
        Object.assign(next, withVisibility(next, patch.visibility));
      }
      if (patch.showAuthor !== undefined) {
        if (patch.showAuthor && next.visibility !== "public") {
          throw new ApiError(400, "validation_error", "Only public entries can show an author.");
        }
        if (patch.showAuthor && !mockAccount.username) {
          throw new ApiError(400, "validation_error", "Claim a username before showing it on a public entry.");
        }
        next.show_author = patch.showAuthor;
        if (patch.showAuthor && mockAccount.username) {
          next.authorUsername = mockAccount.username;
        } else if (!patch.showAuthor) {
          delete next.authorUsername;
        }
      }
      next.updated_at = nowIso();
      entries = entries.map((item) => (item.id === id ? next : item));
      save();
      slideDisposableClock();
      return next;
    },

    deleteEntry: async (id) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const entry = findEntry(id);
      if (!entry) throw new ApiError(404, "not_found", "Entry not found.");
      await Promise.all(entry.attachments.map((item) => deleteImage(item.id)));
      entries = entries.filter((item) => item.id !== id);
      save();
      slideDisposableClock();
    },

    uploadAttachment: async (entryId, image) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const entry = findEntry(entryId);
      if (!entry) throw new ApiError(404, "not_found", "Entry not found.");
      if (image.type && image.type !== "image/webp") {
        throw new ApiError(400, "validation_error", "Images must be uploaded as image/webp.");
      }
      if (image.size > MAX_IMAGE_BYTES) {
        throw new ApiError(413, "payload_too_large", "Image must be at most 2097152 bytes.");
      }
      if (entry.attachments.length >= MAX_IMAGES_PER_ENTRY) {
        throw new ApiError(400, "validation_error", "An entry can have at most 6 images.");
      }
      const attachment: EntryAttachment = {
        id: newId(),
        media_type: "image/webp",
        byte_size: image.size,
        created_at: nowIso(),
      };
      await putImage(attachment.id, image);
      const next = { ...entry, attachments: [...entry.attachments, attachment], updated_at: nowIso() };
      entries = entries.map((item) => (item.id === entryId ? next : item));
      save();
      slideDisposableClock();
      return attachment;
    },

    deleteAttachment: async (entryId, attachmentId) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const entry = findEntry(entryId);
      if (!entry) throw new ApiError(404, "not_found", "Entry not found.");
      if (!entry.attachments.some((item) => item.id === attachmentId)) {
        throw new ApiError(404, "not_found", "Image not found.");
      }
      await deleteImage(attachmentId);
      const next = {
        ...entry,
        attachments: entry.attachments.filter((item) => item.id !== attachmentId),
        updated_at: nowIso(),
      };
      entries = entries.map((item) => (item.id === entryId ? next : item));
      save();
      slideDisposableClock();
    },

    getOwnerAttachmentObjectUrl: async (entryId, attachmentId) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(401, "unauthorized", "Invalid or expired authentication token.");
      }
      const entry = findEntry(entryId);
      if (!entry || !entry.attachments.some((item) => item.id === attachmentId)) {
        throw new ApiError(404, "not_found", "Image not found.");
      }
      const blob = await getImage(attachmentId);
      if (!blob) throw new ApiError(404, "not_found", "Image not found.");
      return URL.createObjectURL(blob);
    },

    getPublicAttachmentSrc: async (postId, attachmentId) => {
      await wait();
      if (isExpiredDisposableAccount()) {
        burnMockDisposable();
        throw new ApiError(404, "not_found", "Image not found.");
      }
      const entry = findEntry(postId);
      if (!entry || entry.visibility !== "public" || !entry.attachments.some((item) => item.id === attachmentId)) {
        throw new ApiError(404, "not_found", "Image not found.");
      }
      const blob = await getImage(attachmentId);
      if (!blob) throw new ApiError(404, "not_found", "Image not found.");
      return URL.createObjectURL(blob);
    },

    seedIncomingFriend: (username, items = []) => {
      const name = normalizeUsername(username);
      if (!isValidUsername(name)) throw new ApiError(400, "validation_error", "Choose a valid username.");
      incomingFriends.add(name);
      livingUsernames.add(name);
      const normalized = items.map((item) => ({ ...item, authorUsername: name }));
      friendEntries = [...friendEntries.filter((item) => item.authorUsername !== name), ...normalized];
      saveState();
    },

    reset: () => {
      entries = seed ? seedEntries() : [];
      idempotency.clear();
      credentials.clear();
      livingUsernames.clear();
      clearFriends();
      mockAccount = { ...DEFAULT_MOCK_ACCOUNT };
      void clearImages();
      save();
      saveState();
    },

    clear: () => {
      entries = [];
      idempotency.clear();
      credentials.clear();
      livingUsernames.clear();
      clearFriends();
      mockAccount = { ...DEFAULT_MOCK_ACCOUNT };
      void clearImages();
      save();
      saveState();
    },
  };

  return client;
}
