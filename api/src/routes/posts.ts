import { Hono } from "hono";
import { withDb } from "../db";
import { getAttachmentForEntry, listAttachmentsForEntry } from "../db/attachments";
import {
  getPublicPost,
  getRandomPublicPost,
  type EntryDatabase,
  type PublicPostRecord,
} from "../db/entries";
import { burnExpiredDisposable, type BurnedPrincipal } from "../db/principals";
import { WEBP_MEDIA_TYPE } from "../lib/attachmentLimits";
import { createBlobStore } from "../lib/blob";
import { scheduleBurnCleanup } from "../lib/burnCleanup";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import type { Attachment } from "../db/schema";

export const postRoutes = new Hono<{ Bindings: EnvBindings }>();

function toPublicPost(post: PublicPostRecord, items: Attachment[]) {
  return {
    id: post.id,
    title: post.title,
    body: post.body,
    mood: post.mood,
    publishedAt: post.publishedAt ?? post.updatedAt,
    attachments: items.map((item) => ({ id: item.id })),
  };
}

function postNotFound(): AppError {
  return new AppError(404, "not_found", "This post is no longer public or does not exist.");
}

async function livingPublicPost(
  db: EntryDatabase,
  post: PublicPostRecord | undefined,
): Promise<{ post?: PublicPostRecord; burned?: BurnedPrincipal }> {
  if (!post) return {};
  const burned = await burnExpiredDisposable(db, post.ownerPrincipalId);
  if (burned) return { burned };
  return { post };
}

postRoutes.get("/random", async (c) => {
  const { payload, burned } = await withDb(getEnv(c.env), async (db) => {
    const corpses: BurnedPrincipal[] = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const found = await livingPublicPost(db, await getRandomPublicPost(db));
      if (found.burned) corpses.push(found.burned);
      if (!found.post) {
        if (!found.burned) break;
        continue;
      }
      const items = await listAttachmentsForEntry(db, found.post.id);
      return { payload: toPublicPost(found.post, items), burned: corpses };
    }
    return { payload: null, burned: corpses };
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
  return new Response(stored.body, {
    headers: {
      "Content-Type": WEBP_MEDIA_TYPE,
      "Cache-Control": "no-store",
    },
  });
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
