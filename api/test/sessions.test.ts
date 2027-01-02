import { createClient, type Client } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "../../turso/scripts/lib/db-ops";

vi.mock("@clerk/backend", () => ({
  verifyToken: vi.fn(),
}));
vi.mock("../src/db", () => ({
  checkTursoConnection: vi.fn(),
  withDb: vi.fn(),
}));

import { verifyToken } from "@clerk/backend";
import app from "../src/index";
import { withDb, type AppDatabase } from "../src/db";
import { createEntryForUser } from "../src/db/entries";
import { attachments, entries, principals, relationships, sessions } from "../src/db/schema";
import { createBlobStore, resetTestBlobStore } from "../src/lib/blob";
import { createGuestToken, GUEST_TOKEN_PREFIX, hashToken } from "../src/lib/guestToken";
import { MAX_STREET_LOGIN_JSON_BODY_BYTES } from "../src/lib/password";
import { WEBP_MEDIA_TYPE } from "../src/lib/attachmentLimits";

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  CLERK_SECRET_KEY: "sk_test_dummy",
  TURSO_DATABASE_URL: "libsql://example.turso.io",
  TURSO_AUTH_TOKEN: "token",
};

type GuestSessionResponse = {
  token: string;
  sessionId: string;
  expiresAt: string;
  username?: string;
  password?: string;
  accountExpiresAt?: string;
};

type AccountProfile = {
  username: string | null;
  kind: "disposable" | "linked";
  accountExpiresAt: string | null;
  needsUsername: boolean;
};

type EntryResponse = {
  id: string;
  title: string;
  clerkUserId?: string;
  ownerPrincipalId?: string;
};

type ErrorResponse = { error: { code: string; message: string } };

let client: Client;
let db: AppDatabase;

const TINY_WEBP = Uint8Array.from(
  atob("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="),
  (char) => char.charCodeAt(0),
);

const DAY_MS = 24 * 60 * 60 * 1000;

beforeEach(async () => {
  resetTestBlobStore();
  client = createClient({ url: ":memory:" });
  await migrateDatabase(client);
  db = drizzle({ client });

  vi.mocked(withDb).mockReset();
  vi.mocked(withDb).mockImplementation((async (
    _env: unknown,
    operation: (database: AppDatabase) => Promise<unknown>,
  ) => operation(db)) as never);

  vi.mocked(verifyToken).mockReset();
  vi.mocked(verifyToken).mockImplementation(async (token) => ({
    sub: String(token).replace(/^token_/, ""),
  }) as never);
});

afterEach(() => {
  vi.unstubAllGlobals();
  client.close();
});

