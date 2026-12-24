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
