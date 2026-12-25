import { describe, expect, it } from "vitest";
import {
  generateStreetUsername,
  isValidUsername,
  nextUsernameCandidate,
  normalizeUsername,
  recommendLinkedUsername,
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

  it("generates unique-looking random creds names", () => {
    const name = generateStreetUsername();
    expect(isValidUsername(name)).toBe(true);
    expect(nextUsernameCandidate("bakaneko", 1)).toBe("bakaneko-2");
  });
});
