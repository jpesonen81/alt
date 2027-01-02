import { and, asc, desc, eq, isNotNull, lt, ne, or } from "drizzle-orm";
import { entryCursor, type EntryCursor } from "../lib/entryCursor";
import { MAX_ENTRY_LIST_LIMIT } from "../lib/entryLimits";
import { createRelationshipId, isoTimestamp } from "../lib/ids";
import { burnPrincipal, isExpiredDisposable, type BurnedPrincipal } from "./principals";
import {
  entries,
  identities,
  principals,
  relationships,
  type Entry,
  type Principal,
} from "./schema";
import type { EntryDatabase } from "./entries";

export type FriendGrantRow = {
  principalId: string;
  username: string | null;
  kind: string;
  expiresAt: string | null;
};

export type FriendFeedRow = {
  entry: Entry;
  authorUsername: string | null;
  ownerKind: string | null;
  ownerExpiresAt: string | null;
};

export type FriendFeedPage = {
  rows: FriendFeedRow[];
  burned: BurnedPrincipal[];
  lastScanned: FriendFeedRow | undefined;
  exhausted: boolean;
};

const friendGrantColumns = {
  principalId: principals.id,
  username: principals.username,
  kind: principals.kind,
  expiresAt: principals.expiresAt,
};

const friendFeedColumns = {
  entry: entries,
  authorUsername: principals.username,
  ownerKind: principals.kind,
  ownerExpiresAt: principals.expiresAt,
};

export async function listFriendGrants(
  db: EntryDatabase,
  principalId: string,
): Promise<{ outgoing: FriendGrantRow[]; incoming: FriendGrantRow[] }> {
  const outgoing = await db
    .select(friendGrantColumns)
    .from(relationships)
    .innerJoin(principals, eq(relationships.toPrincipalId, principals.id))
    .where(
      and(
        eq(relationships.fromPrincipalId, principalId),
        eq(relationships.kind, "friend"),
        isNotNull(principals.username),
      ),
    )
    .orderBy(asc(principals.username));

  const incoming = await db
    .select(friendGrantColumns)
    .from(relationships)
    .innerJoin(principals, eq(relationships.fromPrincipalId, principals.id))
    .where(
      and(
        eq(relationships.toPrincipalId, principalId),
        eq(relationships.kind, "friend"),
        isNotNull(principals.username),
      ),
    )
    .orderBy(asc(principals.username));

  return { outgoing, incoming };
}

export async function listIncomingFriendGrantees(
  db: EntryDatabase,
  ownerPrincipalId: string,
): Promise<string[]> {
  const rows = await db
    .select({
      principalId: relationships.toPrincipalId,
      clerkSubject: identities.subject,
      kind: principals.kind,
      expiresAt: principals.expiresAt,
    })
    .from(relationships)
    .innerJoin(principals, eq(relationships.toPrincipalId, principals.id))
    .leftJoin(
      identities,
      and(
        eq(identities.principalId, principals.id),
        eq(identities.provider, "clerk"),
      ),
    )
    .where(
      and(
        eq(relationships.fromPrincipalId, ownerPrincipalId),
        eq(relationships.kind, "friend"),
      ),
    );
  return rows
    .filter((row) => !isExpiredDisposable({ kind: row.kind, expiresAt: row.expiresAt }))
    .map((row) => row.clerkSubject ?? row.principalId);
}

export async function findFriendPrincipalByUsername(
  db: EntryDatabase,
  username: string,
): Promise<Principal | undefined> {
  const [principal] = await db
    .select()
    .from(principals)
    .where(eq(principals.username, username))
    .limit(1);
  return principal;
}

export async function findLivingFriendByUsername(
  db: EntryDatabase,
  username: string,
): Promise<{ principal: Principal | undefined; burned: BurnedPrincipal | undefined }> {
  const principal = await findFriendPrincipalByUsername(db, username);
  if (!principal) return { principal: undefined, burned: undefined };
  if (!isExpiredDisposable(principal)) return { principal, burned: undefined };
  return { principal: undefined, burned: (await burnPrincipal(db, principal.id)) ?? undefined };
}

export async function burnExpiredPrincipals(
  db: EntryDatabase,
  rows: Array<Pick<Principal, "id" | "kind" | "expiresAt">>,
): Promise<BurnedPrincipal[]> {
  const expiredIds = new Set(
    rows.filter((row) => isExpiredDisposable(row)).map((row) => row.id),
  );
  const burned: BurnedPrincipal[] = [];
  for (const id of expiredIds) {
    const result = await burnPrincipal(db, id);
    if (result) burned.push(result);
  }
  return burned;
}

