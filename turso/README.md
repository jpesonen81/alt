# Turso: database notes

> Research snapshot: 2026-12-23. Munjuttu usage notes updated 2026-12-24.
>
> Pricing and limits can change. This summarizes Turso's published pricing/docs at the time of writing; verify the live dashboard/CLI before relying on it for a design or budget.
>
> Note: turso.tech currently states "Turso is now part of Supabase. Your use of Turso is governed by the Supabase Terms of Service."

Turso is the shared durable store for Munjuttu. It is not Worker-private data. The Worker reaches it through Drizzle ORM and `@libsql/client`. The WebSocket gateway opens Turso at startup and currently only verifies connectivity. Later tables may belong to the gateway or to another service.

The repo overview is [`../README.md`](../README.md). The Worker contract is [`../api/README.md`](../api/README.md). Redis notes are in [`../upstash/README.md`](../upstash/README.md).

## Smoke test

```bash
cd turso
npm run db:status
```

Expected: applied and pending migration versions are printed without exposing credentials. Use an API disposable login and one diary write for an end-to-end check. Do not run `db:baseline` or `db:migrate` merely to make the smoke test pass.

<details>
<summary>Detailed schema, migration, and provider reference</summary>


## Munjuttu usage

- One Turso database holds diary records.
- The Worker reads and writes owner-scoped entries. Public post reads use the same table with `visibility = 'public'`.
- Owner schema files stay with the service that owns those tables. The current Worker tables live in [`../api/src/db/schema.ts`](../api/src/db/schema.ts). Drizzle Kit in this directory combines the listed schema files and generates SQL under [`drizzle/`](./drizzle/). Operators apply those files with `npm run db:migrate` from `turso/`. Testing API deploys also run `db:migrate` before shipping the Worker so `owner_principal_id` cannot go live on an unmigrated database.
- Local secrets use `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in repo-root `.dev.vars`.
- Redis carries realtime Pub/Sub. Turso remains authoritative for entry content.
- The live testing database already had `entries`, `attachments`, `visibility`, and `published_at` before versioned migrations. On 2026-12-24 that database was baselined. Existing diary rows were left in place.

`schema.sql` and `db:baseline` still describe the initial tables that use `clerk_user_id`. After [`drizzle/20261224161549_principals/`](./drizzle/20261224161549_principals/), entries and attachments store `owner_principal_id`, and Turso also has `principals`, `identities`, and `sessions`. That migration backfills a Clerk principal for each existing `clerk_user_id`. [`drizzle/20261224162142_payload/`](./drizzle/20261224162142_payload/) adds a nullable `payload` TEXT column on `principals` for arbitrary JSON about the user. SQLite TEXT has no length cap. `payload` is storage only; it is not in the Worker HTTP contract. [`drizzle/20261224163040_relationships/`](./drizzle/20261224163040_relationships/) adds the friend-grant edge table (`from_principal_id` listed `to_principal_id`, `kind = 'friend'`), now used by the Worker's authenticated one-way friend routes. Do not store friend IDs in `payload` or expose owner IDs in friend HTTP responses. [`drizzle/20261224185132_street_names/`](./drizzle/20261224185132_street_names/) adds living usernames as a nullable UNIQUE column on `principals`, disposable `expires_at`, migrates `kind` to `street`|`linked`, and creates `password_credentials`. New Worker rows use `kind=disposable`; stored `street` still maps to HTTP disposable. Usernames are not a separate names table. [`drizzle/20270101215157_public_author_disclosure/`](./drizzle/20270101215157_public_author_disclosure/) adds `entries.show_author`, a false-by-default opt-in for disclosing the canonical username on a public post. It does not add author identity to private posts or change existing public posts. Apply pending versions with `npm run db:migrate` from this directory. The live testing database was baselined on the initial schema on 2026-12-24. Check `npm run db:status` and apply pending versions before disposable login can write.

Current owner schema (after the public-author disclosure migration):

```sql
CREATE TABLE principals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL, -- 'disposable' | 'linked' (older rows may store 'street')
  username TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  payload TEXT
);

CREATE UNIQUE INDEX idx_principals_username ON principals (username);

CREATE TABLE password_credentials (
  principal_id TEXT PRIMARY KEY REFERENCES principals(id),
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  iterations INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  owner_principal_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  mood TEXT,
  visibility TEXT NOT NULL DEFAULT 'private',
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  idempotency_key_hash TEXT,
  idempotency_request_hash TEXT,
  show_author INTEGER NOT NULL DEFAULT false
);

CREATE INDEX idx_entries_owner_created_at
  ON entries (owner_principal_id, created_at DESC);

CREATE UNIQUE INDEX idx_entries_owner_idempotency_key
  ON entries (owner_principal_id, idempotency_key_hash);

