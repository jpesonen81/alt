import { describe, expect, it } from "vitest";
import { isUniqueConstraintError } from "../src/lib/schemaErrors";

describe("isUniqueConstraintError", () => {
  it("walks drizzle 1.x cause chains for UNIQUE failures", () => {
    const error = new Error("Failed query: insert into `principals`");
    error.cause = new Error("UNIQUE constraint failed: principals.username");
    expect(isUniqueConstraintError(error)).toBe(true);
    expect(isUniqueConstraintError(new Error("Failed query: insert into `principals`"))).toBe(false);
  });
});
