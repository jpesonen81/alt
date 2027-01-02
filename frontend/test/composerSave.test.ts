import { describe, expect, it } from "vitest";
import {
  composerCreateIdempotencyKey,
  composerSaveIsCurrent,
  snapshotComposerSave,
} from "../src/lib/composerSave";

function file(name: string): File {
  return new File(["x"], name, { type: "image/webp" });
}

describe("composer save snapshot", () => {
  it("copies pending files and removals so later picks cannot join the in-flight save", () => {
    const files = [file("a.webp")];
    const removals = ["att-1"];
    const snapshot = snapshotComposerSave({
      requestId: 1,
      identity: "demo",
      entryId: "post-a",
      idempotencyKey: "create-key",
      files,
      removals,
    });

    files.push(file("b.webp"));
    removals.push("att-2");

    expect(snapshot.files.map((item) => item.name)).toEqual(["a.webp"]);
    expect(snapshot.removals).toEqual(["att-1"]);
    expect(snapshot.idempotencyKey).toBe("create-key");
  });
});

describe("composer save generation", () => {
  const snapshot = snapshotComposerSave({
    requestId: 4,
    identity: "demo",
    entryId: "post-a",
    files: [file("a.webp")],
    removals: ["att-1"],
  });

  it("rejects a completion after the dialog was closed during the update", () => {
    expect(
      composerSaveIsCurrent(snapshot, {
        requestId: 5,
        identity: "demo",
        editingId: null,
      }),
    ).toBe(false);
  });

  it("rejects a completion after another post was reopened", () => {
    expect(
      composerSaveIsCurrent(snapshot, {
        requestId: 5,
        identity: "demo",
        editingId: "post-b",
      }),
    ).toBe(false);
  });

  it("applies the completion only while the same edit session is still open", () => {
    expect(
      composerSaveIsCurrent(snapshot, {
        requestId: 4,
        identity: "demo",
        editingId: "post-a",
      }),
    ).toBe(true);
  });

  it("rejects a completion after the session identity changed", () => {
    expect(
      composerSaveIsCurrent(snapshot, {
        requestId: 4,
        identity: "other",
        editingId: "post-a",
      }),
    ).toBe(false);
  });

  it("treats a create snapshot as current only while no edit is open", () => {
    const createSnapshot = snapshotComposerSave({
      requestId: 2,
      identity: "demo",
      entryId: null,
      files: [file("draft.webp")],
    });

    expect(
      composerSaveIsCurrent(createSnapshot, {
        requestId: 2,
        identity: "demo",
        editingId: null,
      }),
    ).toBe(true);
    expect(
      composerSaveIsCurrent(createSnapshot, {
        requestId: 2,
        identity: "demo",
        editingId: "post-b",
      }),
    ).toBe(false);
  });
});

describe("composer create idempotency keys", () => {
  it("reuses the key for identical fields and restores it after an edit is reverted", () => {
    const keys = new Map<string, string>();
    let next = 0;
    const generate = () => `key-${++next}`;
    const fields = {
      title: "Title",
      body: "Body",
      mood: null,
      visibility: "private",
    };

    expect(composerCreateIdempotencyKey(keys, fields, generate)).toBe("key-1");
    expect(composerCreateIdempotencyKey(keys, fields, generate)).toBe("key-1");
    expect(
      composerCreateIdempotencyKey(keys, { ...fields, title: "Edited" }, generate),
    ).toBe("key-2");
    expect(composerCreateIdempotencyKey(keys, fields, generate)).toBe("key-1");
  });

  it("generates a different key when showAuthor changes", () => {
    const keys = new Map<string, string>();
    let next = 0;
    const generate = () => `key-${++next}`;
    const fields = {
      title: "Title",
      body: "Body",
      mood: null,
      visibility: "public" as const,
      showAuthor: false,
    };

    expect(composerCreateIdempotencyKey(keys, fields, generate)).toBe("key-1");
    expect(
      composerCreateIdempotencyKey(keys, { ...fields, showAuthor: true }, generate),
    ).toBe("key-2");
  });
});
