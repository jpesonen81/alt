import { Hono } from "hono";
import { withDb } from "../db";
import {
  countAttachmentsForEntry,
  createAttachment,
  deleteAttachmentForEntry,
  getAttachmentForEntry,
  groupAttachmentsByEntry,
  listAttachmentsForEntries,
  listAttachmentsForEntry,
  toAttachmentSummary,
} from "../db/attachments";
import {
  createEntryForUser,
  deleteEntryForUser,
  getEntryForUser,
  getEntryOwnerId,
  listEntriesForUser,
  updateEntryForUser,
  type EntryDatabase,
} from "../db/entries";
import type { Attachment, Entry } from "../db/schema";
import { MAX_ATTACHMENTS_PER_ENTRY, WEBP_MEDIA_TYPE } from "../lib/attachmentLimits";
import { blobObjectKey, createBlobStore } from "../lib/blob";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import {
  entryChangedEvent,
  publicPostChangedEvent,
  publishRealtimeEvents,
} from "../lib/realtime";
import { MAX_ENTRY_JSON_BODY_BYTES } from "../lib/entryLimits";
import { createAttachmentId, createEntryId, isoTimestamp } from "../lib/ids";
import {
  parseEntryCreateInput,
  parseEntryListLimit,
  parseEntryUpdateInput,
} from "../lib/validation";
import { isWebpBytes, isWebpContentType, readAttachmentBody } from "../lib/webp";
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

function toEntryJson(entry: Entry, items: Attachment[]) {
  return {
    ...entry,
    attachments: items.map(toAttachmentSummary),
  };
}