function guestRequest(method: string, path: string, token?: string, body?: unknown) {
  return app.request(
    `http://localhost${path}`,
    {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    ENV,
  );
}

function linkRequest(disposableToken: string, clerkToken: string) {
  return app.request(
    "http://localhost/api/me/link",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${clerkToken}`,
        "X-Disposable-Session": disposableToken,
      },
    },
    ENV,
  );
}

async function createGuest(): Promise<GuestSessionResponse> {
  const response = await guestRequest("POST", "/api/sessions/disposable/random");
  expect(response.status).toBe(201);
  return (await response.json()) as GuestSessionResponse;
}

describe("guest sessions", () => {
  it("issues an opaque guest token without a Clerk user", async () => {
    const session = await createGuest();
    expect(session.token.startsWith(GUEST_TOKEN_PREFIX)).toBe(true);
    expect(session.sessionId).toEqual(expect.any(String));
    expect(Date.parse(session.expiresAt)).toBeGreaterThan(Date.now());
    expect(session.username).toMatch(/^[a-z][a-z0-9_-]{2,31}$/);
    expect(session.password).toEqual(expect.any(String));
    expect(session).not.toHaveProperty("principalId");
    expect(JSON.stringify(session)).not.toContain("clerkUserId");
  });

  it("lets a guest create and list their own entries", async () => {
    const session = await createGuest();
    const createdResponse = await guestRequest("POST", "/api/entries", session.token, {
      title: "Guest note",
      body: "Written without Clerk",
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as EntryResponse;
    expect(created).toMatchObject({ title: "Guest note", body: "Written without Clerk" });
    expect(created).not.toHaveProperty("clerkUserId");
    expect(created).not.toHaveProperty("ownerPrincipalId");
    expect(created).not.toHaveProperty("payload");

    const listResponse = await guestRequest("GET", "/api/entries", session.token);
    expect(listResponse.status).toBe(200);
    const list = (await listResponse.json()) as { items: EntryResponse[] };
    expect(list.items.map((entry) => entry.id)).toEqual([created.id]);
    expect(JSON.stringify(list)).not.toContain("ownerPrincipalId");
  });

  it("does not let a guest read another principal's entry", async () => {
    await createEntryForUser(db, "user_1", {
      id: "entry_1",
      title: "Private clerk note",
      body: "Stay owner-scoped",
      mood: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    const session = await createGuest();

    const forbidden = await guestRequest("GET", "/api/entries/entry_1", session.token);
    expect(forbidden.status).toBe(403);
    expect(((await forbidden.json()) as ErrorResponse).error.code).toBe("forbidden");
  });

  it("rejects a revoked guest token", async () => {
    const session = await createGuest();
    const revoked = await guestRequest("DELETE", "/api/sessions/current", session.token);
    expect(revoked.status).toBe(204);

    const listed = await guestRequest("GET", "/api/entries", session.token);
    expect(listed.status).toBe(401);
    expect(((await listed.json()) as ErrorResponse).error.code).toBe("unauthorized");
  });

  it("does not treat a guest-looking token as a Clerk JWT", async () => {
    const listed = await guestRequest("GET", "/api/entries", `${GUEST_TOKEN_PREFIX}not-a-real-session`);
    expect(listed.status).toBe(401);
    expect(verifyToken).not.toHaveBeenCalled();
  });

  it("rate-limits guest minting when Redis says the IP is over the cap", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify([{ result: 11 }, { result: 0 }]), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const limited = {
      ...ENV,
      APP_ENV: "production",
      UPSTASH_REDIS_REST_URL: "https://redis.example.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "redis-token",
    };
    const response = await app.request(
      "http://localhost/api/sessions/disposable/random",
      { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.8" } },
      limited,
    );
    expect(response.status).toBe(429);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("rate_limited");
    vi.unstubAllGlobals();
  });
});

describe("disposable accounts", () => {
  it("registers chosen credentials, starts a session, and rejects duplicate names", async () => {
    const registeredResponse = await guestRequest(
      "POST",
      "/api/sessions/disposable/register",
      undefined,
      { username: "Chosen_Name", password: "correct-horse" },
    );
    expect(registeredResponse.status).toBe(201);
    const registered = (await registeredResponse.json()) as GuestSessionResponse;
    expect(registered).toMatchObject({ username: "chosen_name" });
    expect(registered.token.startsWith(GUEST_TOKEN_PREFIX)).toBe(true);
    expect(registered).not.toHaveProperty("password");
    expect(registered).not.toHaveProperty("principalId");

    const diary = await guestRequest("GET", "/api/entries", registered.token);
    expect(diary.status).toBe(200);

    const duplicate = await guestRequest(
      "POST",
      "/api/sessions/disposable/register",
      undefined,
      { username: "chosen_name", password: "another-password" },
    );
    expect(duplicate.status).toBe(409);
    expect(((await duplicate.json()) as ErrorResponse).error.code).toBe("conflict");

    const login = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: "chosen_name",
      password: "correct-horse",
    });
    expect(login.status).toBe(201);

    const invalid = await guestRequest(
      "POST",
      "/api/sessions/disposable/register",
      undefined,
      { username: "x", password: "short" },
    );
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as ErrorResponse).error.code).toBe("validation_error");
  });

  it("lets bakaneko sign in with the shown password and rejects a wrong password generically", async () => {
    const minted = await createGuest();
    const ok = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: minted.username,
      password: minted.password,
    });
    expect(ok.status).toBe(201);
    const session = (await ok.json()) as GuestSessionResponse;
    expect(session.token.startsWith(GUEST_TOKEN_PREFIX)).toBe(true);
    expect(Date.parse(session.accountExpiresAt ?? "")).toBeGreaterThan(Date.now() + 6 * DAY_MS);
    expect(session).not.toHaveProperty("password");
    expect(session).not.toHaveProperty("principalId");

    const listed = await guestRequest("GET", "/api/entries", session.token);
    expect(listed.status).toBe(200);

    const wrong = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: minted.username,
      password: "owuowu-nope",
    });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as ErrorResponse).error).toEqual({
      code: "unauthorized",
      message: "invalid username or password",
    });

    const missing = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: "no-such-user",
      password: "owuowu",
    });
    expect(missing.status).toBe(401);
    expect(((await missing.json()) as ErrorResponse).error.message).toBe("invalid username or password");
  });

  it("shows remaining week on /api/me without an owner id", async () => {
    const session = await createGuest();
    const me = await guestRequest("GET", "/api/me", session.token);
    expect(me.status).toBe(200);
    const profile = (await me.json()) as AccountProfile;
    expect(profile).toMatchObject({
      username: session.username,
      kind: "disposable",
      needsUsername: false,
    });
    expect(Date.parse(profile.accountExpiresAt ?? "")).toBeGreaterThan(Date.now());
    expect(JSON.stringify(profile)).not.toContain("principal");
    expect(JSON.stringify(profile)).not.toContain("clerkUserId");
  });

  it("does not keep street or guest session path aliases", async () => {
    const streetMint = await guestRequest("POST", "/api/sessions/street/random");
    const streetLogin = await guestRequest("POST", "/api/sessions/street", undefined, {
      username: "bakaneko",
      password: "unused-password-1",
    });
    const guestMint = await guestRequest("POST", "/api/sessions/guest");
    expect(streetMint.status).toBe(401);
    expect(streetLogin.status).toBe(401);
    expect(guestMint.status).toBe(401);
  });

  it("lets a linked Clerk user claim a recommended name and refuses a living disposable nickname", async () => {
    const street = await createGuest();
    const me = await guestRequest("GET", "/api/me", "token_user_linked");
    expect(me.status).toBe(200);
    expect((await me.json()) as AccountProfile).toMatchObject({
      username: null,
      kind: "linked",
      needsUsername: true,
      accountExpiresAt: null,
    });

    const stolen = await guestRequest("PUT", "/api/me/username", "token_user_linked", {
      username: street.username,
    });
    expect(stolen.status).toBe(409);
    expect(((await stolen.json()) as ErrorResponse).error.code).toBe("conflict");

    const claimed = await guestRequest("PUT", "/api/me/username", "token_user_linked", {
      username: "adalovelace",
    });
    expect(claimed.status).toBe(200);
    expect((await claimed.json()) as AccountProfile).toMatchObject({
      username: "adalovelace",
      kind: "linked",
      needsUsername: false,
    });
  });

  it("links a disposable diary to Clerk without changing its owner or data", async () => {
    const guest = await createGuest();
    const username = guest.username;
    if (!username) throw new Error("Random disposable session did not include a username.");
    const secondSession = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username,
      password: guest.password,
    });
    expect(secondSession.status).toBe(201);
    const secondToken = ((await secondSession.json()) as GuestSessionResponse).token;

    const entryResponse = await guestRequest("POST", "/api/entries", guest.token, {
      title: "Keep this diary",
      body: "The linked account should own the same entry.",
    });
    expect(entryResponse.status).toBe(201);
    const entry = (await entryResponse.json()) as EntryResponse;

    const ownerRows = await client.execute({
      sql: "SELECT id FROM principals WHERE username = ?",
      args: [username],
    });
    const ownerId = String(ownerRows.rows[0]?.id);
    await db.insert(principals).values({
      id: "friend_for_link_test",
      kind: "linked",
      username: "link-friend",
      createdAt: new Date().toISOString(),
      expiresAt: null,
    });
    await db.insert(attachments).values({
      id: "attachment_for_link_test",
      ownerPrincipalId: ownerId,
      entryId: entry.id,
      blobKey: `${ownerId}/${entry.id}/attachment.webp`,
      fileName: "attachment.webp",
      mediaType: WEBP_MEDIA_TYPE,
      byteSize: TINY_WEBP.byteLength,
      createdAt: new Date().toISOString(),
    });
    await db.insert(relationships).values({
      id: "relationship_for_link_test",
      fromPrincipalId: ownerId,
      toPrincipalId: "friend_for_link_test",
      kind: "friend",
      createdAt: new Date().toISOString(),
    });

    const response = await linkRequest(guest.token, "token_linked_after_disposable");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      username: guest.username,
      kind: "linked",
      accountExpiresAt: null,
      needsUsername: false,
    });

    const updatedOwnerRows = await client.execute({
      sql: "SELECT id, kind, expires_at FROM principals WHERE username = ?",
      args: [username],
    });
    expect(updatedOwnerRows.rows).toEqual([
      { id: ownerId, kind: "linked", expires_at: null },
    ]);
    expect(await db.select().from(entries)).toHaveLength(1);
    expect(await db.select().from(attachments)).toHaveLength(1);
    expect(await db.select().from(relationships)).toHaveLength(1);

    const clerkEntries = await guestRequest("GET", "/api/entries", "token_linked_after_disposable");
    expect(clerkEntries.status).toBe(200);
    expect(((await clerkEntries.json()) as { items: EntryResponse[] }).items.map((item) => item.id))
      .toEqual([entry.id]);

    for (const token of [guest.token, secondToken]) {
      const oldSession = await guestRequest("GET", "/api/entries", token);
      expect(oldSession.status).toBe(401);
    }

    const oldPasswordLogin = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username,
      password: guest.password,
    });
    expect(oldPasswordLogin.status).toBe(401);

    const retry = await linkRequest(guest.token, "token_linked_after_disposable");
    expect(retry.status).toBe(200);
  });

  it("requires both credentials and does not create a separate Clerk diary on a failed link", async () => {
    const response = await app.request(
      "http://localhost/api/me/link",
      {
        method: "POST",
        headers: { Authorization: "Bearer token_failed_link" },
      },
      ENV,
    );
    expect(response.status).toBe(401);
    const identity = await client.execute({
      sql: "SELECT principal_id FROM identities WHERE provider = ? AND subject = ?",
      args: ["clerk", "failed_link"],
    });
    expect(identity.rows).toHaveLength(0);
  });

  it("refuses to merge a disposable diary into a Clerk identity already linked elsewhere", async () => {
    const existing = await guestRequest("GET", "/api/me", "token_existing_linked_owner");
    expect(existing.status).toBe(200);
    const linkedEntry = await guestRequest("POST", "/api/entries", "token_existing_linked_owner", {
      title: "Existing linked diary",
      body: "Keep this separate.",
    });
    expect(linkedEntry.status).toBe(201);

    const guest = await createGuest();
    const disposableEntry = await guestRequest("POST", "/api/entries", guest.token, {
      title: "Disposable diary",
      body: "Do not merge me.",
    });
    expect(disposableEntry.status).toBe(201);

    const conflict = await linkRequest(guest.token, "token_existing_linked_owner");
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as ErrorResponse).error.message)
      .toBe("This linked account is already connected to another diary.");

    const guestEntries = await guestRequest("GET", "/api/entries", guest.token);
    expect(((await guestEntries.json()) as { items: EntryResponse[] }).items)
      .toHaveLength(1);
    const clerkEntries = await guestRequest("GET", "/api/entries", "token_existing_linked_owner");
    expect(((await clerkEntries.json()) as { items: EntryResponse[] }).items).toHaveLength(1);
  });

  it("burns an expired disposable diary instead of linking it", async () => {
    const guest = await createGuest();
    const username = guest.username;
    if (!username) throw new Error("Random disposable session did not include a username.");
    const ownerRows = await client.execute({
      sql: "SELECT id FROM principals WHERE username = ?",
      args: [username],
    });
    const ownerId = String(ownerRows.rows[0]?.id);
    await client.execute({
      sql: "UPDATE principals SET expires_at = ? WHERE id = ?",
      args: ["2020-01-01T00:00:00.000Z", ownerId],
    });

    const response = await linkRequest(guest.token, "token_expired_link_attempt");
    expect(response.status).toBe(401);
    expect(await client.execute({
      sql: "SELECT id FROM principals WHERE id = ?",
      args: [ownerId],
    })).toMatchObject({ rows: [] });
  });

  it("does not use the Clerk user id as a new principal id", async () => {
    const listed = await guestRequest("GET", "/api/entries", "token_fresh_clerk");
    expect(listed.status).toBe(200);
    const owners = await client.execute({
      sql: "SELECT principal_id FROM identities WHERE provider = ? AND subject = ?",
      args: ["clerk", "fresh_clerk"],
    });
    expect(owners.rows).toHaveLength(1);
    expect(owners.rows[0]?.principal_id).not.toBe("fresh_clerk");
    expect(String(owners.rows[0]?.principal_id)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });

  it("allows PUT preflight for username claim from an allowed origin", async () => {
    const response = await app.request(
      "http://localhost/api/me/username",
      {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:5173",
          "Access-Control-Request-Method": "PUT",
        },
      },
      ENV,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Methods")).toContain("PUT");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:5173");
  });

  it("allows the disposable-session header on account-link preflight", async () => {
    const response = await app.request(
      "http://localhost/api/me/link",
      {
        method: "OPTIONS",
        headers: {
          Origin: "http://localhost:5173",
          "Access-Control-Request-Method": "POST",
          "Access-Control-Request-Headers": "authorization,x-disposable-session",
        },
      },
      ENV,
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("Access-Control-Allow-Headers")).toContain("X-Disposable-Session");
  });

  it("keeps unnamed legacy street rows usable as disposable and refuses a passwordless name claim", async () => {
    const token = createGuestToken();
    const now = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await db.insert(principals).values({
      id: "legacy_guest_1",
      kind: "street",
      username: null,
      createdAt: now,
      expiresAt,
    });
    await db.insert(sessions).values({
      id: "legacy_session_1",
      principalId: "legacy_guest_1",
      tokenHash: await hashToken(token),
      expiresAt,
      revokedAt: null,
      createdAt: now,
    });

    const me = await guestRequest("GET", "/api/me", token);
    expect(me.status).toBe(200);
    expect((await me.json()) as AccountProfile).toMatchObject({
      username: null,
      kind: "disposable",
      needsUsername: false,
    });

    const claimed = await guestRequest("PUT", "/api/me/username", token, { username: "legacy-name" });
    expect(claimed.status).toBe(400);
    expect(((await claimed.json()) as ErrorResponse).error.code).toBe("validation_error");
  });

  it("rejects oversized disposable login bodies before parsing them as JSON", async () => {
    const oversized = "x".repeat(MAX_STREET_LOGIN_JSON_BODY_BYTES + 1);
    const response = await app.request(
      "http://localhost/api/sessions/disposable",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(oversized.length),
        },
        body: oversized,
      },
      ENV,
    );
    expect(response.status).toBe(413);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("payload_too_large");
  });

  it("accepts an empty password by storing a hidden secret the user cannot replay", async () => {
    const empty = await guestRequest("POST", "/api/sessions/disposable/register", undefined, {
      username: "short-pass-one",
      password: "",
    });
    expect(empty.status).toBe(201);
    const emptySession = (await empty.json()) as GuestSessionResponse;
    expect(emptySession).not.toHaveProperty("password");
    const diary = await guestRequest("GET", "/api/entries", emptySession.token);
    expect(diary.status).toBe(200);

    const emptyLogin = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: "short-pass-one",
      password: "",
    });
    expect(emptyLogin.status).toBe(401);

    const short = await guestRequest("POST", "/api/sessions/disposable/register", undefined, {
      username: "short-pass-two",
      password: "x",
    });
    expect(short.status).toBe(201);
    const shortLogin = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: "short-pass-two",
      password: "x",
    });
    expect(shortLogin.status).toBe(201);
  });

  it("rate-limits disposable login when Redis says the IP is over the cap", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify([{ result: 21 }, { result: 0 }]), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const limited = {
      ...ENV,
      APP_ENV: "production",
      UPSTASH_REDIS_REST_URL: "https://redis.example.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "redis-token",
    };
    const response = await app.request(
      "http://localhost/api/sessions/disposable",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.9",
        },
        body: JSON.stringify({ username: "misty-mink-14", password: "abcdefgh" }),
      },
      limited,
    );
    expect(response.status).toBe(429);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("rate_limited");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("rate-limits disposable login when the username and IP failure cap is already reached", async () => {
    let increments = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const payload = JSON.parse(String(init?.body)) as string[][];
      if (payload[0]?.[0] === "INCR") {
        increments += 1;
        const count = increments === 1 ? 1 : 11;
        return new Response(JSON.stringify([{ result: count }, { result: 1 }]), { status: 200 });
      }
      return new Response(JSON.stringify([{ result: 0 }]), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const limited = {
      ...ENV,
      APP_ENV: "production",
      UPSTASH_REDIS_REST_URL: "https://redis.example.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "redis-token",
    };
    const response = await app.request(
      "http://localhost/api/sessions/disposable",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.9",
        },
        body: JSON.stringify({ username: "misty-mink-14", password: "abcdefgh" }),
      },
      limited,
    );
    expect(response.status).toBe(429);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("rate_limited");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    vi.unstubAllGlobals();
  });

  it("counts failed disposable logins per name and IP, not successful ones", async () => {
    const minted = await createGuest();
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify([{ result: 1 }, { result: 1 }]), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const limited = {
      ...ENV,
      APP_ENV: "production",
      UPSTASH_REDIS_REST_URL: "https://redis.example.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "redis-token",
    };

    const ok = await app.request(
      "http://localhost/api/sessions/disposable",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({ username: minted.username, password: minted.password }),
      },
      limited,
    );
    expect(ok.status).toBe(201);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(fetchMock.mock.calls).includes("DECR")).toBe(true);

    const wrong = await app.request(
      "http://localhost/api/sessions/disposable",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "CF-Connecting-IP": "203.0.113.10",
        },
        body: JSON.stringify({ username: minted.username, password: "owuowu-nope" }),
      },
      limited,
    );
    expect(wrong.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(5);
    vi.unstubAllGlobals();
  });
});

describe("disposable inactivity and mention-burn", () => {
  async function expireUsername(username: string | undefined): Promise<void> {
    expect(username).toEqual(expect.any(String));
    await db
      .update(principals)
      .set({ expiresAt: new Date(Date.now() - 60_000).toISOString() })
      .where(eq(principals.username, username!));
  }

  async function setExpiry(username: string | undefined, expiresAt: string): Promise<void> {
    expect(username).toEqual(expect.any(String));
    await db.update(principals).set({ expiresAt }).where(eq(principals.username, username!));
  }

  it("slides the week on login and diary writes, not on list", async () => {
    const minted = await createGuest();
    const soon = new Date(Date.now() + DAY_MS).toISOString();
    await setExpiry(minted.username, soon);

    const listed = await guestRequest("GET", "/api/entries", minted.token);
    expect(listed.status).toBe(200);
    const meBeforeWrite = await guestRequest("GET", "/api/me", minted.token);
    expect(meBeforeWrite.status).toBe(200);
    expect(Date.parse(((await meBeforeWrite.json()) as AccountProfile).accountExpiresAt ?? "")).toBeLessThan(
      Date.now() + 2 * DAY_MS,
    );

    const created = await guestRequest("POST", "/api/entries", minted.token, {
      title: "Still here",
      body: "A write keeps the nickname.",
    });
    expect(created.status).toBe(201);
    const meAfterWrite = await guestRequest("GET", "/api/me", minted.token);
    expect(meAfterWrite.status).toBe(200);
    expect(Date.parse(((await meAfterWrite.json()) as AccountProfile).accountExpiresAt ?? "")).toBeGreaterThan(
      Date.now() + 6 * DAY_MS,
    );

    await setExpiry(minted.username, soon);
    const login = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: minted.username,
      password: minted.password,
    });
    expect(login.status).toBe(201);
    const session = (await login.json()) as GuestSessionResponse;
    expect(Date.parse(session.accountExpiresAt ?? "")).toBeGreaterThan(Date.now() + 6 * DAY_MS);
  });

  it("does not burn a living nickname on a wrong password", async () => {
    const minted = await createGuest();
    const wrong = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: minted.username,
      password: "owuowu-nope",
    });
    expect(wrong.status).toBe(401);
    expect(((await wrong.json()) as ErrorResponse).error.message).toBe("invalid username or password");

    const me = await guestRequest("GET", "/api/me", minted.token);
    expect(me.status).toBe(200);
    const [row] = await db.select().from(principals).where(eq(principals.username, minted.username!)).limit(1);
    expect(row).toBeDefined();
  });

  it("burns an expired nickname on login with any password and frees the name", async () => {
    const minted = await createGuest();
    await guestRequest("POST", "/api/entries", minted.token, {
      title: "Gone soon",
      body: "Private note",
    });
    await expireUsername(minted.username);

    const right = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: minted.username,
      password: minted.password,
    });
    expect(right.status).toBe(401);
    expect(((await right.json()) as ErrorResponse).error).toEqual({
      code: "unauthorized",
      message: "invalid username or password",
    });
    expect(await db.select().from(principals).where(eq(principals.username, minted.username!))).toEqual([]);
    expect(await db.select().from(entries)).toEqual([]);

    const claimed = await guestRequest("PUT", "/api/me/username", "token_user_linked", {
      username: minted.username,
    });
    expect(claimed.status).toBe(200);
    expect((await claimed.json()) as AccountProfile).toMatchObject({
      username: minted.username,
      kind: "linked",
    });
  });

  it("burns an expired session on the next authenticated request", async () => {
    const minted = await createGuest();
    await expireUsername(minted.username);

    const listed = await guestRequest("GET", "/api/entries", minted.token);
    expect(listed.status).toBe(401);
    expect(((await listed.json()) as ErrorResponse).error.code).toBe("unauthorized");
    expect(await db.select().from(principals).where(eq(principals.username, minted.username!))).toEqual([]);
  });

  it("burns an expired public post author and 404s the post", async () => {
    const minted = await createGuest();
    const created = await guestRequest("POST", "/api/entries", minted.token, {
      title: "Public for a week",
      body: "Then gone",
      visibility: "public",
    });
    expect(created.status).toBe(201);
    const post = (await created.json()) as EntryResponse;
    await expireUsername(minted.username);

    const publicRead = await guestRequest("GET", `/api/posts/${post.id}`);
    expect(publicRead.status).toBe(404);
    expect(await db.select().from(principals).where(eq(principals.username, minted.username!))).toEqual([]);

    const again = await guestRequest("GET", `/api/posts/${post.id}`);
    expect(again.status).toBe(404);
  });

  it("skips every post by an expired author in a public collection", async () => {
    const minted = await createGuest();
    for (const title of ["First public", "Second public"]) {
      const created = await guestRequest("POST", "/api/entries", minted.token, {
        title,
        body: "Expired together",
        visibility: "public",
      });
      expect(created.status).toBe(201);
    }
    await expireUsername(minted.username);

    const response = await guestRequest("GET", "/api/posts");
    expect(response.status).toBe(200);
    expect((await response.json()) as { items: unknown[] }).toEqual({ items: [], nextCursor: null });
    expect(await db.select().from(principals).where(eq(principals.username, minted.username!))).toEqual([]);
  });

  it("burns an expired public author when random discovery mentions them", async () => {
    const expired = await createGuest();
    const expiredPost = await guestRequest("POST", "/api/entries", expired.token, {
      title: "Expired discoverable",
      body: "Should be burned",
      visibility: "public",
    });
    expect(expiredPost.status).toBe(201);
    const living = await createGuest();
    const kept = await guestRequest("POST", "/api/entries", living.token, {
      title: "Living discoverable",
      body: "Keep this",
      visibility: "public",
    });
    expect(kept.status).toBe(201);
    const keptPost = (await kept.json()) as EntryResponse;
    await expireUsername(expired.username);

    const response = await guestRequest("GET", "/api/posts/random");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: keptPost.id, title: "Living discoverable" });
    expect(await db.select().from(principals).where(eq(principals.username, expired.username!))).toEqual([]);
  });

  it("fills the public feed with living posts after skipping expired authors", async () => {
    const expired = await createGuest();
    for (const title of ["Expired one", "Expired two"]) {
      const created = await guestRequest("POST", "/api/entries", expired.token, {
        title,
        body: "Should not fill the page",
        visibility: "public",
      });
      expect(created.status).toBe(201);
    }
    const living = await createGuest();
    const kept = await guestRequest("POST", "/api/entries", living.token, {
      title: "Still here",
      body: "Living author",
      visibility: "public",
    });
    expect(kept.status).toBe(201);
    const keptPost = (await kept.json()) as EntryResponse;
    await expireUsername(expired.username);

    const response = await guestRequest("GET", "/api/posts?limit=1");
    expect(response.status).toBe(200);
    const page = (await response.json()) as { items: { id: string; title: string }[]; nextCursor: string | null };
    expect(page.items).toEqual([expect.objectContaining({ id: keptPost.id, title: "Still here" })]);
    expect(await db.select().from(principals).where(eq(principals.username, expired.username!))).toEqual([]);
  });

  it("deletes blob objects after a mention-burn", async () => {
    const minted = await createGuest();
    const created = await guestRequest("POST", "/api/entries", minted.token, {
      title: "Photo",
      body: "A still",
    });
    expect(created.status).toBe(201);
    const entry = (await created.json()) as EntryResponse;
    const uploaded = await app.request(
      `http://localhost/api/entries/${entry.id}/attachments`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${minted.token}`,
          "Content-Type": WEBP_MEDIA_TYPE,
        },
        body: TINY_WEBP,
      },
      ENV,
    );
    expect(uploaded.status).toBe(201);
    const blobs = await db.select({ blobKey: attachments.blobKey }).from(attachments);
    expect(blobs).toHaveLength(1);
    const blob = createBlobStore(ENV);
    expect(await blob.get(blobs[0]!.blobKey)).not.toBeNull();

    await expireUsername(minted.username);
    const login = await guestRequest("POST", "/api/sessions/disposable", undefined, {
      username: minted.username,
      password: "owuowu-nope",
    });
    expect(login.status).toBe(401);
    expect(await blob.get(blobs[0]!.blobKey)).toBeNull();
  });
});
