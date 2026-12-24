# Munjuttu API (Cloudflare Worker)

Cloudflare Worker API for Munjuttu using **Hono + TypeScript + `cf` CLI (Vite + Cloudflare Vite plugin)**.

Configuration lives in [`cloudflare.config.ts`](./cloudflare.config.ts). Shared local secrets live in gitignored repo-root `.dev.vars`; `api/.dev.vars` is a symlink to that file because `cf dev` reads secrets from this directory.

Implemented milestones:

- **Milestone 1 (scaffold):** app structure, request-id logging, CORS, JSON errors, health endpoints.
- **Milestone 2 (auth):** Clerk server-side token verification for private `/api/*` routes. The Worker verifies `Authorization: Bearer <token>` with Clerk and derives `clerkUserId` from the verified token (`sub`). Missing/invalid token => `401`.
- **Milestone 3 (data layer):** Drizzle schema, edge-safe `@libsql/client` connection, owner-scoped entry queries, and Turso connectivity readiness.
- **Milestone 4 (entries CRUD):** authenticated list, create, get, partial update, and delete routes with validation and ownership checks.
- **Public sharing:** entries store `visibility` and `published_at`. `GET /api/posts/:id` and `GET /api/posts/random` are unauthenticated and return a sanitized public post.
- **Realtime publish:** after a successful create, patch, or delete, the Worker publishes best-effort Redis events on `realtime:events`. Publish failure does not fail the HTTP write.

Current endpoints:

- `GET /health/live` - liveness check
- `GET /health/ready` - config and dependency readiness; Turso must be configured and reachable for `ready: true`
- `GET /` - small JSON index
- `GET /api/entries` - list the current user's entries (default limit 20, maximum 100)
- `POST /api/entries` - create an entry
- `GET /api/entries/:id` - get an owned entry
- `PATCH /api/entries/:id` - partially update an owned entry
- `DELETE /api/entries/:id` - delete an owned entry
- `GET /api/posts/:id` - unauthenticated read of a public post
- `GET /api/posts/random` - unauthenticated random public post, or `null` when none exist
- `ALL /api/*` - private routes are **auth required**; unimplemented routes return `501 not_implemented`; unsupported methods on entry or post resources return `405 method_not_allowed`

Single-entry responses return the entry object, including `visibility` and `publishedAt`. New entries default to `private`. Setting `visibility` to `public` sets `publishedAt`; setting it back to `private` clears `publishedAt` and removes the public post. Public post responses contain only `id`, `title`, `body`, `mood`, and `publishedAt`. List responses use `{ "items": [...], "nextCursor": null }`; cursor pagination is not implemented. Validation failures use the `validation_error` code. Entry writes allow titles up to 100 characters, bodies up to 2,000 characters, and moods up to 50 characters; JSON request bodies are capped at 16 KiB and oversized bodies return `413 payload_too_large`. Existing Turso databases created before visibility need [`src/db/migrate-visibility.sql`](./src/db/migrate-visibility.sql).

Realtime events:

- `ENTRY_CHANGED` is targeted at the owner Clerk user ID and includes `entryId` plus `created`, `updated`, or `deleted`.
- `PUBLIC_POST_CHANGED` uses an empty `target_user_id` and includes only `id` plus `published`, `updated`, or `unpublished`.

Planned next:

- Upstash Redis rate limiting, idempotency, and recent-list cache. Redis stays non-authoritative. Cache failures should fall back to Turso. Idempotency storage failure on create should return an explicit error rather than risk a duplicate write. Rate-limit backend failure policy is still TBD; the current recommendation is fail-closed for writes.
- Deferred later: worker-proxied private media uploads to Upstash Blob. The browser sends the file to the Worker; the Worker validates ownership, stores bytes in a private bucket, and keeps attachment metadata in Turso. No public unauthenticated media access.

## Prereqs