async function entryJson(
  db: EntryDatabase,
  entry: Entry,
) {
  const items = await listAttachmentsForEntry(db, entry.id);
  return toEntryJson(entry, items);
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

function imageResponse(body: ReadableStream<Uint8Array>): Response {
  return new Response(body, {
    headers: {
      "Content-Type": WEBP_MEDIA_TYPE,
      "Cache-Control": "private, no-store",
    },
  });
}

async function publishEntryChange(
  env: EnvBindings,
  clerkUserId: string,
  entry: Entry,
  action: "created" | "updated" | "deleted",
): Promise<void> {
  const publicEvents =
    action === "deleted"
      ? entry.visibility === "public"
        ? [publicPostChangedEvent(entry.id, "unpublished")]
        : []
      : entry.visibility === "public"
        ? [publicPostChangedEvent(entry.id, action === "created" ? "published" : "updated")]
        : [];
  await publishRealtimeEvents(env, [
    entryChangedEvent(clerkUserId, entry.id, action),
    ...publicEvents,
  ]);
}

entryRoutes.get("/", async (c) => {
  if (c.req.query("cursor") !== undefined) {
    throw new AppError(400, "validation_error", "Cursor pagination is not implemented yet.");
  }
  const limit = parseEntryListLimit(c.req.query("limit"));
  const items = await withDb(getEnv(c.env), async (db) => {
    const entries = await listEntriesForUser(db, c.get("clerkUserId"), limit);
    const grouped = groupAttachmentsByEntry(
      await listAttachmentsForEntries(
        db,
        entries.map((entry) => entry.id),
      ),
    );
    return entries.map((entry) => toEntryJson(entry, grouped.get(entry.id) ?? []));
  });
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
  return c.json(toEntryJson(entry, []), 201);
});

entryRoutes.post("/:id/attachments", async (c) => {
  if (!isWebpContentType(c.req.header("content-type"))) {
    throw new AppError(400, "validation_error", "Images must be uploaded as image/webp.");
  }
  const bytes = await readAttachmentBody(c.req.raw);
  if (!isWebpBytes(bytes)) {
    throw new AppError(400, "validation_error", "Images must be WebP.");
  }

  const env = getEnv(c.env);
  const blob = createBlobStore(env);
  const clerkUserId = c.get("clerkUserId");
  const entryId = c.req.param("id");
  const attachmentId = createAttachmentId();
  const blobKey = blobObjectKey(clerkUserId, entryId, attachmentId);
  const createdAt = isoTimestamp();

  const created = await withDb(env, async (db) => {
    const entry = await getEntryOrThrow(db, entryId, clerkUserId);
    const count = await countAttachmentsForEntry(db, entry.id);
    if (count >= MAX_ATTACHMENTS_PER_ENTRY) {
      throw new AppError(400, "validation_error", `An entry can have at most ${MAX_ATTACHMENTS_PER_ENTRY} images.`);
    }
    await blob.put(blobKey, bytes, WEBP_MEDIA_TYPE);
    try {
      const attachment = await createAttachment(db, {
        id: attachmentId,
        clerkUserId,
        entryId: entry.id,
        blobKey,
        fileName: `${attachmentId}.webp`,
        mediaType: WEBP_MEDIA_TYPE,
        byteSize: bytes.byteLength,
        createdAt,
      });
      return { entry, attachment };
    } catch (error) {
      await blob.del([blobKey]).catch(() => undefined);
      throw error;
    }
  });

  await publishEntryChange(c.env, clerkUserId, created.entry, "updated");
  return c.json(toAttachmentSummary(created.attachment), 201);
});

entryRoutes.get("/:id/attachments/:attachmentId", async (c) => {
  const env = getEnv(c.env);
  const clerkUserId = c.get("clerkUserId");
  const attachment = await withDb(env, async (db) => {
    await getEntryOrThrow(db, c.req.param("id"), clerkUserId);
    const found = await getAttachmentForEntry(db, c.req.param("id"), c.req.param("attachmentId"));
    if (!found || found.clerkUserId !== clerkUserId) {
      throw new AppError(404, "not_found", "Image not found.");
    }
    return found;
  });
  const stored = await createBlobStore(env).get(attachment.blobKey);
  if (!stored) throw new AppError(404, "not_found", "Image not found.");
  return imageResponse(stored.body);
});

entryRoutes.delete("/:id/attachments/:attachmentId", async (c) => {
  const env = getEnv(c.env);
  const clerkUserId = c.get("clerkUserId");
  const blob = createBlobStore(env);
  const deleted = await withDb(env, async (db) => {
    const entry = await getEntryOrThrow(db, c.req.param("id"), clerkUserId);
    const attachment = await getAttachmentForEntry(db, entry.id, c.req.param("attachmentId"));
    if (!attachment || attachment.clerkUserId !== clerkUserId) {
      throw new AppError(404, "not_found", "Image not found.");
    }
    await blob.del([attachment.blobKey]);
    const removed = await deleteAttachmentForEntry(db, entry.id, attachment.id);
    if (!removed) throw new AppError(404, "not_found", "Image not found.");
    return entry;
  });
  await publishEntryChange(c.env, clerkUserId, deleted, "updated");
  return c.body(null, 204);
});

entryRoutes.get("/:id", async (c) => {
  const payload = await withDb(getEnv(c.env), async (db) => {
    const entry = await getEntryOrThrow(db, c.req.param("id"), c.get("clerkUserId"));
    return entryJson(db, entry);
  });
  return c.json(payload);
});

entryRoutes.patch("/:id", async (c) => {
  const input = parseEntryUpdateInput(await parseJsonBody(c.req.raw));
  const updatedAt = isoTimestamp();
  const { entry, previousVisibility, attachments } = await withDb(getEnv(c.env), async (db) => {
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
    if (updated) {
      return {
        entry: updated,
        previousVisibility: current.visibility,
        attachments: await listAttachmentsForEntry(db, updated.id),
      };
    }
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
  return c.json(toEntryJson(entry, attachments));
});

entryRoutes.delete("/:id", async (c) => {
  const env = getEnv(c.env);
  const clerkUserId = c.get("clerkUserId");
  const existing = await withDb(env, async (db) => {
    const entry = await getEntryOrThrow(db, c.req.param("id"), clerkUserId);
    const items = await listAttachmentsForEntry(db, entry.id);
    return { entry, blobKeys: items.map((item) => item.blobKey) };
  });
  if (existing.blobKeys.length > 0) {
    await createBlobStore(env).del(existing.blobKeys);
  }
  await withDb(env, async (db) => {
    const deleted = await deleteEntryForUser(db, c.req.param("id"), clerkUserId);
    if (deleted) return;
    throw await entryAccessError(db, c.req.param("id"), clerkUserId);
  });
  await publishRealtimeEvents(c.env, [
    entryChangedEvent(clerkUserId, existing.entry.id, "deleted"),
    ...(existing.entry.visibility === "public" ? [publicPostChangedEvent(existing.entry.id, "unpublished")] : []),
  ]);
  return c.body(null, 204);
});

entryRoutes.all("/", (c) => {
  c.header("Allow", "GET, POST");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for /api/entries.`);
});

entryRoutes.all("/:id/attachments", (c) => {
  c.header("Allow", "POST");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for entry images.`);
});

entryRoutes.all("/:id/attachments/:attachmentId", (c) => {
  c.header("Allow", "GET, DELETE");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this image.`);
});

entryRoutes.all("/:id", (c) => {
  c.header("Allow", "GET, PATCH, DELETE");
  throw new AppError(405, "method_not_allowed", `Method ${c.req.method} is not supported for this entry.`);
});
