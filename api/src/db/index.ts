import { createClient } from "@libsql/client/web";
import { drizzle } from "drizzle-orm/libsql/web";
import type { AppEnv } from "../lib/env";
import { logApi } from "../lib/log";
import { traceDependency } from "../lib/trace";
import { databaseSchema } from "./schema";

const TURSO_READINESS_TIMEOUT_MS = 5_000;

function normalizeTursoUrl(url: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `libsql://${url}`;
}

export function createDb(env: AppEnv, fetchImpl?: typeof fetch) {
  const url = env.TURSO_DATABASE_URL;
  const authToken = env.TURSO_AUTH_TOKEN;

  if (!url || !authToken) {
    throw new Error("Turso is not configured: TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required.");
  }

  const client = createClient({
    url: normalizeTursoUrl(url),
    authToken,
    ...(fetchImpl ? { fetch: fetchImpl } : {}),
  });
  return drizzle(client, { schema: databaseSchema });
}

export type AppDatabase = ReturnType<typeof createDb>;

export async function withDb<T>(
  env: AppEnv,
  operation: (db: AppDatabase) => Promise<T>,
  fetchImpl?: typeof fetch,
): Promise<T> {
  return traceDependency("turso.query", "db", async () => {
    const db = createDb(env, fetchImpl);
    try {
      return await operation(db);
    } finally {
      db.$client.close();
    }
  });
}

const readinessFetch: typeof fetch = (input, init) =>
  fetch(input, { ...init, signal: AbortSignal.timeout(TURSO_READINESS_TIMEOUT_MS) });

function readinessErrorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = Reflect.get(error, "code");
  return typeof code === "string" ? code : undefined;
}

export async function checkTursoConnection(env: AppEnv, requestId?: string): Promise<boolean> {
  try {
    await withDb(env, (db) => db.$client.execute("SELECT 1"), readinessFetch);
    return true;
  } catch (error) {
    const errorCode = readinessErrorCode(error);
    console.error(
      JSON.stringify({
        level: "error",
        msg: "turso_readiness_failed",
        ...(requestId ? { requestId } : {}),
        errorName: error instanceof Error ? error.name : "Error",
        ...(errorCode ? { errorCode } : {}),
      }),
    );
    logApi("warn", "turso_readiness_failed", {
      ...(requestId ? { requestId } : {}),
      errorName: error instanceof Error ? error.name : "Error",
      ...(errorCode ? { errorCode } : {}),
    });
    return false;
  }
}
