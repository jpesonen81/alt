// @vitest-environment happy-dom
import { createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import FeedCard from "../src/FeedCard";
import PublicFeed from "../src/PublicFeed";
import PublicPostView from "../src/PublicPostView";
import DiaryFeed from "../src/DiaryFeed";
import type { Entry, PublicPost, PublicPostListResponse } from "../src/lib/api";
import { createMockApiClient } from "../src/lib/mockApi";

let dispose: (() => void) | undefined;

afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.innerHTML = "";
  document.head.innerHTML = "";
  document.title = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function waitFor(check: () => boolean, timeout = 1000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) {
      throw new Error(`Timed out waiting for DOM update: ${document.body.innerHTML}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function publicPost(id: string, title: string, publishedAt: string): PublicPost {
  return {
    id,
    title,
    body: title,
    mood: null,
    published_at: publishedAt,
    attachments: [],
  };
}

function renderDiaryFeed(
  api: ReturnType<typeof createMockApiClient>,
  patch: () => { id: string; generation: number } | null,
) {
  const root = document.createElement("div");
  document.body.append(root);
  dispose = render(
    () => (
      <DiaryFeed
        api={api}
        feed="public"
        identity="bob"
        entries={[]}
        entriesLoading={false}
        entriesLoadingMore={false}
        entriesError={null}
        entryNextCursor={null}
        onLoadMoreEntries={() => {}}
        friendEntries={[]}
        friendEntriesLoading={false}
        friendEntriesLoadingMore={false}
        friendEntriesError={null}
        friendNextCursor={null}
        onLoadMoreFriends={() => {}}
        refreshKey={0}
        publicPostPatch={patch()}
        saving={false}
        deletingIds={[]}
        onEdit={() => {}}
        onDelete={() => {}}
        onShare={() => {}}
      />
    ),
    root,
  );
  return root;
}

describe("DOM components in mock mode", () => {
  it("renders public feed cards with author labels and real post links", async () => {
    const api = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "dom-public-feed" });
    api.reset();
    await api.registerDisposableSession("bob", "pw");
    await api.createEntry({ title: "Hello", body: "World", visibility: "public" });
    const listPublicPosts = api.listPublicPosts.bind(api);
    api.listPublicPosts = async (options) => {
      const page = await listPublicPosts(options);
      return { ...page, items: page.items.map((post) => ({ ...post, author_label: "bob" })) };
    };

    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(() => <PublicFeed api={api} />, root);

    await waitFor(() => root.textContent?.includes("Hello") ?? false);
    expect(root.textContent).toContain("by bob");
    const link = root.querySelector<HTMLAnchorElement>("a[href^='/p/']");
    expect(link).not.toBeNull();
    expect(root.textContent).not.toContain("Could not");
  });

  it("keeps a loaded public post on refresh failure and restores robots metadata", async () => {
    const api = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "dom-public-post" });
    api.reset();
    await api.registerDisposableSession("bob", "pw");
    await api.createEntry({ title: "Shared", body: "Readable", visibility: "public" });
    const post = (await api.listPublicPosts()).items[0]!;

    const [refreshKey, setRefreshKey] = createSignal(0);
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => <PublicPostView api={api} id={post.id} refreshKey={refreshKey()} />,
      root,
    );

    await waitFor(() => root.textContent?.includes("Shared") ?? false);
    const refresh = vi.spyOn(api, "getPublicPost").mockRejectedValueOnce(new Error("offline"));
    setRefreshKey(1);
    await waitFor(() => root.textContent?.includes("could not be refreshed") ?? false);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(root.textContent).toContain("Shared");
    expect(document.title).toBe("Shared — munjuttu");
    expect(document.head.querySelector('meta[name="robots"]')?.getAttribute("content")).toBe(
      "noindex, nofollow",
    );

    dispose();
    dispose = undefined;
    expect(document.title).toBe("");
    expect(document.head.querySelector('meta[name="robots"]')).toBeNull();
  });

  it("shows a busy delete state and disables conflicting owner actions", async () => {
    const api = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "dom-delete-busy" });
    const entry: Entry = {
      id: "entry-1",
      title: "Busy entry",
      body: "Body",
      mood: null,
      visibility: "private",
      published_at: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
      attachments: [],
    };
    const root = document.createElement("div");
    document.body.append(root);
    dispose = render(
      () => (
        <FeedCard
          id="entry-entry-1"
          item={{ kind: "entry", entry, own: true }}
          api={api}
          identity="bob"
          saving={false}
          deleting={true}
          onEdit={() => {}}
          onDelete={() => {}}
          onShare={() => {}}
        />
      ),
      root,
    );

    const buttons = [...root.querySelectorAll<HTMLButtonElement>("button")];
    const edit = buttons.find((button) => button.textContent === "Edit");
    const remove = buttons.find((button) => button.textContent?.startsWith("Deleting"));
    expect(edit?.disabled).toBe(true);
    expect(remove?.disabled).toBe(true);
    expect(remove?.textContent).toBe("Deleting…");
  });

  it("adds a newly public post when its patch arrives", async () => {
    const api = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "dom-public-patch" });
    api.reset();
    await api.registerDisposableSession("bob", "pw");
    const [patch, setPatch] = createSignal<{ id: string; generation: number } | null>(null);
    const root = renderDiaryFeed(api, patch);

    await waitFor(() => root.textContent?.includes("No public posts yet") ?? false);
    const created = await api.createEntry({
      title: "Newly public",
      body: "Visible after the patch",
      visibility: "public",
    });
    setPatch({ id: created.id, generation: 1 });
    await waitFor(() => root.textContent?.includes("Newly public") ?? false);
  });

  it("keeps a patched post when an earlier collection request finishes", async () => {
    const api = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "dom-public-race" });
    api.reset();
    await api.registerDisposableSession("bob", "pw");
    let resolveList!: (value: PublicPostListResponse) => void;
    const pending = new Promise<PublicPostListResponse>((resolve) => {
      resolveList = resolve;
    });
    vi.spyOn(api, "listPublicPosts").mockReturnValue(pending);
    const [patch, setPatch] = createSignal<{ id: string; generation: number } | null>(null);
    const root = renderDiaryFeed(api, patch);

    const created = await api.createEntry({
      title: "Newly public",
      body: "Survives the collection response",
      visibility: "public",
    });
    setPatch({ id: created.id, generation: 1 });
    await waitFor(() => root.textContent?.includes("Newly public") ?? false);
    resolveList({ items: [], nextCursor: null });
    await waitFor(() => !root.textContent?.includes("Loading posts") ?? false);
    expect(root.textContent).toContain("Newly public");
  });

  it("does not insert an older post beyond the loaded cursor", async () => {
    const api = createMockApiClient({ latencyMs: 0, seed: false, storageKey: "dom-public-cursor" });
    api.reset();
    await api.registerDisposableSession("bob", "pw");
    const loaded = publicPost("loaded", "Loaded", "2026-01-02T00:00:00.000Z");
    vi.spyOn(api, "listPublicPosts").mockResolvedValue({ items: [loaded], nextCursor: "next" });
    const older = publicPost("older", "Older unloaded", "2025-01-01T00:00:00.000Z");
    const getPost = vi.spyOn(api, "getPublicPost").mockResolvedValue(older);
    const [patch, setPatch] = createSignal<{ id: string; generation: number } | null>(null);
    const root = renderDiaryFeed(api, patch);

    await waitFor(() => root.textContent?.includes("Loaded") ?? false);
    setPatch({ id: "older", generation: 1 });
    await waitFor(() => getPost.mock.calls.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(root.textContent).not.toContain("Older unloaded");
  });
});
