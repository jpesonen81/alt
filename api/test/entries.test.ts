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
import {
  createEntryForUser,
  type CreateEntryInput,
} from "../src/db/entries";
import { identities, principals } from "../src/db/schema";
import { resetTestBlobStore } from "../src/lib/blob";

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  CLERK_SECRET_KEY: "sk_test_dummy",
  TURSO_DATABASE_URL: "libsql://example.turso.io",
  TURSO_AUTH_TOKEN: "token",
};

type EntryResponse = {
  id: string;
  clerkUserId: string;
  title: string;
  body: string;
  mood: string | null;
  visibility: string;
  showAuthor?: boolean;
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type PublicPostResponse = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  publishedAt: string;
  attachments: { id: string }[];
  authorUsername?: string;
};

type ErrorResponse = { error: { code: string; message: string } };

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
});

function entryInput(id: string, createdAt: string): CreateEntryInput {
  return {
    id,
    title: `Title ${id}`,
    body: `Body ${id}`,
    mood: null,
    createdAt,
    updatedAt: createdAt,
  };
}

function apiRequest(method: string, path: string, userId = "user_1", body?: unknown) {
  return app.request(
    `http://localhost${path}`,
    {
      method,
      headers: {
        Authorization: `Bearer token_${userId}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    ENV,
  );
}

describe("entries routes", () => {
  it("supports the owned entry lifecycle", async () => {
    const createdResponse = await apiRequest("POST", "/api/entries", "user_1", {
      title: "First",
      body: "Body",
      mood: "calm",
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as EntryResponse;
    expect(created).toMatchObject({
      clerkUserId: "user_1",
      title: "First",
      body: "Body",
      mood: "calm",
      visibility: "private",
      publishedAt: null,
    });
    expect(created).not.toHaveProperty("ownerPrincipalId");
    expect(created).not.toHaveProperty("payload");
    expect(created.id).toEqual(expect.any(String));
    expect(created.createdAt).toBe(created.updatedAt);

    const getResponse = await apiRequest("GET", `/api/entries/${created.id}`, "user_1");
    expect(getResponse.status).toBe(200);
    expect((await getResponse.json()) as EntryResponse).toMatchObject({ id: created.id });

    const listResponse = await apiRequest("GET", "/api/entries", "user_1");
    expect(listResponse.status).toBe(200);
    const list = (await listResponse.json()) as { items: EntryResponse[]; nextCursor: null };
    expect(list.items.map((entry) => entry.id)).toEqual([created.id]);
    expect(list.nextCursor).toBeNull();

    const patchResponse = await apiRequest("PATCH", `/api/entries/${created.id}`, "user_1", {
      title: "Updated",
      mood: null,
    });
    expect(patchResponse.status).toBe(200);
    expect((await patchResponse.json()) as EntryResponse).toMatchObject({
      id: created.id,
      title: "Updated",
      mood: null,
    });

    const deleteResponse = await apiRequest("DELETE", `/api/entries/${created.id}`, "user_1");
    expect(deleteResponse.status).toBe(204);
    const missingResponse = await apiRequest("GET", `/api/entries/${created.id}`, "user_1");
    expect(missingResponse.status).toBe(404);
  });

  it("lists only the current user's entries in descending order with a limit", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_2", "2026-01-03T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_3", "2026-01-02T00:00:00.000Z"));
    await createEntryForUser(db, "user_2", entryInput("entry_4", "2026-01-04T00:00:00.000Z"));

    const response = await apiRequest("GET", "/api/entries?limit=2", "user_1");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { items: EntryResponse[] };
    expect(body.items.map((entry) => entry.id)).toEqual(["entry_2", "entry_3"]);
    expect(body.items.every((entry) => entry.clerkUserId === "user_1")).toBe(true);
  });

  it("paginates owned entries with opaque cursors and stable ties", async () => {
    const tied = "2026-01-02T00:00:00.000Z";
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_2", "2026-01-03T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_3", tied));
    await createEntryForUser(db, "user_1", entryInput("entry_4", tied));
    await createEntryForUser(db, "user_2", entryInput("entry_5", "2026-01-04T00:00:00.000Z"));

    const firstResponse = await apiRequest("GET", "/api/entries?limit=2", "user_1");
    expect(firstResponse.status).toBe(200);
    const first = (await firstResponse.json()) as {
      items: EntryResponse[];
      nextCursor: string | null;
    };
    expect(first.items.map((entry) => entry.id)).toEqual(["entry_2", "entry_4"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(JSON.stringify(first)).not.toContain("ownerPrincipalId");

    const secondResponse = await apiRequest(
      "GET",
      `/api/entries?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
      "user_1",
    );
    expect(secondResponse.status).toBe(200);
    const second = (await secondResponse.json()) as {
      items: EntryResponse[];
      nextCursor: string | null;
    };
    expect(second.items.map((entry) => entry.id)).toEqual(["entry_3", "entry_1"]);
    expect(second.nextCursor).toBeNull();

    const exactResponse = await apiRequest("GET", "/api/entries?limit=4", "user_1");
    expect(exactResponse.status).toBe(200);
    expect(((await exactResponse.json()) as { nextCursor: string | null }).nextCursor).toBeNull();
  });

  it("distinguishes cross-user access from a missing entry", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));

    const forbidden = await apiRequest("GET", "/api/entries/entry_1", "user_2");
    expect(forbidden.status).toBe(403);
    expect(((await forbidden.json()) as ErrorResponse).error.code).toBe("forbidden");

    const missing = await apiRequest("GET", "/api/entries/missing", "user_1");
    expect(missing.status).toBe(404);
    expect(((await missing.json()) as ErrorResponse).error.code).toBe("not_found");
  });

  it("does not patch or delete another user's entry", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));

    const patch = await apiRequest("PATCH", "/api/entries/entry_1", "user_2", {
      title: "Changed by another user",
    });
    expect(patch.status).toBe(403);

    const deleteResponse = await apiRequest("DELETE", "/api/entries/entry_1", "user_2");
    expect(deleteResponse.status).toBe(403);

    const owned = await apiRequest("GET", "/api/entries/entry_1", "user_1");
    expect(owned.status).toBe(200);
    expect(((await owned.json()) as EntryResponse).title).toBe("Title entry_1");
  });

  it("rejects invalid create and patch payloads", async () => {
    const blank = await apiRequest("POST", "/api/entries", "user_1", {
      title: " ",
      body: "Body",
    });
    expect(blank.status).toBe(400);
    expect(((await blank.json()) as ErrorResponse).error.code).toBe("validation_error");

    const ownerField = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Title",
      body: "Body",
      clerkUserId: "user_2",
    });
    expect(ownerField.status).toBe(400);
    expect(((await ownerField.json()) as ErrorResponse).error.code).toBe("validation_error");

    const payloadField = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Title",
      body: "Body",
      payload: "{\"offline\":true}",
    });
    expect(payloadField.status).toBe(400);
    expect(((await payloadField.json()) as ErrorResponse).error.code).toBe("validation_error");

    const emptyPatch = await apiRequest("PATCH", "/api/entries/entry_1", "user_1", {});
    expect(emptyPatch.status).toBe(400);
    expect(((await emptyPatch.json()) as ErrorResponse).error.code).toBe("validation_error");

    const blankPatch = await apiRequest("PATCH", "/api/entries/entry_1", "user_1", {
      body: " ",
    });
    expect(blankPatch.status).toBe(400);
    expect(((await blankPatch.json()) as ErrorResponse).error.code).toBe("validation_error");
  });

  it("enforces entry text and JSON body limits", async () => {
    const longTitle = await apiRequest("POST", "/api/entries", "user_1", {
      title: "x".repeat(101),
      body: "Body",
    });
    expect(longTitle.status).toBe(400);
    expect(((await longTitle.json()) as ErrorResponse).error.code).toBe("validation_error");

    const longBody = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Title",
      body: "x".repeat(2_001),
    });
    expect(longBody.status).toBe(400);
    expect(((await longBody.json()) as ErrorResponse).error.code).toBe("validation_error");

    const longMood = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Title",
      body: "Body",
      mood: "x".repeat(51),
    });
    expect(longMood.status).toBe(400);
    expect(((await longMood.json()) as ErrorResponse).error.code).toBe("validation_error");

    const oversized = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Title",
      body: "x".repeat(16 * 1_024),
    });
    expect(oversized.status).toBe(413);
    expect(((await oversized.json()) as ErrorResponse).error.code).toBe("payload_too_large");
  });

  it("returns 405 for unsupported entry methods", async () => {
    const collection = await apiRequest("PUT", "/api/entries", "user_1");
    expect(collection.status).toBe(405);
    expect(collection.headers.get("allow")).toBe("GET, POST");
    expect(((await collection.json()) as ErrorResponse).error.code).toBe("method_not_allowed");

    const item = await apiRequest("POST", "/api/entries/entry_1", "user_1");
    expect(item.status).toBe(405);
    expect(item.headers.get("allow")).toBe("GET, PATCH, DELETE");
    expect(((await item.json()) as ErrorResponse).error.code).toBe("method_not_allowed");
  });

  it("rejects malformed JSON and invalid list query parameters", async () => {
    const malformed = await app.request(
      "http://localhost/api/entries",
      {
        method: "POST",
        headers: { Authorization: "Bearer token_user_1", "Content-Type": "application/json" },
        body: "{",
      },
      ENV,
    );
    expect(malformed.status).toBe(400);
    expect(((await malformed.json()) as ErrorResponse).error.code).toBe("bad_request");

    for (const path of [
      "/api/entries?limit=0",
      "/api/entries?limit=-1",
      "/api/entries?limit=1.5",
      "/api/entries?limit=abc",
      "/api/entries?limit=101",
    ]) {
      const response = await apiRequest("GET", path, "user_1");
      expect(response.status).toBe(400);
      expect(((await response.json()) as ErrorResponse).error.code).toBe("validation_error");
    }

    const cursor = await apiRequest("GET", "/api/entries?cursor=next", "user_1");
    expect(cursor.status).toBe(400);
    expect(((await cursor.json()) as ErrorResponse).error.code).toBe("validation_error");
  });

  it("publishes and unpublishes an owned entry", async () => {
    const createdResponse = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Shared",
      body: "Hello",
      visibility: "public",
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as EntryResponse;
    expect(created.visibility).toBe("public");
    expect(created.publishedAt).toEqual(expect.any(String));

    const publicResponse = await app.request(`http://localhost/api/posts/${created.id}`, {}, ENV);
    expect(publicResponse.status).toBe(200);
    const publicPost = (await publicResponse.json()) as PublicPostResponse;
    expect(publicPost).toEqual({
      id: created.id,
      title: "Shared",
      body: "Hello",
      mood: null,
      publishedAt: created.publishedAt,
      attachments: [],
    });
    expect(publicPost).not.toHaveProperty("clerkUserId");
    expect(publicPost).not.toHaveProperty("visibility");
    expect(publicPost).not.toHaveProperty("createdAt");

    const unpublished = await apiRequest("PATCH", `/api/entries/${created.id}`, "user_1", {
      visibility: "private",
    });
    expect(unpublished.status).toBe(200);
    expect((await unpublished.json()) as EntryResponse).toMatchObject({
      visibility: "private",
      publishedAt: null,
    });

    const missing = await app.request(`http://localhost/api/posts/${created.id}`, {}, ENV);
    expect(missing.status).toBe(404);
  });

  it("discloses only an explicitly opted-in public author and clears opt-in when privatized", async () => {
    const unclaimed = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Hidden author",
      body: "Still public",
      visibility: "public",
      showAuthor: true,
    });
    expect(unclaimed.status).toBe(400);

    const claim = await apiRequest("PUT", "/api/me/username", "user_1", { username: "alice" });
    expect(claim.status).toBe(200);
    const createdResponse = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Named author",
      body: "Shared by choice",
      visibility: "public",
      showAuthor: true,
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as EntryResponse;
    expect(created.showAuthor).toBe(true);

    const publicResponse = await app.request(`http://localhost/api/posts/${created.id}`, {}, ENV);
    expect(publicResponse.status).toBe(200);
    const publicPost = (await publicResponse.json()) as PublicPostResponse;
    expect(publicPost.authorUsername).toBe("alice");
    expect(publicPost).not.toHaveProperty("ownerPrincipalId");
    expect(publicPost).not.toHaveProperty("clerkUserId");
    const collectionResponse = await app.request("http://localhost/api/posts", {}, ENV);
    const collection = (await collectionResponse.json()) as { items: PublicPostResponse[] };
    expect(collection.items).toContainEqual(expect.objectContaining({
      id: created.id,
      authorUsername: "alice",
    }));

    const unpublished = await apiRequest("PATCH", `/api/entries/${created.id}`, "user_1", {
      visibility: "private",
    });
    expect(unpublished.status).toBe(200);
    expect((await unpublished.json() as EntryResponse).showAuthor).toBe(false);
  });

  it("rejects author disclosure on private entries", async () => {
    const response = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Private",
      body: "Not disclosed",
      showAuthor: true,
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("validation_error");
  });

  it("rejects invalid visibility values", async () => {
    const response = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Title",
      body: "Body",
      visibility: "friends",
    });
    expect(response.status).toBe(400);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("validation_error");
  });
});

