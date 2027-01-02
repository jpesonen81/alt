# Munjuttu API (Cloudflare Worker)

Cloudflare Worker API for Munjuttu using Hono, TypeScript, and the `cf` CLI (Vite + Cloudflare Vite plugin). The repo overview is [`../README.md`](../README.md). The UI spec is [`../frontend/README.md`](../frontend/README.md). The realtime gateway is [`../ws-service/README.md`](../ws-service/README.md).

Configuration lives in [`cloudflare.config.ts`](./cloudflare.config.ts). Shared local secrets live in gitignored repo-root `.dev.vars`; `api/.dev.vars` is a symlink to that file because `cf dev` reads secrets from this directory.

The deployed API is `https://munjuttu-api.munjuttu.workers.dev`.

## Smoke test

```bash
cd api
npm test -- --maxWorkers=1
npm run test:manual-auth
```

The manual script starts a local Worker and checks health plus authenticated entries. With `cf dev` already running, also check `/health/live`, `/health/ready`, and `/api/entries` without a token. Expected: live `200`, ready `200` only when Turso is reachable, and entries `401` without authentication.

<details>
<summary>Detailed Worker contract and operations</summary>


## What the Worker does

- Request-id logging, CORS, JSON errors, health endpoints, and Sentry errors, traces, and logs. A client `X-Request-Id` is kept only when it is a short identifier (`[A-Za-z0-9][A-Za-z0-9._-]{0,63}`); otherwise the Worker generates a UUID. The validated ID is returned on the response and used in logs. Request logs go to Sentry with `requestId`, method, path, status, and duration, and skip `/health/live` and `/health/ready`. Dependency readiness failures (`turso_readiness_failed`, `redis_readiness_failed`) are structured warn logs and do not create Sentry issues. Realtime publish failures are captured as warnings. Console JSON remains for local `cf dev` and Cloudflare Workers Logs.
- Session verification for private `/api/*` routes. The Worker accepts a Clerk JWT or a Worker-issued disposable session token (`mnj_anon_…`). Clerk tokens map to an internal principal (`owner_principal_id`). New linked principals use a random UUID; existing backfilled Clerk rows keep their earlier ids. Disposable tokens are looked up by SHA-256 hash. A missing or invalid token returns `401`. A token whose disposable owner is past `expires_at` burns that owner, then returns `401`. `POST /api/sessions/disposable/random` is unauthenticated and returns the token, username, and password once.
- Drizzle schema, edge-safe `@libsql/client` connection, owner-scoped entry queries, and Turso connectivity readiness.
- Authenticated list, create, get, partial update, and delete with validation and ownership checks. Disposable diary writes (create, patch, delete, image add/remove) slide `principals.expires_at` to now+7d. List and get do not.
- Public sharing: entries store `visibility` and `published_at`. `GET /api/posts`, `GET /api/posts/:id`, and `GET /api/posts/random` are unauthenticated and return sanitized public posts. Authors stay anonymous unless they explicitly set `showAuthor` on a public entry; then the response may include the canonical `authorUsername`. The collection endpoint supports cursor pages and never includes owner IDs.
- Image attachments: the Worker accepts WebP only, up to 2 MiB each and 6 images per entry. Bytes go to a private Upstash Blob bucket. Turso keeps attachment metadata. Owner reads and public post image reads are Worker-proxied. The browser never receives the Blob token or a Blob URL.
- Realtime publish: after a successful create, patch, delete, image add, or image delete, the Worker publishes best-effort Redis events on `realtime:events`. A publish failure does not fail the HTTP write.

## Endpoints

