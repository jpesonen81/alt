#!/usr/bin/env tsx

/**
 * Apply pending Drizzle migrations to Turso.
 *
 * Reads TURSO_DATABASE_URL and TURSO_AUTH_TOKEN from the environment or
 * repo-root .dev.vars. Never prints those values.
 *
 * Usage:
 *   npm run db:migrate
 */

import {
  loadTursoCredentials,
  migrateDatabase,
  openTursoClient,
} from "./lib/db-ops";

async function main(): Promise<void> {
  const client = openTursoClient(await loadTursoCredentials());
  try {
    const status = await migrateDatabase(client);
    console.log("Migrations applied.");
    console.log(`Applied: ${status.applied.join(", ") || "(none)"}`);
    console.log(`Pending: ${status.pending.join(", ") || "(none)"}`);
  } finally {
    client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Migration failed.");
  process.exitCode = 1;
});