describe("public post routes", () => {
  it("lists only public posts with sanitized cursor pages", async () => {
    await createEntryForUser(db, "user_1", {
      ...entryInput("entry_1", "2026-01-01T00:00:00.000Z"),
      visibility: "public",
      publishedAt: "2026-01-01T00:00:00.000Z",
    });
    await createEntryForUser(db, "user_1", {
      ...entryInput("entry_2", "2026-01-03T00:00:00.000Z"),
      visibility: "public",
      publishedAt: "2026-01-03T00:00:00.000Z",
    });
    await createEntryForUser(db, "user_2", {
      ...entryInput("entry_3", "2026-01-02T00:00:00.000Z"),
      visibility: "public",
      publishedAt: "2026-01-02T00:00:00.000Z",
    });
    await createEntryForUser(db, "user_1", {
      ...entryInput("entry_private", "2026-01-04T00:00:00.000Z"),
      visibility: "private",
    });

    const firstResponse = await app.request("http://localhost/api/posts?limit=2", {}, ENV);
    expect(firstResponse.status).toBe(200);
    const first = (await firstResponse.json()) as {
      items: PublicPostResponse[];
      nextCursor: string | null;
    };
    expect(first.items.map((post) => post.id)).toEqual(["entry_2", "entry_3"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    expect(JSON.stringify(first)).not.toContain("ownerPrincipalId");
    expect(JSON.stringify(first)).not.toContain("clerkUserId");
    expect(first.items.some((post) => post.id === "entry_private")).toBe(false);

    const secondResponse = await app.request(
      `http://localhost/api/posts?limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`,
      {},
      ENV,
    );
    expect(secondResponse.status).toBe(200);
    const second = (await secondResponse.json()) as {
      items: PublicPostResponse[];
      nextCursor: string | null;
    };
    expect(second.items.map((post) => post.id)).toEqual(["entry_1"]);
    expect(second.nextCursor).toBeNull();

    const invalid = await app.request("http://localhost/api/posts?cursor=not-a-cursor", {}, ENV);
    expect(invalid.status).toBe(400);
    expect(((await invalid.json()) as ErrorResponse).error.code).toBe("validation_error");
  });

  it("returns a random public post without authentication", async () => {
    const empty = await app.request("http://localhost/api/posts/random", {}, ENV);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toBeNull();

    const createdResponse = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Discoverable",
      body: "A public thought",
      mood: "calm",
      visibility: "public",
    });
    const created = (await createdResponse.json()) as EntryResponse;

    const randomResponse = await app.request("http://localhost/api/posts/random", {}, ENV);
    expect(randomResponse.status).toBe(200);
    expect((await randomResponse.json()) as PublicPostResponse).toMatchObject({
      id: created.id,
      title: "Discoverable",
      body: "A public thought",
      mood: "calm",
    });
  });

  it("hides public posts whose owner is already gone", async () => {
    await createEntryForUser(db, "ghost_1", {
      ...entryInput("entry_orphan", "2026-01-02T00:00:00.000Z"),
      visibility: "public",
      publishedAt: "2026-01-02T00:00:00.000Z",
    });

    const listed = await app.request("http://localhost/api/posts", {}, ENV);
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { items: { id: string }[] }).items.some((post) => post.id === "entry_orphan")).toBe(
      false,
    );

    const missing = await app.request("http://localhost/api/posts/entry_orphan", {}, ENV);
    expect(missing.status).toBe(404);
  });

  it("hides private entries on the public post route", async () => {
    const createdResponse = await apiRequest("POST", "/api/entries", "user_1", {
      title: "Secret",
      body: "Keep private",
    });
    const created = (await createdResponse.json()) as EntryResponse;

    const response = await app.request(`http://localhost/api/posts/${created.id}`, {}, ENV);
    expect(response.status).toBe(404);
    expect(((await response.json()) as ErrorResponse).error.code).toBe("not_found");
  });

  it("still requires auth for private entry reads", async () => {
    const response = await app.request("http://localhost/api/entries", {}, ENV);
    expect(response.status).toBe(401);
  });
});

