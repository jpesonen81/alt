# Munjuttu Backend Plan (Cloudflare Worker)

> Status: draft implementation plan; milestones 1–5 implemented in code, Redis controls deferred
> Date: 2026-12-24
>
> This plan covers the first serverless API for Munjuttu. It follows [`REQUIREMENTS.md`](./REQUIREMENTS.md) and the root architecture in [`../README.md`](../README.md). Unresolved product decisions remain marked **TBD**.

## Confirmed decisions

- **Location/runtime:** `api/` in this repo, deployed as a Cloudflare Worker.
- **Framework:** Hono + TypeScript, with `cf` CLI / Vite + Cloudflare Vite plugin for local dev/deploy (`cloudflare.config.ts`).
- **API style:** Stateless HTTP JSON API.
- **Entry updates:** `PATCH /api/entries/:id` with partial-update semantics.
- **Auth:** Clerk verifies Munjuttu user identity; Worker verifies Clerk session/JWT server-side and derives `clerk_user_id`. Never trust client-supplied owner/user IDs.
- **Durable data:** Turso (libSQL) as the source of truth for entries and attachment metadata.
- **Database query/ORM:** Drizzle ORM + `@libsql/client` for type-safe, edge-compatible queries without raw SQL string wrangling while maintaining minimal overhead on Cloudflare Workers.
- **Ephemeral data:** Upstash Redis for rate limits, idempotency, and short-lived cache (non-authoritative).
- **Media uploads:** **Deferred for implementation**. Documented now for later: uploads will be **worker-proxied** (browser -> Worker -> Upstash Blob), private by default, with Turso storing attachment metadata/ownership.

## Proposed `api/` structure

```text
api/
  src/
    index.ts                 # Hono app, CORS, error handling, route mounting
    routes/
      health.ts              # GET /health/live, GET /health/ready
      entries.ts             # /api/entries*
      posts.ts               # GET /api/posts/:id, GET /api/posts/random
      attachments.ts           # later: /api/entries/:id/attachments*, /api/attachments/:id*
    middleware/
      auth.ts                # Clerk verification -> c.set("userId", clerkUserId)
      rateLimit.ts           # Upstash rate limits for write/sensitive routes
      requestContext.ts      # request id, timing, safe structured logging
    lib/
      env.ts                 # typed env/config validation (fail fast)
      clerk.ts               # verify Clerk token/session, extract clerk_user_id
      redis.ts               # Upstash Redis client (cache/idempotency/rate limit)
      blob.ts                # later: Upstash Blob client/helpers
      ids.ts                 # id generation (ULID/UUID) + ISO-8601 timestamps
      validation.ts          # input schemas and size/format limits
      errors.ts              # AppError -> HTTP JSON response mapping
    db/
      schema.ts              # Drizzle schema definitions (entries, attachments)
      index.ts               # Drizzle client connection (@libsql/client/web)
      entries.ts             # owner-scoped entry queries
  test/                      # vitest + Worker/Miniflare route tests
  cloudflare.config.ts
  vite.config.mts
  package.json
  tsconfig.json
  .dev.vars.example
```

Frontend integration (after API exists): add a small API client that obtains a Clerk token (for example `session.getToken()`) and sends `Authorization: Bearer <token>` to the Worker.

## Runtime configuration

Configure secrets/bindings in Worker environment (`cf workers secrets update` / Cloudflare dashboard), not in frontend code.

Required for initial entry API:

- `APP_ENV`
- `ALLOWED_ORIGINS` (deployed frontend origin + local dev origins)
- Clerk server verification config/secret required by the chosen Clerk backend verification method (for example `CLERK_SECRET_KEY` and/or issuer/JWKS settings)
- `TURSO_DATABASE_URL`
- `TURSO_AUTH_TOKEN`

Required for Redis controls (milestone 6):

- `UPSTASH_REDIS_REST_URL`
- `UPSTASH_REDIS_REST_TOKEN`

Required later for attachments:

- Upstash Blob token/credentials required by the selected SDK/upload method

TBD but should be configurable:

- Rate-limit thresholds
- Idempotency TTL
- Cache TTL
- Allowed media MIME types
- Max image/video/audio size (and duration policy if enforced)

## Common API behavior

