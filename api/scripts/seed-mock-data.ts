#!/usr/bin/env tsx

/**
 * Create Clerk development seed users and write backdated diary entries.
 *
 * Usage:
 *   npm run seed -- --target local --dry-run
 *   npm run seed -- --target local --confirm
 *   npm run seed:reset -- --target local --confirm
 *   npm run seed -- --target testing --confirm
 */

import {
  apiBaseUrl,
  assertSeedWriteAllowed,
  loadSeedSecrets,
  parseSeedArgs,
} from "./lib/seed-env";
import { createSeedClerkClient, ensureSeedUsers } from "./lib/seed-clerk";
import { seedUserSpecs } from "./lib/seed-users";
import {
  countSeedEntries,
  openSeedStore,
  resetSeedEntries,
  upsertSeedEntries,
} from "./lib/seed-store";

async function main(): Promise<void> {
  const options = parseSeedArgs(process.argv.slice(2));
  assertSeedWriteAllowed(options);

  const secrets = await loadSeedSecrets();
  const users = seedUserSpecs();

  console.log(`Munjuttu seed (${options.target})`);
  console.log(`API origin for later live posts: ${apiBaseUrl(options.target, options.apiUrl)}`);
  console.log(`Seed users: ${users.map((user) => user.email).join(", ")}`);

  if (options.dryRun) {
    console.log(
      options.reset
        ? "Dry run: would delete seed_ entries, attachments, and Blob objects. Clerk seed users would stay."
        : `Dry run: would ensure ${users.length} Clerk users and upsert ${users.length * 6} entries.`,
    );
    return;
  }

  const clerk = createSeedClerkClient(secrets.clerkSecretKey);
  const store = openSeedStore(secrets);
  try {
    if (options.reset) {
      const removed = await resetSeedEntries(store, secrets.blobToken);
      console.log(
        `Reset removed ${removed.entries} seed entries and ${removed.attachments} seed attachments.`,
      );
      console.log("Clerk seed users were left in place so they can be reused.");
      return;
    }

    const seededUsers = await ensureSeedUsers(clerk, secrets.seedUserPassword);
    const written = await upsertSeedEntries(store, seededUsers, secrets.blobToken);
    const total = await countSeedEntries(store);
    console.log(
      `Seeded ${seededUsers.length} users, ${written.entries} entries, ${written.attachments} images.`,
    );
    console.log(`Seed entries now in Turso: ${total}.`);
    console.log("Sign in with a +clerk_test email and code 424242. Password is SEED_USER_PASSWORD.");
  } finally {
    store.close();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