export async function createFriendGrant(
  db: EntryDatabase,
  fromPrincipalId: string,
  toPrincipalId: string,
): Promise<boolean> {
  const [created] = await db
    .insert(relationships)
    .values({
      id: createRelationshipId(),
      fromPrincipalId,
      toPrincipalId,
      kind: "friend",
      createdAt: isoTimestamp(),
    })
    .onConflictDoNothing({
      target: [relationships.fromPrincipalId, relationships.toPrincipalId, relationships.kind],
    })
    .returning({ id: relationships.id });
  return Boolean(created);
}

export async function deleteFriendGrant(
  db: EntryDatabase,
  fromPrincipalId: string,
  toPrincipalId: string,
): Promise<boolean> {
  const [deleted] = await db
    .delete(relationships)
    .where(
      and(
        eq(relationships.fromPrincipalId, fromPrincipalId),
        eq(relationships.toPrincipalId, toPrincipalId),
        eq(relationships.kind, "friend"),
      ),
    )
    .returning({ id: relationships.id });
  return Boolean(deleted);
}

export async function getFriendEntry(
  db: EntryDatabase,
  id: string,
  readerPrincipalId: string,
): Promise<FriendFeedRow | undefined> {
  const [row] = await db
    .select(friendFeedColumns)
    .from(entries)
    .innerJoin(
      relationships,
      and(
        eq(relationships.fromPrincipalId, entries.ownerPrincipalId),
        eq(relationships.toPrincipalId, readerPrincipalId),
      )!,
    )
    .innerJoin(principals, eq(principals.id, entries.ownerPrincipalId))
    .where(
      and(
        eq(entries.id, id),
        eq(relationships.kind, "friend"),
        ne(entries.ownerPrincipalId, readerPrincipalId),
        ne(entries.visibility, "public"),
        isNotNull(principals.username),
      ),
    )
    .limit(1);
  return row;
}

function assertFeedLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ENTRY_LIST_LIMIT + 1) {
    throw new RangeError(`limit must be an integer between 1 and ${MAX_ENTRY_LIST_LIMIT + 1}.`);
  }
}

async function listFriendFeedPage(
  db: EntryDatabase,
  readerPrincipalId: string,
  limit: number,
  cursor?: EntryCursor,
): Promise<FriendFeedRow[]> {
  assertFeedLimit(limit);
  const conditions = [
    eq(relationships.toPrincipalId, readerPrincipalId),
    eq(relationships.kind, "friend"),
    ne(entries.ownerPrincipalId, readerPrincipalId),
    ne(entries.visibility, "public"),
    isNotNull(principals.username),
  ];
  if (cursor) {
    conditions.push(
      or(
        lt(entries.createdAt, cursor.createdAt),
        and(eq(entries.createdAt, cursor.createdAt), lt(entries.id, cursor.id))!,
      )!,
    );
  }

  return db
    .select(friendFeedColumns)
    .from(entries)
    .innerJoin(
      relationships,
      and(
        eq(relationships.fromPrincipalId, entries.ownerPrincipalId),
        eq(relationships.toPrincipalId, readerPrincipalId),
      )!,
    )
    .innerJoin(principals, eq(principals.id, entries.ownerPrincipalId))
    .where(and(...conditions))
    .orderBy(desc(entries.createdAt), desc(entries.id))
    .limit(limit);
}

const MAX_FRIEND_FEED_SCANS = 8;

export async function listFriendFeed(
  db: EntryDatabase,
  readerPrincipalId: string,
  limit: number,
  cursor?: EntryCursor,
  now = isoTimestamp(),
): Promise<FriendFeedPage> {
  assertFeedLimit(limit);
  const living: FriendFeedRow[] = [];
  const expired: Array<Pick<Principal, "id" | "kind" | "expiresAt">> = [];
  let scanCursor = cursor;
  let lastScanned: FriendFeedRow | undefined;
  let exhausted = false;
  let scans = 0;

  while (living.length <= limit && !exhausted && scans < MAX_FRIEND_FEED_SCANS) {
    scans += 1;
    const found = await listFriendFeedPage(db, readerPrincipalId, limit + 1, scanCursor);
    if (found.length === 0) {
      exhausted = true;
      break;
    }

    for (const row of found) {
      if (
        isExpiredDisposable(
          {
            kind: row.ownerKind ?? "",
            expiresAt: row.ownerExpiresAt,
          },
          now,
        )
      ) {
        expired.push({
          id: row.entry.ownerPrincipalId,
          kind: row.ownerKind ?? "",
          expiresAt: row.ownerExpiresAt,
        });
        continue;
      }
      if (!row.authorUsername) continue;
      living.push(row);
    }

    lastScanned = found[found.length - 1];
    scanCursor = entryCursor(lastScanned.entry);
    if (found.length <= limit) exhausted = true;
  }

  const burned = await burnExpiredPrincipals(db, expired);
  return { rows: living, burned, lastScanned, exhausted };
}