- **Authentication:** All `/api/*` routes require `Authorization: Bearer <Clerk token>`. Verify server-side and derive `clerk_user_id` from the verified identity only. Missing/invalid auth => `401`.
- **Authorization/ownership:** Entry content and mutations are scoped by both record id and `clerk_user_id`. Cross-user access => `403`; missing record => `404`. A minimal owner-ID existence check is used only to distinguish those errors.
- **No client-owned identity:** Ignore/reject any client-supplied owner/user id for protected resources.
- **CORS:** Allow only configured origins; handle `OPTIONS` preflight.
- **Response format:** JSON responses. Errors use a stable shape, e.g. `{ "error": { "code": "validation_error", "message": "...", "details": ... } }`.
- **Validation:** Reject malformed payloads. `title` and `body` are non-empty and limited to 100 and 2,000 characters respectively; optional `mood` is limited to 50 characters. JSON request bodies are capped at 16 KiB with `413 payload_too_large`. The list endpoint defaults to 20 items with a maximum of 100; cursor pagination is not implemented.
- **Logging:** Structured logs with request id, route, status, latency, and safe user identifier handling. Do not log secrets, auth tokens, cookies, or entry bodies.
- **Security:** Parameterized SQL only; no provider secrets in browser; no internal provider/stack details in responses.

## Endpoint plan

### Health

- `GET /health/live`
  - Liveness only. Returns `200` with `{ "status": "ok" }`.
- `GET /health/ready`
  - Checks required config is present.
  - Performs lightweight Turso readiness check.
  - Redis may be reported as degraded, but Redis outage should not block core Turso-backed operations (cache/idempotency/rate-limit behavior follows failure policy below). Exact readiness semantics remain **TBD**.

### Entries (initial implementation)

Turso schema (source of truth):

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

#### `GET /api/entries`

- Auth required.
- Returns current user's entries in descending `created_at` order.
- Query params: `limit` (default 20, maximum 100). `cursor` is rejected until pagination is implemented.
- Response: `{ "items": [ ... ], "nextCursor": null }`.
- Redis caching is deferred to milestone 6.

#### `POST /api/entries`

- Auth required. Redis rate limiting and idempotency are deferred to milestone 6.
- Validate `title`, `body`, optional `mood`, and optional `visibility` (`private` or `public`, default `private`); reject unknown fields, including client-supplied owner IDs.
- When `visibility` is `public`, set `published_at` to the create timestamp.
- Generate `id` with `crypto.randomUUID()` and `created_at`, `updated_at` (ISO-8601 UTC).
- Insert into Turso.
- Response: `201` with the created entry object.

#### `GET /api/entries/:id`

- Auth required.
- Fetch by `id AND clerk_user_id`.
- Response: `200` with the entry object; cross-user access => `403`, missing record => `404`.

#### `PATCH /api/entries/:id`

- Auth required. Redis rate limiting is deferred to milestone 6.
- Partial update body accepts any of `title`, `body`, `mood`, `visibility`.
- Setting `visibility` to `public` sets `published_at` if it is empty. Setting it to `private` clears `published_at`.
- Validate only provided fields; reject empty patch, unknown fields, and blank `title`/`body`.
- Update row and set `updated_at`.
- Response: `200` with the updated entry object; cross-user access => `403`, missing record => `404`.
- Redis cache invalidation is deferred to milestone 6.

#### `DELETE /api/entries/:id`

- Auth required. Redis rate limiting is deferred to milestone 6.
- Delete by `id AND clerk_user_id`.
- When attachments exist later: remove or schedule removal of owned Blob objects and metadata.
- Response: `204`; cross-user access => `403`, missing record => `404`.
- Redis cache invalidation is deferred to milestone 6.

### Public posts

#### `GET /api/posts/:id`

- No auth required.
- Returns a public entry as `{ id, title, body, mood, publishedAt }`.
- Private or missing entries return `404`. The response never includes `clerkUserId`, private timestamps, or visibility.

#### `GET /api/posts/random`

- No auth required.
- Returns one random public post in the same shape, or `null` when none exist.

## Redis role (ephemeral / best-effort)

Redis controls are deferred to milestone 6 and are not used by the current Entries CRUD routes. Redis is not authoritative for diary records.