- Node.js + npm
- The Cloudflare CLI `cf` (installed globally or via this project's devDependency)
- A Cloudflare account is only needed for deploy; local dev can run without one.

## Install

```bash
cd api
npm install
```

## Run locally (manual test)

1. From the repo root, create the shared local vars file and point the Worker at it:

```bash
cp .dev.vars.example .dev.vars
ln -sfn ../.dev.vars api/.dev.vars
```

2. Set `CLERK_SECRET_KEY` in the repo-root `.dev.vars` for manual auth testing (local-only; do not commit it). Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for database operations and a ready health check; `cf dev` warns while they are missing. Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for realtime publish. `cloudflare.config.ts` declares these as `bindings.secret()`, which makes `cf dev` load them from `api/.dev.vars`.
3. Start the Worker dev server:

```bash
cd api
npm run dev
```

`cf dev` prints a local URL (usually `http://localhost:8787`).

4. Test endpoints:

```bash
curl -i http://localhost:8787/health/live
curl -i http://localhost:8787/health/ready
curl -i http://localhost:8787/api/entries
```

Expected:

- `/health/live` => `200` with `{ "status": "ok" ... }`
- `/health/ready` => `503` when Turso is not configured or is unreachable, with JSON showing which checks are configured
- `/api/entries` without token => `401` unauthorized
- `/api/entries` with a valid Clerk token => `200` with an `items` array when Turso is configured; a `500` is a failure and should be checked in the server logs

### Manual Clerk auth test (milestone 2)

Use the same Clerk app as the frontend (`pk_test_c3RlYWR5LWJsdWVqYXktOTM3Ny5jbGVyay5hY2NvdW50cy5kZXYk`).

1. Run the frontend and sign in with Clerk. Locally:
   ```bash
   cd frontend
   VITE_CLERK_PUBLISHABLE_KEY=pk_test_c3RlYWR5LWJsdWVqYXktOTM3Ny5jbGVyay5hY2NvdW50cy5kZXYk npm run dev
   ```
   The Cloudflare testing frontend at `https://munjuttu-frontend.munjuttu.workers.dev` also signs in with the same Clerk development instance.
2. In the browser console on the signed-in frontend, get a token:
   ```js
   await window.Clerk.session.getToken()
   ```
3. Call the API with that token:
   ```bash
   TOKEN='paste-token-here'
   curl -i http://localhost:8787/api/entries \
     -H "Authorization: Bearer $TOKEN"
   ```
4. Expected: `200` with an `items` array when Turso is configured. A missing/invalid token returns `401`; a `500` means the entries handler or Turso failed.

### CORS/preflight check

```bash
curl -i -X OPTIONS http://localhost:8787/api/entries \
  -H "Origin: http://localhost:5173" \
  -H "Access-Control-Request-Method: GET"
```

Allowed origins come from `ALLOWED_ORIGINS` (comma-separated). The configured list includes the Vite local origins and `https://munjuttu-frontend.munjuttu.workers.dev`.

## Config / secrets

Local: repo-root `.dev.vars` (gitignored), reached by the `api/.dev.vars` symlink. Example: [`../.dev.vars.example`](../.dev.vars.example). `cf dev` loads keys declared with `bindings.secret()` in `cloudflare.config.ts`.

Deployed secrets (one-time login, then set secrets):

```bash
cd api
cf auth login
cf workers secrets update CLERK_SECRET_KEY
cf workers secrets update TURSO_DATABASE_URL
cf workers secrets update TURSO_AUTH_TOKEN
cf workers secrets update UPSTASH_REDIS_REST_URL
cf workers secrets update UPSTASH_REDIS_REST_TOKEN
```

Alternatively, pass `cf deploy --secrets-file <path>` with a gitignored `.env`-format file containing only production secrets.

### Clerk (alpha)

Server-side verification uses `CLERK_SECRET_KEY` (Clerk Backend API secret key) from the repo-root `.dev.vars` locally / Worker secrets in deploy.

- Keep it server-only; never commit it and never expose it to frontend.
- This milestone verifies Clerk bearer tokens for private `/api/*` routes and derives `clerk_user_id` from the verified token (`sub`). Public post reads do not require a token.
- Frontend publishable key for the same Clerk dev app: `pk_test_c3RlYWR5LWJsdWVqYXktOTM3Ny5jbGVyay5hY2NvdW50cy5kZXYk` (safe to expose in frontend env).

## Quality checks

```bash
cd api
npm run typecheck
npm test
npm run build
```

## Deploy to Cloudflare

```bash
cd api
cf auth login
cf deploy --dry-run   # validate build + bindings without changing traffic
cf deploy             # build and deploy to <worker-name>.<subdomain>.workers.dev
```

The deployed API is `https://munjuttu-api.munjuttu.workers.dev`. Set `CLERK_SECRET_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `UPSTASH_REDIS_REST_URL`, and `UPSTASH_REDIS_REST_TOKEN` as Worker secrets before authenticated requests and realtime publish (see Config / secrets above). `APP_ENV` and `ALLOWED_ORIGINS` are plain vars in `cloudflare.config.ts`; `ALLOWED_ORIGINS` already includes the Cloudflare testing frontend origin.

## Manual smoke script (milestone 2 auth)

A script is included to run the full manual check end-to-end:

```bash
cd api
npm run test:manual-auth
# or: node scripts/manual-auth-test.mjs
```

It automatically gets a Clerk session token (no browser needed), starts `cf dev`, and checks:

1. `GET /health/live` => `200 ok`
2. `GET /api/entries` without token => `401 unauthorized`
3. `GET /api/entries` with the token => `200` with an `items` array; any other response fails the smoke test

**How the token is obtained:** using `CLERK_SECRET_KEY` from env or the repo-root `.dev.vars`, the script calls Clerk Backend API (`users.getUserList` → `sessions.getSessionList` / `sessions.createSession` → `sessions.getToken`). It never prints the secret key, and only prints the token with `--print-token`.

If the Clerk dev instance has no users yet, you can either sign in once on the frontend, or let the script create a throwaway test user:

```bash
cd api
node scripts/manual-auth-test.mjs --create-test-user
```

Options:

- `--token <token>` (or `CLERK_TEST_TOKEN` / `CLERK_SESSION_TOKEN` env): use an explicit token instead of auto-fetching
- `--print-token`: print the obtained Clerk session token
- `--user-id <user_...>`: use a specific Clerk user when auto-fetching
- `--create-test-user`: create a throwaway test user + active session if no users exist
- `--no-auto-token`: skip automatic token retrieval
- `--url <base-url>` (default `http://127.0.0.1:8787`)
- `--no-start` (don’t start `cf dev`; use an already running API)

Manual browser token alternative: sign in on the frontend, then run `await window.Clerk.session.getToken()` in the browser console.

## Notes

- No provider secrets are hardcoded.
- Redis Pub/Sub is used for realtime publish after entry writes. Rate limiting, idempotency, list cache, and Blob remain deferred. Turso is used by Entries CRUD, the data layer, and readiness checks.
- `src/db/schema.sql` contains the Turso schema; `src/db/schema.ts` mirrors it in Drizzle, and `src/db/entries.ts` provides owner-scoped queries. Attachments remain deferred for worker-proxied private uploads.
- Responses/errors are JSON; internal stack traces are not returned to clients.
