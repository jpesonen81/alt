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
  ownerPrincipalId: string,
): Promise<AppError> {
  const ownerId = await getEntryOwnerId(db, id);
  if (ownerId !== undefined && ownerId !== ownerPrincipalId) {
    return new AppError(403, "forbidden", "You do not have access to this entry.");
  }
  return new AppError(404, "not_found", "Entry not found.");
}

async function getEntryOrThrow(
  db: EntryDatabase,
  id: string,
  ownerPrincipalId: string,
): Promise<Entry> {
  const entry = await getEntryForUser(db, id, ownerPrincipalId);
  if (entry) return entry;
  throw await entryAccessError(db, id, ownerPrincipalId);
}

function toEntryJson(entry: Entry, items: Attachment[], clerkUserId?: string) {
  return {
    id: entry.id,
    title: entry.title,
    body: entry.body,
    mood: entry.mood,
    visibility: entry.visibility,
    publishedAt: entry.publishedAt,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    ...(clerkUserId ? { clerkUserId } : {}),
    attachments: items.map(toAttachmentSummary),
  };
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

function realtimeOwnerId(clerkUserId: string | undefined, principalId: string): string {
  return clerkUserId ?? principalId;
}

async function publishEntryChange(
  env: EnvBindings,
  ownerId: string,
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
    entryChangedEvent(ownerId, entry.id, action),
    ...publicEvents,
  ]);
}

entryRoutes.get("/", async (c) => {
  if (c.req.query("cursor") !== undefined) {
    throw new AppError(400, "validation_error", "Cursor pagination is not implemented yet.");
  }
  const limit = parseEntryListLimit(c.req.query("limit"));
  const clerkUserId = c.get("clerkUserId");
  const items = await withDb(getEnv(c.env), async (db) => {
    const entries = await listEntriesForUser(db, c.get("principalId"), limit);
    const grouped = groupAttachmentsByEntry(
      await listAttachmentsForEntries(
        db,
        entries.map((entry) => entry.id),
      ),
    );
    return entries.map((entry) => toEntryJson(entry, grouped.get(entry.id) ?? [], clerkUserId));
  });
  return c.json({ items, nextCursor: null });
});

entryRoutes.post("/", async (c) => {
  const input = parseEntryCreateInput(await parseJsonBody(c.req.raw));
  const now = isoTimestamp();
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const entry = await withDb(getEnv(c.env), (db) =>
    createEntryForUser(db, principalId, {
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
    entryChangedEvent(realtimeOwnerId(clerkUserId, principalId), entry.id, "created"),
    ...(entry.visibility === "public" ? [publicPostChangedEvent(entry.id, "published")] : []),
  ]);
  return c.json(toEntryJson(entry, [], clerkUserId), 201);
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
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const entryId = c.req.param("id");
  const attachmentId = createAttachmentId();
  const blobKey = blobObjectKey(principalId, entryId, attachmentId);
  const createdAt = isoTimestamp();

  const created = await withDb(env, async (db) => {
    const entry = await getEntryOrThrow(db, entryId, principalId);
    const count = await countAttachmentsForEntry(db, entry.id);
    if (count >= MAX_ATTACHMENTS_PER_ENTRY) {
      throw new AppError(400, "validation_error", `An entry can have at most ${MAX_ATTACHMENTS_PER_ENTRY} images.`);
    }
    await blob.put(blobKey, bytes, WEBP_MEDIA_TYPE);
    try {
      const attachment = await createAttachment(db, {
        id: attachmentId,
        ownerPrincipalId: principalId,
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

  await publishEntryChange(c.env, realtimeOwnerId(clerkUserId, principalId), created.entry, "updated");
  return c.json(toAttachmentSummary(created.attachment), 201);
});

entryRoutes.get("/:id/attachments/:attachmentId", async (c) => {
  const env = getEnv(c.env);
  const principalId = c.get("principalId");
  const attachment = await withDb(env, async (db) => {
    await getEntryOrThrow(db, c.req.param("id"), principalId);
    const found = await getAttachmentForEntry(db, c.req.param("id"), c.req.param("attachmentId"));
    if (!found || found.ownerPrincipalId !== principalId) {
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
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const deleted = await withDb(env, async (db) => {
    const entry = await getEntryOrThrow(db, c.req.param("id"), principalId);
    const attachment = await getAttachmentForEntry(db, entry.id, c.req.param("attachmentId"));
    if (!attachment || attachment.ownerPrincipalId !== principalId) {
      throw new AppError(404, "not_found", "Image not found.");
    }
    const removed = await deleteAttachmentForEntry(db, entry.id, attachment.id);
    if (!removed) throw new AppError(404, "not_found", "Image not found.");
    return { entry, blobKey: removed.blobKey };
  });
  await createBlobStore(env).del([deleted.blobKey]).catch(() => undefined);
  await publishEntryChange(c.env, realtimeOwnerId(clerkUserId, principalId), deleted.entry, "updated");
  return c.body(null, 204);
});

entryRoutes.get("/:id", async (c) => {
  const clerkUserId = c.get("clerkUserId");
  const payload = await withDb(getEnv(c.env), async (db) => {
    const entry = await getEntryOrThrow(db, c.req.param("id"), c.get("principalId"));
    const items = await listAttachmentsForEntry(db, entry.id);
    return toEntryJson(entry, items, clerkUserId);
  });
  return c.json(payload);
});

entryRoutes.patch("/:id", async (c) => {
  const input = parseEntryUpdateInput(await parseJsonBody(c.req.raw));
  const updatedAt = isoTimestamp();
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const { entry, previousVisibility, attachments } = await withDb(getEnv(c.env), async (db) => {
    const current = await getEntryOrThrow(db, c.req.param("id"), principalId);
    const visibility = input.visibility ?? current.visibility;
    const publishedAt =
      input.visibility === undefined
        ? current.publishedAt
        : visibility === "public"
          ? (current.publishedAt ?? updatedAt)
          : null;
    const updated = await updateEntryForUser(db, c.req.param("id"), principalId, {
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
    throw await entryAccessError(db, c.req.param("id"), principalId);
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
    entryChangedEvent(realtimeOwnerId(clerkUserId, principalId), entry.id, "updated"),
    ...publicEvents,
  ]);
  return c.json(toEntryJson(entry, attachments, clerkUserId));
});

entryRoutes.delete("/:id", async (c) => {
  const env = getEnv(c.env);
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const deleted = await withDb(env, async (db) => {
    const result = await deleteEntryForUser(db, c.req.param("id"), principalId);
    if (result) return result;
    throw await entryAccessError(db, c.req.param("id"), principalId);
  });
  if (deleted.blobKeys.length > 0) {
    await createBlobStore(env).del(deleted.blobKeys).catch(() => undefined);
  }
  await publishRealtimeEvents(c.env, [
    entryChangedEvent(realtimeOwnerId(clerkUserId, principalId), deleted.entry.id, "deleted"),
    ...(deleted.entry.visibility === "public" ? [publicPostChangedEvent(deleted.entry.id, "unpublished")] : []),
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
