import { and, desc, eq } from "drizzle-orm";
import { MAX_ENTRY_LIST_LIMIT } from "../lib/entryLimits";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import {
  attachments,
  entries,
  type DatabaseSchema,
  type Entry,
  type NewEntry,
} from "./schema";

export type EntryDatabase = LibSQLDatabase<DatabaseSchema>;
export type CreateEntryInput = Pick<
  NewEntry,
  "id" | "title" | "body" | "mood" | "createdAt" | "updatedAt"
>;
export type EntryPatch = Partial<Pick<Entry, "title" | "body" | "mood">> &
  Pick<Entry, "updatedAt">;

export function listEntriesForUser(
  db: EntryDatabase,
  clerkUserId: string,
  limit: number,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ENTRY_LIST_LIMIT) {
    throw new RangeError(`limit must be an integer between 1 and ${MAX_ENTRY_LIST_LIMIT}.`);
  }

  return db
    .select()
    .from(entries)
    .where(eq(entries.clerkUserId, clerkUserId))
    .orderBy(desc(entries.createdAt))
    .limit(limit);
}

export async function getEntryForUser(
  db: EntryDatabase,
  id: string,
  clerkUserId: string,
): Promise<Entry | undefined> {
  const [entry] = await db
    .select()
    .from(entries)
    .where(and(eq(entries.id, id), eq(entries.clerkUserId, clerkUserId)))
    .limit(1);
  return entry;
}

export async function getEntryOwnerId(
  db: EntryDatabase,
  id: string,
): Promise<string | undefined> {
  const [entry] = await db
    .select({ clerkUserId: entries.clerkUserId })
    .from(entries)
    .where(eq(entries.id, id))
    .limit(1);
  return entry?.clerkUserId;
}

export async function createEntryForUser(
  db: EntryDatabase,
  clerkUserId: string,
  input: CreateEntryInput,
): Promise<Entry> {
  const [entry] = await db
    .insert(entries)
    .values({ ...input, clerkUserId })
    .returning();
  return entry;
}

export async function updateEntryForUser(
  db: EntryDatabase,
  id: string,
  clerkUserId: string,
  values: EntryPatch,
): Promise<Entry | undefined> {
  const patch: EntryPatch = { updatedAt: values.updatedAt };
  if (values.title !== undefined) patch.title = values.title;
  if (values.body !== undefined) patch.body = values.body;
  if (values.mood !== undefined) patch.mood = values.mood;

  const [entry] = await db
    .update(entries)
    .set(patch)
    .where(and(eq(entries.id, id), eq(entries.clerkUserId, clerkUserId)))
    .returning();
  return entry;
}

export async function deleteEntryForUser(
  db: EntryDatabase,
  id: string,
  clerkUserId: string,
): Promise<Entry | undefined> {
  return db.transaction(async (tx) => {
    const [entry] = await tx
      .delete(entries)
      .where(and(eq(entries.id, id), eq(entries.clerkUserId, clerkUserId)))
      .returning();
    if (!entry) return undefined;

    await tx.delete(attachments).where(eq(attachments.entryId, id));
    return entry;
  });
}
