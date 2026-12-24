import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient } from "@libsql/client";
import { Bucket } from "@upstash/blob";
import { eq, inArray, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/libsql";
import { attachments, entries } from "../../src/db/schema";
import { ensureClerkPrincipal } from "../../src/db/principals";
import { blobObjectKey } from "../../src/lib/blob";
import { MAX_ATTACHMENT_BYTES, WEBP_MEDIA_TYPE } from "../../src/lib/attachmentLimits";
import {
  fixturesForUser,
  hoursAgoIso,
  isSeedEntryId,
  seedAttachmentId,
  seedEntryId,
  SEED_ID_PREFIX,
} from "./seed-content";
import { normalizeTursoUrl, type SeedSecrets } from "./seed-env";
import type { SeededClerkUser } from "./seed-clerk";

export type SeedStore = {
  db: ReturnType<typeof drizzle>;
  close: () => void;
};

export function openSeedStore(secrets: SeedSecrets): SeedStore {
  const client = createClient({
    url: normalizeTursoUrl(secrets.tursoDatabaseUrl),
    authToken: secrets.tursoAuthToken,
  });
  return {
    db: drizzle({ client }),
    close: () => client.close(),
  };
}

export async function upsertSeedEntries(
  store: SeedStore,
  users: SeededClerkUser[],
  blobToken: string,
  now = Date.now(),
): Promise<{ entries: number; attachments: number }> {
  const bucket = new Bucket({ token: blobToken });
  let entryCount = 0;
  let attachmentCount = 0;

  for (const user of users) {
    const ownerPrincipalId = (await ensureClerkPrincipal(store.db, user.clerkUserId)).id;
    const fixtures = fixturesForUser(user.index);
    for (const [offset, fixture] of fixtures.entries()) {
      const entryIndex = offset + 1;
      const entryId = seedEntryId(user.index, entryIndex);
      const createdAt = hoursAgoIso(fixture.hoursAgo, now);
      const publishedAt = fixture.visibility === "public" ? createdAt : null;

      await store.db
        .insert(entries)
        .values({
          id: entryId,
          ownerPrincipalId,
          title: fixture.title,
          body: fixture.body,
          mood: fixture.mood,
          visibility: fixture.visibility,
          publishedAt,
          createdAt,
          updatedAt: createdAt,
        })
        .onConflictDoUpdate({
          target: entries.id,
          set: {
            ownerPrincipalId,
            title: fixture.title,
            body: fixture.body,
            mood: fixture.mood,
            visibility: fixture.visibility,
            publishedAt,
            createdAt,
            updatedAt: createdAt,
          },
        });
      entryCount += 1;

      if (!fixture.imageFixture) continue;

      const attachmentId = seedAttachmentId(user.index, entryIndex);
      const blobKey = blobObjectKey(ownerPrincipalId, entryId, attachmentId);
      const bytes = await readFixture(fixture.imageFixture);
      await bucket.put(blobKey, bytes, {
        contentType: WEBP_MEDIA_TYPE,
        contentTypes: [WEBP_MEDIA_TYPE],
        maxSize: MAX_ATTACHMENT_BYTES,
      });
      await store.db
        .insert(attachments)
        .values({
          id: attachmentId,
          ownerPrincipalId,
          entryId,
          blobKey,
          fileName: fixture.imageFixture,
          mediaType: WEBP_MEDIA_TYPE,
          byteSize: bytes.byteLength,
          createdAt,
        })
        .onConflictDoUpdate({
          target: attachments.id,
          set: {
            ownerPrincipalId,
            entryId,
            blobKey,
            fileName: fixture.imageFixture,
            mediaType: WEBP_MEDIA_TYPE,
            byteSize: bytes.byteLength,
            createdAt,
          },
        });
      attachmentCount += 1;
    }
  }

  return { entries: entryCount, attachments: attachmentCount };
}

function seedIdPrefixMatch(column: typeof entries.id | typeof attachments.id | typeof attachments.entryId) {
  return sql`substr(${column}, 1, ${SEED_ID_PREFIX.length}) = ${SEED_ID_PREFIX}`;
}

export async function resetSeedEntries(
  store: SeedStore,
  blobToken: string,
): Promise<{ entries: number; attachments: number }> {
  const seedEntries = (
    await store.db.select({ id: entries.id }).from(entries).where(seedIdPrefixMatch(entries.id))
  ).filter((row) => isSeedEntryId(row.id));
  const seedAttachments = (
    await store.db
      .select({ id: attachments.id, blobKey: attachments.blobKey, entryId: attachments.entryId })
      .from(attachments)
      .where(or(seedIdPrefixMatch(attachments.id), seedIdPrefixMatch(attachments.entryId)))
  ).filter((row) => isSeedEntryId(row.id) || isSeedEntryId(row.entryId));

  if (seedAttachments.length > 0) {
    const bucket = new Bucket({ token: blobToken });
    const keys = seedAttachments.map((item) => item.blobKey);
    await bucket.del(keys.length === 1 ? keys[0]! : keys);
    await store.db
      .delete(attachments)
      .where(inArray(attachments.id, seedAttachments.map((item) => item.id)));
  }

  if (seedEntries.length > 0) {
    await store.db.delete(entries).where(inArray(entries.id, seedEntries.map((item) => item.id)));
  }

  return { entries: seedEntries.length, attachments: seedAttachments.length };
}

export async function countSeedEntries(store: SeedStore): Promise<number> {
  const rows = await store.db
    .select({ id: entries.id })
    .from(entries)
    .where(seedIdPrefixMatch(entries.id));
  return rows.filter((row) => isSeedEntryId(row.id)).length;
}

export async function readFixture(fileName: string): Promise<Uint8Array> {
  const bytes = await readFile(join(dirname(fileURLToPath(import.meta.url)), "../fixtures", fileName));
  return new Uint8Array(bytes);
}

export async function findEntryOwner(
  store: SeedStore,
  entryId: string,
): Promise<string | undefined> {
  const [row] = await store.db
    .select({ ownerPrincipalId: entries.ownerPrincipalId })
    .from(entries)
    .where(eq(entries.id, entryId))
    .limit(1);
  return row?.ownerPrincipalId;
}
