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
import { identities, principals } from "../src/db/schema";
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

function createRequest(key: string, userId = "user_1") {
  return app.request(
    "http://localhost/api/entries",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer token_${userId}`,
        "Content-Type": "application/json",
        "Idempotency-Key": key,
      },
      body: JSON.stringify({ title: `Title ${userId}`, body: "Body" }),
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
  const values = new Map<string, string>();
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith("/pipeline")) {
      const commands = JSON.parse(String(init?.body)) as string[][];
      const results = commands.map(([command, key, value]) => {
        if (command === "SET") {
          if (values.has(key)) return null;
          values.set(key, value);
          return "OK";
        }
        if (command === "GET") return values.get(key) ?? null;
        if (command === "DEL") return values.delete(key) ? 1 : 0;
        throw new Error(`Unexpected Redis command: ${command}`);
      });
      return new Response(JSON.stringify(results.map((result) => ({ result }))), { status: 200 });
    }
    if (url.includes("/publish/")) {
      return new Response(JSON.stringify({ result: 1 }), { status: 200 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, values };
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
    expect(redis.values.size).toBe(1);
    expect(
      redis.fetchMock.mock.calls.filter((call) => String(call[0]).includes("/publish/")),
    ).toHaveLength(1);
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
    expect(redis.values.size).toBe(2);
  });

  it("fails before writing when Redis is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => {
      throw new Error("redis down");
    }));

    const response = await createRequest("redis-down");
    expect(response.status).toBe(503);
    expect(((await response.json()) as { error: { code: string } }).error.code).toBe("internal_error");
    expect(await listedEntries()).toEqual([]);
  });

  it("releases a reservation when the database create fails", async () => {
    const redis = mockRedis();
    vi.mocked(withDb).mockImplementationOnce(async () => {
      throw new Error("database down");
    });

    const failed = await createRequest("retry-after-db-failure");
    expect(failed.status).toBe(500);
    expect(redis.values.size).toBe(0);

    const retry = await createRequest("retry-after-db-failure");
    expect(retry.status).toBe(201);
    expect(await listedEntries()).toHaveLength(1);
  });

  it("rejects malformed keys before contacting Redis", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const response = await createRequest("not a valid key");
    expect(response.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
