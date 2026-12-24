#!/usr/bin/env tsx

/**
 * Print applied and pending Drizzle migration versions.
 *
 * Reads TURSO_DATABASE_URL and TURSO_AUTH_TOKEN from the environment or
 * repo-root .dev.vars. Never prints those values.
 *
 * Usage:
 *   npm run db:status
 */

import {
  getMigrationStatus,
  loadTursoCredentials,
  openTursoClient,
} from "./lib/db-ops";

async function main(): Promise<void> {
  const client = openTursoClient(await loadTursoCredentials());
  try {
    const status = await getMigrationStatus(client);
    console.log(`Journal: ${status.journalPresent ? "present" : "missing"}`);
    console.log(`entries table: ${status.entriesTablePresent ? "present" : "missing"}`);
    console.log(`Applied: ${status.applied.join(", ") || "(none)"}`);
    console.log(`Pending: ${status.pending.join(", ") || "(none)"}`);
    if (status.unjournaled) {
      console.log("This database has entries but no migration journal. Run npm run db:baseline.");
    }
  } finally {
    client.close();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Status check failed.");
  process.exitCode = 1;
});