CREATE TABLE relationships (
  id TEXT PRIMARY KEY,
  from_principal_id TEXT NOT NULL REFERENCES principals(id),
  to_principal_id TEXT NOT NULL REFERENCES principals(id),
  kind TEXT NOT NULL,
  created_at TEXT NOT NULL
);
```

The `attachments` table stores image metadata: id, owner, entry, Blob object key, file name, media type, byte size, and created time. Media bytes live in private Upstash Blob. The Worker accepts WebP only.

Entry idempotency uses nullable `idempotency_key_hash` and `idempotency_request_hash` columns. The unique `(owner_principal_id, idempotency_key_hash)` index makes the entry insert and its retry identity atomic; raw keys and hashes stay out of API and export projections. The migration is [`drizzle/20270101165323_entry_idempotency/`](./drizzle/20270101165323_entry_idempotency/).

Public author disclosure is opt-in per entry through `show_author`, which defaults false. The Worker permits it only while an entry is public and a username is claimed; switching the entry to private clears it. Public API projections include only the canonical `authorUsername` when the owner opted in. The migration is [`drizzle/20270101215157_public_author_disclosure/`](./drizzle/20270101215157_public_author_disclosure/).

For this diary app, a plain remote database is the current design. Local-first sync stays out of the POC.

## Schema migrations

Turso schema changes are versioned. Developers edit the owner schema file for the tables they are changing. Operators apply the generated SQL from `turso/`. The Worker does not migrate on request. Testing API deploys apply pending migrations before `cf deploy`, using `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` on the GitHub `testing` environment.

### What this is

A migration is a timestamped folder generated from the combined Drizzle schema. The first folder is [`drizzle/20261224103330_init/`](./drizzle/20261224103330_init/). Later schema edits produce the next folder, named from a UTC timestamp and the change name.

The repo stores the intended history:

- Owner schema files, currently [`../api/src/db/schema.ts`](../api/src/db/schema.ts), are what developers edit.
- [`drizzle.config.ts`](./drizzle.config.ts) lists those schema files. Kit loads every listed file and diffs the combined schema.
- `drizzle/<timestamp>_<name>/migration.sql` is the generated SQL for each version.
- `drizzle/<timestamp>_<name>/snapshot.json` records the schema after each version so the next generate can diff.

Drizzle Kit 1.x replaced the old `0000_init.sql` plus `meta/_journal.json` layout. `drizzle-kit up` converted the existing history and kept the original SQL bytes.

Kit concatenates the listed schema files. Table names must be unique across files. A foreign key may point at a table declared in another listed file. Each service imports only the schema file it owns.

When a later service owns Turso tables, add its schema file and list it in `drizzle.config.ts`, for example:

```ts
schema: [
  "../api/src/db/schema.ts",
  "../ws-service/schema.ts",
]
```

The Go gateway does not import a TypeScript schema file unless a later change needs those tables.

Turso stores which of those files a particular database has already applied. That record lives in a table named `__drizzle_migrations`.

### What `__drizzle_migrations` is

`__drizzle_migrations` is a table inside the Turso database. It is not a file in the repo, and it is not a web page.

Drizzle creates that table the first time migrations are applied or baselined. Each row records one migration that this database has already applied: a SHA-256 hash of the migration SQL, the folder timestamp, and the full folder name. On the next `db:migrate`, Drizzle reads this table, skips versions already recorded, and applies only the missing SQL folders.

A database baselined under Drizzle 0.x still has the older journal columns. The first `db:migrate` after this upgrade adds `name` and `applied_at`, matches the existing row to `20261224103330_init`, and does not replay the initial SQL.

Diary rows stay in `entries` and `attachments`. `__drizzle_migrations` only tracks schema versions.

### Why this exists

Hand-applied SQL has no version table and no journal. A fresh database and an older database can silently drift. Versioned migrations make the intended schema history reviewable in git, and they make each Turso database report which versions it has already run.

### Why apply is not `drizzle-kit migrate`

`drizzle-kit generate` is the versioning tool. Apply uses Drizzle ORM `migrate()` through `@libsql/client`, the same client the Worker already uses.

`attachments` declares `FOREIGN KEY ... ON DELETE CASCADE`. `drizzle-kit migrate` with `dialect: "turso"` talks HTTP, and that path has been reported to record a migration as applied while dropping foreign-key DDL. `npm run db:migrate` therefore does not call `drizzle-kit migrate`.

### How versions work

```text
owner schema.ts files  -->  npm run db:generate  -->  turso/drizzle migration folders
                                                         |
                                                         v
                                               npm run db:migrate
                                                         |
                                                         v
                                    Turso tables plus __drizzle_migrations rows

