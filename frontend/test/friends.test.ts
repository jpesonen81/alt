import { afterEach, describe, expect, it, vi } from "vitest";
import { createApiClient, type Entry } from "../src/lib/api";
import { makeOwnFeedItems } from "../src/lib/feed";
import { createMockApiClient } from "../src/lib/mockApi";

function entry(
  id: string,
  visibility: Entry["visibility"] = "private",
  authorUsername?: string,
  createdAt = "2026-01-01T00:00:00.000Z",
): Entry {
  return {
    id,
    title: id,
    body: id,
    mood: null,
    visibility,
    published_at: visibility === "public" ? createdAt : null,
    created_at: createdAt,
    updated_at: createdAt,
    attachments: [],
    ...(authorUsername ? { authorUsername } : {}),
  };
}

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("friend API client", () => {
  it("uses authenticated friend routes and maps author usernames without owner IDs", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/api/friends")) {
        return json({ outgoing: [], incoming: [{ username: "alice" }] });
      }
      if (url.includes("/api/friends/feed")) {
        return json({
          items: [{
            id: "friend-private",
            title: "Friend private",
            body: "Body",
            mood: null,
            visibility: "private",
            publishedAt: null,
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z",
            authorUsername: "alice",
            attachments: [],
          }],
          nextCursor: null,
        });
      }
      if (url.includes("/api/friends/grants/")) {
        return json({ username: "bob" }, init?.method === "PUT" ? 201 : 200);
      }
      return new Response(null, { status: 204 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const client = createApiClient({
      baseUrl: "https://api.example",
      getToken: async () => "token_test",
    });

    expect(await client.listFriends()).toEqual({ outgoing: [], incoming: [{ username: "alice" }] });
    expect(await client.grantFriend("Bob")).toEqual({ username: "bob" });
    const feed = await client.listFriendEntries({ limit: 2, cursor: "next" });
    expect(feed.items[0]?.authorUsername).toBe("alice");
    expect(JSON.stringify(feed)).not.toContain("ownerPrincipalId");
    expect(JSON.stringify(feed)).not.toContain("clerkUserId");
    await client.revokeFriend("bob");

    const grantCall = fetchMock.mock.calls.find(([input]) => String(input).includes("/api/friends/grants/"));
    expect(grantCall?.[1]?.headers).toMatchObject({ Authorization: "Bearer token_test" });
    expect(String(feed.items[0]?.id)).toBe("friend-private");
  });
});

describe("mock friends and Own feed", () => {
  it("keeps incoming and outgoing grants independent and friend rows out of own/public storage", async () => {
    const client = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "friends-mock-test" });
    client.seedIncomingFriend("alice", [
      entry("friend-private", "private", "alice"),
      entry("friend-public", "public", "alice"),
    ]);

    expect(await client.listFriends()).toEqual({
      outgoing: [],
      incoming: [{ username: "alice" }],
    });
    expect((await client.listFriendEntries()).items.map((item) => item.id)).toEqual(["friend-private"]);
    expect((await client.listEntries()).items).toEqual([]);
    expect((await client.listPublicPosts()).items).toEqual([]);

    await expect(client.grantFriend("nobody")).rejects.toMatchObject({ code: "not_found" });
    await client.grantFriend("Alice");
    expect(await client.listFriends()).toEqual({
      outgoing: [{ username: "alice" }],
      incoming: [{ username: "alice" }],
    });
    expect((await client.listFriendEntries()).items.map((item) => item.id)).toEqual(["friend-private"]);
    await client.revokeFriend("alice");
    expect((await client.listFriends()).outgoing).toEqual([]);
    expect((await client.listFriends()).incoming).toEqual([{ username: "alice" }]);
  });

  it("follows mock friend cursors without repeating rows", async () => {
    const client = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "friends-pages-test" });
    client.seedIncomingFriend("alice", [
      entry("friend-old", "private", "alice", "2026-01-01T00:00:00.000Z"),
      entry("friend-new", "private", "alice", "2026-01-03T00:00:00.000Z"),
      entry("friend-middle", "private", "alice", "2026-01-02T00:00:00.000Z"),
    ]);

    const first = await client.listFriendEntries({ limit: 2 });
    expect(first.items.map((item) => item.id)).toEqual(["friend-new", "friend-middle"]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await client.listFriendEntries({ limit: 2, cursor: first.nextCursor! });
    expect(second.items.map((item) => item.id)).toEqual(["friend-old"]);
    expect(second.nextCursor).toBeNull();
  });

  it("persists mock accounts without plaintext passwords and validates grant targets", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value); },
      removeItem: (key: string) => { storage.delete(key); },
    });
    const first = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "persisted-mock-test" });
    await first.registerDisposableSession("bob", "secret-word");
    first.seedIncomingFriend("alice", [entry("friend-persisted", "private", "alice")]);
    const saved = [...storage.values()].join("\n");
    expect(saved).not.toContain("secret-word");

    const reloaded = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "persisted-mock-test" });
    expect(await reloaded.getAccount()).toMatchObject({ username: "bob", kind: "disposable" });
    expect((await reloaded.listFriendEntries()).items.map((item) => item.id)).toEqual(["friend-persisted"]);
    await expect(reloaded.loginDisposableSession("bob", "wrong-password")).rejects.toMatchObject({
      code: "unauthorized",
    });
    expect(await reloaded.loginDisposableSession("bob", "secret-word")).toMatchObject({ username: "bob" });
    await expect(reloaded.grantFriend("bob")).rejects.toMatchObject({ code: "validation_error" });
    await expect(reloaded.grantFriend("nobody")).rejects.toMatchObject({ code: "not_found" });
  });

  it("merges own and incoming friend entries newest-first without duplicates", () => {
    const own = entry("own", "private", undefined, "2026-01-02T00:00:00.000Z");
    const friend = entry("friend", "private", "alice", "2026-01-03T00:00:00.000Z");
    const items = makeOwnFeedItems([own], [friend, own]);

    expect(items.map((item) => item.kind === "entry" ? item.entry.id : item.post.id)).toEqual([
      "friend",
      "own",
    ]);
    expect(items[0]).toMatchObject({ kind: "entry", entry: { authorUsername: "alice" } });
  });
});
