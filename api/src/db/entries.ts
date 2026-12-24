import { and, desc, eq } from "drizzle-orm";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import {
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
  const [entry] = await db
    .update(entries)
    .set(values)
    .where(and(eq(entries.id, id), eq(entries.clerkUserId, clerkUserId)))
    .returning();
  return entry;
}

export async function deleteEntryForUser(
  db: EntryDatabase,
  id: string,
  clerkUserId: string,
): Promise<Entry | undefined> {
  const [entry] = await db
    .delete(entries)
    .where(and(eq(entries.id, id), eq(entries.clerkUserId, clerkUserId)))
    .returning();
  return entry;
}
