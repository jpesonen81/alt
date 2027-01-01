import { createClient, type Client } from "@libsql/client";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { migrateDatabase } from "../../turso/scripts/lib/db-ops";

vi.mock("@clerk/backend", () => ({ verifyToken: vi.fn() }));
vi.mock("../src/db", () => ({ checkTursoConnection: vi.fn(), withDb: vi.fn() }));

import { verifyToken } from "@clerk/backend";
import app from "../src/index";
import { withDb, type AppDatabase } from "../src/db";
import { createEntryForUser, type CreateEntryInput } from "../src/db/entries";
import {
  attachments,
  identities,
  principals,
  relationships,
} from "../src/db/schema";
import { resetTestBlobStore } from "../src/lib/blob";
import { WEBP_MEDIA_TYPE } from "../src/lib/attachmentLimits";

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  CLERK_SECRET_KEY: "sk_test_dummy",
  TURSO_DATABASE_URL: "libsql://example.turso.io",
  TURSO_AUTH_TOKEN: "token",
};

const NOW = "2026-01-01T00:00:00.000Z";
const TINY_WEBP = Uint8Array.from(
  atob("UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA=="),
  (char) => char.charCodeAt(0),
);

type ErrorResponse = { error: { code: string; message: string } };
type EntryResponse = {
  id: string;
  title: string;
  body: string;
  visibility: string;
  authorUsername?: string;
  attachments: { id: string }[];
};
type GuestSession = { token: string; username: string; password?: string };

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

  for (const [id, username] of [["user_1", "alice"], ["user_2", "bob"], ["user_3", "carol"]] as const) {
    await db.insert(principals).values({ id, kind: "linked", username, createdAt: NOW });
    await db.insert(identities).values({
      id: `identity_${id}`,
      principalId: id,
      provider: "clerk",
      subject: id,
      createdAt: NOW,
    });
  }
});

afterEach(() => {
  vi.unstubAllGlobals();
  client.close();
});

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

function entryInput(id: string, createdAt = NOW, visibility: "private" | "public" = "private"): CreateEntryInput {
  return {
    id,
    title: `Title ${id}`,
    body: `Body ${id}`,
    mood: null,
    visibility,
    publishedAt: visibility === "public" ? createdAt : null,
    createdAt,
    updatedAt: createdAt,
  };
}

async function createDisposable(username: string): Promise<GuestSession & { principalId: string }> {
  const response = await guestRequest("POST", "/api/sessions/disposable/register", undefined, {
    username,
    password: "correct-horse",
  });
  expect(response.status).toBe(201);
  const session = (await response.json()) as GuestSession;
  const [principal] = await db.select().from(principals).where(eq(principals.username, username));
  if (!principal) throw new Error("Disposable principal was not created");
  return { ...session, principalId: principal.id };
}

async function grant(from = "user_1", username = "bob") {
  return apiRequest("PUT", `/api/friends/grants/${username}`, from);
}

describe("friend grants", () => {
  it("creates, lists, and revokes one-way grants by living username", async () => {
    const created = await grant("user_1", "Bob");
    expect(created.status).toBe(201);
    expect(await created.json()).toEqual({ username: "bob" });

    const existing = await grant("user_1", "bob");
    expect(existing.status).toBe(200);

    const aliceList = await apiRequest("GET", "/api/friends", "user_1");
    expect(await aliceList.json()).toEqual({ outgoing: [{ username: "bob" }], incoming: [] });
    const bobList = await apiRequest("GET", "/api/friends", "user_2");
    expect(await bobList.json()).toEqual({ outgoing: [], incoming: [{ username: "alice" }] });

    expect((await grant("user_1", "alice")).status).toBe(400);
    expect((await grant("user_1", "nobody")).status).toBe(404);
    expect((await apiRequest("PUT", "/api/friends/grants/not valid", "user_1")).status).toBe(400);
    expect((await apiRequest("DELETE", "/api/friends/grants/alice", "user_2")).status).toBe(404);

    const removed = await apiRequest("DELETE", "/api/friends/grants/bob", "user_1");
    expect(removed.status).toBe(204);
    expect(await (await apiRequest("GET", "/api/friends", "user_1")).json()).toEqual({
      outgoing: [],
      incoming: [],
    });
  });
});

