# Turso: free-tier overview

> Research snapshot: 2026-12-23
>
> Pricing and limits can change. This summarizes Turso's published pricing/docs at the time of writing; verify the live dashboard/CLI before relying on it for a design or budget.
>
> Note: turso.tech currently states "Turso is now part of Supabase. Your use of Turso is governed by the Supabase Terms of Service."

Turso is a SQLite-compatible database platform aimed at low-latency, edge-friendly application data. Turso Cloud can host Turso databases (a ground-up SQLite rewrite with concurrent-writer features) and libSQL databases (the older SQLite fork). For a small app, Turso is a good fit when you want familiar SQL, cheap/small databases, easy CLI setup, and optional local-first sync/replica patterns.

## Why Turso fits this project

In the "small AWS alternative" stack, Turso maps best to the durable data-storage role:

1. **Turso (SQLite/libSQL)** as the primary application database: diary entries, users, tags, metadata, search indexes (FTS/vector where appropriate), and audit/history tables.
2. **Upstash Redis** as the fast/ephemeral layer: response cache, rate limiting, sessions, idempotency keys, hot counters, and short-lived derived data.

This split keeps durable records in SQL while using Redis for operations that benefit from TTLs and very fast key-value access.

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
- **Exceeding a free-plan limit blocks usage** until limits reset/plan changes (per usage & billing docs). Design with headroom.
- **Storage is total storage.** Point-in-time restores/branches count as databases and consume quota.
- **Embedded syncs** measure data transferred (pages) between Turso Cloud and local embedded DB during sync.

## What Turso is good at

- **SQLite-shaped data model:** tables, indexes, transactions, SQL joins, constraints.
- **Edge/read latency patterns:** local replicas/sync can make reads local (microseconds) while writes go to remote primary depending on mode.
- **Many small databases:** free tier allows 100 DBs; useful for per-tenant/per-environment experiments (but watch total storage/ops).
- **Developer workflow:** CLI for create/shell/token/dump; easy local dev with a local `.db` file.
- **Serverless access:** HTTP/SDK access avoids traditional long-lived DB connection-pool assumptions.

## Core concepts

### Database engines

- **Turso Database**: Turso's SQLite rewrite. Docs note concurrent writes (`BEGIN CONCURRENT`/MVCC) as a key capability; on Turso Cloud, Turso DBs are opt-in beta (`turso db create --tursodb`).
- **libSQL**: SQLite fork, production-ready/battle-tested on Turso Cloud. Many existing `@libsql/client` examples target libSQL.

For a POC, either is viable; pick based on SDK/runtime needs:

- Use `@tursodatabase/serverless` for remote Turso DB access over fetch (Node/serverless/edge).
- Use `@libsql/client` for remote libSQL DB access and mature ORM integration (Drizzle/Prisma).
- Use `@tursodatabase/database` for local embedded Turso DB.
- Use `@tursodatabase/sync` for local-first DB with explicit `push()`/`pull()` to Turso Cloud.

### Embedded replicas / sync

- **Embedded replicas** (`@libsql/client` with local file + `syncUrl`): local reads, writes go to remote primary by default, then sync back. Good for read-heavy latency-sensitive apps. Has offline-write caveats; Turso docs recommend Turso Sync for new sync-oriented projects.
- **Turso Sync** (`@tursodatabase/sync`): local-first reads/writes with explicit push/pull; bootstrap from remote on first run; supports offline-first patterns.

For a diary app, plain remote DB is simplest. Add sync only if you need offline/local-first behavior.

## Munjuttu POC design (Upstash + Turso)

A small diary/journal POC can use:

```text
Client/UI
  -> API/app server (Vercel/Cloudflare/Node)
     -> Turso: durable diary data (SQL)
     -> Upstash Redis: cache + rate limit + session/ephemeral state
```

### Data in Turso (source of truth)

Example schema:

```sql
CREATE TABLE IF NOT EXISTS entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  mood TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entries_user_created_at
  ON entries (user_id, created_at DESC);
```

Use Turso for:

- create/read/update/delete diary entries
- listing entries by user/date
- tags, attachments metadata (actual files could go to Blob/S3-compatible storage later)
- full-text/vector features only if needed (keep POC simple first)

### Data in Upstash Redis (fast/ephemeral)

Use Redis for:

- cache recent entry lists per user (`entries:{userId}:recent`, TTL 30-120s)
- cache single entry reads (`entry:{id}`, short TTL)
- rate limit writes/logins (`@upstash/ratelimit`)
- session state or opaque session IDs
- idempotency key for create-entry requests to avoid duplicates on retries

### Write path (example)

