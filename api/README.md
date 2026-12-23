# Munjuttu API (Cloudflare Worker)

This is the first backend milestone for Munjuttu: a Cloudflare Worker API scaffold using **Hono + TypeScript + Wrangler**.

It currently provides:

- `GET /health/live` - liveness check
- `GET /health/ready` - config/readiness check (Turso config required for ready=true in this milestone)
- `GET /` - small JSON index
- `ALL /api/*` - explicit `501 not_implemented` placeholder (real Clerk-authenticated entry routes are next milestones)

Planned next (see [`../project/BACKEND_PLAN.md`](../project/BACKEND_PLAN.md)):

- Clerk server-side auth middleware (`clerk_user_id` derived from verified token/session)
- Turso entry CRUD (`/api/entries`)
- Upstash Redis rate limiting, idempotency, recent-list cache
- Deferred later: worker-proxied private media uploads to Upstash Blob

## Prereqs

- Node.js + npm
- A Cloudflare account is only needed for deploy; local dev can run without one.

## Install

```bash
cd api
npm install
```

## Run locally (manual test)

1. Create local vars file:

```bash
cd api
cp .dev.vars.example .dev.vars
```

2. For this milestone, you can leave Turso/Upstash/Clerk blank. The API will start and health endpoints will work.
3. Start the Worker dev server:

```bash
npm run dev
```

Wrangler prints a local URL (usually `http://localhost:8787`).

4. Test endpoints:

```bash
curl -i http://localhost:8787/health/live
curl -i http://localhost:8787/health/ready
curl -i http://localhost:8787/api/entries
```

Expected:

- `/health/live` => `200` with `{ "status": "ok" ... }`
- `/health/ready` => `503` when Turso is not configured (this is intentional right now), with JSON showing which checks are configured
- `/api/entries` => `501` JSON error (`not_implemented`) until entry routes are built

### CORS/preflight check

```bash
curl -i -X OPTIONS http://localhost:8787/api/entries \
  -H "Origin: http://localhost:5173" \
  -H "Access-Control-Request-Method: GET"
```

Allowed origins come from `ALLOWED_ORIGINS` (comma-separated). Default includes Vite local origins.

## Config / secrets

Local: `api/.dev.vars` (gitignored). Example: `.dev.vars.example`.

Deployed secrets (when needed):

```bash
cd api
npx wrangler secret put CLERK_SECRET_KEY
npx wrangler secret put TURSO_DATABASE_URL
npx wrangler secret put TURSO_AUTH_TOKEN
npx wrangler secret put UPSTASH_REDIS_REST_URL
npx wrangler secret put UPSTASH_REDIS_REST_TOKEN
```

### Clerk (alpha)

For the next auth milestone we need server-side Clerk verification. A `CLERK_SECRET_KEY` (Clerk Backend API secret key) is enough to start. If you want me to wire auth next, provide a **development/test** Clerk secret key via a safe local channel (paste into `api/.dev.vars` yourself is best) — do not commit it.

This milestone does **not** require the Clerk key yet.

## Quality checks

```bash
cd api
npm run typecheck
npm test
```

## Notes

- No provider secrets are hardcoded.
- Redis/Turso/Blob are not called yet in this scaffold; readiness only reports config state.
- `src/db/schema.sql` contains the planned Turso schema (entries now, attachments planned/deferred for worker-proxied private uploads).
- Responses/errors are JSON; internal stack traces are not returned to clients.
