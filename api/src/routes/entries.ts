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
import { getPrincipal, touchDisposableExpiry } from "../db/principals";
import { listIncomingFriendGrantees } from "../db/friends";
import {
  createEntryForUser,
  createEntryForUserIdempotent,
  deleteEntryForUser,
  getEntryForUser,
  getEntryForUserByIdempotencyKey,
  getEntryOwnerId,
  listEntriesForUser,
  updateEntryForUser,
  type EntryDatabase,
} from "../db/entries";
import type { Attachment, Entry } from "../db/schema";
import { MAX_ATTACHMENTS_PER_ENTRY, WEBP_MEDIA_TYPE } from "../lib/attachmentLimits";
import { blobObjectKey, createBlobStore } from "../lib/blob";
import { decodeEntryCursor, encodeEntryCursor, entryCursor } from "../lib/entryCursor";
import { getEnv, type EnvBindings } from "../lib/env";
import { AppError } from "../lib/errors";
import { logApi } from "../lib/log";
import {
  hashEntryCreateRequest,
  hashEntryIdempotencyKey,
  parseEntryIdempotencyKey,
} from "../lib/idempotency";
import {
  isDatabaseBusyError,
  isUniqueConstraintError,
} from "../lib/schemaErrors";
import {
  entryChangedEvent,
  publicPostChangedEvent,
  publishRealtimeEvents,
} from "../lib/realtime";
import { MAX_ENTRY_JSON_BODY_BYTES } from "../lib/entryLimits";
import { parseCappedJsonBody } from "../lib/jsonBody";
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
    showAuthor: entry.showAuthor,
    publishedAt: entry.publishedAt,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    ...(clerkUserId ? { clerkUserId } : {}),
    attachments: items.map(toAttachmentSummary),
  };
}

type CreateAttemptResult =
  | { status: "created"; entry: Entry }
  | { status: "existing"; entry: Entry }
  | { status: "retry" };

type IdempotentEntryResult = {
  entry: Entry;
  payload: ReturnType<typeof toEntryJson>;
};

function idempotencyConflict(): AppError {
  return new AppError(409, "conflict", "Idempotency key was already used for a different entry.");
}

async function findIdempotentEntryResult(
  env: EnvBindings,
  principalId: string,
  keyHash: string,
  requestHash: string,
  clerkUserId?: string,
) {
  return withDb(getEnv(env), async (db) => {
    await requireExistingPrincipal(db, principalId);
    const entry = await getEntryForUserByIdempotencyKey(db, principalId, keyHash);
    if (!entry) return null;
    if (entry.idempotencyRequestHash !== requestHash) throw idempotencyConflict();
    return {
      entry,
      payload: toEntryJson(entry, await listAttachmentsForEntry(db, entry.id), clerkUserId),
    };
  });
}

async function waitForCreateRetry(attempt: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, 25 * (attempt + 1)));
}

function imageResponse(
  c: { header(name: string, value: string): void; body: (data: ReadableStream<Uint8Array>) => Response },
  body: ReadableStream<Uint8Array>,
): Response {
  c.header("Content-Type", WEBP_MEDIA_TYPE);
  c.header("Cache-Control", "private, no-store");
  return c.body(body);
}

function realtimeOwnerId(clerkUserId: string | undefined, principalId: string): string {
  return clerkUserId ?? principalId;
}

async function requireExistingPrincipal(
  db: Pick<EntryDatabase, "select">,
  principalId: string,
): Promise<NonNullable<Awaited<ReturnType<typeof getPrincipal>>>> {
  const principal = await getPrincipal(db, principalId);
  if (!principal) {
    throw new AppError(401, "unauthorized", "Invalid or expired authentication token.");
  }
  return principal;
}

function assertAuthorCanBeShown(username: string | null | undefined): void {
  if (!username) {
    throw new AppError(400, "validation_error", "Claim a username before showing it on a public entry.", {
      field: "showAuthor",
    });
  }
}

async function slideDisposableClock(
  db: Pick<EntryDatabase, "update">,
  principalId: string,
  authKind: string,
): Promise<void> {
  if (authKind !== "disposable") return;
  try {
    await touchDisposableExpiry(db, principalId);
  } catch {
    // Best-effort: the diary write already succeeded.
  }
}

