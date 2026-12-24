import { Hono } from "hono";
import { withDb } from "../db";
import { getAttachmentForEntry, listAttachmentsForEntry } from "../db/attachments";
import { getPublicPost, getRandomPublicPost, type PublicPostRecord } from "../db/entries";
import { WEBP_MEDIA_TYPE } from "../lib/attachmentLimits";
import { createBlobStore } from "../lib/blob";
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

postRoutes.get("/random", async (c) => {
  const payload = await withDb(getEnv(c.env), async (db) => {
    const post = await getRandomPublicPost(db);
    if (!post) return null;
    const items = await listAttachmentsForEntry(db, post.id);
    return toPublicPost(post, items);
  });
  return c.json(payload);
});

postRoutes.get("/:id/attachments/:attachmentId", async (c) => {
  const env = getEnv(c.env);
  const attachment = await withDb(env, async (db) => {
    const post = await getPublicPost(db, c.req.param("id"));
    if (!post) throw postNotFound();
    const found = await getAttachmentForEntry(db, post.id, c.req.param("attachmentId"));
    if (!found) throw new AppError(404, "not_found", "Image not found.");
    return found;
  });
  const stored = await createBlobStore(env).get(attachment.blobKey);
  if (!stored) throw new AppError(404, "not_found", "Image not found.");
  return new Response(stored.body, {
    headers: {
      "Content-Type": WEBP_MEDIA_TYPE,
      "Cache-Control": "public, max-age=60",
    },
  });
});

postRoutes.get("/:id", async (c) => {
  const payload = await withDb(getEnv(c.env), async (db) => {
    const post = await getPublicPost(db, c.req.param("id"));
    if (!post) return undefined;
    const items = await listAttachmentsForEntry(db, post.id);
    return toPublicPost(post, items);
  });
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
