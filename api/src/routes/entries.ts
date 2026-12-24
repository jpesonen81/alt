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

async function parseJsonBody(body: Promise<unknown>): Promise<unknown> {
  try {
    return await body;
  } catch {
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
  const input = parseEntryCreateInput(await parseJsonBody(c.req.json()));
  const now = isoTimestamp();
  const entry = await withDb(getEnv(c.env), (db) =>
    createEntryForUser(db, c.get("clerkUserId"), {
      id: createEntryId(),
      title: input.title,
      body: input.body,
      ...(input.mood === undefined ? {} : { mood: input.mood }),
      createdAt: now,
      updatedAt: now,
    }),
  );
  return c.json(entry, 201);
});

entryRoutes.get("/:id", async (c) => {
  const entry = await withDb(getEnv(c.env), (db) =>
    getEntryOrThrow(db, c.req.param("id"), c.get("clerkUserId")),
  );
  return c.json(entry);
});

entryRoutes.patch("/:id", async (c) => {
  const input = parseEntryUpdateInput(await parseJsonBody(c.req.json()));
  const updatedAt = isoTimestamp();
  const entry = await withDb(getEnv(c.env), async (db) => {
    const updated = await updateEntryForUser(db, c.req.param("id"), c.get("clerkUserId"), {
      ...input,
      updatedAt,
    });
    if (updated) return updated;
    throw await entryAccessError(db, c.req.param("id"), c.get("clerkUserId"));
  });
  return c.json(entry);
});

entryRoutes.delete("/:id", async (c) => {
  await withDb(getEnv(c.env), async (db) => {
    const deleted = await deleteEntryForUser(db, c.req.param("id"), c.get("clerkUserId"));
    if (deleted) return;
    throw await entryAccessError(db, c.req.param("id"), c.get("clerkUserId"));
  });
  return c.body(null, 204);
});