1. Validate request and apply Redis rate limit.
2. Write entry to Turso (source of truth).
3. Invalidate/update Redis cache keys for that user/entry.
4. Return response.

### Read path (example)

1. Check Redis cache for `entries:{userId}:recent`.
2. On miss, query Turso (`ORDER BY created_at DESC LIMIT N`).
3. Store JSON result in Redis with a short TTL.
4. Return response.

This gives a clear durability story (Turso) and a clear performance/control story (Redis).

## Quick start

### 1. Install CLI and log in

```bash
# macOS
brew install tursodatabase/tap/turso

# Linux/WSL
curl -sSfL https://get.tur.so/install.sh | bash

turso auth signup
# or: turso auth login
```

### 2. Create a database

```bash
# Turso Database engine (opt-in beta on Cloud)
turso db create diary-db --tursodb

# or libSQL database
# turso db create diary-db

turso db show diary-db
```

### 3. Get connection details

```bash
# URL (use the value appropriate for your SDK)
turso db show diary-db --url

# Auth token
turso db tokens create diary-db
```

Set env vars:

```bash
export TURSO_DATABASE_URL="..."
export TURSO_AUTH_TOKEN="..."
```

### 4. Create schema

```bash
turso db shell diary-db
```

```sql
CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  mood TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_entries_user_created_at ON entries (user_id, created_at DESC);
.quit
```

## TypeScript access options

### Remote Turso DB (serverless/fetch)

```bash
npm install @tursodatabase/serverless
```

```ts
import { connect } from "@tursodatabase/serverless";

const conn = connect({
  url: process.env.TURSO_DATABASE_URL!,
  authToken: process.env.TURSO_AUTH_TOKEN!,
});

const stmt = await conn.prepare(
  "SELECT id, title, body, created_at FROM entries WHERE user_id = ? ORDER BY created_at DESC LIMIT ?"
);
const rows = await stmt.all([userId, 20]);
```

### Remote libSQL DB (ORM-friendly)

```bash
npm install @libsql/client
```

```ts
import { createClient } from "@libsql/client";

const db = createClient({
  url: process.env.TURSO_DATABASE_URL!,
  authToken: process.env.TURSO_AUTH_TOKEN!,
});

const result = await db.execute({
  sql: "INSERT INTO entries (id, user_id, title, body, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
  args: [id, userId, title, body, now, now],
});
```

## Design gotchas

- **Index for your read pattern.** Diary lists are usually `WHERE user_id = ? ORDER BY created_at DESC`; add that index early to avoid row-scan quota burn.
- **Count rows touched, not rows returned.** Aggregates/full scans can consume reads quickly.
- **Keep Redis optional for correctness.** Cache misses should fall back to Turso; Redis should accelerate, not own durable data.
- **Use TTLs and invalidation.** Stale cache is the main consistency risk in the Upstash+Turso split.
- **Don't over-model for the POC.** Start with one Turso DB and one Redis DB; add queues/vector/sync only when a feature needs them.
- **Mind plan differences.** Local Turso DB is easy for dev; Turso Cloud behavior/limits (row counting, PITR, auth tokens, supported pragmas) matter in deployed environments.
- **Backups/recovery.** Free plan has 1-day PITR and limited recovery features; export/dump important data for experiments.

## When to use Turso vs Upstash Redis

| Need | Prefer |
| --- | --- |
| Durable diary entries, relational queries, indexes | Turso |
| Cache, rate limits, sessions, counters, TTL keys | Upstash Redis |
| Local-first/offline SQL replica | Turso Sync / embedded replica |
| Pub/sub/ephemeral coordination | Redis (or QStash/Workflow for job semantics) |
| Object/file storage | Blob/S3-compatible service (not Turso/Redis) |

## Sources

- [Turso pricing](https://turso.tech/pricing)
- [Turso docs introduction](https://docs.turso.tech/introduction.md)
- [Turso Cloud docs](https://docs.turso.tech/turso-cloud.md)
- [Turso Cloud quickstart](https://docs.turso.tech/quickstart.md)
- [Local development](https://docs.turso.tech/local-development.md)
- [Usage & billing (rows read/written/storage)](https://docs.turso.tech/help/usage-and-billing.md)
- [Turso Cloud limitations](https://docs.turso.tech/cloud/limitations.md)
- [Embedded replicas](https://docs.turso.tech/features/embedded-replicas/introduction.md)
- [Turso Sync usage](https://docs.turso.tech/sync/usage.md)
- [TypeScript SDK quickstart/reference](https://docs.turso.tech/sdk/ts/quickstart.md)
- [Drizzle + Turso](https://docs.turso.tech/sdk/ts/orm/drizzle.md)
- [Feature status](https://docs.turso.tech/feature-status.md)
