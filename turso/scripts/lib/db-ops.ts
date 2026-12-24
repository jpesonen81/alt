import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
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

const REQUIRED_ENTRY_COLUMNS = [
  "id",
  "clerk_user_id",
  "title",
  "body",
  "mood",
  "visibility",
  "published_at",
  "created_at",
  "updated_at",
] as const;

const REQUIRED_ATTACHMENT_COLUMNS = [
  "id",
  "clerk_user_id",
  "entry_id",
  "blob_key",
  "file_name",
  "media_type",
  "byte_size",
  "created_at",
] as const;

export type JournalEntry = {
  idx: number;
  when: number;
  tag: string;
};

export type MigrationFile = JournalEntry & {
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

type JournalFile = {
  entries: JournalEntry[];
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

export async function readMigrationFiles(
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<MigrationFile[]> {
  const journal = JSON.parse(
    await readFile(join(migrationsFolder, "meta/_journal.json"), "utf8"),
  ) as JournalFile;

  const files: MigrationFile[] = [];
  for (const entry of journal.entries) {
    const sql = await readFile(join(migrationsFolder, `${entry.tag}.sql`), "utf8");
    files.push({
      ...entry,
      sql,
      hash: createHash("sha256").update(sql).digest("hex"),
    });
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
  const result = await client.execute(`PRAGMA table_info(${quoteIdent(name)})`);
  return result.rows.map((row) => String(row.name));
}

export async function journalRows(
  client: Client,
): Promise<Array<{ hash: string; createdAt: number }>> {
  if (!(await tableExists(client, MIGRATIONS_TABLE))) return [];
  const result = await client.execute(
    `SELECT hash, created_at FROM ${quoteIdent(MIGRATIONS_TABLE)} ORDER BY created_at ASC`,
  );
  return result.rows.map((row) => ({
    hash: String(row.hash),
    createdAt: Number(row.created_at),
  }));
}

export async function getMigrationStatus(
  client: Client,
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<MigrationStatus> {
  const files = await readMigrationFiles(migrationsFolder);
  const entriesTablePresent = await tableExists(client, "entries");
  const journalPresent = await tableExists(client, MIGRATIONS_TABLE);
  const appliedRows = await journalRows(client);
  const appliedHashes = new Set(appliedRows.map((row) => row.hash));
  const applied = files.filter((file) => appliedHashes.has(file.hash)).map((file) => file.tag);
  const pending = files.filter((file) => !appliedHashes.has(file.hash)).map((file) => file.tag);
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

  const db = drizzle(client);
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

  const entryColumns = new Set(await tableColumns(client, "entries"));
  const missingEntries = REQUIRED_ENTRY_COLUMNS.filter((column) => !entryColumns.has(column));
  if (missingEntries.length > 0) {
    throw new Error(
      `Cannot baseline: entries is missing ${missingEntries.join(", ")}. Repair the schema before baselining.`,
    );
  }

  const attachmentColumns = new Set(await tableColumns(client, "attachments"));
  const missingAttachments = REQUIRED_ATTACHMENT_COLUMNS.filter(
    (column) => !attachmentColumns.has(column),
  );
  if (missingAttachments.length > 0) {
    throw new Error(
      `Cannot baseline: attachments is missing ${missingAttachments.join(", ")}. Repair the schema before baselining.`,
    );
  }
}

export async function baselineDatabase(
  client: Client,
  migrationsFolder = MIGRATIONS_FOLDER,
): Promise<MigrationStatus> {
  const files = await readMigrationFiles(migrationsFolder);
  const initial = files[0];
  if (!initial) {
    throw new Error("Cannot baseline: the repo journal has no migrations.");
  }

  const existing = await journalRows(client);
  if (existing.some((row) => row.hash === initial.hash)) {
    return getMigrationStatus(client, migrationsFolder);
  }
  if (existing.length > 0) {
    throw new Error("Cannot baseline: this database already has a migration journal.");
  }

  await assertBaselineSchema(client);

  await client.execute(`
    CREATE TABLE IF NOT EXISTS ${quoteIdent(MIGRATIONS_TABLE)} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hash text NOT NULL,
      created_at numeric
    )
  `);
  await client.execute({
    sql: `INSERT INTO ${quoteIdent(MIGRATIONS_TABLE)} ("hash", "created_at") VALUES (?, ?)`,
    args: [initial.hash, initial.when],
  });

  return getMigrationStatus(client, migrationsFolder);
}

function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) {
    throw new Error(`Invalid identifier: ${name}`);
  }
  return `"${name}"`;
}
