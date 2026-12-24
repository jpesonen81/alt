import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isWebpBytes } from "../src/lib/webp";
import {
  apiBaseUrl,
  assertDevelopmentClerkKey,
  assertLivePostAllowed,
  assertSeedWriteAllowed,
  loadSentryLogsCredential,
  parseSeedArgs,
  sentryEnvironmentForTarget,
  TESTING_API_URL,
} from "../scripts/lib/seed-env";
import {
  formatPostLine,
  formatSentryLine,
  isLiveRequestId,
  newLiveRequestId,
  fetchSentryLogs,
  parseSentryLogRow,
  sentryLogsQueryUrl,
  sentryNextCursor,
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

  it("requires --confirm before writing the shared development data plane", () => {
    expect(() => assertSeedWriteAllowed(parseSeedArgs(["--target", "local"]))).toThrow(/--confirm/);
    expect(() =>
      assertSeedWriteAllowed(parseSeedArgs(["--target", "local", "--dry-run"])),
    ).not.toThrow();
    expect(() =>
      assertSeedWriteAllowed(parseSeedArgs(["--target", "local", "--confirm"])),
    ).not.toThrow();
  });

  it("requires --confirm before posting to the testing Worker", () => {
    expect(() =>
      assertLivePostAllowed(parseSeedArgs(["--target", "testing"]), TESTING_API_URL),
    ).toThrow(/--confirm/);
    expect(() =>
      assertLivePostAllowed(
        parseSeedArgs(["--target", "testing", "--confirm"]),
        TESTING_API_URL,
      ),
    ).not.toThrow();
    expect(() =>
      assertLivePostAllowed(parseSeedArgs(["--target", "local"]), "http://localhost:5173"),
    ).not.toThrow();
  });

  it("refuses a Clerk production secret", () => {
    expect(() => assertDevelopmentClerkKey("sk_live_example")).toThrow(/production/);
    expect(() => assertDevelopmentClerkKey("sk_test_example")).not.toThrow();
  });

  it("chooses local and testing API origins", () => {
    expect(apiBaseUrl("local")).toBe("http://localhost:5173");
    expect(apiBaseUrl("testing")).toBe("https://munjuttu-api.munjuttu.workers.dev");
    expect(apiBaseUrl("local", "http://127.0.0.1:8787")).toBe("http://127.0.0.1:8787");
    expect(() => apiBaseUrl("local", TESTING_API_URL)).toThrow(/loopback/);
    expect(() => apiBaseUrl("local", "https://example.com")).toThrow(/loopback/);
    expect(() => apiBaseUrl("testing", "http://localhost:5173")).toThrow(/Testing --api-url/);
  });

  it("requires SENTRY_LOGS_TOKEN and ignores the source-map token", async () => {
    const missingFile = async () => {
      throw new Error("missing");
    };
    await expect(
      loadSentryLogsCredential({ SENTRY_AUTH_TOKEN: "sntrys_example" }, missingFile),
    ).rejects.toThrow(/SENTRY_LOGS_TOKEN/);
    await expect(
      loadSentryLogsCredential({ SENTRY_LOGS_TOKEN: "sntryu_example" }, missingFile),
    ).resolves.toEqual({ token: "sntryu_example", source: "SENTRY_LOGS_TOKEN" });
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
    expect(
      sentryLogsQueryUrl({
        environment: "testing",
        startIso: "2026-12-24T09:00:00.000Z",
        endIso: "2026-12-24T09:15:00.000Z",
        cursor: "0:100:0",
      }),
    ).toContain("cursor=0%3A100%3A0");
  });

  it("follows Sentry next-page cursors until the last page", () => {
    expect(
      sentryNextCursor(
        '<https://de.sentry.io/api/0/organizations/munjuttu/events/?cursor=0:0:1>; rel="previous"; results="false"; cursor="0:0:1", <https://de.sentry.io/api/0/organizations/munjuttu/events/?cursor=0:100:0>; rel="next"; results="true"; cursor="0:100:0"',
      ),
    ).toBe("0:100:0");
    expect(
      sentryNextCursor(
        '<https://de.sentry.io/api/0/organizations/munjuttu/events/?cursor=0:100:1>; rel="previous"; results="true"; cursor="0:100:1", <https://de.sentry.io/api/0/organizations/munjuttu/events/?cursor=0:200:0>; rel="next"; results="false"; cursor="0:200:0"',
      ),
    ).toBeUndefined();
  });

  it("reads later Sentry log pages instead of stopping at the first 100 rows", async () => {
    const pages = [
      {
        data: [
          {
            id: "log-old",
            timestamp: "2026-12-24T09:00:01.000Z",
            message: "request",
            requestId: "seedlive-old",
          },
        ],
        link: '<https://de.sentry.io/next>; rel="next"; results="true"; cursor="0:100:0"',
      },
      {
        data: [
          {
            id: "log-new",
            timestamp: "2026-12-24T09:00:21.000Z",
            message: "request",
            requestId: "seedlive-new",
          },
        ],
        link: '<https://de.sentry.io/next>; rel="next"; results="false"; cursor="0:200:0"',
      },
    ];
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      const page = url.includes("cursor=") ? pages[1]! : pages[0]!;
      return new Response(JSON.stringify({ data: page.data }), {
        status: 200,
        headers: { Link: page.link },
      });
    };

    const rows = await fetchSentryLogs(
      "sntryu_example",
      { environment: "testing", startIso: "2026-12-24T09:00:00.000Z" },
      fetchImpl,
    );
    expect(rows.map((row) => row.requestId)).toEqual(["seedlive-old", "seedlive-new"]);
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
    expect(isSeedEntryId("seedX_evil")).toBe(false);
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
