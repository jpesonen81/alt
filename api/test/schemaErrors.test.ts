import { describe, expect, it } from "vitest";
import { isDatabaseBusyError, isUniqueConstraintError } from "../src/lib/schemaErrors";

describe("isUniqueConstraintError", () => {
  it("walks drizzle 1.x cause chains for UNIQUE failures", () => {
    const error = new Error("Failed query: insert into `principals`");
    error.cause = new Error("UNIQUE constraint failed: principals.username");
    expect(isUniqueConstraintError(error)).toBe(true);
    expect(isUniqueConstraintError(new Error("Failed query: insert into `principals`"))).toBe(false);
  });
});

describe("isDatabaseBusyError", () => {
  it("recognizes libSQL lock and busy failures", () => {
    expect(isDatabaseBusyError(new Error("database is locked"))).toBe(true);
    expect(isDatabaseBusyError(new Error("SQLITE_BUSY"))).toBe(true);
    expect(isDatabaseBusyError(new Error("database down"))).toBe(false);
  });
});