- `GET /health/live` - liveness check
- `GET /health/ready` - config and dependency readiness; Turso must be configured and reachable for `ready: true`. Redis is pinged when configured and reported as `ok` or `degraded`. Blob configuration is reported but not probed, to avoid consuming Blob operations on every health check. Missing or unreachable Redis does not fail Turso readiness.
- `GET /` - small JSON index
- `POST /api/sessions/disposable/random` - mint a disposable principal with a unique username, password hash, `expires_at` of now+7d, and a 1-day session. Returns `{ token, sessionId, expiresAt, username, password, accountExpiresAt }`. Password is shown only on this response. Limited to 10 mints per client IP per hour when Redis is configured; otherwise `503` outside tests. Minting a name that still belongs to an expired disposable burns that corpse, then creates.
- `POST /api/sessions/disposable/register` - register a user-chosen disposable username and password. The JSON body contains only `username` and `password`; usernames follow the existing 3–32 character login-name rules. Passwords have no minimum or maximum length. An empty password is accepted: the Worker hashes a random UUID instead, never returns that secret, and later empty logins fail. Success returns `{ token, sessionId, expiresAt, accountExpiresAt, username }` and creates the principal, password hash, identity, and first session in one transaction. A living duplicate returns `409 conflict`; invalid input returns `400 validation_error`. The password is never returned. Mint rate limits apply, and an expired disposable name is burned before it can be reused.
- `POST /api/sessions/disposable` - nickname+password login. Success is `{ token, sessionId, expiresAt, accountExpiresAt }` and slides `expires_at` to now+7d. Failures return the same `401` `invalid username or password`. Expired + any password is that same `401` and burns the owner. Living + wrong password does not burn. JSON bodies are capped at 1 KiB (`413` if larger). Passwords have no length limit inside that body cap. Limited to 20 attempts per IP per hour, plus 10 failed attempts per username and IP per hour. The username+IP failure counter is incremented before password verify and decremented on success, so concurrent guesses cannot all slip under the cap. A correct password after the cap still returns `429`. Fail-closed when Redis is down.
- `DELETE /api/sessions/current` - revoke the current disposable session (`204` for linked Clerk sessions)
- `GET /api/me` - `{ username, kind: "disposable"|"linked", accountExpiresAt, needsUsername }`. `needsUsername` is true only for linked accounts with no username. Unnamed disposable sessions (including stored `kind=street` rows) stay usable with their current token. Never includes an owner id.
- `POST /api/me/link` - link the current disposable diary to a verified Clerk identity. Send the Clerk JWT as `Authorization: Bearer …` and the current disposable token in `X-Disposable-Session`; the request has no body. The Worker changes the same principal to `linked`, preserves its username, entries, images, and friend grants, clears account expiry, removes its password credential, and revokes all disposable sessions. Success returns the `/api/me` profile. A Clerk identity already attached to another diary returns `409` without merging or changing either diary. Missing/invalid credentials return `401`; an expired disposable owner is burned on this mention and returns `401`. A retry after a successful link is idempotent.
- `GET /api/export` - authenticated ZIP of the caller's diary. The archive is `application/zip` with `manifest.json`, `entries.json`, and original WebP files under `images/`. JSON is a sanitized allowlist (no owner ids, Clerk ids, passwords, session tokens, Blob keys, or Worker URLs). Missing image bytes return `404`. An archive over 32 MiB, counting UTF-8 JSON and ZIP records, returns `413`. Stored attachment sizes that already overflow that cap fail before Blob reads. Attachment metadata is loaded in chunks of 500 entry ids. Empty diaries still download a zip. Export is a read and does not slide disposable `expires_at`.
- `GET /api/friends` - authenticated incoming and outgoing friend grants as username projections.
- `PUT /api/friends/grants/:username` - grant the caller one-way read access to a living user's non-public entries; idempotent `201`/`200`.
- `DELETE /api/friends/grants/:username` - revoke the caller's outgoing grant.
- `GET /api/friends/feed?limit=20&cursor=<opaque>` - authenticated non-public entries from incoming grants, newest-first with cursor pagination.
- `GET /api/friends/entries/:id` - read one incoming friend's non-public entry.
- `GET /api/friends/entries/:id/attachments/:attachmentId` - read an image from an authorized friend entry.
- `PUT /api/me/username` - linked users claim a unique living username once. `409` if taken or already claimed. Disposable accounts cannot claim a name this way (nicknames come from Generate at random). Linked users are not auto-assigned; the UI recommends a name from GitHub handle, real name, or email.
- `GET /api/entries?limit=20&cursor=<opaque>` - list the current user's entries newest-first (default limit 20, maximum 100). Returns `{ items, nextCursor }`; the opaque cursor uses `(createdAt, id)` keyset ordering and is scoped by the authenticated owner query.
- `POST /api/entries` - create an entry
- `GET /api/entries/:id` - get an owned entry
- `PATCH /api/entries/:id` - partially update an owned entry
- `DELETE /api/entries/:id` - delete an owned entry and its Blob objects
- `POST /api/entries/:id/attachments` - owner-only raw WebP upload
- `GET /api/entries/:id/attachments/:attachmentId` - owner-only WebP stream
- `DELETE /api/entries/:id/attachments/:attachmentId` - owner-only image delete
- `GET /api/posts?limit=20&cursor=<opaque>` - unauthenticated, newest-first public collection. Returns `{ items, nextCursor }`; each item is the same sanitized `PublicPost` shape as the detail route. The query joins owners, skips missing authors, burns expired disposable authors in batch, and keeps scanning until a living page is filled or there are no more rows.
- `GET /api/posts/:id` - unauthenticated read of a public post. Missing owners return `404`. If the author is an expired disposable owner, the Worker burns them and returns `404`.
- `GET /api/posts/random` - unauthenticated random public post, or `null` when none exist. Selection returns a living owner (missing and expired owners are not served) and mention-burns one expired public author when any remain.
- `GET /api/posts/:id/attachments/:attachmentId` - unauthenticated public image read when the parent entry is public. Missing or expired authors `404`; expired authors are burned.
- Other private `/api/*` routes require auth; unimplemented routes return `501 not_implemented`; unsupported methods on entry or post resources return `405 method_not_allowed`

