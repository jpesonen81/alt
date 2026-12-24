import { beforeEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/cloudflare";
import app from "../src/index";
import { logApi } from "../src/lib/log";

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
