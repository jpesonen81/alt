import { createClient, type Client } from "@libsql/client";
import { eq } from "drizzle-orm";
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
  getRandomExpiredPublicPost,
  getRandomPublicPost,
  listEntriesForUser,
  updateEntryForUser,
  type CreateEntryInput,
} from "../src/db/entries";
import { burnPrincipal } from "../src/db/principals";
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

  it("paginates owner entries with a deterministic creation cursor", async () => {
    const tied = "2026-01-02T00:00:00.000Z";
    await createEntryForUser(db, "user_1", entryInput("entry_1", "2026-01-01T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_2", "2026-01-03T00:00:00.000Z"));
    await createEntryForUser(db, "user_1", entryInput("entry_3", tied));
    await createEntryForUser(db, "user_1", entryInput("entry_4", tied));
    await createEntryForUser(db, "user_2", entryInput("entry_5", "2026-01-04T00:00:00.000Z"));

    const first = await listEntriesForUser(db, "user_1", 2);
    expect(first.map((entry) => entry.id)).toEqual(["entry_2", "entry_4"]);

    const second = await listEntriesForUser(db, "user_1", 2, {
      createdAt: first[1]!.createdAt,
      id: first[1]!.id,
    });
    expect(second.map((entry) => entry.id)).toEqual(["entry_3", "entry_1"]);
    expect(second.every((entry) => entry.ownerPrincipalId === "user_1")).toBe(true);
  });

  it("rejects invalid limits before querying", () => {
    for (const limit of [-1, 0, 1.5, 102]) {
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
    const now = "2026-01-01T00:00:00.000Z";
    await db.insert(principals).values([
      { id: "user_1", kind: "linked", createdAt: now, expiresAt: null },
      { id: "user_2", kind: "linked", createdAt: now, expiresAt: null },
    ]);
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
      ownerPrincipalId: "user_2",
      showAuthor: false,
      authorUsername: null,
    });
    await expect(getRandomPublicPost(db)).resolves.toMatchObject({ id: "entry_public" });
  });

  it("excludes public posts whose owner is missing or expired from random discovery", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    await db.insert(principals).values([
      {
        id: "live_1",
        kind: "disposable",
        username: "still-here",
        createdAt: now,
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
      {
        id: "dead_1",
        kind: "disposable",
        username: "gone",
        createdAt: now,
        expiresAt: "2020-01-01T00:00:00.000Z",
      },
    ]);
    await createEntryForUser(db, "ghost_1", {
      ...entryInput("entry_orphan", now),
      visibility: "public",
      publishedAt: now,
    });
    await createEntryForUser(db, "dead_1", {
      ...entryInput("entry_expired", now),
      visibility: "public",
      publishedAt: now,
    });
    await createEntryForUser(db, "live_1", {
      ...entryInput("entry_live", now),
      visibility: "public",
      publishedAt: now,
    });

    await expect(getRandomPublicPost(db)).resolves.toMatchObject({ id: "entry_live" });
    await expect(getRandomExpiredPublicPost(db)).resolves.toMatchObject({ id: "entry_expired" });
  });
});

describe("burnPrincipal", () => {
  it("deletes owner artifacts and frees the username", async () => {
    const now = "2026-01-01T00:00:00.000Z";
    await db.insert(principals).values({
      id: "dead_1",
      kind: "disposable",
      username: "bakaneko",
      createdAt: now,
      expiresAt: "2026-01-08T00:00:00.000Z",
    });
    await db.insert(principals).values({
      id: "friend_1",
      kind: "linked",
      username: "ada",
      createdAt: now,
      expiresAt: null,
    });
    await db.insert(identities).values({
      id: "id_dead",
      principalId: "dead_1",
      provider: "password",
      subject: "bakaneko",
      createdAt: now,
    });
    await db.insert(passwordCredentials).values({
      principalId: "dead_1",
      salt: "00",
      hash: "00",
      iterations: 1,
      createdAt: now,
    });
    await db.insert(sessions).values({
      id: "sess_dead",
      principalId: "dead_1",
      tokenHash: "hash",
      expiresAt: "2026-01-02T00:00:00.000Z",
      revokedAt: null,
      createdAt: now,
    });
    await createEntryForUser(db, "dead_1", {
      ...entryInput("entry_dead", now),
      visibility: "public",
      publishedAt: now,
    });
    await db.insert(attachments).values({
      id: "att_dead",
      ownerPrincipalId: "dead_1",
      entryId: "entry_dead",
      blobKey: "dead_1/entry_dead/att_dead.webp",
      fileName: "att_dead.webp",
      mediaType: "image/webp",
      byteSize: 12,
      createdAt: now,
    });
    await db.insert(relationships).values({
      id: "rel_dead",
      fromPrincipalId: "dead_1",
      toPrincipalId: "friend_1",
      kind: "friend",
      createdAt: now,
    });

    const burned = await burnPrincipal(db, "dead_1");
    expect(burned).toEqual({
      principalId: "dead_1",
      blobKeys: ["dead_1/entry_dead/att_dead.webp"],
      publicEntryIds: ["entry_dead"],
    });
    expect(await db.select().from(principals).where(eq(principals.id, "dead_1"))).toEqual([]);
    expect(await db.select().from(entries)).toEqual([]);
    expect(await db.select().from(attachments)).toEqual([]);
    expect(await db.select().from(sessions)).toEqual([]);
    expect(await db.select().from(identities)).toEqual([]);
    expect(await db.select().from(passwordCredentials)).toEqual([]);
    expect(await db.select().from(relationships)).toEqual([]);

    await db.insert(principals).values({
      id: "new_1",
      kind: "disposable",
      username: "bakaneko",
      createdAt: now,
      expiresAt: "2026-01-15T00:00:00.000Z",
    });
    const [reused] = await db.select().from(principals).where(eq(principals.username, "bakaneko"));
    expect(reused?.id).toBe("new_1");
  });

  it("does not delete a disposable account that is still living", async () => {
    const now = new Date().toISOString();
    await db.insert(principals).values({
      id: "live_1",
      kind: "disposable",
      username: "still-here",
      createdAt: now,
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
    });

    await expect(burnPrincipal(db, "live_1")).resolves.toBeUndefined();
    const [row] = await db.select().from(principals).where(eq(principals.id, "live_1"));
    expect(row?.username).toBe("still-here");
  });
});

describe("Drizzle schema metadata", () => {
  it("defines the planned indexes and attachment cascade", () => {
    expect(getTableConfig(entries).indexes.map((index) => index.config.name)).toEqual([
      "idx_entries_owner_created_at",
      "idx_entries_visibility_published_at",
      "idx_entries_owner_idempotency_key",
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
