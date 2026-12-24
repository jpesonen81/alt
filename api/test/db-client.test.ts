import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@libsql/client/web", () => ({
  createClient: vi.fn(),
}));
vi.mock("drizzle-orm/libsql/web", () => ({
  drizzle: vi.fn(),
}));

import { createClient } from "@libsql/client/web";
import { drizzle } from "drizzle-orm/libsql/web";
import { checkTursoConnection, withDb } from "../src/db";
import type { AppEnv } from "../src/lib/env";

const ENV: AppEnv = {
  APP_ENV: "test",
  ALLOWED_ORIGINS: "http://localhost:5173",
  TURSO_DATABASE_URL: "libsql://example.turso.io",
  TURSO_AUTH_TOKEN: "token",
};

function mockClient() {
  const client = {
    execute: vi.fn().mockResolvedValue({}),
    close: vi.fn(),
  };
  vi.mocked(createClient).mockReturnValue(client as never);
  vi.mocked(drizzle).mockReturnValue({ $client: client } as never);
  return client;
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe("database client lifecycle", () => {
  it("fails fast when Turso configuration is missing", async () => {
    await expect(
      withDb({ ...ENV, TURSO_AUTH_TOKEN: undefined }, async () => undefined),
    ).rejects.toThrow("Turso is not configured");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("closes the client after a successful operation", async () => {
    const client = mockClient();

    await expect(withDb(ENV, async () => "result")).resolves.toBe("result");
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("closes the client when an operation fails", async () => {
    const client = mockClient();

    await expect(
      withDb(ENV, async () => {
        throw new Error("query failed");
      }),
    ).rejects.toThrow("query failed");
    expect(client.close).toHaveBeenCalledOnce();
  });

  it("checks Turso connectivity and closes the client", async () => {
    const client = mockClient();

    await expect(checkTursoConnection(ENV, "req_ready")).resolves.toBe(true);
    expect(client.execute).toHaveBeenCalledWith("SELECT 1");
    expect(client.close).toHaveBeenCalledOnce();
    expect(createClient).toHaveBeenCalledWith(
      expect.objectContaining({ fetch: expect.any(Function) }),
    );
  });

  it("reports failed Turso connectivity without leaking the error", async () => {
    const client = mockClient();
    const error = Object.assign(new Error("provider details"), { code: "ECONNREFUSED" });
    client.execute.mockRejectedValueOnce(error);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      await expect(checkTursoConnection(ENV, "req_ready")).resolves.toBe(false);
      expect(client.close).toHaveBeenCalledOnce();
      expect(consoleError).toHaveBeenCalledOnce();
      const logged = JSON.parse(String(consoleError.mock.calls[0]?.[0])) as Record<string, unknown>;
      expect(logged).toMatchObject({
        msg: "turso_readiness_failed",
        requestId: "req_ready",
        errorName: "Error",
        errorCode: "ECONNREFUSED",
      });
      expect(JSON.stringify(logged)).not.toContain("provider details");
    } finally {
      consoleError.mockRestore();
    }
  });

  it("normalizes a Turso URL without a scheme", async () => {
    mockClient();

    await withDb({ ...ENV, TURSO_DATABASE_URL: "example.turso.io" }, async () => undefined);
    expect(createClient).toHaveBeenCalledWith({
      url: "libsql://example.turso.io",
      authToken: "token",
    });
  });
});
