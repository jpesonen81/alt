import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { getTableConfig } from "drizzle-orm/sqlite-core/utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrateDatabase } from "../../turso/scripts/lib/db-ops";
import type { AppDatabase } from "../src/db";
import {
  createEntryForUser,
  deleteEntryForUser,
  getEntryForUser,
  getPublicPost,
  getRandomPublicPost,
  listEntriesForUser,
  updateEntryForUser,
  type CreateEntryInput,
} from "../src/db/entries";
import {
  attachments,
  entries,
  identities,
  passwordCredentials,
  principals,
  relationships,
  sessions,
} from "../src/db/schema";

let client: Client;
let db: AppDatabase;

beforeEach(async () => {
  client = createClient({ url: ":memory:" });
  await client.execute("PRAGMA foreign_keys = ON");
  await migrateDatabase(client);
  db = drizzle({ client });
});

afterEach(() => {
  client.close();
});

function entryInput(id: string, createdAt: string): CreateEntryInput {
  return {
    id,
    title: `Title ${id}`,
    body: `Body ${id}`,
    mood: null,
    createdAt,
    updatedAt: createdAt,
  };
}

describe("owner-scoped entry queries", () => {
  it("lists only the requested user's entries in descending creation order", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_2", "2026-01-03T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_3", "2026-01-02T00:00:00.000Z"));
    await createEntryForUser(db, "user_2", entryInput("entry_4", "2026-01-04T00:00:00.000Z"));

    const items = await listEntriesForUser(db, "user_1", 2);

    expect(items.map((entry) => entry.id)).toEqual(["entry_2", "entry_3"]);
    expect(items.every((entry) => entry.ownerPrincipalId === "user_1")).toBe(true);
  });

  it("rejects invalid limits before querying", () => {
    for (const limit of [-1, 0, 1.5, 101]) {
      expect(() => listEntriesForUser(db, "user_1", limit)).toThrow(RangeError);
    }
  });

  it("does not return an entry across user boundaries", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));

    await expect(getEntryForUser(db, "entry_1", "user_2")).resolves.toBeUndefined();
    await expect(getEntryForUser(db, "entry_1", "user_1")).resolves.toMatchObject({
      id: "entry_1",
      ownerPrincipalId: "user_1",
    });
  });

  it("updates only an owned entry", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));
    const values = {
      title: "Updated",
      updatedAt: "2026-01-02T00:00:00.000Z",
      ownerPrincipalId: "user_2",
    };

    await expect(updateEntryForUser(db, "entry_1", "user_2", values)).resolves.toBeUndefined();
    await expect(getEntryForUser(db, "entry_1", "user_1")).resolves.toMatchObject({
      title: "Title entry_1",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    await expect(updateEntryForUser(db, "entry_1", "user_1", values)).resolves.toMatchObject({
      title: "Updated",
      updatedAt: "2026-01-02T00:00:00.000Z",
      ownerPrincipalId: "user_1",
    });
  });

  it("deletes only an owned entry", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));

    await expect(deleteEntryForUser(db, "entry_1", "user_2")).resolves.toBeUndefined();
    await expect(getEntryForUser(db, "entry_1", "user_1")).resolves.toBeDefined();
    await expect(deleteEntryForUser(db, "entry_1", "user_1")).resolves.toMatchObject({
      entry: { id: "entry_1" },
      blobKeys: [],
    });
    await expect(getEntryForUser(db, "entry_1", "user_1")).resolves.toBeUndefined();
  });

  it("removes attachment metadata even when foreign keys are disabled", async () => {
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));
    await db.insert(attachments).values({
      id: "attachment_1",
      ownerPrincipalId: "user_1",
      entryId: "entry_1",
      blobKey: "user_1/entry_1/attachment_1",
      fileName: "photo.jpg",
      mediaType: "image/jpeg",
      byteSize: 123,
      createdAt: "2026-01-01T00:00:00.000Z",
    });

    await client.execute("PRAGMA foreign_keys = OFF");
    await deleteEntryForUser(db, "entry_1", "user_1");

    await expect(db.select().from(attachments)).resolves.toEqual([]);
  });

  it("returns only public posts and omits owner fields", async () => {
    await createEntryForUser(db, "user_1", {
      ...entryInput("entry_private", "2026-01-01T00:00:00.000Z"),
    });
    await createEntryForUser(db, "user_2", {
      ...entryInput("entry_public", "2026-01-02T00:00:00.000Z"),
      visibility: "public",
      publishedAt: "2026-01-02T00:00:00.000Z",
    });

    await expect(getPublicPost(db, "entry_private")).resolves.toBeUndefined();
    await expect(getPublicPost(db, "entry_public")).resolves.toEqual({
      id: "entry_public",
      title: "Title entry_public",
      body: "Body entry_public",
      mood: null,
      publishedAt: "2026-01-02T00:00:00.000Z",
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    await expect(getRandomPublicPost(db)).resolves.toMatchObject({ id: "entry_public" });
  });
});

describe("Drizzle schema metadata", () => {
  it("defines the planned indexes and attachment cascade", () => {
    expect(getTableConfig(entries).indexes.map((index) => index.config.name)).toEqual([
      "idx_entries_owner_created_at",
      "idx_entries_visibility_published_at",
    ]);

    const attachmentConfig = getTableConfig(attachments);
    expect(attachmentConfig.indexes.map((index) => index.config.name)).toEqual([
      "idx_attachments_entry",
      "idx_attachments_owner",
    ]);
    expect(attachmentConfig.foreignKeys).toHaveLength(1);
    expect(attachmentConfig.foreignKeys[0]?.onDelete).toBe("cascade");

    expect(getTableConfig(principals).name).toBe("principals");
    expect(getTableConfig(principals).indexes.map((index) => index.config.name)).toEqual([
      "idx_principals_username",
      "idx_principals_expires_at",
    ]);
    expect(getTableConfig(passwordCredentials).name).toBe("password_credentials");
    expect(getTableConfig(identities).indexes.map((index) => index.config.name)).toEqual([
      "idx_identities_provider_subject",
      "idx_identities_principal",
    ]);
    expect(getTableConfig(sessions).indexes.map((index) => index.config.name)).toEqual([
      "idx_sessions_token_hash",
      "idx_sessions_principal",
    ]);
    expect(getTableConfig(relationships).indexes.map((index) => index.config.name)).toEqual([
      "idx_relationships_from_to_kind",
      "idx_relationships_to_kind",
    ]);
  });
});
