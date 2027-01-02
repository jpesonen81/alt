import { describe, expect, it } from "vitest";
import { formatEntryTimestamp } from "../src/lib/timestamp";

describe("formatEntryTimestamp", () => {
  const now = new Date("2027-01-02T15:00:00Z");

  it("shows relative time for entries less than 1 minute old", () => {
    const entry = new Date(now.getTime() - 30_000).toISOString();
    expect(formatEntryTimestamp(entry, now)).toBe("30 seconds ago");
  });

  it("shows relative minutes for entries less than 1 hour old", () => {
    const entry = new Date(now.getTime() - 5 * 60_000).toISOString();
    expect(formatEntryTimestamp(entry, now)).toBe("5 minutes ago");

    const entry59 = new Date(now.getTime() - 59 * 60_000).toISOString();
    expect(formatEntryTimestamp(entry59, now)).toBe("59 minutes ago");
  });

  it("shows time only for entries from today that are >= 1 hour old", () => {
    const entry = new Date("2027-01-02T13:30:00Z").toISOString();
    const result = formatEntryTimestamp(entry, now);
    // Should contain HH:mm format
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });

  it("shows date and time for entries from a different day", () => {
    const entry = new Date("2027-01-01T14:30:00Z").toISOString();
    const result = formatEntryTimestamp(entry, now);
    // Should contain month, day, and time
    expect(result).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2}$/);
  });

  it("returns the original value for invalid dates", () => {
    expect(formatEntryTimestamp("not-a-date", now)).toBe("not-a-date");
  });
});