Single-entry responses return the entry object, including `visibility`, `showAuthor`, `publishedAt`, and `attachments: [{ id, mediaType, byteSize, createdAt }]`. Clerk-owned entries also include `clerkUserId`. Disposable entries omit `clerkUserId`. Responses never include `ownerPrincipalId`. Attachment responses never include `blobKey` or a Blob URL. New entries default to `private` with `showAuthor: false`. `showAuthor` can be enabled only for a public entry and requires the owner to have a username; changing an entry to private clears it. Public post responses contain only `id`, `title`, `body`, `mood`, `publishedAt`, `attachments: [{ id }]`, and `authorUsername` when the owner explicitly opted in. The author username is the same canonical public handle used for friend grants; it is never inferred from Clerk identity or an alias. Private or missing posts return `404`. List responses use `{ "items": [...], "nextCursor": string | null }`. Owner entry and public post cursors are opaque; malformed cursors return `400 validation_error`. The owner list fetches one extra row internally to detect whether another page exists, while the public `limit` remains capped at 100. Validation failures use the `validation_error` code. Entry writes allow titles up to 100 characters, bodies up to 2,000 characters, and moods up to 50 characters. JSON request bodies are capped at 16 KiB and oversized bodies return `413 payload_too_large`. Image uploads require `Content-Type: image/webp` and a WebP RIFF header with a `VP8 `, `VP8L`, or `VP8X` chunk, are capped at 2 MiB, and reject a seventh image with `400`. Owner entry and image routes still return `403` for cross-user access and `404` for missing rows. The separate friend routes return `403` when an existing entry is not authorized to the caller and `404` when it is missing or an expired author was burned. A public image read returns `404` when the parent entry is private or missing. Public image responses use `Cache-Control: no-store` so a later unpublish is not served from a shared cache. Image and entry deletes remove metadata before Blob objects.

`POST /api/entries` accepts an optional `Idempotency-Key` (1–128 letters, digits, dots, underscores, or hyphens). When present, the Worker stores SHA-256 hashes of the owner+key and the canonical create fields in nullable Turso entry columns, protected by unique index `idx_entries_owner_idempotency_key` on `(owner_principal_id, idempotency_key_hash)`. The entry and its hashes commit in one transaction. The initial insert returns `201`; the same owner/key with the same request fingerprint returns `200` with the owned entry and publishes no second event; a different fingerprint returns `409 conflict`. Atomic conflict handling, bounded retries, and post-error reconciliation cover concurrent requests and lost database replies. There is no Redis reservation and Redis availability does not block a create. The raw key and hashes never appear in entry, public-post, or export responses. Creates without the header are unchanged. If the keyed entry is deleted, its key row goes with it; apply `turso/drizzle/20270101165323_entry_idempotency/` before using this path.

The Worker table definitions stay in [`src/db/schema.ts`](./src/db/schema.ts). Living usernames are a nullable UNIQUE column on `principals` (`kind` is `disposable` or `linked` on new rows, plus `expires_at` for disposable; older disposable rows may still store `street`). Password hashes live in `password_credentials`, not in a names table. `principals.payload` is a nullable TEXT JSON bag. `relationships` stores one-way friend grants (`from_principal_id` listed `to_principal_id`). `payload` is storage only and is not in the HTTP contract. `relationships` is exposed only through username-based friend projections; owner IDs and friend IDs never enter browser HTTP. Do not put friend IDs in `payload`. Turso schema versions are generated from the owner schema files into [`../turso/drizzle/`](../turso/drizzle/). Apply them with `npm run db:migrate` from `turso/`. An existing database that already has the current tables is baselined with `npm run db:baseline`. The Worker does not migrate at request time. Testing API deploys apply pending Turso migrations before `cf deploy`. The full workflow, including `__drizzle_migrations` and legacy data, is in [`../turso/README.md`](../turso/README.md).

