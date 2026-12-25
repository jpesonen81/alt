# Turso agent instructions

This file applies to migration tooling and provider notes in `turso/`. It does not replace the repository guide or the owning service's schema contract.

The root [`AGENTS.md`](../AGENTS.md) holds repo-wide status. [`README.md`](./README.md) documents the migration workflow; [`../api/AGENTS.md`](../api/AGENTS.md) covers the current Worker-owned schema.

## Working rules

- Edit the schema file owned by the service changing the tables. List that file in `drizzle.config.ts`; do not hand-edit generated migration SQL or snapshots.
- Generate with `npm run db:generate -- --name=<change>` from `turso/`, review the resulting SQL, and apply it with `npm run db:migrate`.
- Use `npm run db:status` to inspect journal state. Baseline an existing database only after its schema exactly matches the initial migration; never baseline over an unknown or damaged schema.
- The Worker must not migrate at request time. API deploys apply pending migrations before `cf deploy` so the Worker cannot ship ahead of its schema.
- Turso remains authoritative for durable diary records and attachment metadata. Redis is ephemeral and is not a substitute for Turso.
- Keep `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` in the gitignored root `.dev.vars` or approved CI secrets. Never print, commit, or expose them to browser code.
- Preserve the current `owner_principal_id` ownership model and update `README.md` when the migration workflow or database state materially changes.
