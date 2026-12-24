import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createClient, type Client } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import { migrate } from "drizzle-orm/libsql/migrator";

function parseDevVars(content: string): Record<string, string> {
  const vars: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (key) vars[key] = value;
  }
  return vars;
}

export const MIGRATIONS_TABLE = "__drizzle_migrations";
export const MIGRATIONS_FOLDER = join(dirname(fileURLToPath(import.meta.url)), "../../drizzle");

type ExpectedColumn = {
  name: string;
  type: string;
  notnull: boolean;
  dflt: string | null;
  pk: boolean;
};

type TableColumn = {
  name: string;
  type: string;
  notnull: boolean;
  dflt: string | null;
  pk: boolean;
};

type ExpectedIndex = {
  name: string;
  table: string;
  columns: Array<{ name: string; desc: boolean; coll: string }>;
};

const EXPECTED_ENTRY_COLUMNS: ExpectedColumn[] = [
  { name: "id", type: "TEXT", notnull: true, dflt: null, pk: true },
  { name: "clerk_user_id", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "title", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "body", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "mood", type: "TEXT", notnull: false, dflt: null, pk: false },
  { name: "visibility", type: "TEXT", notnull: true, dflt: "'private'", pk: false },
  { name: "published_at", type: "TEXT", notnull: false, dflt: null, pk: false },
  { name: "created_at", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "updated_at", type: "TEXT", notnull: true, dflt: null, pk: false },
];

const EXPECTED_ATTACHMENT_COLUMNS: ExpectedColumn[] = [
  { name: "id", type: "TEXT", notnull: true, dflt: null, pk: true },
  { name: "clerk_user_id", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "entry_id", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "blob_key", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "file_name", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "media_type", type: "TEXT", notnull: true, dflt: null, pk: false },
  { name: "byte_size", type: "INTEGER", notnull: true, dflt: null, pk: false },
  { name: "created_at", type: "TEXT", notnull: true, dflt: null, pk: false },
];

const REQUIRED_INDEXES: ExpectedIndex[] = [
  {
    name: "idx_attachments_entry",
    table: "attachments",
    columns: [{ name: "entry_id", desc: false, coll: "BINARY" }],
  },
  {
    name: "idx_attachments_user",
    table: "attachments",
    columns: [{ name: "clerk_user_id", desc: false, coll: "BINARY" }],
  },
  {
    name: "idx_entries_user_created_at",
    table: "entries",
    columns: [
      { name: "clerk_user_id", desc: false, coll: "BINARY" },
      { name: "created_at", desc: true, coll: "BINARY" },
    ],
  },
  {
    name: "idx_entries_visibility_published_at",
    table: "entries",
    columns: [
      { name: "visibility", desc: false, coll: "BINARY" },
      { name: "published_at", desc: true, coll: "BINARY" },
    ],
  },
];

export type MigrationFile = {
  name: string;
  folderMillis: number;
  hash: string;
  sql: string;
};

export type MigrationStatus = {
  journalPresent: boolean;
  entriesTablePresent: boolean;
  applied: string[];
  pending: string[];
  unjournaled: boolean;
};

type JournalRow = {
  hash: string;
  createdAt: number;
  name: string | null;
};

export function normalizeTursoUrl(url: string): string {
  if (url === ":memory:" || url.startsWith("file:")) return url;
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `libsql://${url}`;
}

export async function loadTursoCredentials(
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ url: string; authToken: string }> {
  let fileVars: Record<string, string> = {};
  try {
    fileVars = parseDevVars(
      await readFile(join(dirname(fileURLToPath(import.meta.url)), "../../../.dev.vars"), "utf8"),
    );
  } catch {
    // Environment variables can supply the same keys.
  }

  const url = env.TURSO_DATABASE_URL?.trim() || fileVars.TURSO_DATABASE_URL?.trim() || "";
  const authToken = env.TURSO_AUTH_TOKEN?.trim() || fileVars.TURSO_AUTH_TOKEN?.trim() || "";
  if (!url || !authToken) {
    throw new Error("TURSO_DATABASE_URL and TURSO_AUTH_TOKEN are required.");
  }
  return { url: normalizeTursoUrl(url), authToken };
}

export function openTursoClient(credentials: { url: string; authToken: string }): Client {
  return createClient({
    url: credentials.url,
    authToken: credentials.authToken,
  });
}

function folderMillis(name: string): number {
  const stamp = name.slice(0, 14);
  if (!/^\d{14}$/.test(stamp)) {
    throw new Error(`Invalid migration folder name: ${name}`);
  }
  return Date.UTC(
    Number(stamp.slice(0, 4)),
    Number(stamp.slice(4, 6)) - 1,
    Number(stamp.slice(6, 8)),
    Number(stamp.slice(8, 10)),
    Number(stamp.slice(10, 12)),
    Number(stamp.slice(12, 14)),
  );
}