## Friend grants and non-public reads

Friendship is **one-way** for both linked and disposable principals. `relationships.from_principal_id` is the granter and owner; `to_principal_id` is the allowed reader. Alice granting Bob lets Bob read every non-public entry owned by Alice, including images. It does not let Alice read Bob's entries; the reverse requires a separate Bob → Alice row. There is no pending/accept state and no `visibility=friends` value in the current API. `private` and `public` remain the only entry visibility values.

- `GET /api/friends` returns `{ outgoing: [{ username }], incoming: [{ username }] }`. Outgoing rows are grants the caller made; incoming rows are grants other principals made to the caller.
- `PUT /api/friends/grants/:username` looks up a living username and creates the caller → target grant. It returns `201` when inserted and `200` when the same grant already exists. Self-grants and invalid names return `400`; unknown or expired names return `404`. Expired disposable targets are burned through the existing cleanup path.
- `DELETE /api/friends/grants/:username` removes only the caller's outgoing grant and returns `204`. It cannot revoke somebody else's grant.
- `GET /api/friends/feed` returns `{ items, nextCursor }`. Items are ordinary entry fields plus `authorUsername`, with attachments but without `ownerPrincipalId`, `clerkUserId`, Blob keys, or Blob URLs. Only non-public entries from incoming grants are returned; the caller's own entries and public entries are not duplicated here. Cursor ordering is `(createdAt, id)`, matching owner entries. Expired disposable authors encountered by the feed are burned and their grants removed.
- `GET /api/friends/entries/:id` and `GET /api/friends/entries/:id/attachments/:attachmentId` re-check the living incoming grant on every request. They never permit patch, delete, upload, or attachment mutation.

The existing `/api/entries` routes remain owner-only, including direct reads. The frontend uses the friend routes for friend cards and friend images. Public post and public image routes continue to select only `visibility = 'public'` and never expose friend-only content. Friend grant/feed changes currently require Refresh; friend-specific realtime fanout is deferred.

## Realtime events

- `ENTRY_CHANGED` is targeted at the owner Clerk user ID when the writer is a linked principal, or at the disposable principal ID otherwise, and includes `entryId` plus `created`, `updated`, or `deleted`. The gateway accepts Clerk JWTs and hashed `mnj_anon_…` sessions so both doors receive that fan-out.
- `PUBLIC_POST_CHANGED` uses an empty `target_user_id` and includes only `id` plus `published`, `updated`, or `unpublished`. Public payloads omit `clerkUserId`, private timestamps, and private entry bodies.

The Worker publishes with `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`. The gateway subscribes with the TLS Redis URL `UPSTASH_REDIS_URL`.

## Deferred

- Recent-list cache remains deferred. Redis stays non-authoritative and cache failures should fall back to Turso. Disposable mint and login are rate-limited in Redis and fail-closed when Redis is down. Broader write rate limits stay deferred. Create idempotency is implemented as described above. Mention-burn already deletes an idle week.
- Video, audio, and other non-image files. Direct public Blob URLs and browser-to-Blob uploads stay out of this pass.

## Prerequisites

