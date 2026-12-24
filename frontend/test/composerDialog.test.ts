import { describe, expect, it } from "vitest";
import { isComposerBackdropClick } from "../src/lib/composerDialog";

const dialog = {};
const panel = {};
const rect = { left: 100, right: 500, top: 80, bottom: 640 };
const fullscreen = { left: 0, right: 390, top: 0, bottom: 844 };

describe("composer light-dismiss", () => {
  it("closes only when the click lands outside the dialog box", () => {
    expect(
      isComposerBackdropClick(
        { target: dialog, currentTarget: dialog, clientX: 40, clientY: 300 },
        rect,
      ),
    ).toBe(true);
  });

  it("keeps the dialog open when the click is on the dialog padding", () => {
    expect(
      isComposerBackdropClick(
        { target: dialog, currentTarget: dialog, clientX: 120, clientY: 100 },
        rect,
      ),
    ).toBe(false);
  });

  it("keeps the dialog open when the click is on the panel", () => {
    expect(
      isComposerBackdropClick(
        { target: panel, currentTarget: dialog, clientX: 40, clientY: 300 },
        rect,
      ),
    ).toBe(false);
  });

  it("skips light-dismiss on the full-screen layout", () => {
    expect(
      isComposerBackdropClick(
        { target: dialog, currentTarget: dialog, clientX: 12, clientY: 20 },
        fullscreen,
      ),
    ).toBe(false);
  });
});
