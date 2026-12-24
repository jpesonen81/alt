import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isWebpBytes } from "../src/lib/webp";
import {
  apiBaseUrl,
  assertDevelopmentClerkKey,
  assertSeedTargetAllowed,
  parseSeedArgs,
  sentryEnvironmentForTarget,
} from "../scripts/lib/seed-env";
import {
  formatPostLine,
  formatSentryLine,
  isLiveRequestId,
  newLiveRequestId,
  parseSentryLogRow,
  sentryLogsQueryUrl,
} from "../scripts/lib/seed-sentry-logs";
import {
  ENTRIES_PER_USER,
  fixturesForUser,
  isSeedEntryId,
  seedAttachmentId,
  seedEntryId,
} from "../scripts/lib/seed-content";
import { seedUserEmail, seedUserSpecs, seedUsername } from "../scripts/lib/seed-users";

describe("seed CLI", () => {
  it("defaults to the local target", () => {
    expect(parseSeedArgs([])).toMatchObject({
      target: "local",
      confirm: false,
      reset: false,
      dryRun: false,
    });
  });

  it("requires --confirm before writing the testing stack", () => {
    expect(() => assertSeedTargetAllowed(parseSeedArgs(["--target", "testing"]))).toThrow(
      /--confirm/,
    );
    expect(() =>
      assertSeedTargetAllowed(parseSeedArgs(["--target", "testing", "--confirm"])),
    ).not.toThrow();
  });

  it("refuses a Clerk production secret", () => {
    expect(() => assertDevelopmentClerkKey("sk_live_example")).toThrow(/production/);
    expect(() => assertDevelopmentClerkKey("sk_test_example")).not.toThrow();
  });

  it("chooses local and testing API origins", () => {
    expect(apiBaseUrl("local")).toBe("http://localhost:5173");
    expect(apiBaseUrl("testing")).toBe("https://munjuttu-api.munjuttu.workers.dev");
  });

  it("maps seed targets to Sentry environments", () => {
    expect(sentryEnvironmentForTarget("local")).toBe("development");
    expect(sentryEnvironmentForTarget("testing")).toBe("testing");
  });
});

describe("live seed correlation", () => {
  it("generates Worker-safe request IDs", () => {
    const requestId = newLiveRequestId();
    expect(isLiveRequestId(requestId)).toBe(true);
    expect(requestId.startsWith("seedlive-")).toBe(true);
    expect(isLiveRequestId("req root/injected")).toBe(false);
  });

  it("builds a Sentry logs query for the API environment", () => {
    const url = sentryLogsQueryUrl({
      environment: "testing",
      startIso: "2026-12-24T09:00:00.000Z",
      endIso: "2026-12-24T09:15:00.000Z",
    });
    expect(url).toContain("dataset=logs");
    expect(url).toContain("project=munjuttu");
    expect(url).toContain("start=2026-12-24T09%3A00%3A00.000Z");
    expect(url).toContain("end=2026-12-24T09%3A15%3A00.000Z");
    expect(url).toContain("query=service%3Aapi+environment%3Atesting");
    expect(url).toContain("field=requestId");
    expect(url).toContain("field=tags%5Bstatus%2Cnumber%5D");
  });

  it("formats poster and Sentry lines around the same request ID", () => {
    const requestId = "seedlive-test-1";
    expect(
      formatPostLine({
        timestamp: "2026-12-24T09:00:01.000Z",
        method: "POST",
        path: "/api/entries",
        status: 201,
        requestId,
        detail: "user=munjuttu_seed_1",
      }),
    ).toBe(
      "2026-12-24T09:00:01.000Z post    POST /api/entries status=201 req=seedlive-test-1 user=munjuttu_seed_1",
    );

    const row = parseSentryLogRow({
      id: "log-1",
      timestamp: "2026-12-24T09:00:01+00:00",
      message: "request",
      severity: "info",
      requestId,
      "http.request.method": "POST",
      path: "/api/entries",
      "tags[status,number]": 201,
      "tags[durationMs,number]": 61,
    });
    expect(row).not.toBeNull();
    expect(formatSentryLine(row!)).toBe(
      "2026-12-24T09:00:01.000Z sentry  info request POST /api/entries status=201 61ms req=seedlive-test-1",
    );
  });
});

describe("seed fixtures", () => {
  it("uses deterministic Clerk test identities", () => {
    expect(seedUserSpecs()).toHaveLength(5);
    expect(seedUserEmail(1)).toBe("munjuttu.seed.1+clerk_test@example.com");
    expect(seedUsername(1)).toBe("munjuttu_seed_1");
  });

  it("uses deterministic seed row IDs and valid diary fixtures", () => {
    expect(seedEntryId(2, 3)).toBe("seed_u2_e3");
    expect(seedAttachmentId(2, 3)).toBe("seed_u2_e3_a1");
    expect(isSeedEntryId("seed_u2_e3")).toBe(true);
    expect(isSeedEntryId("550e8400-e29b-41d4-a716-446655440000")).toBe(false);

    for (const user of seedUserSpecs()) {
      const fixtures = fixturesForUser(user.index);
      expect(fixtures).toHaveLength(ENTRIES_PER_USER);
      expect(fixtures.some((fixture) => fixture.visibility === "public")).toBe(true);
      expect(fixtures.some((fixture) => fixture.visibility === "private")).toBe(true);
    }
  });

  it("ships valid WebP fixtures", async () => {
    for (const fileName of ["seed-1.webp", "seed-2.webp", "seed-3.webp"]) {
      const bytes = new Uint8Array(
        await readFile(join(dirname(fileURLToPath(import.meta.url)), "../scripts/fixtures", fileName)),
      );
      expect(isWebpBytes(bytes)).toBe(true);
    }
  });
});
