import { Hono } from "hono";
import { withDb } from "../db";
import {
  getAttachmentForEntry,
  groupAttachmentsByEntry,
  listAttachmentsForEntries,
  listAttachmentsForEntry,
  toAttachmentSummary,
} from "../db/attachments";
import { getEntryOwnerId, type EntryDatabase } from "../db/entries";
import {
  burnExpiredPrincipals,
  createFriendGrant,
  deleteFriendGrant,
  findLivingFriendByUsername,
  getFriendEntry,
  listFriendFeed,
  listFriendGrants,
  type FriendFeedRow,
  type FriendGrantRow,
} from "../db/friends";
import { getPrincipal, isExpiredDisposable, type BurnedPrincipal } from "../db/principals";
import type { Attachment } from "../db/schema";
import { WEBP_MEDIA_TYPE } from "../lib/attachmentLimits";
import { createBlobStore } from "../lib/blob";
import { scheduleBurnCleanup } from "../lib/burnCleanup";
import { decodeEntryCursor, encodeEntryCursor, entryCursor } from "../lib/entryCursor";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { isValidUsername, normalizeUsername } from "../lib/username";
import { parseEntryListLimit } from "../lib/validation";
import type { AuthVariables } from "../middleware/auth";

export const friendRoutes = new Hono<{ Bindings: EnvBindings; Variables: AuthVariables }>();

function parseFriendUsername(raw: string): string {
  const username = normalizeUsername(raw);
  if (!isValidUsername(username)) {
    throw new AppError(400, "validation_error", "Choose a valid username.", { field: "username" });
  }
  return username;
}

async function requirePrincipal(db: EntryDatabase, principalId: string): Promise<void> {
  const principal = await getPrincipal(db, principalId);
  if (!principal) {
    throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
  }
}

function friendAccessError(ownerPrincipalId: string | undefined): AppError {
  if (ownerPrincipalId !== undefined) {
    return new AppError(403, "forbidden", "You do not have access to this entry.");
  }
  return new AppError(404, "not_found", "Entry not found.");
}

async function lookupFriendEntry(
  db: EntryDatabase,
  id: string,
  readerPrincipalId: string,
): Promise<{ row: FriendFeedRow | undefined; burned: BurnedPrincipal[] }> {
  const row = await getFriendEntry(db, id, readerPrincipalId);
  if (!row) throw friendAccessError(await getEntryOwnerId(db, id));
  if (
    isExpiredDisposable({
      kind: row.ownerKind ?? "",
      expiresAt: row.ownerExpiresAt,
    })
  ) {
    return {
      row: undefined,
      burned: await burnExpiredPrincipals(db, [
        {
          id: row.entry.ownerPrincipalId,
          kind: row.ownerKind ?? "",
          expiresAt: row.ownerExpiresAt,
        },
      ]),
    };
  }
  if (!row.authorUsername) throw friendAccessError(row.entry.ownerPrincipalId);
  return { row, burned: [] };
}

function toFriendEntryJson(row: FriendFeedRow, items: Attachment[]) {
  const entry = row.entry;
  return {
    id: entry.id,
    title: entry.title,
    body: entry.body,
    mood: entry.mood,
    visibility: entry.visibility,
    publishedAt: entry.publishedAt,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    authorUsername: row.authorUsername!,
    attachments: items.map(toAttachmentSummary),
  };
}

function livingUsername(row: FriendGrantRow): string | null {
  if (!row.username || isExpiredDisposable(row)) return null;
  return row.username;
}

function usernames(rows: FriendGrantRow[]): { username: string }[] {
  return rows.flatMap((row) => {
    const username = livingUsername(row);
    return username ? [{ username }] : [];
  });
}

friendRoutes.get("/", async (c) => {
  const result = await withDb(getEnv(c.env), async (db) => {
    const principalId = c.get("principalId");
    await requirePrincipal(db, principalId);
    const grants = await listFriendGrants(db, principalId);
    const burned = await burnExpiredPrincipals(
      db,
      [...grants.outgoing, ...grants.incoming].map((row) => ({
        id: row.principalId,
        kind: row.kind,
        expiresAt: row.expiresAt,
      })),
    );
    return {
      outgoing: usernames(grants.outgoing),
      incoming: usernames(grants.incoming),
      burned,
    };
  });
  await scheduleBurnCleanup(c, c.env, result.burned);
  return c.json({ outgoing: result.outgoing, incoming: result.incoming });
});

friendRoutes.put("/grants/:username", async (c) => {
  const username = parseFriendUsername(c.req.param("username"));
  const principalId = c.get("principalId");
  const result = await withDb(getEnv(c.env), async (db): Promise<{
    username: string;
    created: boolean;
    burned: BurnedPrincipal[];
  }> => {
    await requirePrincipal(db, principalId);
    const target = await findLivingFriendByUsername(db, username);
    if (target.burned) return { username, created: false, burned: [target.burned] };
    if (!target.principal) throw new AppError(404, "not_found", "Friend not found.");
    if (target.principal.id === principalId) {
      throw new AppError(400, "validation_error", "You cannot add yourself as a friend.", {
        field: "username",
      });
    }
    const created = await createFriendGrant(db, principalId, target.principal.id);
    return { username: target.principal.username ?? username, created, burned: [] };
  });
  await scheduleBurnCleanup(c, c.env, result.burned);
  if (result.burned.length > 0) throw new AppError(404, "not_found", "Friend not found.");
  return c.json({ username: result.username }, result.created ? 201 : 200);
});