export async function readMigrationFiles(
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<MigrationFile[]> {
  try {
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8");
    throw new Error(
      'Old Drizzle migration folders are present. Run drizzle-kit up before db:status, db:migrate, or db:baseline.',
    );
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("Old Drizzle migration folders")) {
      throw error;
    }
  }

  const entries = await readdir(migrationsFolder, { withFileTypes: true });
  const files: MigrationFile[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const sql = await readFile(join(migrationsFolder, entry.name, "migration.sql"), "utf8");
    files.push({
      name: entry.name,
      folderMillis: folderMillis(entry.name),
      sql,
      hash: createHash("sha256").update(sql).digest("hex"),
    });
  }
  files.sort((left, right) => left.name.localeCompare(right.name));
  if (files.length === 0) {
    throw new Error("No Drizzle migration folders were found.");
  }
  return files;
}

export async function tableExists(client: Client, name: string): Promise<boolean> {
  const result = await client.execute({
    sql: "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1",
    args: [name],
  });
  return result.rows.length > 0;
}

export async function tableColumns(client: Client, name: string): Promise<string[]> {
  return (await tableInfo(client, name)).map((column) => column.name);
}

async function tableInfo(client: Client, name: string): Promise<TableColumn[]> {
  const result = await client.execute(`PRAGMA table_info(${quoteIdent(name)})`);
  return result.rows.map((row) => ({
    name: String(row.name),
    type: String(row.type ?? "").toUpperCase(),
    notnull: Number(row.notnull) === 1,
    dflt: row.dflt_value == null ? null : String(row.dflt_value),
    pk: Number(row.pk) > 0,
  }));
}

export async function journalRows(client: Client): Promise<JournalRow[]> {
  if (!(await tableExists(client, MIGRATIONS_TABLE))) return [];
  const columns = new Set(await tableColumns(client, MIGRATIONS_TABLE));
  const nameSelect = columns.has("name") ? "name" : "NULL AS name";
  const result = await client.execute(
    `SELECT hash, created_at, ${nameSelect} FROM ${quoteIdent(MIGRATIONS_TABLE)} ORDER BY created_at ASC`,
  );
  return result.rows.map((row) => ({
    hash: String(row.hash),
    createdAt: Number(row.created_at),
    name: row.name == null ? null : String(row.name),
  }));
}

function isApplied(file: MigrationFile, rows: JournalRow[]): boolean {
  return rows.some((row) => row.name === file.name || (row.name == null && row.hash === file.hash));
}