async function publishEntryChange(
  env: EnvBindings,
  ownerPrincipalId: string,
  ownerRealtimeId: string,
  entry: Entry,
  action: "created" | "updated" | "deleted",
  previousVisibility?: string,
): Promise<void> {
  const publicEvents =
    action === "deleted"
      ? entry.visibility === "public"
        ? [publicPostChangedEvent(entry.id, "unpublished")]
        : []
      : previousVisibility !== undefined && previousVisibility !== "public" && entry.visibility === "public"
        ? [publicPostChangedEvent(entry.id, "published")]
        : previousVisibility === "public" && entry.visibility !== "public"
          ? [publicPostChangedEvent(entry.id, "unpublished")]
          : entry.visibility === "public"
            ? [publicPostChangedEvent(entry.id, action === "created" ? "published" : "updated")]
            : [];

  const events: ReturnType<typeof entryChangedEvent>[] = [
    entryChangedEvent(ownerRealtimeId, entry.id, action, "owner"),
  ];

  // Notify friends who can read this entry's non-public content.
  // Friends see non-public entries in their friend feed, so they need
  // ENTRY_CHANGED events when the entry is or was non-public.
  // Fire-and-forget: do not block the write response on friend fanout.
  const isOrWasNonPublic =
    entry.visibility !== "public" ||
    (previousVisibility !== undefined && previousVisibility !== "public");
  if (isOrWasNonPublic) {
    void (async () => {
      try {
        const friendIds = await withDb(getEnv(env), (db) =>
          listIncomingFriendGrantees(db, ownerPrincipalId),
        );
        const friendEvents = friendIds.map((friendId) =>
          entryChangedEvent(friendId, entry.id, action, "friend"),
        );
        if (friendEvents.length > 0) {
          await publishRealtimeEvents(env, friendEvents);
        }
      } catch (error) {
        logApi("warn", "friend_realtime_lookup_failed", {
          entryId: entry.id,
          errorName: error instanceof Error ? error.name : "Error",
        });
      }
    })();
  }

  await publishRealtimeEvents(env, [...events, ...publicEvents]);
}

entryRoutes.get("/", async (c) => {
  const limit = parseEntryListLimit(c.req.query("limit"));
  const cursor = decodeEntryCursor(c.req.query("cursor"));
  const clerkUserId = c.get("clerkUserId");
  const result = await withDb(getEnv(c.env), async (db) => {
    const found = await listEntriesForUser(db, c.get("principalId"), limit + 1, cursor);
    const page = found.slice(0, limit);
    const grouped = groupAttachmentsByEntry(
      await listAttachmentsForEntries(
        db,
        page.map((entry) => entry.id),
      ),
    );
    const last = page[page.length - 1];
    return {
      items: page.map((entry) => toEntryJson(entry, grouped.get(entry.id) ?? [], clerkUserId)),
      nextCursor: found.length > limit && last ? encodeEntryCursor(entryCursor(last)) : null,
    };
  });
  return c.json(result);
});

