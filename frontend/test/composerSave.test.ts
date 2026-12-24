import { describe, expect, it } from "vitest";
import { composerSaveIsCurrent, snapshotComposerSave } from "../src/lib/composerSave";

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
      files,
      removals,
    });

    files.push(file("b.webp"));
    removals.push("att-2");

    expect(snapshot.files.map((item) => item.name)).toEqual(["a.webp"]);
    expect(snapshot.removals).toEqual(["att-1"]);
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
