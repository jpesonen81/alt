import { describe, expect, it } from "vitest";
import type { Entry, PublicPost } from "../src/lib/api";
import { makeSignedInFeedItems } from "../src/lib/feed";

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

  it("keeps owner entries even when the public page omits them", () => {
    const items = makeSignedInFeedItems([entry("own-public", "public")], [post("other")], () => 0.5);
    expect(items).toHaveLength(2);
    expect(items.some((item) => item.kind === "entry" && item.entry.id === "own-public")).toBe(true);
  });
});