export async function getMigrationStatus(
  client: Client,
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<MigrationStatus> {
  const files = await readMigrationFiles(migrationsFolder);
  const entriesTablePresent = await tableExists(client, "entries");
  const journalPresent = await tableExists(client, MIGRATIONS_TABLE);
  const appliedRows = await journalRows(client);
  const applied = files.filter((file) => isApplied(file, appliedRows)).map((file) => file.name);
  const pending = files.filter((file) => !isApplied(file, appliedRows)).map((file) => file.name);
  return {
    journalPresent,
    entriesTablePresent,
    applied,
    pending,
    unjournaled: entriesTablePresent && appliedRows.length === 0,
  };
}

export async function migrateDatabase(
  client: Client,
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<MigrationStatus> {
  const status = await getMigrationStatus(client, migrationsFolder);
  if (status.unjournaled) {
    throw new Error(
      "This database already has an entries table but no migration journal. Run npm run db:baseline instead of db:migrate.",
    );
  }

  const db = drizzle({ client });
  await migrate(db, { migrationsFolder });
  return getMigrationStatus(client, migrationsFolder);
}

export async function assertBaselineSchema(client: Client): Promise<void> {
  if (!(await tableExists(client, "entries"))) {
    throw new Error("Cannot baseline: entries table is missing. Use npm run db:migrate on an empty database.");
  }
  if (!(await tableExists(client, "attachments"))) {
    throw new Error("Cannot baseline: attachments table is missing. The current schema is incomplete.");
  }

  await assertTableColumns(client, "entries", EXPECTED_ENTRY_COLUMNS);
  await assertTableColumns(client, "attachments", EXPECTED_ATTACHMENT_COLUMNS);
  await assertAttachmentForeignKey(client);
  await assertRequiredIndexes(client);
}

async function assertTableColumns(
  client: Client,
  table: string,
  expectedColumns: ExpectedColumn[],
): Promise<void> {
  const actual = await tableInfo(client, table);
  const byName = new Map(actual.map((column) => [column.name, column]));
  const missing = expectedColumns
    .filter((column) => !byName.has(column.name))
    .map((column) => column.name);
  if (missing.length > 0) {
    throw new Error(
      `Cannot baseline: ${table} is missing ${missing.join(", ")}. Repair the schema before baselining.`,
    );
  }

  for (const expected of expectedColumns) {
    const column = byName.get(expected.name);
    if (!column) continue;
    if (column.type !== expected.type) {
      throw new Error(
        `Cannot baseline: ${table}.${expected.name} has type ${column.type || "(none)"}, expected ${expected.type}. Repair the schema before baselining.`,
      );
    }
    if (column.pk !== expected.pk) {
      throw new Error(
        `Cannot baseline: ${table}.${expected.name} primary key does not match the initial migration. Repair the schema before baselining.`,
      );
    }
    // schema.sql and the live testing database declare TEXT PRIMARY KEY without
    // NOT NULL. SQLite still reports those primary keys as nullable.
    if (!expected.pk && column.notnull !== expected.notnull) {
      throw new Error(
        `Cannot baseline: ${table}.${expected.name} nullability does not match the initial migration. Repair the schema before baselining.`,
      );
    }
    if (column.dflt !== expected.dflt) {
      throw new Error(
        `Cannot baseline: ${table}.${expected.name} default does not match the initial migration. Repair the schema before baselining.`,
      );
    }
  }
}

async function assertAttachmentForeignKey(client: Client): Promise<void> {
  const attachments = await client.execute(`PRAGMA foreign_key_list(${quoteIdent("attachments")})`);
  const entries = await client.execute(`PRAGMA foreign_key_list(${quoteIdent("entries")})`);
  const [constraint] = attachments.rows;
  const matchesExpected =
    attachments.rows.length === 1 &&
    entries.rows.length === 0 &&
    constraint != null &&
    Number(constraint.id) === 0 &&
    Number(constraint.seq) === 0 &&
    String(constraint.table) === "entries" &&
    String(constraint.from) === "entry_id" &&
    String(constraint.to) === "id" &&
    String(constraint.on_update).toUpperCase() === "NO ACTION" &&
    String(constraint.on_delete).toUpperCase() === "CASCADE" &&
    String(constraint.match).toUpperCase() === "NONE";
  if (!matchesExpected) {
    throw new Error(
      "Cannot baseline: attachments must have exactly FOREIGN KEY (entry_id) REFERENCES entries(id) ON UPDATE NO ACTION ON DELETE CASCADE. Repair the schema before baselining.",
    );
  }
}

async function assertRequiredIndexes(client: Client): Promise<void> {
  for (const expected of REQUIRED_INDEXES) {
    const indexes = await client.execute(`PRAGMA index_list(${quoteIdent(expected.table)})`);
    const listed = indexes.rows.find((row) => String(row.name) === expected.name);
    if (!listed) {
      throw new Error(
        `Cannot baseline: index ${expected.name} is missing. Repair the schema before baselining.`,
      );
    }
    if (Number(listed.unique) !== 0 || Number(listed.partial) !== 0) {
      throw new Error(
        `Cannot baseline: index ${expected.name} does not match the initial migration. Repair the schema before baselining.`,
      );
    }

    const info = await client.execute(`PRAGMA index_xinfo(${quoteIdent(expected.name)})`);
    const columns = info.rows
      .filter((row) => Number(row.key) === 1)
      .map((row) => ({
        name: String(row.name),
        desc: Number(row.desc) === 1,
        coll: String(row.coll ?? "").toUpperCase(),
      }));
    const matches =
      columns.length === expected.columns.length &&
      columns.every(
        (column, index) =>
          column.name === expected.columns[index]?.name &&
          column.desc === expected.columns[index]?.desc &&
          column.coll === expected.columns[index]?.coll,
      );
    if (!matches) {
      throw new Error(
        `Cannot baseline: index ${expected.name} columns do not match the initial migration. Repair the schema before baselining.`,
      );
    }
  }
}

export async function baselineDatabase(
  client: Client,
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<MigrationStatus> {
  const files = await readMigrationFiles(migrationsFolder);
  const initial = files[0];
  if (!initial) {
    throw new Error("Cannot baseline: the repo has no migrations.");
  }

  const existing = await journalRows(client);
  if (existing.some((row) => isApplied(initial, [row]))) {
    await assertBaselineSchema(client);
    return getMigrationStatus(client, migrationsFolder);
  }
  if (existing.length > 0) {
    throw new Error("Cannot baseline: this database already has a migration journal.");
  }

  await assertBaselineSchema(client);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS ${quoteIdent(MIGRATIONS_TABLE)} (
      id INTEGER PRIMARY KEY,
      hash text NOT NULL,
      created_at numeric,
      name text,
      applied_at TEXT
    )
  `);
  await client.execute({
    sql: `INSERT INTO ${quoteIdent(MIGRATIONS_TABLE)} ("hash", "created_at", "name", "applied_at") VALUES (?, ?, ?, NULL)`,
    args: [initial.hash, initial.folderMillis, initial.name],
  });

  return getMigrationStatus(client, migrationsFolder);
}

function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Invalid identifier: ${name}`);
  }
  return `"${name}"`;
}