Existing live Turso with diary rows  -->  npm run db:baseline  -->  same journal table
```

1. Edit the owner schema file, currently [`../api/src/db/schema.ts`](../api/src/db/schema.ts).
2. From `turso/`, run `npm run db:generate -- --name=<change>`. Drizzle Kit writes the next migration folder with SQL and a snapshot.
3. Review the generated SQL and commit it with the schema change.
4. Apply pending files with `npm run db:migrate`. The command reads `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` from the environment or repo-root `.dev.vars` and never prints those values.

`db:migrate` is for a fresh empty database, or for a database that already has a migration journal. It refuses a database that already has `entries` but no journal, and tells the operator to baseline. That guard protects the live testing database from a second `CREATE TABLE`.

### Commands

Run these from `turso/`:

```bash
cd turso
npm install
npm run db:generate -- --name=<change>
npm run db:status
npm run db:migrate
npm run db:baseline
```

- `npm run db:generate -- --name=<change>` creates the next migration from the combined owner schema files.
- `npm run db:status` prints whether the journal table exists, plus applied and pending versions.
- `npm run db:migrate` applies pending migrations to a fresh or already-baselined database.
- `npm run db:baseline` marks the initial migration as applied on a database that already has the current tables. It does not recreate tables or rewrite rows.

A brand-new empty database uses `db:migrate` only.

### Legacy data

Existing diary rows stay. Baseline only writes the journal row for the initial migration.

Baseline first checks that `entries` and `attachments` match the initial migration: column types, nullability, defaults, primary keys, exactly one attachments foreign key (`entry_id` → `entries.id`, `ON UPDATE NO ACTION`, `ON DELETE CASCADE`), and the indexes `idx_attachments_entry`, `idx_attachments_user`, `idx_entries_user_created_at`, and `idx_entries_visibility_published_at`, including each index column's `BINARY` collation. The same check runs when the initial migration is already recorded. If the schema is older, incomplete, or damaged, it stops and does not invent a repair.

The live testing database already received [`migrate-visibility.sql`](./migrate-visibility.sql) on 2026-12-24. That ALTER is historical. It is not replayed.

[`schema.sql`](./schema.sql) and [`migrate-visibility.sql`](./migrate-visibility.sql) remain in the repo as the pre-migration history. They are no longer the apply path.

## Free plan (Turso Cloud)

From Turso pricing (billed monthly shown as $0/month):

| Limit | Free |
| --- | ---: |
| Monthly price | $0 |
| Databases | 100 |
| Storage | 5 GB |
| Monthly rows read | 500 million |
| Monthly rows written | 10 million |
| Monthly syncs | 3 GB |
| Point-in-time restore | 1 day |
| Audit logs | Not included |
| Restore deleted DBs | Not included (paid plans) |
| Teams/SSO/BYOK/HIPAA/SOC2/BYOC | Not included |

Important quota notes (from Turso docs):

- **Rows read/written are compute proxies, not just returned rows.** A scan touches rows; an unindexed lookup can scan a whole table. Writes on indexed tables can count extra row writes because indexes are updated too.
- **Exceeding a free-plan limit blocks usage** until limits reset or the plan changes.
- **Storage is total storage.** Point-in-time restores and branches count as databases and consume quota.
- **Embedded syncs** measure data transferred between Turso Cloud and a local embedded DB during sync.

## What Turso is good at

- SQLite-shaped tables, indexes, transactions, SQL joins, and constraints.
- HTTP/SDK access that fits a Cloudflare Worker.
- CLI create/shell/token/dump workflow.

## Core concepts

- **libSQL** is the production engine Munjuttu uses through `@libsql/client`.
- **Turso Database** is Turso's SQLite rewrite and is opt-in beta on Turso Cloud (`turso db create --tursodb`).
- Embedded replicas and Turso Sync exist for local-first apps. The POC uses remote access only.

## Quick start

```bash
# Linux/WSL
curl -sSfL https://get.tur.so/install.sh | bash

turso auth login
turso db create diary-db
turso db show diary-db --url
turso db tokens create diary-db
```

Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the repo-root `.dev.vars`. For a fresh database, run `npm run db:migrate` from `turso/`. For the existing live testing database, inspect the schema and run `npm run db:baseline` if it already matches the current tables. See [Schema migrations](#schema-migrations).

The Worker uses:

```ts
import { createClient } from "@libsql/client";

const db = createClient({
  url: process.env.TURSO_DATABASE_URL!,
  authToken: process.env.TURSO_AUTH_TOKEN!,
});
```

## Design notes

- Keep the `owner_principal_id, created_at DESC` index for diary lists and the unique `(owner_principal_id, idempotency_key_hash)` index for create retries.
- Count rows touched, not rows returned.
- Keep Redis optional for correctness. Realtime publish failure does not fail a Turso write.
- Use one Turso DB for the POC.
- Free plan has 1-day PITR; export important experiment data.

## Turso and Upstash Redis

| Need | Prefer |
| --- | --- |
| Durable diary entries, relational queries, indexes | Turso |
| Realtime Pub/Sub and disposable mint/login rate limits now; later cache and broader write limits | Upstash Redis |
| Object/file storage | Upstash Blob |

## Sources

- [Turso pricing](https://turso.tech/pricing)
- [Turso docs introduction](https://docs.turso.tech/introduction.md)
- [Turso Cloud docs](https://docs.turso.tech/turso-cloud.md)
- [Turso Cloud quickstart](https://docs.turso.tech/quickstart.md)
- [Usage & billing (rows read/written/storage)](https://docs.turso.tech/help/usage-and-billing.md)
- [Turso Cloud limitations](https://docs.turso.tech/cloud/limitations.md)
- [Drizzle + Turso](https://docs.turso.tech/sdk/ts/orm/drizzle.md)
</details>
