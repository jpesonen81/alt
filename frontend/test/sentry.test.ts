import { describe, expect, it } from "vitest";
import { scrubSentryValue } from "../src/lib/sentry";

describe("sentry scrubbing", () => {
  it("filters sensitive keys, tokens, emails, and deep values", () => {
    const deep: Record<string, unknown> = {};
    let current = deep;
    for (let index = 0; index < 15; index += 1) {
      const next: Record<string, unknown> = {};
      current.next = next;
      current = next;
    }

    const scrubbed = scrubSentryValue({
      title: "A private title",
      body: "A private body",
      clerkUserId: "user_123",
      ownerPrincipalId: "principal_123",
      sessionId: "session_123",
      idempotencyKey: "key_123",
      detail: "Bearer abc.def mnj_anon_secret123 eyJhbGciOi.eyJzdWIi.sig user@example.com",
      nested: { cookie: "sid=secret", ok: "visible" },
      deep,
    }) as Record<string, unknown>;

    expect(scrubbed.title).toBe("[Filtered]");
    expect(scrubbed.body).toBe("[Filtered]");
    expect(scrubbed.clerkUserId).toBe("[Filtered]");
    expect(scrubbed.ownerPrincipalId).toBe("[Filtered]");
    expect(scrubbed.sessionId).toBe("[Filtered]");
    expect(scrubbed.idempotencyKey).toBe("[Filtered]");
    expect(scrubbed.detail).not.toContain("mnj_anon_secret123");
    expect(scrubbed.detail).not.toContain("user@example.com");
    expect(scrubbed.detail).not.toContain("abc.def");
    expect(scrubbed.nested).toEqual({ cookie: "[Filtered]", ok: "visible" });
    expect(JSON.stringify(scrubbed)).toContain("[Truncated]");
  });
});