describe("realtime publish", () => {
  const REDIS_ENV = {
    ...ENV,
    UPSTASH_REDIS_REST_URL: "https://redis.example.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "redis-token",
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function redisRequest(method: string, path: string, userId = "user_1", body?: unknown) {
    return app.request(
      `http://localhost${path}`,
      {
        method,
        headers: {
          Authorization: `Bearer token_${userId}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      REDIS_ENV,
    );
  }

  it("publishes owner and public events after a public create", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ result: 1 }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const createdResponse = await redisRequest("POST", "/api/entries", "user_1", {
      title: "Shared",
      body: "Hello",
      visibility: "public",
    });
    expect(createdResponse.status).toBe(201);
    const created = (await createdResponse.json()) as EntryResponse;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const payloads = fetchMock.mock.calls.map((call) => JSON.parse(String(call[1]?.body)));
    expect(payloads).toEqual([
      {
        target_user_id: "user_1",
        event_type: "ENTRY_CHANGED",
        data: { entryId: created.id, action: "created", scope: "owner" },
      },
      {
        target_user_id: "",
        event_type: "PUBLIC_POST_CHANGED",
        data: { id: created.id, action: "published" },
      },
    ]);
    expect(JSON.stringify(payloads)).not.toContain("clerkUserId");
  });

  it("keeps the write successful when Redis publish fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("redis down");
      }),
    );

    const createdResponse = await redisRequest("POST", "/api/entries", "user_1", {
      title: "Still saved",
      body: "Body",
    });
    expect(createdResponse.status).toBe(201);
  });
});
