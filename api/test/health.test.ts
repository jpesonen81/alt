import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "../src/index";

vi.mock("@clerk/backend", () => ({
  verifyToken: vi.fn(),
}));
vi.mock("../src/db", () => ({
  checkTursoConnection: vi.fn(),
  withDb: vi.fn(),
}));

import { verifyToken } from "@clerk/backend";
import { checkTursoConnection, withDb } from "../src/db";

const ENV = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  CLERK_SECRET_KEY: "sk_test_dummy",
};

describe("health routes", () => {
  beforeEach(() => {
    vi.mocked(checkTursoConnection).mockReset();
  });

  it("GET /health/live returns ok", async () => {
    const res = await app.request("http://localhost/health/live", {}, ENV);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; service: string };
    expect(body.status).toBe("ok");
    expect(body.service).toBe("munjuttu-api");
  });

  it("GET /health/ready reports degraded when Turso is not configured", async () => {
    const res = await app.request("http://localhost/health/ready", {}, ENV);
    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      ready: boolean;
      checks: {
        turso: { configured: boolean; ok: boolean };
        redis: { configured: boolean; degraded: boolean };
      };
    };
    expect(body.ready).toBe(false);
    expect(body.checks.turso.configured).toBe(false);
    expect(body.checks.redis.degraded).toBe(true);
    expect(checkTursoConnection).not.toHaveBeenCalled();
  });

  it("GET /health/ready returns ok when Turso is reachable", async () => {
    vi.mocked(checkTursoConnection).mockResolvedValueOnce(true);
    const res = await app.request(
      "http://localhost/health/ready",
      { headers: { "x-request-id": "req_health" } },
      { ...ENV, TURSO_DATABASE_URL: "libsql://example.turso.io", TURSO_AUTH_TOKEN: "token" },
    );
    expect(res.status).toBe(200);
    expect(checkTursoConnection).toHaveBeenCalledWith(expect.anything(), "req_health");
    const body = (await res.json()) as { ready: boolean };
    expect(body.ready).toBe(true);
  });

  it("GET /health/ready reports degraded when Turso is unreachable", async () => {
    vi.mocked(checkTursoConnection).mockResolvedValueOnce(false);
    const res = await app.request(
      "http://localhost/health/ready",
      {},
      { ...ENV, TURSO_DATABASE_URL: "libsql://example.turso.io", TURSO_AUTH_TOKEN: "token" },
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as {
      ready: boolean;
      checks: { turso: { configured: boolean; ok: boolean } };
    };
    expect(body.ready).toBe(false);
    expect(body.checks.turso).toEqual({ configured: true, ok: false });
  });
});

describe("auth middleware", () => {
  beforeEach(() => {
    vi.mocked(withDb).mockReset();
    vi.mocked(withDb).mockImplementation(async () => ({ items: [], nextCursor: null }) as never);
  });

  it("rejects missing bearer token on /api/*", async () => {
    const res = await app.request("http://localhost/api/entries", {}, ENV);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("unauthorized");
  });

  it("rejects invalid bearer token on /api/*", async () => {
    vi.mocked(verifyToken).mockRejectedValueOnce(new Error("bad token"));
    const res = await app.request(
      "http://localhost/api/entries",
      { headers: { Authorization: "Bearer bad-token" } },
      ENV,
    );
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("unauthorized");
  });

  it("allows verified Clerk token and reaches the entries route", async () => {
    vi.mocked(verifyToken).mockResolvedValueOnce({ sub: "user_123", sid: "sess_123" } as never);
    const res = await app.request(
      "http://localhost/api/entries",
      { headers: { Authorization: "Bearer good-token" } },
      ENV,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { items: unknown[]; nextCursor: null };
    expect(body.items).toEqual([]);
    expect(body.nextCursor).toBeNull();
    expect(verifyToken).toHaveBeenCalledWith("good-token", { secretKey: "sk_test_dummy" });
  });

  it("returns 500 when CLERK_SECRET_KEY is missing", async () => {
    const res = await app.request(
      "http://localhost/api/entries",
      { headers: { Authorization: "Bearer some-token" } },
      { ...ENV, CLERK_SECRET_KEY: undefined },
    );
    expect(res.status).toBe(500);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe("internal_error");
  });
});