- Node.js + npm
- The Cloudflare CLI `cf` (installed globally or via this project's devDependency)
- A Cloudflare account is only needed for deploy; local dev can run without one.

## Install

```bash
cd api
npm install
```

## Run locally

1. From the repo root, create the shared local vars file and point the Worker at it:

```bash
cp .dev.vars.example .dev.vars
ln -sfn ../.dev.vars api/.dev.vars
```

2. Set `CLERK_SECRET_KEY` in the repo-root `.dev.vars` for auth testing. Set `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` for database operations and a ready health check. Set `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for realtime publish. Set `UPSTASH_BLOB_TOKEN` for image uploads. `cloudflare.config.ts` declares these as `bindings.secret()`, which makes `cf dev` load them from `api/.dev.vars`.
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
- `/health/ready` => `503` when Turso is not configured or is unreachable, with JSON showing which checks are configured. Redis ping reports `ok` or `degraded` and does not change `ready`. Blob configuration is reported but not probed.
- `/api/entries` without token => `401` unauthorized
- `/api/entries` with a valid Clerk token => `200` with an `items` array when Turso is configured

### Manual Clerk auth test

Use the same Clerk development app as the frontend. Copy [`../frontend/.env.example`](../frontend/.env.example) to `frontend/.env.local` and set the publishable key from the Clerk dashboard.

1. Run the frontend and sign in with Clerk.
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

4. Expected: `200` with an `items` array when Turso is configured. A missing or invalid token returns `401`.

The Cloudflare testing frontend at `https://munjuttu-frontend.munjuttu.workers.dev` signs in with the same Clerk development instance.

### CORS/preflight check

```bash
curl -i -X OPTIONS http://localhost:8787/api/entries \
  -H "Origin: http://localhost:5173" \
  -H "Access-Control-Request-Method: GET"
```

Allowed origins come from `ALLOWED_ORIGINS` (comma-separated). The configured list includes the Vite local origins and `https://munjuttu-frontend.munjuttu.workers.dev`. Allowed methods are `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, and `OPTIONS`. Allowed request headers are `Authorization`, `Content-Type`, `Idempotency-Key`, `X-Request-Id`, `sentry-trace`, and `baggage`. CORS headers are applied to the final response, including owner and public WebP streams, so browser `fetch()` of authenticated images is not blocked.

## Config / secrets

Local: repo-root `.dev.vars` (gitignored), reached by the `api/.dev.vars` symlink. Example: [`../.dev.vars.example`](../.dev.vars.example). `cf dev` loads keys declared with `bindings.secret()` in `cloudflare.config.ts`.

Deployed secrets:

```bash
cd api
cf auth login
cf workers secrets update CLERK_SECRET_KEY
cf workers secrets update TURSO_DATABASE_URL
cf workers secrets update TURSO_AUTH_TOKEN
cf workers secrets update UPSTASH_REDIS_REST_URL
cf workers secrets update UPSTASH_REDIS_REST_TOKEN
cf workers secrets update UPSTASH_BLOB_TOKEN
```

Alternatively, pass `cf deploy --secrets-file <path>` with a gitignored `.env`-format file containing only production secrets.

Server-side verification uses `CLERK_SECRET_KEY`. Keep it server-only. Public post reads do not require a token. The frontend publishable key is safe to expose in frontend env.

## Quality checks

```bash
cd turso && npm install
cd ../api
npm run typecheck
npm test
npm run build
```

## Deploy to Cloudflare

```bash
cd api
cf auth login
cf deploy --dry-run   # validate build + bindings without changing traffic
cf deploy             # build and deploy to munjuttu-api.munjuttu.workers.dev
```

Set `CLERK_SECRET_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `UPSTASH_BLOB_TOKEN`, and `SENTRY_DSN` as Worker secrets before authenticated requests, realtime publish, image uploads, and Sentry reporting. `APP_ENV` and `ALLOWED_ORIGINS` are plain vars in `cloudflare.config.ts`. The Worker tags Sentry events and logs with `service=api`. `cloudflare.config.ts` enables Workers Logs with query-string redaction so Cloudflare keeps a host-side copy. Those Cloudflare logs are not exported to Sentry.

`SENTRY_AUTH_TOKEN` is a build-time secret for source map upload. Keep it in the environment or the repo-root `.dev.vars`. Do not store it as a Worker secret. When it is set, `cf deploy` uploads hidden Worker source maps to Sentry and deletes the `.map` files from the build output.

`SENTRY_LOGS_TOKEN` is a local seeder secret for `npm run seed:live`. Keep it in gitignored `.dev.vars`. It needs `org:read` so the live poster can query Sentry logs. Do not store it as a Worker secret, and do not reuse the source-map `SENTRY_AUTH_TOKEN` for log queries.

## Mock data seeder

The API package includes a TypeScript seeder for Clerk development users and diary material. It does not change the frontend mock in [`../frontend/src/lib/mockApi.ts`](../frontend/src/lib/mockApi.ts).

Set `SEED_USER_PASSWORD` in the gitignored repo-root `.dev.vars`. The seeder also needs `CLERK_SECRET_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and `UPSTASH_BLOB_TOKEN`. It refuses Clerk production secrets (`sk_live_...`).

`--target local` is the default. Local and testing currently share that development Clerk, Turso, and Blob data plane, so a real `npm run seed` or `npm run seed:reset` refuses to run without `--confirm`. `--dry-run` stays available without confirmation. `--target testing` uses the same shared stack.

```bash
cd api
npm run seed -- --target local --dry-run
npm run seed -- --target local --confirm
npm run seed -- --target local --confirm  # re-run updates the same seed rows
npm run seed:reset -- --target local --confirm
npm run seed -- --target testing --confirm
```

The initial seed creates five Clerk users:

- `munjuttu.seed.1+clerk_test@example.com` through `munjuttu.seed.5+clerk_test@example.com`
- usernames `munjuttu_seed_1` through `munjuttu_seed_5`
- password `SEED_USER_PASSWORD`

Those `+clerk_test` addresses send no mail. Sign in with email code `424242`. Each user gets six backdated entries, mixed private and public, within the Worker title/body/mood limits. Three public posts also get one tiny WebP fixture stored at `{clerkUserId}/{entryId}/{attachmentId}.webp`. Seed rows use deterministic IDs such as `seed_u1_e3`. A second seed updates those rows. `--reset` deletes only `seed_…` entries, their attachments, and the matching Blob objects. Clerk seed users stay in place. Real diary entries and live-poster rows keep Worker UUIDs and are left alone. The historical seed writes Turso and Blob directly and does not publish Redis events.

After the initial seed, start the live poster. It requires the seed users to already exist, mints a Clerk session token for each of them, and creates posts through the Worker API so auth, validation, Blob, and Redis follow the same path as real writes. About 70% of live posts are public. Some public posts also upload a WebP fixture. The script waits a random 2 to 20 seconds between posts and runs until Ctrl+C. `--count N` stops after N posts.

Each Worker call sends a short `X-Request-Id`. The same process polls Sentry API logs and prints poster lines and matching request logs together, including 401 retries. Log queries need `SENTRY_LOGS_TOKEN` with `org:read` in gitignored `.dev.vars`. The source-map `SENTRY_AUTH_TOKEN` cannot read logs.

```bash
cd api
npm run seed:live -- --target local
npm run seed:live -- --target local --count 1
npm run seed:live -- --target testing --confirm
```

Local live posts need `cf dev`. This Worker currently serves that on `http://localhost:5173`. Pass `--api-url` only for another loopback origin. Local Sentry logs use environment `development` and need `SENTRY_DSN` on the local Worker. Testing live posts use `https://munjuttu-api.munjuttu.workers.dev`, need `--confirm`, and use Sentry environment `testing`. Live rows are ordinary Worker entries, so `seed:reset` does not remove them.

## Manual smoke script

```bash
cd api
npm run test:manual-auth
# or: node scripts/manual-auth-test.mjs
```

It gets a Clerk session token, starts `cf dev`, and checks:

1. `GET /health/live` => `200 ok`
2. `GET /api/entries` without token => `401 unauthorized`
3. `GET /api/entries` with the token => `200` with an `items` array

Using `CLERK_SECRET_KEY` from env or the repo-root `.dev.vars`, the script calls the Clerk Backend API. It never prints the secret key, and only prints the token with `--print-token`.

If the Clerk dev instance has no users yet, sign in once on the frontend, or let the script create a throwaway test user:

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
- `--no-start` (use an already running API)

## Notes

- Provider secrets stay in env and Worker secrets.
- Redis Pub/Sub is used for realtime publish after entry and image writes and disposable mint/login rate limiting. Entry-create idempotency is durable in Turso, not Redis. Broader write rate limiting and list cache remain deferred. Turso is used by Entries CRUD, attachment metadata, the data layer, and readiness checks. Blob stores private WebP bytes.
- `src/db/schema.ts` holds the Worker table definitions, including false-by-default `entries.show_author`. The public-author opt-in migration is [`../turso/drizzle/20270101215157_public_author_disclosure/`](../turso/drizzle/20270101215157_public_author_disclosure/). Generated migrations live in [`../turso/drizzle/`](../turso/drizzle/). [`../turso/schema.sql`](../turso/schema.sql) and [`../turso/migrate-visibility.sql`](../turso/migrate-visibility.sql) are the pre-migration history. `src/db/entries.ts` provides owner-scoped queries.
- Responses and errors are JSON. Internal stack traces stay out of client responses.
</details>
