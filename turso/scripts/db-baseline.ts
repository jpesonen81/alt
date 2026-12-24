#!/usr/bin/env tsx

/**
 * Mark the initial Drizzle migration as applied on a database that already
 * has the current tables. Does not recreate tables or rewrite diary rows.
 *
 * Reads TURSO_DATABASE_URL and TURSO_AUTH_TOKEN from the environment or
 * repo-root .dev.vars. Never prints those values.
 *
 * Usage:
 *   npm run db:baseline
 */

import {
  baselineDatabase,
  loadTursoCredentials,
  openTursoClient,
} from "./lib/db-ops";

async function main(): Promise<void> {
  const client = openTursoClient(await loadTursoCredentials());
  try {
    const status = await baselineDatabase(client);
    console.log("Baseline recorded.");
    console.log(`Applied: ${status.applied.join(", ") || "(none)"}`);
    console.log(`Pending: ${status.pending.join(", ") || "(none)"}`);
  } finally {
    client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Baseline failed.");
  process.exitCode = 1;
});
