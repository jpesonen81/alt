import { Hono } from "hono";
import { withDb } from "../db";
import {
  createEntryForUser,
  deleteEntryForUser,
  getEntryForUser,
  getEntryOwnerId,
  listEntriesForUser,
  updateEntryForUser,
  type EntryDatabase,
} from "../db/entries";
import type { Entry } from "../db/schema";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import {
  entryChangedEvent,
  publicPostChangedEvent,
  publishRealtimeEvents,
} from "../lib/realtime";
import { MAX_ENTRY_JSON_BODY_BYTES } from "../lib/entryLimits";
import { createEntryId, isoTimestamp } from "../lib/ids";
import {
  parseEntryCreateInput,
  parseEntryListLimit,
  parseEntryUpdateInput,
} from "../lib/validation";
import type { AuthVariables } from "../middleware/auth";

export const entryRoutes = new Hono<{ Bindings: EnvBindings; Variables: AuthVariables }>();

async function entryAccessError(
  db: EntryDatabase,
  id: string,
  clerkUserId: string,
): Promise<AppError> {
  const ownerId = await getEntryOwnerId(db, id);
  if (ownerId !== undefined && ownerId !== clerkUserId) {
    return new AppError(403, "forbidden", "You do not have access to this entry.");
  }
  return new AppError(404, "not_found", "Entry not found.");
}

async function getEntryOrThrow(
  db: EntryDatabase,
  id: string,
  clerkUserId: string,
): Promise<Entry> {
  const entry = await getEntryForUser(db, id, clerkUserId);
  if (entry) return entry;
  throw await entryAccessError(db, id, clerkUserId);
}

function bodyTooLarge(): AppError {
  return new AppError(
    413,
    "payload_too_large",
    `Request body must be at most ${MAX_ENTRY_JSON_BODY_BYTES} bytes.`,
  );
}

async function readJsonBody(request: Request): Promise<unknown> {
  const rawContentLength = request.headers.get("content-length");
  const contentLength = rawContentLength === null ? undefined : Number(rawContentLength);
  if (contentLength !== undefined && Number.isFinite(contentLength) && contentLength > MAX_ENTRY_JSON_BODY_BYTES) {
    throw bodyTooLarge();
  }
  if (!request.body) {
    throw new AppError(400, "bad_request", "Request body must be valid JSON.");
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_ENTRY_JSON_BODY_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw bodyTooLarge();
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

async function parseJsonBody(request: Request): Promise<unknown> {
  try {
    return await readJsonBody(request);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(400, "bad_request", "Request body must be valid JSON.");
  }
}

entryRoutes.get("/", async (c) => {
  if (c.req.query("cursor") !== undefined) {
    throw new AppError(400, "validation_error", "Cursor pagination is not implemented yet.");
  }
  const limit = parseEntryListLimit(c.req.query("limit"));
  const items = await withDb(getEnv(c.env), async (db) =>
    listEntriesForUser(db, c.get("clerkUserId"), limit),
  );
  return c.json({ items, nextCursor: null });
});

entryRoutes.post("/", async (c) => {
  const input = parseEntryCreateInput(await parseJsonBody(c.req.raw));
  const now = isoTimestamp();
  const entry = await withDb(getEnv(c.env), (db) =>
    createEntryForUser(db, c.get("clerkUserId"), {
      id: createEntryId(),
      title: input.title,
      body: input.body,
      ...(input.mood === undefined ? {} : { mood: input.mood }),
      visibility: input.visibility ?? "private",
      publishedAt: input.visibility === "public" ? now : null,
      createdAt: now,
      updatedAt: now,
    }),
  );
  await publishRealtimeEvents(c.env, [
    entryChangedEvent(c.get("clerkUserId"), entry.id, "created"),
    ...(entry.visibility === "public" ? [publicPostChangedEvent(entry.id, "published")] : []),
  ]);
  return c.json(entry, 201);
});

entryRoutes.get("/:id", async (c) => {
  const entry = await withDb(getEnv(c.env), (db) =>
    getEntryOrThrow(db, c.req.param("id"), c.get("clerkUserId")),
  );
  return c.json(entry);
});

entryRoutes.patch("/:id", async (c) => {
  const input = parseEntryUpdateInput(await parseJsonBody(c.req.raw));
  const updatedAt = isoTimestamp();
  const { entry, previousVisibility } = await withDb(getEnv(c.env), async (db) => {
    const current = await getEntryOrThrow(db, c.req.param("id"), c.get("clerkUserId"));
    const visibility = input.visibility ?? current.visibility;
    const publishedAt =
      input.visibility === undefined
        ? current.publishedAt
        : visibility === "public"
          ? (current.publishedAt ?? updatedAt)
          : null;
    const updated = await updateEntryForUser(db, c.req.param("id"), c.get("clerkUserId"), {
      ...input,
      visibility,
      publishedAt,
      updatedAt,
    });
    if (updated) return { entry: updated, previousVisibility: current.visibility };
    throw await entryAccessError(db, c.req.param("id"), c.get("clerkUserId"));
  });
  const publicEvents =
    previousVisibility !== "public" && entry.visibility === "public"
      ? [publicPostChangedEvent(entry.id, "published")]
      : previousVisibility === "public" && entry.visibility !== "public"
        ? [publicPostChangedEvent(entry.id, "unpublished")]
        : entry.visibility === "public"
          ? [publicPostChangedEvent(entry.id, "updated")]
          : [];
  await publishRealtimeEvents(c.env, [
    entryChangedEvent(c.get("clerkUserId"), entry.id, "updated"),
    ...publicEvents,
  ]);
  return c.json(entry);
});

entryRoutes.delete("/:id", async (c) => {
  const existing = await withDb(getEnv(c.env), (db) =>
    getEntryOrThrow(db, c.req.param("id"), c.get("clerkUserId")),
  );
  await withDb(getEnv(c.env), async (db) => {
    const deleted = await deleteEntryForUser(db, c.req.param("id"), c.get("clerkUserId"));
    if (deleted) return;
    throw await entryAccessError(db, c.req.param("id"), c.get("clerkUserId"));
  });
  await publishRealtimeEvents(c.env, [
    entryChangedEvent(c.get("clerkUserId"), existing.id, "deleted"),
    ...(existing.visibility === "public" ? [publicPostChangedEvent(existing.id, "unpublished")] : []),
  ]);
  return c.body(null, 204);
});

entryRoutes.all("/", (c) => {
  c.header("Allow", "GET, POST");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for /api/entries.`);
});

entryRoutes.all("/:id", (c) => {
  c.header("Allow", "GET, PATCH, DELETE");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this entry.`);
});
