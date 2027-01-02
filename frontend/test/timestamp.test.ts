import { describe, expect, it } from "vitest";
import { formatEntryTimestamp } from "../src/lib/timestamp";

describe("formatEntryTimestamp", () => {
  // Use local time to avoid timezone-dependent test failures.
  const now = new Date(2027, 0, 2, 15, 0, 0); // Jan 2, 2027, 15:00 local

  it("shows relative time for entries less than 1 minute old", () => {
    const entry = new Date(now.getTime() - 30_000);
    expect(formatEntryTimestamp(entry.toISOString(), now)).toBe("30 seconds ago");
  });

  it("shows relative minutes for entries less than 1 hour old", () => {
    const entry = new Date(now.getTime() - 5 * 60_000);
    expect(formatEntryTimestamp(entry.toISOString(), now)).toBe("5 minutes ago");

    const entry59 = new Date(now.getTime() - 59 * 60_000);
    expect(formatEntryTimestamp(entry59.toISOString(), now)).toBe("59 minutes ago");
  });

  it("shows time only for entries from today that are >= 1 hour old", () => {
    const entry = new Date(2027, 0, 2, 13, 30, 0); // Same day, 13:30 local
    const result = formatEntryTimestamp(entry.toISOString(), now);
    expect(result).toMatch(/^\d{2}:\d{2}$/);
  });

  it("shows date and time for entries from a different day, same year", () => {
    const entry = new Date(2027, 0, 1, 14, 30, 0); // Jan 1, 2027
    const result = formatEntryTimestamp(entry.toISOString(), now);
    expect(result).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2}$/);
  });

  it("shows year for entries from a different year", () => {
    const entry = new Date(2026, 0, 2, 14, 30, 0); // Jan 2, 2026
    const result = formatEntryTimestamp(entry.toISOString(), now);
    expect(result).toMatch(/^[A-Z][a-z]{2} \d{1,2}, \d{4}, \d{2}:\d{2}$/);
  });

  it("shows absolute time for future dates (clock skew)", () => {
    const entry = new Date(now.getTime() + 2 * 60 * 60_000); // 2 hours in future
    const result = formatEntryTimestamp(entry.toISOString(), now);
    // Should not show a countdown like "in 2 hours"
    expect(result).not.toMatch(/in \d+/);
    expect(result).toMatch(/^\d{2}:\d{2}$|^[A-Z][a-z]{2} \d{1,2}, \d{2}:\d{2}$/);
  });

  it("returns the original value for invalid dates", () => {
    expect(formatEntryTimestamp("not-a-date", now)).toBe("not-a-date");
  });
});
