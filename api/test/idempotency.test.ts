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
import { entries, identities, principals } from "../src/db/schema";
import { resetTestBlobStore } from "../src/lib/blob";

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  CLERK_SECRET_KEY: "sk_test_dummy",
  TURSO_DATABASE_URL: "libsql://example.turso.io",
  TURSO_AUTH_TOKEN: "token",
  UPSTASH_REDIS_REST_URL: "https://redis.example.upstash.io",
  UPSTASH_REDIS_REST_TOKEN: "redis-token",
};

type EntryResponse = {
  id: string;
  title: string;
  body: string;
};

let client: Client;
let db: AppDatabase;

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

  const now = "2026-01-01T00:00:00.000Z";
  for (const id of ["user_1", "user_2"]) {
    await db.insert(principals).values({ id, kind: "linked", createdAt: now });
    await db.insert(identities).values({
      id: `identity_${id}`,
      principalId: id,
      provider: "clerk",
      subject: id,
      createdAt: now,
    });
  }
});

afterEach(() => {
  client.close();
  vi.unstubAllGlobals();
});

function createRequest(key: string, userId = "user_1", title = `Title ${userId}`) {
  return app.request(
    "http://localhost/api/entries",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer token_${userId}`,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ title, body: "Body" }),
    },
    ENV,
  );
}

async function listedEntries(userId = "user_1"): Promise<EntryResponse[]> {
  const response = await app.request(
    "http://localhost/api/entries",
    { headers: { Authorization: `Bearer token_${userId}` } },
    ENV,
  );
  expect(response.status).toBe(200);
  return ((await response.json()) as { items: EntryResponse[] }).items;
}

function mockRedis() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/publish/")) {
      return new Response(JSON.stringify({ result: 1 }), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock };
}

function publishCount(redis: { fetchMock: ReturnType<typeof vi.fn> }): number {
  return redis.fetchMock.mock.calls.filter((call) =>
    String(call[0]).includes("/publish/"),
  ).length;
}

describe("entry create idempotency", () => {
  it("replays the owned entry without duplicating the row or event", async () => {
    const redis = mockRedis();
    const first = await createRequest("retry-1");
    expect(first.status).toBe(201);
    const created = (await first.json()) as EntryResponse;

    const replay = await createRequest("retry-1");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(created);
    expect(await listedEntries()).toHaveLength(1);
    expect(publishCount(redis)).toBe(1);
    expect(JSON.stringify(created)).not.toContain("retry-1");
    expect(JSON.stringify(created)).not.toContain("idempotency");
  });

  it("scopes the same key to different principals", async () => {
    const redis = mockRedis();
    const first = await createRequest("shared-key", "user_1");
    const second = await createRequest("shared-key", "user_2");
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(((await first.json()) as EntryResponse).id).not.toBe(
      ((await second.json()) as EntryResponse).id,
    );
    expect(await listedEntries("user_1")).toHaveLength(1);
    expect(await listedEntries("user_2")).toHaveLength(1);
    expect(publishCount(redis)).toBe(2);
  });

  it("does not require Redis for a create or its replay", async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error("redis down");
    });
    vi.stubGlobal("fetch", fetchMock);

    const first = await createRequest("redis-down");
    expect(first.status).toBe(201);
    const created = (await first.json()) as EntryResponse;
    const replay = await createRequest("redis-down");
    expect(replay.status).toBe(200);
    expect(await replay.json()).toEqual(created);
    expect(await listedEntries()).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows a retry after a database failure before commit", async () => {
    mockRedis();
    vi.mocked(withDb).mockImplementationOnce((async (
      _env: unknown,
      operation: (database: AppDatabase) => Promise<unknown>,
    ) => operation(db)) as never);
    vi.mocked(withDb).mockImplementationOnce(async () => {
      throw new Error("database down");
    });

    const failed = await createRequest("retry-after-db-failure");
    expect(failed.status).toBe(500);
    expect(await listedEntries()).toEqual([]);

    const retry = await createRequest("retry-after-db-failure");
    expect(retry.status).toBe(201);
    expect(await listedEntries()).toHaveLength(1);
  });

  it("retries a busy database transaction and then creates once", async () => {
    mockRedis();
    let calls = 0;
    vi.mocked(withDb).mockImplementation((async (
      _env: unknown,
      operation: (database: AppDatabase) => Promise<unknown>,
    ) => {
      calls += 1;
      if (calls === 2) throw new Error("database is locked");
      return operation(db);
    }) as never);

    const response = await createRequest("busy-retry");
    expect(response.status).toBe(201);
    expect(await listedEntries()).toHaveLength(1);
  });

  it("reconciles a lost database reply after commit instead of duplicating", async () => {
    const redis = mockRedis();
    vi.mocked(withDb).mockImplementationOnce((async (
      _env: unknown,
      operation: (database: AppDatabase) => Promise<unknown>,
    ) => operation(db)) as never);
    vi.mocked(withDb).mockImplementationOnce((async (
      _env: unknown,
      operation: (database: AppDatabase) => Promise<unknown>,
    ) => {
      await operation(db);
      throw new Error("lost database reply");
    }) as never);

    const response = await createRequest("lost-reply");
    expect(response.status).toBe(200);
    expect(await listedEntries()).toHaveLength(1);
    expect(publishCount(redis)).toBe(1);

    const replay = await createRequest("lost-reply");
    expect(replay.status).toBe(200);
    expect(await listedEntries()).toHaveLength(1);
    expect(publishCount(redis)).toBe(1);
  });

  it("rejects a different payload for the same owner and key", async () => {
    mockRedis();
    const first = await createRequest("same-key", "user_1", "Original");
    expect(first.status).toBe(201);

    const conflict = await createRequest("same-key", "user_1", "Different");
    expect(conflict.status).toBe(409);
    expect(await listedEntries()).toHaveLength(1);
  });

  it("replays concurrent identical creates without a false conflict", async () => {
    const redis = mockRedis();
    const responses = await Promise.all([
      createRequest("concurrent-key"),
      createRequest("concurrent-key"),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([200, 201]);
    const bodies = await Promise.all(responses.map((response) => response.json()));
    expect(new Set(bodies.map((body) => (body as EntryResponse).id)).size).toBe(1);
    expect(await listedEntries()).toHaveLength(1);
    expect(publishCount(redis)).toBe(1);
  });

  it("returns a conflict only for a stored different payload under concurrency", async () => {
    mockRedis();
    const responses = await Promise.all([
      createRequest("concurrent-conflict", "user_1", "Original"),
      createRequest("concurrent-conflict", "user_1", "Different"),
    ]);

    expect(responses.map((response) => response.status).sort((a, b) => a - b)).toEqual([201, 409]);
    expect(await listedEntries()).toHaveLength(1);
  });

  it("rejects malformed keys before contacting any service", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await createRequest("not a valid key");
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("stores only hashed idempotency fields on the entry", async () => {
    mockRedis();
    const response = await createRequest("raw-key");
    expect(response.status).toBe(201);

    const [row] = await db.select().from(entries);
    expect(row?.idempotencyKeyHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row?.idempotencyRequestHash).toMatch(/^[a-f0-9]{64}$/);
    expect(row?.idempotencyKeyHash).not.toContain("raw-key");
    const list = await listedEntries();
    expect(JSON.stringify(list)).not.toContain("idempotency");
    expect(JSON.stringify(list)).not.toContain(row?.idempotencyKeyHash);
  });
});
