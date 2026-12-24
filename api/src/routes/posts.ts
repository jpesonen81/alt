import { Hono } from "hono";
import { withDb } from "../db";
import { getPublicPost, getRandomPublicPost, type PublicPostRecord } from "../db/entries";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";

export const postRoutes = new Hono<{ Bindings: EnvBindings }>();

function toPublicPost(post: PublicPostRecord) {
  return {
    id: post.id,
    title: post.title,
    body: post.body,
    mood: post.mood,
    publishedAt: post.publishedAt ?? post.updatedAt,
  };
}

function postNotFound(): AppError {
  return new AppError(404, "not_found", "This post is no longer public or does not exist.");
}

postRoutes.get("/random", async (c) => {
  const post = await withDb(getEnv(c.env), (db) => getRandomPublicPost(db));
  return c.json(post ? toPublicPost(post) : null);
});

postRoutes.get("/:id", async (c) => {
  const post = await withDb(getEnv(c.env), (db) => getPublicPost(db, c.req.param("id")));
  if (!post) throw postNotFound();
  return c.json(toPublicPost(post));
});

postRoutes.all("/random", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for /api/posts/random.`);
});

postRoutes.all("/:id", (c) => {
  c.header("Allow", "GET");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this post.`);
});
