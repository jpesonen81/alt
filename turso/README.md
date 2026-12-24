# Turso: database notes

> Research snapshot: 2026-12-23. Munjuttu usage notes updated 2026-12-24.
>
> Pricing and limits can change. This summarizes Turso's published pricing/docs at the time of writing; verify the live dashboard/CLI before relying on it for a design or budget.
>
> Note: turso.tech currently states "Turso is now part of Supabase. Your use of Turso is governed by the Supabase Terms of Service."

Turso is the durable source of truth for Munjuttu entries and attachment metadata. The Worker reaches it through Drizzle ORM and `@libsql/client`. The WebSocket gateway opens Turso at startup and currently only verifies connectivity.

The repo overview is [`../README.md`](../README.md). The Worker contract is [`../api/README.md`](../api/README.md). Redis notes are in [`../upstash/README.md`](../upstash/README.md).

## Munjuttu usage

- One Turso database holds diary records.
- The Worker reads and writes owner-scoped entries. Public post reads use the same table with `visibility = 'public'`.
- Fresh databases apply [`../api/src/db/schema.sql`](../api/src/db/schema.sql).
- The live database already has `visibility` and `published_at`. A database created from the original entries schema needs [`../api/src/db/migrate-visibility.sql`](../api/src/db/migrate-visibility.sql) once.
- Local secrets use `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in repo-root `.dev.vars`.
- Redis carries realtime Pub/Sub. Turso remains authoritative for entry content.

Current entries schema:

```sql
CREATE TABLE IF NOT EXISTS entries (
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

CREATE INDEX IF NOT EXISTS idx_entries_user_created_at
  ON entries (clerk_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_entries_visibility_published_at
  ON entries (visibility, published_at DESC);
```

The `attachments` table stores image metadata: id, owner, entry, Blob object key, file name, media type, byte size, and created time. Media bytes live in private Upstash Blob. The Worker accepts WebP only.

For this diary app, a plain remote database is the current design. Local-first sync stays out of the POC.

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

Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the repo-root `.dev.vars`. Apply [`../api/src/db/schema.sql`](../api/src/db/schema.sql) for a fresh database.

The Worker uses:

```ts
import { createClient } from "@libsql/client";

const db = createClient({
  url: process.env.TURSO_DATABASE_URL!,
  authToken: process.env.TURSO_AUTH_TOKEN!,
});
```

## Design notes

- Keep the `clerk_user_id, created_at DESC` index for diary lists.
- Count rows touched, not rows returned.
- Keep Redis optional for correctness. Realtime publish failure does not fail a Turso write.
- Use one Turso DB for the POC.
- Free plan has 1-day PITR; export important experiment data.

## Turso and Upstash Redis

| Need | Prefer |
| --- | --- |
| Durable diary entries, relational queries, indexes | Turso |
| Realtime Pub/Sub now; later cache, rate limits, idempotency | Upstash Redis |
| Object/file storage | Upstash Blob |

## Sources

- [Turso pricing](https://turso.tech/pricing)
- [Turso docs introduction](https://docs.turso.tech/introduction.md)
- [Turso Cloud docs](https://docs.turso.tech/turso-cloud.md)
- [Turso Cloud quickstart](https://docs.turso.tech/quickstart.md)
- [Usage & billing (rows read/written/storage)](https://docs.turso.tech/help/usage-and-billing.md)
- [Turso Cloud limitations](https://docs.turso.tech/cloud/limitations.md)
- [Drizzle + Turso](https://docs.turso.tech/sdk/ts/orm/drizzle.md)