describe("friend non-public feed", () => {
  it("uses incoming grants only and excludes public and unrelated entries", async () => {
    await createEntryForUser(db, "user_1", entryInput("alice_private", "2026-01-01T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("alice_public", "2026-01-02T00:00:00.000Z", "public"));
    await createEntryForUser(db, "user_2", entryInput("bob_private", "2026-01-03T00:00:00.000Z"));
    await createEntryForUser(db, "user_3", entryInput("carol_private", "2026-01-04T00:00:00.000Z"));
    expect((await grant("user_1", "bob")).status).toBe(201);

    const bobFeed = await apiRequest("GET", "/api/friends/feed", "user_2");
    expect(bobFeed.status).toBe(200);
    const bobPage = (await bobFeed.json()) as { items: EntryResponse[]; nextCursor: string | null };
    expect(bobPage.items.map((item) => item.id)).toEqual(["alice_private"]);
    expect(bobPage.items[0]).toMatchObject({ authorUsername: "alice", visibility: "private" });
    expect(JSON.stringify(bobPage)).not.toContain("ownerPrincipalId");
    expect(JSON.stringify(bobPage)).not.toContain("clerkUserId");
    expect(JSON.stringify(bobPage)).not.toContain("user_1");

    const aliceFeed = await apiRequest("GET", "/api/friends/feed", "user_1");
    expect(((await aliceFeed.json()) as { items: EntryResponse[] }).items).toEqual([]);

    expect((await grant("user_2", "alice")).status).toBe(201);
    const aliceWithFriend = await apiRequest("GET", "/api/friends/feed", "user_1");
    expect(((await aliceWithFriend.json()) as { items: EntryResponse[] }).items.map((item) => item.id)).toEqual([
      "bob_private",
    ]);
    const bobStillOneWay = await apiRequest("GET", "/api/friends/feed", "user_2");
    expect(((await bobStillOneWay.json()) as { items: EntryResponse[] }).items.map((item) => item.id)).toEqual([
      "alice_private",
    ]);

    const publicPosts = await app.request("http://localhost/api/posts", {}, ENV);
    const publicPage = (await publicPosts.json()) as { items: { id: string }[] };
    expect(publicPage.items.map((item) => item.id)).toEqual(["alice_public"]);
  });

  it("paginates friend entries with the same opaque cursor rules", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_2", "2026-01-03T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_3", "2026-01-02T00:00:00.000Z"));
    await createEntryForUser(db, "user_2", entryInput("not_a_friend", "2026-01-04T00:00:00.000Z"));
    await grant("user_1", "bob");

    const firstResponse = await apiRequest("GET", "/api/friends/feed?limit=2", "user_2");
    const first = (await firstResponse.json()) as { items: EntryResponse[]; nextCursor: string };
    expect(first.items.map((item) => item.id)).toEqual(["entry_2", "entry_3"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const secondResponse = await apiRequest(
      "GET",
      `/api/friends/feed?limit=2&cursor=${encodeURIComponent(first.nextCursor)}`,
      "user_2",
    );
    const second = (await secondResponse.json()) as { items: EntryResponse[]; nextCursor: string | null };
    expect(second.items.map((item) => item.id)).toEqual(["entry_1"]);
    expect(second.nextCursor).toBeNull();
  });

  it("allows direct friend reads but keeps owner mutations and owner routes closed", async () => {
    await createEntryForUser(db, "user_1", entryInput("alice_private"));
    await grant("user_1", "bob");

    const friendRead = await apiRequest("GET", "/api/friends/entries/alice_private", "user_2");
    expect(friendRead.status).toBe(200);
    expect(((await friendRead.json()) as EntryResponse).authorUsername).toBe("alice");
    expect((await apiRequest("GET", "/api/friends/entries/alice_private", "user_3")).status).toBe(403);
    expect((await apiRequest("GET", "/api/entries/alice_private", "user_2")).status).toBe(403);
    expect((await apiRequest("PATCH", "/api/entries/alice_private", "user_2", { title: "Changed" })).status).toBe(403);
    expect((await apiRequest("DELETE", "/api/entries/alice_private", "user_2")).status).toBe(403);
  });

  it("authorizes friend images without making private images public", async () => {
    await createEntryForUser(db, "user_1", entryInput("alice_private"));
    const uploaded = await app.request(
      "http://localhost/api/entries/alice_private/attachments",
      {
        method: "POST",
        headers: { Authorization: "Bearer token_user_1", "Content-Type": WEBP_MEDIA_TYPE },
        body: TINY_WEBP,
      },
      ENV,
    );
    expect(uploaded.status).toBe(201);
    const attachment = (await uploaded.json()) as { id: string };
    await grant("user_1", "bob");

    const image = await apiRequest(
      "GET",
      `/api/friends/entries/alice_private/attachments/${attachment.id}`,
      "user_2",
    );
    expect(image.status).toBe(200);
    expect(image.headers.get("content-type")).toBe(WEBP_MEDIA_TYPE);
    expect(new Uint8Array(await image.arrayBuffer())).toEqual(TINY_WEBP);
    expect(
      (await apiRequest(
        "GET",
        `/api/friends/entries/alice_private/attachments/${attachment.id}`,
        "user_3",
      )).status,
    ).toBe(403);
    expect((await app.request("http://localhost/api/posts/alice_private/attachments/" + attachment.id, {}, ENV)).status).toBe(404);
  });
});

describe("disposable friends and expiry", () => {
  it("lets disposable principals grant and read each other's private entries", async () => {
    const alice = await createDisposable("disposable_alice");
    const bob = await createDisposable("disposable_bob");
    const created = await guestRequest("POST", "/api/entries", alice.token, {
      title: "Disposable private",
      body: "Only Bob was granted this",
    });
    expect(created.status).toBe(201);
    const entry = (await created.json()) as EntryResponse;

    const granted = await guestRequest("PUT", "/api/friends/grants/disposable_bob", alice.token);
    expect(granted.status).toBe(201);
    const feed = await guestRequest("GET", "/api/friends/feed", bob.token);
    const page = (await feed.json()) as { items: EntryResponse[] };
    expect(page.items.map((item) => item.id)).toEqual([entry.id]);
    expect(page.items[0]?.authorUsername).toBe("disposable_alice");
    expect(JSON.stringify(page)).not.toContain("ownerPrincipalId");
    expect(JSON.stringify(page)).not.toContain("clerkUserId");
  });

  it("burns an expired disposable author and removes their grants on a friend mention", async () => {
    const expired = await createDisposable("expired_friend");
    await guestRequest("POST", "/api/entries", expired.token, {
      title: "Expired private",
      body: "Must not be served",
    });
    expect((await guestRequest("PUT", "/api/friends/grants/alice", expired.token)).status).toBe(201);
    await db.update(principals)
      .set({ expiresAt: "2020-01-01T00:00:00.000Z" })
      .where(eq(principals.id, expired.principalId));

    const feed = await apiRequest("GET", "/api/friends/feed", "user_1");
    expect(feed.status).toBe(200);
    expect(((await feed.json()) as { items: EntryResponse[] }).items).toEqual([]);
    expect(await db.select().from(principals).where(eq(principals.id, expired.principalId))).toEqual([]);
    expect(await db.select().from(relationships)).toEqual([]);
  });

  it("keeps cursor pages living when expired authors span scans", async () => {
    for (let index = 0; index < 20; index += 1) {
      const id = `expired_${index}`;
      const createdAt = new Date(Date.UTC(2026, 1, 1, 0, 0, index)).toISOString();
      await db.insert(principals).values({
        id,
        kind: "disposable",
        username: `expired-${index}`,
        expiresAt: "2020-01-01T00:00:00.000Z",
        createdAt: NOW,
      });
      await db.insert(relationships).values({
        id: `grant_${index}`,
        fromPrincipalId: id,
        toPrincipalId: "user_1",
        kind: "friend",
        createdAt: NOW,
      });
      await createEntryForUser(db, id, entryInput(`expired_entry_${index}`, createdAt));
    }
    for (const [index, createdAt] of [
      "2026-01-03T00:00:00.000Z",
      "2026-01-02T00:00:00.000Z",
      "2026-01-01T00:00:00.000Z",
    ].entries()) {
      await createEntryForUser(db, "user_2", entryInput(`living_${index}`, createdAt));
    }
    expect((await grant("user_2", "alice")).status).toBe(201);

    let cursor: string | null = null;
    const pages: { items: EntryResponse[]; nextCursor: string | null }[] = [];
    do {
      const query = cursor ? `&cursor=${encodeURIComponent(cursor)}` : "";
      const response = await apiRequest("GET", `/api/friends/feed?limit=1${query}`, "user_1");
      expect(response.status).toBe(200);
      const page = (await response.json()) as { items: EntryResponse[]; nextCursor: string | null };
      pages.push(page);
      cursor = page.nextCursor;
    } while (cursor && pages.length < 10);

    expect(pages.length).toBeGreaterThan(1);
    expect(pages[0]?.items).toEqual([]);
    expect(pages.flatMap((page) => page.items.map((item) => item.id))).toEqual([
      "living_0",
      "living_1",
      "living_2",
    ]);
    for (let index = 0; index < 20; index += 1) {
      expect(await db.select().from(principals).where(eq(principals.id, `expired_${index}`))).toEqual([]);
    }
  });
});
