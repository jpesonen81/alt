import { Hono } from "hono";
import { withDb } from "../db";
import {
  getAttachmentForEntry,
  groupAttachmentsByEntry,
  listAttachmentsForEntries,
  listAttachmentsForEntry,
} from "../db/attachments";
import {
  getPublicPost,
  getRandomExpiredPublicPost,
  getRandomPublicPost,
  listPublicPosts,
  publicPostCursor,
  type EntryDatabase,
  type PublicPostCursor,
  type PublicPostListRow,
  type PublicPostRecord,
} from "../db/entries";
import {
  burnPrincipal,
  getPrincipal,
  isExpiredDisposable,
  type BurnedPrincipal,
} from "../db/principals";
import { WEBP_MEDIA_TYPE } from "../lib/attachmentLimits";
import { createBlobStore } from "../lib/blob";
import { scheduleBurnCleanup } from "../lib/burnCleanup";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { parseEntryListLimit } from "../lib/validation";
import type { Attachment } from "../db/schema";

export const postRoutes = new Hono<{ Bindings: EnvBindings }>();

const MAX_PUBLIC_FEED_SCANS = 8;

function toPublicPost(post: PublicPostRecord, items: Attachment[]) {
  return {
    id: post.id,
    title: post.title,
    body: post.body,
    mood: post.mood,
    publishedAt: post.publishedAt ?? post.updatedAt,
    ...(post.showAuthor && post.authorUsername ? { authorUsername: post.authorUsername } : {}),
    attachments: items.map((item) => ({ id: item.id })),
  };
}

function postNotFound(): AppError {
  return new AppError(404, "not_found", "This post is no longer public or does not exist.");
}