- **Rate limiting:** per-user + route-group counters, e.g. `rl:{clerkUserId}:{group}`. Exceeded => `429` with clear retry signal.
- **Idempotency:** create-entry request dedupe record with TTL.
- **Cache:** recent entry list only, short TTL, invalidate on create/patch/delete.

Failure policy:

- **Cache failures:** fall back to Turso; core reads/writes continue.
- **Idempotency storage failure on create:** return an explicit error rather than risking duplicate writes (preferred default).
- **Rate-limit backend failure:** policy TBD; document chosen behavior. Default recommendation is fail-closed for writes with a clear error, because the Worker is stateless and cannot safely provide global in-memory limiting.

## Attachments/media plan (deferred implementation)

Do not implement attachment routes/upload flow in the initial backend milestone. Implement entry CRUD and auth/Turso first; Redis controls are milestone 6.

### Planned later design (worker-proxied, private)

When implemented, media handling will use worker-proxied uploads:

- Browser sends file/upload request to Worker (authenticated).
- Worker validates request, enforces ownership/rate limits, and proxies bytes to Upstash Blob using server-side credentials.
- Worker stores attachment metadata in Turso.
- Worker serves/authorizes private reads; no public unauthenticated media access.

Planned Turso metadata table:

```sql
CREATE TABLE IF NOT EXISTS attachments (
  id TEXT PRIMARY KEY,
  clerk_user_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_attachments_entry ON attachments (entry_id);
CREATE INDEX IF NOT EXISTS idx_attachments_user ON attachments (clerk_user_id);
```

Planned endpoints:

- `POST /api/entries/:id/attachments` - auth + entry ownership + rate limit; validate MIME allowlist (image/video/audio), filename, and size limits (**TBD**); stream/proxy upload to private Blob; insert Turso metadata; return `201`.
- `GET /api/entries/:id/attachments` - list owned attachment metadata for an owned entry.
- `GET /api/attachments/:id` (or `/content`) - auth + ownership; return private content via Worker-proxied Blob read or an authorized private access mechanism supported by the SDK; set safe content type.
- `DELETE /api/attachments/:id` - auth + ownership; delete Blob object and Turso metadata with compensating error handling.

Planned constraints:

- Blob objects private by default.
- Blob keys generated server-side and namespaced by user/entry/attachment.
- Strict MIME allowlist and max size/duration policy (**TBD**).
- No client-chosen blob keys or owner IDs.
- Entry deletion removes or schedules removal of associated Blob objects.
- Worker-proxy upload/download must account for Worker request/response limits; large video/audio may require chunking or an alternate delivery mechanism later if limits are hit (document if encountered).

## Implementation milestones

1. **Scaffold `api/`** - Hono + `cf` CLI + TypeScript, env validation, CORS/error/request-id middleware, health routes.
2. **Auth middleware** - Clerk server verification, derive `clerk_user_id`, reject missing/invalid auth.
3. **Drizzle + Turso data layer (implemented)** - schema definition (`db/schema.ts`), edge-safe client connection (`db/index.ts`), and owner-scoped queries (`db/entries.ts`).
4. **Entries CRUD (implemented)** - `GET/POST/GET/:id/PATCH/:id/DELETE/:id` with validation and ownership checks.
5. **Public sharing (deployed)** - `visibility`/`published_at`, unauthenticated `GET /api/posts/:id` and `GET /api/posts/random`. The live Turso database received `api/src/db/migrate-visibility.sql` on 2026-12-24.
6. **Redis controls (deferred)** - rate limiting, create idempotency, recent-list cache/invalidation.
7. **Tests** - unit tests (validation, keys, ownership, idempotency) and Worker route tests with mocked dependencies; credential-gated integration smoke tests.
8. **Frontend API wiring** - replace demo-only local flow with Clerk-token-backed entry CRUD calls.
9. **Deferred: attachments** - worker-proxied private upload/list/download/delete, Blob/Turso consistency, cleanup, and tests.

## Acceptance checks (before media)

- Worker runs locally with `cf dev` and deploys with `cf deploy`.
- Clerk-authenticated user can create, list, view, patch, and delete only their own entries.
- Entries persist in Turso across restarts/deploys.
- Redis is used for rate limiting, idempotency, and/or recent-list caching.
- Replaying the same create request with the same idempotency key does not create a duplicate entry.
- API responses/logs do not expose secrets, tokens, or internal provider errors.
