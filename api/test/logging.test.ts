import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/cloudflare";
import app from "../src/index";
import { logApi } from "../src/lib/log";
import { resolveRequestId } from "../src/middleware/requestContext";

vi.mock("@clerk/backend", () => ({
  verifyToken: vi.fn(),
}));
vi.mock("../src/db", () => ({
  checkTursoConnection: vi.fn(),
  withDb: vi.fn(),
}));

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  CLERK_SECRET_KEY: "sk_test_dummy",
};

describe("API Sentry logs", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("sends structured request logs with the api service attribute", async () => {
    const info = vi.spyOn(Sentry.logger, "info").mockImplementation(() => undefined);

    const res = await app.request(
      "http://localhost/",
      { headers: { "x-request-id": "req_root" } },
      ENV,
    );

    expect(res.status).toBe(200);
    expect(info).toHaveBeenCalledWith(
      "request",
      expect.objectContaining({
        service: "api",
        requestId: "req_root",
        method: "GET",
        path: "/",
        status: 200,
      }),
    );
    expect(res.headers.get("x-request-id")).toBe("req_root");
  });

  it("replaces an invalid client request ID before logging", async () => {
    const info = vi.spyOn(Sentry.logger, "info").mockImplementation(() => undefined);
    const invalidId = "req root/injected";

    const res = await app.request(
      "http://localhost/",
      { headers: { "x-request-id": invalidId } },
      ENV,
    );

    const requestId = res.headers.get("x-request-id");
    expect(res.status).toBe(200);
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(requestId).not.toBe(invalidId);
    expect(info).toHaveBeenCalledWith(
      "request",
      expect.objectContaining({
        service: "api",
        requestId,
        method: "GET",
        path: "/",
        status: 200,
      }),
    );
    expect(info).not.toHaveBeenCalledWith(
      "request",
      expect.objectContaining({ requestId: invalidId }),
    );
  });

  it("replaces an oversized client request ID before logging", async () => {
    const info = vi.spyOn(Sentry.logger, "info").mockImplementation(() => undefined);
    const oversizedId = `req_${"a".repeat(64)}`;

    const res = await app.request(
      "http://localhost/",
      { headers: { "x-request-id": oversizedId } },
      ENV,
    );

    const requestId = res.headers.get("x-request-id");
    expect(res.status).toBe(200);
    expect(oversizedId.length).toBeGreaterThan(64);
    expect(requestId).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(requestId).not.toBe(oversizedId);
    expect(info).toHaveBeenCalledWith(
      "request",
      expect.objectContaining({
        service: "api",
        requestId,
        method: "GET",
        path: "/",
        status: 200,
      }),
    );
    expect(info).not.toHaveBeenCalledWith(
      "request",
      expect.objectContaining({ requestId: oversizedId }),
    );
  });

  it("skips Sentry request logs for health checks", async () => {
    const info = vi.spyOn(Sentry.logger, "info").mockImplementation(() => undefined);

    const res = await app.request("http://localhost/health/live", {}, ENV);

    expect(res.status).toBe(200);
    expect(info).not.toHaveBeenCalled();
  });

  it("includes the api service attribute on helper logs", () => {
    const warn = vi.spyOn(Sentry.logger, "warn").mockImplementation(() => undefined);

    logApi("warn", "blob_readiness_failed", { errorName: "Error" });

    expect(warn).toHaveBeenCalledWith("blob_readiness_failed", {
      service: "api",
      errorName: "Error",
    });
  });
});

describe("resolveRequestId", () => {
  it("keeps a short identifier and replaces unsafe values", () => {
    expect(resolveRequestId("req_root")).toBe("req_root");
    expect(resolveRequestId("550e8400-e29b-41d4-a716-446655440000")).toBe(
      "550e8400-e29b-41d4-a716-446655440000",
    );
    expect(resolveRequestId("req-1735020000000")).toBe("req-1735020000000");

    const replaced = resolveRequestId("req root\ninjected");
    expect(replaced).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    expect(replaced).not.toBe("req root\ninjected");
    expect(resolveRequestId(`req_${"a".repeat(64)}`)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });
});
