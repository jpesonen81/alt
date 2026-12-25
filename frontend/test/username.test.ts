import { describe, expect, it } from "vitest";
import {
  generateDisposablePassword,
  generateDisposableUsername,
  isValidUsername,
  normalizeUsername,
  recommendLinkedUsername,
  remainingStreetLabel,
  sanitizeUsernameSource,
} from "../src/lib/username";

describe("usernames", () => {
  it("accepts living street-style names", () => {
    expect(isValidUsername("bakaneko")).toBe(true);
    expect(isValidUsername("misty-mink-14")).toBe(true);
    expect(isValidUsername("ab")).toBe(false);
    expect(isValidUsername("BakaNeko")).toBe(false);
    expect(isValidUsername("anonymous")).toBe(false);
  });

  it("derives linked recommendations from handle, name, then email", () => {
    expect(recommendLinkedUsername({ username: "jpesonen81" })).toBe("jpesonen81");
    expect(recommendLinkedUsername({ firstName: "Ada", lastName: "Lovelace" })).toBe("adalovelace");
    expect(recommendLinkedUsername({ email: "Ada.Lovelace+clerk_test@example.com" })).toBe(
      "ada-lovelace-clerk_test",
    );
    expect(sanitizeUsernameSource("+++")).toBeNull();
    expect(normalizeUsername("  Bakaneko ")).toBe("bakaneko");
  });

  it("generates editable disposable credentials with valid shapes", () => {
    const username = generateDisposableUsername();
    const password = generateDisposablePassword();
    expect(isValidUsername(username)).toBe(true);
    expect(password.length).toBeGreaterThanOrEqual(8);
    expect(password).not.toContain("=");
  });

  it("labels remaining street days without deleting", () => {
    const inTwoDays = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString();
    expect(remainingStreetLabel(inTwoDays)).toBe("2 days left on this nickname.");
    expect(remainingStreetLabel(null)).toBeNull();
  });
});
