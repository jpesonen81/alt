import { createClient } from "@libsql/client/web";
import { drizzle } from "drizzle-orm/libsql/web";
import type { AppEnv } from "../lib/env";
import { databaseSchema } from "./schema";

function normalizeTursoUrl(url: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `libsql://${url}`;
}

export function createDb(env: AppEnv) {
  const url = env.TURSO_DATABASE_URL;
  const authToken = env.TURSO_AUTH_TOKEN;

  if (!url || !authToken) {
    throw new Error("Turso is not configured: TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required.");
  }

  const client = createClient({ url: normalizeTursoUrl(url), authToken });
  return drizzle(client, { schema: databaseSchema });
}

export type AppDatabase = ReturnType<typeof createDb>;

export async function withDb<T>(
  env: AppEnv,
  operation: (db: AppDatabase) => Promise<T>,
): Promise<T> {
  const db = createDb(env);
  try {
    return await operation(db);
  } finally {
    db.$client.close();
  }
}

export async function checkTursoConnection(env: AppEnv): Promise<boolean> {
  try {
    await withDb(env, (db) => db.$client.execute("SELECT 1"));
    return true;
  } catch {
    return false;
  }
}