friendRoutes.delete("/grants/:username", async (c) => {
  const username = parseFriendUsername(c.req.param("username"));
  const principalId = c.get("principalId");
  const result = await withDb(getEnv(c.env), async (db): Promise<{
    burned: BurnedPrincipal[];
  }> => {
    await requirePrincipal(db, principalId);
    const target = await findLivingFriendByUsername(db, username);
    if (target.burned) return { burned: [target.burned] };
    if (!target.principal) throw new AppError(404, "not_found", "Friend not found.");
    const deleted = await deleteFriendGrant(db, principalId, target.principal.id);
    if (!deleted) throw new AppError(404, "not_found", "Friend grant not found.");
    return { burned: [] };
  });
  await scheduleBurnCleanup(c, c.env, result.burned);
  if (result.burned.length > 0) throw new AppError(404, "not_found", "Friend not found.");
  return c.body(null, 204);
});

friendRoutes.get("/feed", async (c) => {
  const limit = parseEntryListLimit(c.req.query("limit"));
  const cursor = decodeEntryCursor(c.req.query("cursor"));
  const result = await withDb(getEnv(c.env), async (db) => {
    const principalId = c.get("principalId");
    await requirePrincipal(db, principalId);
    const page = await listFriendFeed(db, principalId, limit, cursor);
    const rows = page.rows.slice(0, limit);
    const grouped = groupAttachmentsByEntry(
      await listAttachmentsForEntries(
        db,
        rows.map((row) => row.entry.id),
      ),
    );
    const hasMore = page.rows.length > limit || !page.exhausted;
    const cursorRow = page.rows.length > limit ? rows[rows.length - 1] : page.lastScanned;
    return {
      items: rows.map((row) => toFriendEntryJson(row, grouped.get(row.entry.id) ?? [])),
      nextCursor: hasMore && cursorRow ? encodeEntryCursor(entryCursor(cursorRow.entry)) : null,
      burned: page.burned,
    };
  });
  await scheduleBurnCleanup(c, c.env, result.burned);
  return c.json({ items: result.items, nextCursor: result.nextCursor });
});

friendRoutes.get("/entries/:id", async (c) => {
  const result = await withDb(getEnv(c.env), async (db): Promise<{
    row: FriendFeedRow | undefined;
    items: Attachment[];
    burned: BurnedPrincipal[];
  }> => {
    const lookup = await lookupFriendEntry(db, c.req.param("id"), c.get("principalId"));
    if (!lookup.row) return { row: undefined, items: [], burned: lookup.burned };
    return {
      row: lookup.row,
      items: await listAttachmentsForEntry(db, lookup.row.entry.id),
      burned: lookup.burned,
    };
  });
  await scheduleBurnCleanup(c, c.env, result.burned);
  if (!result.row) throw new AppError(404, "not_found", "Entry not found.");
  return c.json(toFriendEntryJson(result.row, result.items));
});

friendRoutes.get("/entries/:id/attachments/:attachmentId", async (c) => {
  const env = getEnv(c.env);
  const result = await withDb(env, async (db): Promise<{
    attachment: Attachment | undefined;
    burned: BurnedPrincipal[];
  }> => {
    const lookup = await lookupFriendEntry(db, c.req.param("id"), c.get("principalId"));
    if (!lookup.row) return { attachment: undefined, burned: lookup.burned };
    const attachment = await getAttachmentForEntry(
      db,
      lookup.row.entry.id,
      c.req.param("attachmentId"),
    );
    if (!attachment || attachment.ownerPrincipalId !== lookup.row.entry.ownerPrincipalId) {
      throw new AppError(404, "not_found", "Image not found.");
    }
    return { attachment, burned: lookup.burned };
  });
  await scheduleBurnCleanup(c, c.env, result.burned);
  if (!result.attachment) throw new AppError(404, "not_found", "Image not found.");
  const stored = await createBlobStore(env).get(result.attachment.blobKey);
  if (!stored) throw new AppError(404, "not_found", "Image not found.");
  c.header("Content-Type", WEBP_MEDIA_TYPE);
  c.header("Cache-Control", "private, no-store");
  return c.body(stored.body);
});

friendRoutes.all("/", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for /api/friends.`);
});

friendRoutes.all("/feed", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for /api/friends/feed.`);
});

friendRoutes.all("/grants/:username", (c) => {
  c.header("Allow", "PUT, DELETE");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this friend grant.`);
});

friendRoutes.all("/entries/:id", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this friend entry.`);
});

friendRoutes.all("/entries/:id/attachments/:attachmentId", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this friend image.`);
});
