import { createClient, type Client } from "@libsql/client";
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
import { GUEST_TOKEN_PREFIX } from "../src/lib/guestToken";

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

beforeEach(async () => {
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

async function createGuest(): Promise<GuestSessionResponse> {
  const response = await guestRequest("POST", "/api/sessions/guest");
  expect(response.status).toBe(201);
  return (await response.json()) as GuestSessionResponse;
}

describe("guest sessions", () => {
  it("issues an opaque guest token without a Clerk user", async () => {
    const session = await createGuest();
    expect(session.token.startsWith(GUEST_TOKEN_PREFIX)).toBe(true);
    expect(session.sessionId).toEqual(expect.any(String));
    expect(Date.parse(session.expiresAt)).toBeGreaterThan(Date.now());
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
      "http://localhost/api/sessions/guest",
      { method: "POST", headers: { "CF-Connecting-IP": "203.0.113.8" } },
      limited,
    );
    expect(response.status).toBe(429);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("rate_limited");
    vi.unstubAllGlobals();
  });
});
