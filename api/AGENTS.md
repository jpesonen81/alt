# API agent instructions

This file applies only to work inside `api/`. It does not replace the repository guide.

The root [`AGENTS.md`](../AGENTS.md) holds repo-wide status, providers, and credentials. [`README.md`](./README.md) is the Worker contract. Migration work also follows [`../turso/AGENTS.md`](../turso/AGENTS.md) and [`../turso/README.md`](../turso/README.md).

## Working rules

- Keep the Worker on Hono + TypeScript with the `cf` CLI and the Cloudflare Vite plugin. The Worker is the HTTP source of truth for diary operations; Chat routing and membership belong to `ws-service/`.
- Verify a Clerk JWT or Worker disposable session before private routes. Derive the owner principal on the server from the verified identity or hashed disposable token; never trust a client-supplied owner ID.
- Keep entry and attachment routes owner-scoped. Public post and image routes must use their sanitized allowlists and must not expose owner IDs, Clerk IDs, passwords, session tokens, Blob keys, or Blob URLs. Public author disclosure is opt-in per public entry, defaults false, and returns only the canonical username when enabled. The separate `/api/friends` routes may read non-public entries only through a living incoming one-way grant; friend responses use usernames, never owner IDs, and friend mutations stay owner-only.
- Preserve the WebP-only Worker proxy, 2 MiB per image, and six-image entry limits. Video and audio remain deferred.
- Publish diary events to Redis only after successful writes, and keep publish failures best-effort. Preserve the documented disposable mint/login rate limiting, including fail-closed login behavior when Redis is unavailable.
- Edit the Worker schema in `src/db/schema.ts`; generate and apply migrations from `turso/`. The Worker must not migrate at request time. Keep `showAuthor` validation, persistence, public projections, idempotency fingerprints, and export projections in sync.
- Local secrets come from the gitignored repo-root `.dev.vars` through the `api/.dev.vars` symlink. Deployed secrets belong in Worker secrets or the approved CI environment. Never commit credentials or expose them to browser code.
- Run `npm run typecheck`, `npm test`, and `npm run build` in `api/` after API changes. API deploys apply pending Turso migrations before `cf deploy`.
