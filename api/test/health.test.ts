import { describe, expect, it } from "vitest";
import app from "../src/index";

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
};

describe("health routes", () => {
  it("GET /health/live returns ok", async () => {
    const res = await app.request("http://localhost/health/live", {}, ENV);
    expect(res.status).toBe(200);
    const body = await res.json() as { status: string; service: string };
    expect(body.status).toBe("ok");
    expect(body.service).toBe("munjuttu-api");
  });

  it("GET /health/ready reports degraded when Turso is not configured", async () => {
    const res = await app.request("http://localhost/health/ready", {}, ENV);
    expect(res.status).toBe(503);
    const body = await res.json() as {
      ready: boolean;
      checks: { turso: { configured: boolean; ok: boolean }; redis: { configured: boolean; degraded: boolean } };
    };
    expect(body.ready).toBe(false);
    expect(body.checks.turso.configured).toBe(false);
    expect(body.checks.redis.degraded).toBe(true);
  });

  it("GET /health/ready returns ok when Turso config is present", async () => {
    const res = await app.request(
      "http://localhost/health/ready",
      {},
      { ...ENV, TURSO_DATABASE_URL: "libsql://example.turso.io", TURSO_AUTH_TOKEN: "token" },
    );
    expect(res.status).toBe(200);
    const body = await res.json() as { ready: boolean };
    expect(body.ready).toBe(true);
  });

  it("GET /api/entries is an explicit not-implemented placeholder", async () => {
    const res = await app.request("http://localhost/api/entries", {}, ENV);
    expect(res.status).toBe(501);
    const body = await res.json() as { error: { code: string } };
    expect(body.error.code).toBe("not_implemented");
  });
});