function encodeCursor(post: PublicPostRecord): string {
  return btoa(JSON.stringify(publicPostCursor(post)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function decodeCursor(raw: string | undefined): PublicPostCursor | undefined {
  if (raw === undefined) return undefined;
  try {
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const value = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as unknown;
    if (
      typeof value !== "object" ||
      value === null ||
      typeof (value as Record<string, unknown>).publishedAt !== "string" ||
      typeof (value as Record<string, unknown>).id !== "string"
    ) {
      throw new Error("Invalid cursor");
    }
    return {
      publishedAt: (value as Record<string, string>).publishedAt!,
      id: (value as Record<string, string>).id!,
    };
  } catch {
    throw new AppError(400, "validation_error", "Invalid cursor.", { field: "cursor" });
  }
}

function toPublicRecord(row: PublicPostListRow): PublicPostRecord {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    mood: row.mood,
    publishedAt: row.publishedAt,
    updatedAt: row.updatedAt,
    ownerPrincipalId: row.ownerPrincipalId,
    showAuthor: row.showAuthor,
    authorUsername: row.authorUsername,
  };
}

function isLivingOwner(row: Pick<PublicPostListRow, "ownerKind" | "ownerExpiresAt">): boolean {
  if (!row.ownerKind) return false;
  return !isExpiredDisposable({ kind: row.ownerKind, expiresAt: row.ownerExpiresAt });
}

async function livingPublicPost(
  db: EntryDatabase,
  post: PublicPostRecord | undefined,
): Promise<{ post?: PublicPostRecord; burned?: BurnedPrincipal }> {
  if (!post) return {};
  const principal = await getPrincipal(db, post.ownerPrincipalId);
  if (!principal) return {};
  if (!isExpiredDisposable(principal)) return { post };
  const burned = await burnPrincipal(db, principal.id);
  return { burned: burned ?? undefined };
}

postRoutes.get("/", async (c) => {
  const limit = parseEntryListLimit(c.req.query("limit"));
  const cursor = decodeCursor(c.req.query("cursor"));
  const { items, nextCursor, burned } = await withDb(getEnv(c.env), async (db) => {
    const living: PublicPostRecord[] = [];
    const expiredOwners = new Set<string>();
    let scanCursor = cursor;
    let exhausted = false;
    let lastScanned: PublicPostRecord | undefined;
    let scans = 0;

    while (living.length <= limit && !exhausted && scans < MAX_PUBLIC_FEED_SCANS) {
      scans += 1;
      const found = await listPublicPosts(db, limit + 1, scanCursor);
      if (found.length === 0) {
        exhausted = true;
        break;
      }
      for (const row of found) {
        if (!isLivingOwner(row)) {
          if (row.ownerKind) expiredOwners.add(row.ownerPrincipalId);
          continue;
        }
        living.push(toPublicRecord(row));
        if (living.length > limit) break;
      }
      const last = found[found.length - 1];
      if (last) {
        lastScanned = toPublicRecord(last);
        scanCursor = publicPostCursor(last);
      }
      if (found.length <= limit) exhausted = true;
      if (living.length > limit) break;
    }

    const corpses: BurnedPrincipal[] = [];
    for (const ownerId of expiredOwners) {
      const burnedOwner = await burnPrincipal(db, ownerId);
      if (burnedOwner) corpses.push(burnedOwner);
    }

    const page = living.slice(0, limit);
    const hasMore = living.length > limit || (!exhausted && lastScanned);
    const nextCursor = hasMore
      ? encodeCursor(living.length > limit && page[page.length - 1] ? page[page.length - 1]! : lastScanned!)
      : null;
    const grouped = groupAttachmentsByEntry(
      await listAttachmentsForEntries(
        db,
        page.map((post) => post.id),
      ),
    );
    return {
      items: page.map((post) => toPublicPost(post, grouped.get(post.id) ?? [])),
      nextCursor,
      burned: corpses,
    };
  });
  await scheduleBurnCleanup(c, c.env, burned);
  return c.json({ items, nextCursor });
});

postRoutes.get("/random", async (c) => {
  const { payload, burned } = await withDb(getEnv(c.env), async (db) => {
    const corpses: BurnedPrincipal[] = [];
    const expired = await livingPublicPost(db, await getRandomExpiredPublicPost(db));
    if (expired.burned) corpses.push(expired.burned);
    const found = await livingPublicPost(db, await getRandomPublicPost(db));
    if (found.burned) corpses.push(found.burned);
    if (!found.post) return { payload: null, burned: corpses };
    const items = await listAttachmentsForEntry(db, found.post.id);
    return { payload: toPublicPost(found.post, items), burned: corpses };
  });
  await scheduleBurnCleanup(c, c.env, burned);
  return c.json(payload);
});

postRoutes.get("/:id/attachments/:attachmentId", async (c) => {
  const env = getEnv(c.env);
  const { attachment, missing, burned } = await withDb(env, async (db) => {
    const found = await livingPublicPost(db, await getPublicPost(db, c.req.param("id")));
    if (!found.post) return { missing: "post" as const, burned: found.burned };
    const item = await getAttachmentForEntry(db, found.post.id, c.req.param("attachmentId"));
    if (!item) return { missing: "image" as const };
    return { attachment: item };
  });
  await scheduleBurnCleanup(c, c.env, burned);
  if (missing === "post") throw postNotFound();
  if (!attachment) throw new AppError(404, "not_found", "Image not found.");
  const stored = await createBlobStore(env).get(attachment.blobKey);
  if (!stored) throw new AppError(404, "not_found", "Image not found.");
  c.header("Content-Type", WEBP_MEDIA_TYPE);
  c.header("Cache-Control", "no-store");
  return c.body(stored.body);
});

postRoutes.get("/:id", async (c) => {
  const { payload, burned } = await withDb(getEnv(c.env), async (db) => {
    const found = await livingPublicPost(db, await getPublicPost(db, c.req.param("id")));
    if (!found.post) return { burned: found.burned };
    const items = await listAttachmentsForEntry(db, found.post.id);
    return { payload: toPublicPost(found.post, items), burned: found.burned };
  });
  await scheduleBurnCleanup(c, c.env, burned);
  if (!payload) throw postNotFound();
  return c.json(payload);
});

postRoutes.all("/", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for /api/posts.`);
});

postRoutes.all("/random", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for /api/posts/random.`);
});

postRoutes.all("/:id/attachments/:attachmentId", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this image.`);
});

postRoutes.all("/:id", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this post.`);
});
