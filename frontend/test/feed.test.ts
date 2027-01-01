import { describe, expect, it } from "vitest";
import type { Entry, PublicPost } from "../src/lib/api";
import { dedupeEntriesById, feedItemId, makeSignedInFeedItems } from "../src/lib/feed";

function entry(id: string, visibility: Entry["visibility"]): Entry {
  return {
    id,
    title: id,
    body: id,
    mood: null,
    visibility,
    published_at: visibility === "public" ? "2026-01-01T00:00:00.000Z" : null,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    attachments: [],
  };
}

function post(id: string): PublicPost {
  return {
    id,
    title: id,
    body: id,
    mood: null,
    published_at: "2026-01-01T00:00:00.000Z",
    attachments: [],
  };
}

describe("signed-in diary feed", () => {
  it("interleaves all owner entries without duplicating API rows", () => {
    const items = makeSignedInFeedItems(
      [entry("own-public", "public"), entry("own-private", "private")],
      [post("other"), post("own-public")],
      () => 0,
    );

    expect(items.map((item) => item.kind === "entry" ? item.entry.id : item.post.id)).toEqual([
      "own-public",
      "own-private",
      "other",
    ]);
  });

  it("removes duplicate owner rows by id", () => {
    const first = { ...entry("same", "private"), title: "first" };
    const duplicate = { ...entry("same", "private"), title: "duplicate" };
    expect(dedupeEntriesById([first, duplicate]).map((item) => item.title)).toEqual(["first"]);
    const items = makeSignedInFeedItems([first, duplicate], [], () => 0);
    expect(items).toHaveLength(1);
    expect(items[0]?.kind === "entry" && items[0].entry.title).toBe("first");
  });

  it("keeps owner entries even when the public page omits them", () => {
    const items = makeSignedInFeedItems([entry("own-public", "public")], [post("other")], () => 0.5);
    expect(items).toHaveLength(2);
    expect(items.some((item) => item.kind === "entry" && item.entry.id === "own-public")).toBe(true);
  });

  it("keeps already-shown rows in place when the public page grows", () => {
    const first = makeSignedInFeedItems([entry("own", "private")], [post("a")], () => 0);
    const second = makeSignedInFeedItems(
      [entry("own", "private")],
      [post("a"), post("b")],
      () => 0.9,
      first,
    );
    expect(second.map(feedItemId)).toEqual(["own", "a", "b"]);
  });

  it("updates owner content without moving rows", () => {
    const first = makeSignedInFeedItems([entry("own", "private")], [post("a")], () => 0);
    const updated = { ...entry("own", "private"), title: "changed" };
    const second = makeSignedInFeedItems([updated], [post("a")], () => 0.99, first);
    expect(second.map(feedItemId)).toEqual(first.map(feedItemId));
    expect(second[0]?.kind === "entry" && second[0].entry.title).toBe("changed");
  });

  it("places a prioritized new post by date without moving shown rows", () => {
    const first = makeSignedInFeedItems([], [post("a")], () => 0);
    const newer = { ...post("new"), published_at: "2026-01-02T00:00:00.000Z" };
    const second = makeSignedInFeedItems([], [newer, post("a")], () => 0, first, ["new"]);
    expect(second.map(feedItemId)).toEqual(["new", "a"]);
  });
});
