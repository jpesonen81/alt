import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type Client } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  baselineDatabase,
  getMigrationStatus,
  journalRows,
  migrateDatabase,
  MIGRATIONS_TABLE,
  normalizeTursoUrl,
  readMigrationFiles,
  tableColumns,
  tableExists,
} from "../../turso/scripts/lib/db-ops";

const INIT_MIGRATION = "20261224103330_init";
const PRINCIPALS_MIGRATION = "20261224161549_principals";
const PAYLOAD_MIGRATION = "20261224162142_payload";
const RELATIONSHIPS_MIGRATION = "20261224163040_relationships";
const STREET_NAMES_MIGRATION = "20261224185132_street_names";
const ENTRY_IDEMPOTENCY_MIGRATION = "20270101165323_entry_idempotency";
const PUBLIC_AUTHOR_MIGRATION = "20270101215157_public_author_disclosure";
const ALL_MIGRATIONS = [
  INIT_MIGRATION,
  PRINCIPALS_MIGRATION,
  PAYLOAD_MIGRATION,
  RELATIONSHIPS_MIGRATION,
  STREET_NAMES_MIGRATION,
  ENTRY_IDEMPOTENCY_MIGRATION,
  PUBLIC_AUTHOR_MIGRATION,
];

const schemaSql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "../../turso/schema.sql"),
  "utf8",
);

let client: Client;

beforeEach(() => {
  client = createClient({ url: ":memory:" });
});

afterEach(() => {
  client.close();
});