entryRoutes.post("/", async (c) => {
  const input = parseEntryCreateInput(await parseCappedJsonBody(c.req.raw, MAX_ENTRY_JSON_BODY_BYTES));
  const idempotencyKey = parseEntryIdempotencyKey(c.req.header("idempotency-key"));
  const now = isoTimestamp();
  const entryId = createEntryId();
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const env = getEnv(c.env);
  const keyHash = idempotencyKey
    ? await hashEntryIdempotencyKey(principalId, idempotencyKey)
    : undefined;
  const requestHash = idempotencyKey ? await hashEntryCreateRequest(input) : undefined;
  const maxAttempts = keyHash && requestHash ? 3 : 1;
  const existingResponse = async (existing: IdempotentEntryResult) => {
    // A lost reply from this request's own committed transaction still needs
    // its realtime event. A normal replay has a different generated entry id.
    if (existing.entry.id === entryId) {
      await publishEntryChange(
        c.env,
        principalId,
        realtimeOwnerId(clerkUserId, principalId),
        existing.entry,
        "created",
      );
    }
    return c.json(existing.payload, 200);
  };

  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    let result: CreateAttemptResult;
    try {
      result = await withDb(env, async (db) => {
        return db.transaction(async (tx): Promise<CreateAttemptResult> => {
          const owner = await requireExistingPrincipal(tx, principalId);
          if (input.showAuthor) assertAuthorCanBeShown(owner.username);
          if (keyHash && requestHash) {
            const existing = await getEntryForUserByIdempotencyKey(tx, principalId, keyHash);
            if (existing) {
              if (existing.idempotencyRequestHash !== requestHash) throw idempotencyConflict();
              return { status: "existing", entry: existing };
            }

            const created = await createEntryForUserIdempotent(tx, principalId, {
              id: entryId,
              title: input.title,
              body: input.body,
              ...(input.mood === undefined ? {} : { mood: input.mood }),
              visibility: input.visibility ?? "private",
              showAuthor: input.showAuthor ?? false,
              publishedAt: input.visibility === "public" ? now : null,
              createdAt: now,
              updatedAt: now,
              idempotencyKeyHash: keyHash,
              idempotencyRequestHash: requestHash,
            });
            if (created) {
              await slideDisposableClock(tx, principalId, c.get("authKind"));
              return { status: "created", entry: created };
            }

            // Another request may have committed the same key while this
            // insert was waiting. Re-read it before deciding whether this is
            // a replay or a true payload conflict.
            const concurrent = await getEntryForUserByIdempotencyKey(tx, principalId, keyHash);
            if (concurrent) {
              if (concurrent.idempotencyRequestHash !== requestHash) throw idempotencyConflict();
              return { status: "existing", entry: concurrent };
            }
            return { status: "retry" };
          }

          const created = await createEntryForUser(tx, principalId, {
            id: entryId,
            title: input.title,
            body: input.body,
            ...(input.mood === undefined ? {} : { mood: input.mood }),
            visibility: input.visibility ?? "private",
            showAuthor: input.showAuthor ?? false,
            publishedAt: input.visibility === "public" ? now : null,
            createdAt: now,
            updatedAt: now,
          });
          await slideDisposableClock(tx, principalId, c.get("authKind"));
          return { status: "created", entry: created };
        });
      });
    } catch (error) {
      if (error instanceof AppError) throw error;
      if (keyHash && requestHash) {
        // A database reply can be lost after commit. Reconcile by the durable
        // key before retrying or returning an error; there is no reservation
        // to release and no Redis availability requirement.
        const existing = await findIdempotentEntryResult(
          env,
          principalId,
          keyHash,
          requestHash,
          clerkUserId,
        ).catch((lookupError: unknown) => {
          if (lookupError instanceof AppError) throw lookupError;
          return null;
        });
        if (existing) return existingResponse(existing);
        if (
          attempt + 1 < maxAttempts &&
          (isUniqueConstraintError(error) || isDatabaseBusyError(error))
        ) {
          await waitForCreateRetry(attempt);
          continue;
        }
      }
      throw error;
    }

    if (result.status === "existing") {
      const existing = await findIdempotentEntryResult(
        env,
        principalId,
        keyHash!,
        requestHash!,
        clerkUserId,
      );
      if (!existing) {
        throw new AppError(404, "not_found", "Entry not found.");
      }
      return existingResponse(existing);
    }
    if (result.status === "retry") {
      if (attempt + 1 < maxAttempts) {
        await waitForCreateRetry(attempt);
        continue;
      }
      throw new AppError(503, "internal_error", "The create is still in progress. Try again.");
    }

    const entry = result.entry;
    await publishEntryChange(
      c.env,
      principalId,
      realtimeOwnerId(clerkUserId, principalId),
      entry,
      "created",
    );
    return c.json(toEntryJson(entry, [], clerkUserId), 201);
  }

  throw new AppError(500, "internal_error", "Entry could not be created.");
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
    await requireExistingPrincipal(db, principalId);
    const entry = await getEntryOrThrow(db, entryId, principalId);
    const count = await countAttachmentsForEntry(db, entry.id);
    if (count >= MAX_ATTACHMENTS_PER_ENTRY) {
      throw new AppError(400, "validation_error", `An entry can have at most ${MAX_ATTACHMENTS_PER_ENTRY} images.`);
    }
    await blob.put(blobKey, bytes, WEBP_MEDIA_TYPE);
    let attachment;
    try {
      attachment = await createAttachment(db, {
        id: attachmentId,
        ownerPrincipalId: principalId,
        entryId: entry.id,
        blobKey,
        fileName: `${attachmentId}.webp`,
        mediaType: WEBP_MEDIA_TYPE,
        byteSize: bytes.byteLength,
        createdAt,
      });
    } catch (error) {
      await blob.del([blobKey]).catch(() => undefined);
      throw error;
    }
    await slideDisposableClock(db, principalId, c.get("authKind"));
    return { entry, attachment };
  });

  await publishEntryChange(c.env, principalId, realtimeOwnerId(clerkUserId, principalId), created.entry, "updated");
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
  return imageResponse(c, stored.body);
});

