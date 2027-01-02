import { describe, expect, it, vi } from "vitest";
import { ApiError, createApiClient } from "../src/lib/api";
import { createMockApiClient } from "../src/lib/mockApi";

describe("public feed and disposable registration clients", () => {
  it("keeps mock public listings sanitized and supports chosen credentials", async () => {
    const client = createMockApiClient({ latencyMs: 0, seed: true });
    const privateEntries = await client.listEntries();
    const expectedIds = privateEntries.items
      .filter((entry) => entry.visibility === "public")
      .map((entry) => entry.id);
    const page = await client.listPublicPosts();
    expect(page.items.map((post) => post.id)).toEqual(expectedIds);
    expect(JSON.stringify(page)).not.toContain("visibility");
    expect(JSON.stringify(page)).not.toContain("ownerPrincipalId");

    const registered = await client.registerDisposableSession("Chosen_Name", "correct-horse");
    expect(registered.username).toBe("chosen_name");
    expect(registered).not.toHaveProperty("password");
    await expect(client.registerDisposableSession("chosen_name", "another-password")).rejects.toMatchObject({
      code: "conflict",
    });

    const login = await client.loginDisposableSession("chosen_name", "correct-horse");
    expect(login.token).toEqual(expect.any(String));

    const short = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "munjuttu.mock.short-password" });
    await expect(short.registerDisposableSession("tiny_pw", "x")).resolves.toMatchObject({ username: "tiny_pw" });
    await expect(short.loginDisposableSession("tiny_pw", "x")).resolves.toMatchObject({ username: "tiny_pw" });
    const empty = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "munjuttu.mock.empty-password" });
    const emptyRegistered = await empty.registerDisposableSession("empty_pw", "");
    expect(emptyRegistered).toMatchObject({ username: "empty_pw" });
    expect(emptyRegistered).not.toHaveProperty("password");
    await expect(empty.loginDisposableSession("empty_pw", "")).rejects.toMatchObject({
      code: "unauthorized",
    });
  });

  it("keeps public author identity hidden unless the owner opts in", async () => {
    const client = createMockApiClient({
      latencyMs: 0,
      seed: false,
      storageKey: "munjuttu.mock.author-disclosure",
    });
    await client.registerDisposableSession("alice", "pw");
    await client.createEntry({ title: "Private name", body: "Public", visibility: "public" });
    const hidden = (await client.listPublicPosts()).items[0]!;
    expect(hidden).not.toHaveProperty("authorUsername");

    await client.createEntry({
      title: "Visible name",
      body: "Public by choice",
      visibility: "public",
      showAuthor: true,
    });
    const visible = (await client.listPublicPosts()).items.find((post) => post.title === "Visible name");
    expect(visible?.authorUsername).toBe("alice");
    expect(JSON.stringify(visible)).not.toContain("ownerPrincipalId");
  });

  it("sends the public author opt-in using the Worker camelCase contract", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) =>
      new Response(JSON.stringify({
        id: "entry-1",
        title: "Named",
        body: "Public",
        mood: null,
        visibility: "public",
        showAuthor: true,
        publishedAt: "2026-01-01T00:00:00.000Z",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        attachments: [],
      }), { status: 201 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const client = createApiClient({
        baseUrl: "https://api.example",
        getToken: async () => "token_test",
      });
      const entry = await client.createEntry({
        title: "Named",
        body: "Public",
        visibility: "public",
        showAuthor: true,
      });
      expect(entry.show_author).toBe(true);
      expect(JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body))).toMatchObject({
        showAuthor: true,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends both verified credentials in separate account-link headers", async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({
        username: "chosen_name",
        kind: "linked",
        accountExpiresAt: null,
        needsUsername: false,
      }), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const getToken = vi.fn(async () => "active-session");
      const client = createApiClient({ baseUrl: "https://api.example", getToken });
      await expect(
        client.linkDisposableAccount("clerk.jwt", "mnj_anon_disposable"),
      ).resolves.toMatchObject({ kind: "linked", username: "chosen_name" });

      const request = fetchMock.mock.calls[0]?.[1];
      const headers = new Headers(request?.headers);
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe("https://api.example/api/me/link");
      expect(headers.get("Authorization")).toBe("Bearer clerk.jwt");
      expect(headers.get("X-Disposable-Session")).toBe("mnj_anon_disposable");
      expect(request?.body).toBeUndefined();
      expect(getToken).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("uses the Worker default page size for mock owner entries", async () => {
    const client = createMockApiClient({
      latencyMs: 0,
      seed: false,
      storageKey: "munjuttu.mock.owner-page-size",
    });
    client.reset();
    for (let index = 0; index < 21; index += 1) {
      await client.createEntry({ title: `Entry ${index}`, body: "Body" });
    }
    const first = await client.listEntries();
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).toEqual("20");
  });

  it("burns an expired mock disposable account before listing public posts", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
    const client = createMockApiClient({
      latencyMs: 0,
      seed: false,
      storageKey: "munjuttu.mock.expired-feed",
    });
    await client.registerDisposableSession("gone_soon", "x");
    await client.createEntry({ title: "Soon gone", body: "Public corpse", visibility: "public" });
    expect((await client.listPublicPosts()).items).toHaveLength(1);

    vi.setSystemTime(new Date("2027-01-02T00:00:00Z"));
    try {
      await expect(client.listPublicPosts()).resolves.toEqual({ items: [], nextCursor: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses unauthenticated requests for public reads and registration", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/api/posts?")) {
        return new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 });
      }
      return new Response(JSON.stringify({
        token: "mnj_anon_test",
        sessionId: "session-test",
        expiresAt: new Date(Date.now() + 1000).toISOString(),
        accountExpiresAt: new Date(Date.now() + 1000).toISOString(),
        username: "chosen_name",
      }), { status: 201 });
    });
    vi.stubGlobal("fetch", fetchMock);
    const getToken = vi.fn(async () => "should-not-be-used");
    const client = createApiClient({ baseUrl: "https://api.example", getToken });

    await client.listPublicPosts({ limit: 2, cursor: "next" });
    await client.registerDisposableSession("chosen_name", "correct-horse");
    expect(getToken).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]?.[1]?.headers).not.toHaveProperty("Authorization");
    expect(fetchMock.mock.calls[1]?.[1]?.headers).not.toHaveProperty("Authorization");
    vi.unstubAllGlobals();
  });

  it("forwards owner entry cursors", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ items: [], nextCursor: null }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const client = createApiClient({
        baseUrl: "https://api.example",
        getToken: async () => "token_test",
      });
      await client.listEntries({ limit: 2, cursor: "next cursor" });
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
        "https://api.example/api/entries?limit=2&cursor=next+cursor",
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("notifies on 401 only for authenticated requests", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      error: { code: "unauthorized", message: "Invalid token." },
    }), { status: 401 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const onUnauthorized = vi.fn();
      const client = createApiClient({
        baseUrl: "https://api.example",
        getToken: async () => "token_test",
        onUnauthorized,
      });
      await expect(client.listPublicPosts()).rejects.toMatchObject({ code: "unauthorized" });
      expect(onUnauthorized).not.toHaveBeenCalled();
      await expect(client.listEntries()).rejects.toMatchObject({ code: "unauthorized" });
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(onUnauthorized).toHaveBeenLastCalledWith("token_test");
      await expect(client.exportDiary()).rejects.toMatchObject({ code: "unauthorized" });
      expect(onUnauthorized).toHaveBeenCalledTimes(2);
      expect(onUnauthorized).toHaveBeenLastCalledWith("token_test");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("surfaces registration conflicts as ApiError", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      error: { code: "conflict", message: "Username is already taken." },
    }), { status: 409 })));
    const client = createApiClient({ getToken: async () => null });
    await expect(client.registerDisposableSession("chosen_name", "correct-horse")).rejects.toEqual(
      expect.objectContaining<Partial<ApiError>>({ status: 409, code: "conflict" }),
    );
    vi.unstubAllGlobals();
  });
});