describe("Turso migrations", () => {
  it("keeps local libSQL file URLs intact", () => {
    expect(normalizeTursoUrl("file:/tmp/munjuttu.db")).toBe("file:/tmp/munjuttu.db");
    expect(normalizeTursoUrl(":memory:")).toBe(":memory:");
    expect(normalizeTursoUrl("diary.turso.io")).toBe("libsql://diary.turso.io");
  });

  it("applies the initial migration to an empty database", async () => {
    const status = await migrateDatabase(client);

    expect(status.applied).toEqual(ALL_MIGRATIONS);
    expect(status.pending).toEqual([]);
    await expect(tableExists(client, "entries")).resolves.toBe(true);
    await expect(tableExists(client, "attachments")).resolves.toBe(true);
    await expect(tableExists(client, "principals")).resolves.toBe(true);
    await expect(tableExists(client, "identities")).resolves.toBe(true);
    await expect(tableExists(client, "sessions")).resolves.toBe(true);
    await expect(tableExists(client, "relationships")).resolves.toBe(true);
    await expect(tableExists(client, "password_credentials")).resolves.toBe(true);
    await expect(tableExists(client, MIGRATIONS_TABLE)).resolves.toBe(true);

    const rows = await journalRows(client);
    expect(rows).toHaveLength(ALL_MIGRATIONS.length);
    await expect(tableColumns(client, "principals")).resolves.toContain("payload");
    await expect(tableColumns(client, "principals")).resolves.toContain("username");
    await expect(tableColumns(client, "principals")).resolves.toContain("expires_at");
    await expect(tableColumns(client, "entries")).resolves.toContain("show_author");
    for (const table of ["identities", "sessions", "entries", "attachments"]) {
      await expect(tableColumns(client, table)).resolves.not.toContain("payload");
    }
    expect(rows[0]?.hash).toMatch(/^[a-f0-9]{64}$/);

    const attachmentSql = await client.execute(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'attachments'",
    );
    expect(String(attachmentSql.rows[0]?.sql)).toMatch(/ON DELETE cascade/i);
  });

  it("baselines an already-created current schema without rewriting diary rows", async () => {
    await client.executeMultiple(schemaSql);
    await client.execute({
      sql: `INSERT INTO entries (
        id, clerk_user_id, title, body, mood, visibility, published_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "entry_legacy",
        "user_1",
        "Kept title",
        "Kept body",
        null,
        "private",
        null,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
      ],
    });

    const status = await baselineDatabase(client);
    expect(status.applied).toEqual([INIT_MIGRATION]);
    expect(status.pending).toEqual([
      PRINCIPALS_MIGRATION,
      PAYLOAD_MIGRATION,
      RELATIONSHIPS_MIGRATION,
      STREET_NAMES_MIGRATION,
      ENTRY_IDEMPOTENCY_MIGRATION,
      PUBLIC_AUTHOR_MIGRATION,
    ]);

    const kept = await client.execute("SELECT id, title, body FROM entries");
    expect(kept.rows).toEqual([
      expect.objectContaining({
        id: "entry_legacy",
        title: "Kept title",
        body: "Kept body",
      }),
    ]);

    await expect(migrateDatabase(client)).resolves.toMatchObject({
      applied: ALL_MIGRATIONS,
      pending: [],
    });
    const afterMigrate = await client.execute("SELECT COUNT(*) AS count FROM entries");
    expect(Number(afterMigrate.rows[0]?.count)).toBe(1);
    const columns = await tableColumns(client, "entries");
    expect(columns).toContain("owner_principal_id");
    expect(columns).toEqual(
      expect.arrayContaining(["idempotency_key_hash", "idempotency_request_hash"]),
    );
    expect(columns).not.toContain("clerk_user_id");
    const owners = await client.execute("SELECT id, kind FROM principals");
    expect(owners.rows).toEqual([expect.objectContaining({ id: "user_1", kind: "linked" })]);
  });

  it("refuses to migrate a populated database that has no journal", async () => {
    await client.executeMultiple(schemaSql);
    await client.execute({
      sql: `INSERT INTO entries (
        id, clerk_user_id, title, body, mood, visibility, published_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "entry_legacy",
        "user_1",
        "Kept title",
        "Kept body",
        null,
        "private",
        null,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
      ],
    });

    await expect(migrateDatabase(client)).rejects.toThrow(/db:baseline/);
    await expect(tableExists(client, MIGRATIONS_TABLE)).resolves.toBe(false);
    const kept = await client.execute("SELECT title FROM entries WHERE id = 'entry_legacy'");
    expect(kept.rows[0]?.title).toBe("Kept title");
  });

  it("refuses to baseline matching columns that are missing the attachment foreign key", async () => {
    await client.executeMultiple(`
      CREATE TABLE entries (
        id TEXT PRIMARY KEY,
        clerk_user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        mood TEXT,
        visibility TEXT NOT NULL DEFAULT 'private',
        published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_entries_user_created_at
        ON entries (clerk_user_id, created_at DESC);
      CREATE INDEX idx_entries_visibility_published_at
        ON entries (visibility, published_at DESC);
      CREATE TABLE attachments (
        id TEXT PRIMARY KEY,
        clerk_user_id TEXT NOT NULL,
        entry_id TEXT NOT NULL,
        blob_key TEXT NOT NULL,
        file_name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE INDEX idx_attachments_entry ON attachments (entry_id);
      CREATE INDEX idx_attachments_user ON attachments (clerk_user_id);
    `);

    await expect(baselineDatabase(client)).rejects.toThrow(/ON DELETE CASCADE/);
    await expect(tableExists(client, MIGRATIONS_TABLE)).resolves.toBe(false);
  });

  it("refuses to baseline when attachments have the required foreign key plus an extra constraint", async () => {
    await client.executeMultiple(`
      CREATE TABLE entries (
        id TEXT PRIMARY KEY,
        clerk_user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        mood TEXT,
        visibility TEXT NOT NULL DEFAULT 'private',
        published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX idx_entries_user_created_at
        ON entries (clerk_user_id, created_at DESC);
      CREATE INDEX idx_entries_visibility_published_at
        ON entries (visibility, published_at DESC);
      CREATE TABLE attachments (
        id TEXT PRIMARY KEY,
        clerk_user_id TEXT NOT NULL,
        entry_id TEXT NOT NULL,
        blob_key TEXT NOT NULL,
        file_name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE,
        FOREIGN KEY (blob_key) REFERENCES entries(id)
      );
      CREATE INDEX idx_attachments_entry ON attachments (entry_id);
      CREATE INDEX idx_attachments_user ON attachments (clerk_user_id);
    `);

    await expect(baselineDatabase(client)).rejects.toThrow(/exactly FOREIGN KEY/);
    await expect(tableExists(client, MIGRATIONS_TABLE)).resolves.toBe(false);
  });

  it("refuses to baseline when idx_attachments_entry uses a different collation", async () => {
    await client.executeMultiple(schemaSql);
    await client.execute("DROP INDEX idx_attachments_entry");
    await client.execute(
      "CREATE INDEX idx_attachments_entry ON attachments (entry_id COLLATE NOCASE)",
    );

    await expect(baselineDatabase(client)).rejects.toThrow(/idx_attachments_entry/);
    await expect(tableExists(client, MIGRATIONS_TABLE)).resolves.toBe(false);
  });

  it("refuses to baseline matching columns that are missing a required index", async () => {
    await client.executeMultiple(schemaSql);
    await client.execute("DROP INDEX idx_entries_user_created_at");

    await expect(baselineDatabase(client)).rejects.toThrow(/idx_entries_user_created_at/);
    await expect(tableExists(client, MIGRATIONS_TABLE)).resolves.toBe(false);
  });

  it("refuses to confirm a journaled database whose attachments table is missing", async () => {
    await migrateDatabase(client);
    await client.execute("DROP TABLE attachments");

    await expect(baselineDatabase(client)).rejects.toThrow(/attachments table is missing/);
    await expect(tableExists(client, "attachments")).resolves.toBe(false);
    await expect(journalRows(client)).resolves.toHaveLength(ALL_MIGRATIONS.length);
  });

  it("refuses to baseline a database that is missing visibility", async () => {
    await client.execute(`
      CREATE TABLE entries (
        id TEXT PRIMARY KEY,
        clerk_user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        mood TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    await client.execute(`
      CREATE TABLE attachments (
        id TEXT PRIMARY KEY,
        clerk_user_id TEXT NOT NULL,
        entry_id TEXT NOT NULL,
        blob_key TEXT NOT NULL,
        file_name TEXT NOT NULL,
        media_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      )
    `);

    await expect(baselineDatabase(client)).rejects.toThrow(/visibility/);
    await expect(tableExists(client, MIGRATIONS_TABLE)).resolves.toBe(false);
    await expect(tableColumns(client, "entries")).resolves.not.toContain("visibility");
  });

  it("reports pending versions before migrate and none after", async () => {
    await expect(getMigrationStatus(client)).resolves.toMatchObject({
      journalPresent: false,
      entriesTablePresent: false,
      applied: [],
      pending: ALL_MIGRATIONS,
      unjournaled: false,
    });

    await migrateDatabase(client);

    await expect(getMigrationStatus(client)).resolves.toMatchObject({
      journalPresent: true,
      entriesTablePresent: true,
      applied: ALL_MIGRATIONS,
      pending: [],
      unjournaled: false,
    });
  });

  it("upgrades a legacy journal row without replaying the initial SQL", async () => {
    await client.executeMultiple(schemaSql);
    await client.execute({
      sql: `INSERT INTO entries (
        id, clerk_user_id, title, body, mood, visibility, published_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        "entry_legacy",
        "user_1",
        "Kept title",
        "Kept body",
        null,
        "private",
        null,
        "2026-01-01T00:00:00.000Z",
        "2026-01-01T00:00:00.000Z",
      ],
    });

    const [initial] = await readMigrationFiles();
    await client.execute(`
      CREATE TABLE ${MIGRATIONS_TABLE} (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        hash text NOT NULL,
        created_at numeric
      )
    `);
    await client.execute({
      sql: `INSERT INTO ${MIGRATIONS_TABLE} ("hash", "created_at") VALUES (?, ?)`,
      args: [initial.hash, 1798108410613],
    });

    await expect(getMigrationStatus(client)).resolves.toMatchObject({
      applied: [INIT_MIGRATION],
      pending: [
        PRINCIPALS_MIGRATION,
        PAYLOAD_MIGRATION,
        RELATIONSHIPS_MIGRATION,
        STREET_NAMES_MIGRATION,
        ENTRY_IDEMPOTENCY_MIGRATION,
        PUBLIC_AUTHOR_MIGRATION,
      ],
    });

    await expect(migrateDatabase(client)).resolves.toMatchObject({
      applied: ALL_MIGRATIONS,
      pending: [],
    });

    const columns = await tableColumns(client, MIGRATIONS_TABLE);
    expect(columns).toEqual(expect.arrayContaining(["name", "applied_at"]));
    const rows = await journalRows(client);
    expect(rows).toEqual([
      expect.objectContaining({
        hash: initial.hash,
        name: INIT_MIGRATION,
      }),
      expect.objectContaining({
        name: PRINCIPALS_MIGRATION,
      }),
      expect.objectContaining({
        name: PAYLOAD_MIGRATION,
      }),
      expect.objectContaining({
        name: RELATIONSHIPS_MIGRATION,
      }),
      expect.objectContaining({
        name: STREET_NAMES_MIGRATION,
      }),
      expect.objectContaining({
        name: ENTRY_IDEMPOTENCY_MIGRATION,
      }),
      expect.objectContaining({
        name: PUBLIC_AUTHOR_MIGRATION,
      }),
    ]);
    const kept = await client.execute("SELECT COUNT(*) AS count FROM entries");
    expect(Number(kept.rows[0]?.count)).toBe(1);
    const entryColumns = await tableColumns(client, "entries");
    expect(entryColumns).toContain("owner_principal_id");
    expect(entryColumns).toContain("show_author");
    expect(entryColumns).not.toContain("payload");
    await expect(tableColumns(client, "principals")).resolves.toContain("payload");
    await expect(tableColumns(client, "principals")).resolves.toContain("username");
    await expect(tableExists(client, "relationships")).resolves.toBe(true);
    await expect(tableExists(client, "password_credentials")).resolves.toBe(true);
  });
});