entryRoutes.delete("/:id/attachments/:attachmentId", async (c) => {
  const env = getEnv(c.env);
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const deleted = await withDb(env, async (db) => {
    await requireExistingPrincipal(db, principalId);
    const entry = await getEntryOrThrow(db, c.req.param("id"), principalId);
    const attachment = await getAttachmentForEntry(db, entry.id, c.req.param("attachmentId"));
    if (!attachment || attachment.ownerPrincipalId !== principalId) {
      throw new AppError(404, "not_found", "Image not found.");
    }
    const removed = await deleteAttachmentForEntry(db, entry.id, attachment.id);
    if (!removed) throw new AppError(404, "not_found", "Image not found.");
    await slideDisposableClock(db, principalId, c.get("authKind"));
    return { entry, blobKey: removed.blobKey };
  });
  await createBlobStore(env).del([deleted.blobKey]).catch(() => undefined);
  await publishEntryChange(c.env, principalId, realtimeOwnerId(clerkUserId, principalId), deleted.entry, "updated");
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
  const input = parseEntryUpdateInput(await parseCappedJsonBody(c.req.raw, MAX_ENTRY_JSON_BODY_BYTES));
  const updatedAt = isoTimestamp();
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const { entry, previousVisibility, attachments } = await withDb(getEnv(c.env), async (db) => {
    await requireExistingPrincipal(db, principalId);
    const current = await getEntryOrThrow(db, c.req.param("id"), principalId);
    const visibility = input.visibility ?? current.visibility;
    const showAuthor = visibility === "public" ? (input.showAuthor ?? current.showAuthor) : false;
    if (input.showAuthor === true && visibility !== "public") {
      throw new AppError(400, "validation_error", "showAuthor is only available for public entries.", {
        field: "showAuthor",
      });
    }
    if (showAuthor) {
      const owner = await getPrincipal(db, principalId);
      assertAuthorCanBeShown(owner?.username);
    }
    const publishedAt =
      input.visibility === undefined
        ? current.publishedAt
        : visibility === "public"
          ? (current.publishedAt ?? updatedAt)
          : null;
    const updated = await updateEntryForUser(db, c.req.param("id"), principalId, {
      ...input,
      visibility,
      showAuthor,
      publishedAt,
      updatedAt,
    });
    if (updated) {
      await slideDisposableClock(db, principalId, c.get("authKind"));
      return {
        entry: updated,
        previousVisibility: current.visibility,
        attachments: await listAttachmentsForEntry(db, updated.id),
      };
    }
    throw await entryAccessError(db, c.req.param("id"), principalId);
  });
  await publishEntryChange(
    c.env,
    principalId,
    realtimeOwnerId(clerkUserId, principalId),
    entry,
    "updated",
    previousVisibility,
  );
  return c.json(toEntryJson(entry, attachments, clerkUserId));
});

entryRoutes.delete("/:id", async (c) => {
  const env = getEnv(c.env);
  const principalId = c.get("principalId");
  const clerkUserId = c.get("clerkUserId");
  const deleted = await withDb(env, async (db) => {
    await requireExistingPrincipal(db, principalId);
    const result = await deleteEntryForUser(db, c.req.param("id"), principalId);
    if (result) {
      await slideDisposableClock(db, principalId, c.get("authKind"));
      return result;
    }
    throw await entryAccessError(db, c.req.param("id"), principalId);
  });
  if (deleted.blobKeys.length > 0) {
    await createBlobStore(env).del(deleted.blobKeys).catch(() => undefined);
  }
  await publishEntryChange(
    c.env,
    principalId,
    realtimeOwnerId(clerkUserId, principalId),
    deleted.entry,
    "deleted",
  );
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
