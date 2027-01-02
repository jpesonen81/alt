import { and, desc, eq, gt, isNotNull, isNull, lt, lte, notInArray, or, sql } from "drizzle-orm";
import type { EntryCursor } from "../lib/entryCursor";
import { MAX_ENTRY_LIST_LIMIT } from "../lib/entryLimits";
import { isoTimestamp } from "../lib/ids";
import type { LibSQLDatabase } from "drizzle-orm/libsql";
import {
  attachments,
  entries,
  principals,
  type Entry,
  type NewEntry,
} from "./schema";

export type EntryDatabase = LibSQLDatabase;
export type CreateEntryInput = Pick<
  NewEntry,
  "id" | "title" | "body" | "mood" | "createdAt" | "updatedAt"
> &
  Partial<
    Pick<
      NewEntry,
      "visibility" | "showAuthor" | "publishedAt" | "idempotencyKeyHash" | "idempotencyRequestHash"
    >
  >;
export type EntryPatch = Partial<
  Pick<Entry, "title" | "body" | "mood" | "visibility" | "showAuthor" | "publishedAt">
> &
  Pick<Entry, "updatedAt">;

export type PublicPostRecord = Pick<
  Entry,
  "id" | "title" | "body" | "mood" | "publishedAt" | "updatedAt" | "ownerPrincipalId" | "showAuthor"
> & {
  authorUsername: string | null;
};

export type PublicPostListRow = PublicPostRecord & {
  ownerKind: string | null;
  ownerExpiresAt: string | null;
};

export function listEntriesForUser(
  db: EntryDatabase,
  ownerPrincipalId: string,
  limit: number,
  cursor?: EntryCursor,
) {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ENTRY_LIST_LIMIT + 1) {
    throw new RangeError(`limit must be an integer between 1 and ${MAX_ENTRY_LIST_LIMIT + 1}.`);
  }

  const conditions = [eq(entries.ownerPrincipalId, ownerPrincipalId)];
  if (cursor) {
    conditions.push(
      or(
        lt(entries.createdAt, cursor.createdAt),
        and(eq(entries.createdAt, cursor.createdAt), lt(entries.id, cursor.id)),
      )!,
    );
  }

  return db
    .select()
    .from(entries)
    .where(and(...conditions))
    .orderBy(desc(entries.createdAt), desc(entries.id))
    .limit(limit);
}

export function listAllEntriesForUser(db: EntryDatabase, ownerPrincipalId: string) {
  return db
    .select()
    .from(entries)
    .where(eq(entries.ownerPrincipalId, ownerPrincipalId))
    .orderBy(desc(entries.createdAt));
}

export async function getEntryForUser(
  db: EntryDatabase,
  id: string,
  ownerPrincipalId: string,
): Promise<Entry | undefined> {
  const [entry] = await db
    .select()
    .from(entries)
    .where(and(eq(entries.id, id), eq(entries.ownerPrincipalId, ownerPrincipalId)))
    .limit(1);
  return entry;
}

export async function getEntryForUserByIdempotencyKey(
  db: Pick<EntryDatabase, "select">,
  ownerPrincipalId: string,
  keyHash: string,
): Promise<Entry | undefined> {
  const [entry] = await db
    .select()
    .from(entries)
    .where(
      and(
        eq(entries.ownerPrincipalId, ownerPrincipalId),
        eq(entries.idempotencyKeyHash, keyHash),
      ),
    )
    .limit(1);
  return entry;
}

export async function getEntryOwnerId(
  db: EntryDatabase,
  id: string,
): Promise<string | undefined> {
  const [entry] = await db
    .select({ ownerPrincipalId: entries.ownerPrincipalId })
    .from(entries)
    .where(eq(entries.id, id))
    .limit(1);
  return entry?.ownerPrincipalId;
}

export async function createEntryForUser(
  db: Pick<EntryDatabase, "insert">,
  ownerPrincipalId: string,
  input: CreateEntryInput,
): Promise<Entry> {
  const [entry] = await db
    .insert(entries)
    .values({
      ...input,
      ownerPrincipalId,
      visibility: input.visibility ?? "private",
      publishedAt: input.publishedAt ?? null,
    })
    .returning();
  return entry;
}

export async function createEntryForUserIdempotent(
  db: Pick<EntryDatabase, "insert">,
  ownerPrincipalId: string,
  input: CreateEntryInput & { idempotencyKeyHash: string; idempotencyRequestHash: string },
): Promise<Entry | undefined> {
  const [entry] = await db
    .insert(entries)
    .values({
      ...input,
      ownerPrincipalId,
      visibility: input.visibility ?? "private",
      publishedAt: input.publishedAt ?? null,
    })
    .onConflictDoNothing({
      target: [entries.ownerPrincipalId, entries.idempotencyKeyHash],
    })
    .returning();
  return entry;
}

export async function updateEntryForUser(
  db: EntryDatabase,
  id: string,
  ownerPrincipalId: string,
  values: EntryPatch,
): Promise<Entry | undefined> {
  const patch: EntryPatch = { updatedAt: values.updatedAt };
  if (values.title !== undefined) patch.title = values.title;
  if (values.body !== undefined) patch.body = values.body;
  if (values.mood !== undefined) patch.mood = values.mood;
  if (values.visibility !== undefined) patch.visibility = values.visibility;
  if (values.showAuthor !== undefined) patch.showAuthor = values.showAuthor;
  if (values.publishedAt !== undefined) patch.publishedAt = values.publishedAt;

  const [entry] = await db
    .update(entries)
    .set(patch)
    .where(and(eq(entries.id, id), eq(entries.ownerPrincipalId, ownerPrincipalId)))
    .returning();
  return entry;
}

export type DeletedEntry = {
  entry: Entry;
  blobKeys: string[];
};

export async function deleteEntryForUser(
  db: EntryDatabase,
  id: string,
  ownerPrincipalId: string,
): Promise<DeletedEntry | undefined> {
  return db.transaction(async (tx) => {
    const [entry] = await tx
      .select()
      .from(entries)
      .where(and(eq(entries.id, id), eq(entries.ownerPrincipalId, ownerPrincipalId)))
      .limit(1);
    if (!entry) return undefined;

    const items = await tx
      .select({ blobKey: attachments.blobKey })
      .from(attachments)
      .where(eq(attachments.entryId, id));

    await tx
      .delete(entries)
      .where(and(eq(entries.id, id), eq(entries.ownerPrincipalId, ownerPrincipalId)));
    await tx.delete(attachments).where(eq(attachments.entryId, id));
    return { entry, blobKeys: items.map((item) => item.blobKey) };
  });
}

const publicPostColumns = {
  id: entries.id,
  title: entries.title,
  body: entries.body,
  mood: entries.mood,
  publishedAt: entries.publishedAt,
  updatedAt: entries.updatedAt,
  ownerPrincipalId: entries.ownerPrincipalId,
  showAuthor: entries.showAuthor,
  authorUsername: principals.username,
};

const publicPostListColumns = {
  ...publicPostColumns,
  ownerKind: principals.kind,
  ownerExpiresAt: principals.expiresAt,
};

function livingOwnerCondition(now: string) {
  return or(isNull(principals.expiresAt), gt(principals.expiresAt, now))!;
}

export async function getPublicPost(
  db: EntryDatabase,
  id: string,
): Promise<PublicPostRecord | undefined> {
  const [post] = await db
    .select(publicPostColumns)
    .from(entries)
    .leftJoin(principals, eq(entries.ownerPrincipalId, principals.id))
    .where(and(eq(entries.id, id), eq(entries.visibility, "public")))
    .limit(1);
  return post;
}

function expiredDisposableOwnerCondition(now: string) {
  return and(
    notInArray(principals.kind, ["linked", "clerk"]),
    isNotNull(principals.expiresAt),
    lte(principals.expiresAt, now),
  )!;
}

export async function getRandomPublicPost(
  db: EntryDatabase,
  now = isoTimestamp(),
): Promise<PublicPostRecord | undefined> {
  const [post] = await db
    .select(publicPostColumns)
    .from(entries)
    .innerJoin(principals, eq(entries.ownerPrincipalId, principals.id))
    .where(and(eq(entries.visibility, "public"), livingOwnerCondition(now)))
    .orderBy(sql`random()`)
    .limit(1);
  return post;
}

export async function getRandomExpiredPublicPost(
  db: EntryDatabase,
  now = isoTimestamp(),
): Promise<PublicPostRecord | undefined> {
  const [post] = await db
    .select(publicPostColumns)
    .from(entries)
    .innerJoin(principals, eq(entries.ownerPrincipalId, principals.id))
    .where(and(eq(entries.visibility, "public"), expiredDisposableOwnerCondition(now)))
    .orderBy(sql`random()`)
    .limit(1);
  return post;
}

export type PublicPostCursor = {
  publishedAt: string;
  id: string;
};

function publicPostDate(post: Pick<PublicPostRecord, "publishedAt" | "updatedAt">): string {
  return post.publishedAt ?? post.updatedAt;
}

export async function listPublicPosts(
  db: EntryDatabase,
  limit: number,
  cursor?: PublicPostCursor,
): Promise<PublicPostListRow[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ENTRY_LIST_LIMIT + 1) {
    throw new RangeError(`limit must be an integer between 1 and ${MAX_ENTRY_LIST_LIMIT + 1}.`);
  }

  const publishedAt = sql<string>`coalesce(${entries.publishedAt}, ${entries.updatedAt})`;
  const conditions = [eq(entries.visibility, "public")];
  if (cursor) {
    conditions.push(
      or(
        lt(publishedAt, cursor.publishedAt),
        and(eq(publishedAt, cursor.publishedAt), lt(entries.id, cursor.id)),
      )!,
    );
  }

  return db
    .select(publicPostListColumns)
    .from(entries)
    .leftJoin(principals, eq(entries.ownerPrincipalId, principals.id))
    .where(and(...conditions))
    .orderBy(desc(publishedAt), desc(entries.id))
    .limit(limit);
}

export function publicPostCursor(post: PublicPostRecord): PublicPostCursor {
  return { publishedAt: publicPostDate(post), id: post.id };
}
