# Munjuttu: plan so far

Munjuttu is a small private diary/journal application. These notes describe the cloud services in use for the current proof of concept. Detailed UI behavior lives in [`frontend/README.md`](./frontend/README.md); the Worker contract lives in [`api/README.md`](./api/README.md). Unresolved choices remain open for feedback.

## Current architecture

```text
Browser
  |
  +--> Static frontend (Cloudflare Workers Static Assets)
  |      https://munjuttu-frontend.munjuttu.workers.dev
  |
  +--> Cloudflare Worker API
  |       https://munjuttu-api.munjuttu.workers.dev
  |       |
  |       +--> Clerk: application sign-in and user identity
  |       +--> Turso: durable entries and attachment metadata
  |       +--> Upstash Redis: realtime Pub/Sub now; cache, rate limits, idempotency later
  |       +--> Upstash Blob: image, video, and audio objects (deferred)
  |
  +--> WebSocket gateway (Render)
          Clerk-authenticated `/ws`, Redis Pub/Sub fan-out
```

### Service responsibilities

| Concern | Service | Role |
| --- | --- | --- |
| Application identity and sessions | Clerk | User sign-in; supplies the verified user ID used for data ownership |
| Application API | Cloudflare Workers | Stateless HTTP endpoints for diary operations and later media authorization/upload coordination |
| Frontend | SolidJS + TypeScript, static deployment | Cloudflare Workers Static Assets for the testing deploy; Render Static Site remains an open alternative |
| Durable structured data | Turso + Drizzle ORM | Source of truth for entries and attachment metadata, accessed through type-safe queries |
| Ephemeral/supporting data | Upstash Redis | Realtime Pub/Sub for diary and public-post updates; rate limits, idempotency, and list cache still deferred |
| Realtime fan-out | Go `ws-service` on Render | Clerk-authenticated WebSockets that deliver Redis events to signed-in browsers |
| Media files | Upstash Blob | Images, video, and audio, private by default; uploads are deferred |

This is a working plan, not an irreversible provider commitment. The API should remain stateless and HTTP-based so its runtime can be replaced without changing the data model.

## Core application flow

1. A user signs in through Clerk.
2. The frontend calls the Worker API with the Clerk session.
3. The Worker verifies the session and derives the Clerk user ID; clients cannot choose another identity.
4. The Worker reads/writes diary records in Turso through Drizzle ORM, always scoped to that user ID.
5. After a successful write, the Worker publishes a Redis event. The WebSocket gateway delivers owner events to that user's sockets and public-post events to every signed-in socket.
6. Redis may later accelerate recent-entry lists and enforce request limits; it is not the source of truth.
7. Media bytes will be stored in Blob. Turso will store attachment ownership, entry association, object key, type, and size.

Initial diary operations: create, list, view, update, and delete entries. Owners can publish a sanitized public post. Attachments should support images, videos, and audio. Upload size/duration limits, MIME allowlist, and cleanup rules still need decisions.

## Current status

The Cloudflare testing deploy is live:

- Frontend: `https://munjuttu-frontend.munjuttu.workers.dev`
- API: `https://munjuttu-api.munjuttu.workers.dev`

Clerk login works on that frontend. GitHub sign-in was confirmed, and a signed-in session can list private entries from the Worker. The Worker implements authenticated entry CRUD with Clerk verification and owner-scoped Turso/Drizzle queries, including private-by-default visibility. Unauthenticated `GET /api/posts/:id` and `GET /api/posts/random` return sanitized public posts. Successful writes on the live Worker publish Redis events for the WebSocket gateway. The gateway is hosted at `https://munjuttu-ws.onrender.com`, and the Cloudflare testing frontend build includes that `VITE_WS_BASE_URL` so a signed-in session can open the gateway. Redis rate limiting, idempotency, and recent-list caching are deferred. The current list endpoint uses a default limit of 20 (maximum 100) and does not implement cursor pagination. Entry writes allow titles up to 100 characters, bodies up to 2,000 characters, and moods up to 50 characters; JSON request bodies are capped at 16 KiB.

Local frontend development still uses a browser-local mock when `VITE_API_BASE_URL` is blank. Sharing, `/p/:id`, and Discover work in that mock and on the Cloudflare testing deploy.

The Clerk development instance offers email code, GitHub, GitLab, and Google. Google OAuth uses Clerk's shared development credentials and can fail in automated or embedded browsers.

## Local secrets

Shared local secrets live in gitignored `.dev.vars` at the repo root. Copy [`.dev.vars.example`](./.dev.vars.example) and fill in values. The Worker still loads `api/.dev.vars` under `cf dev`, so that path is a symlink to `../.dev.vars`. [`ws-service/`](./ws-service/) fills missing process environment variables from that same root file.

## Realtime and future growth

Signed-in browsers can open the Go gateway in [`ws-service/`](./ws-service/) and refresh the owner diary, Discover, and a matching `/p/:id` view when events arrive. Signed-out `/p/:id` stays request/response. Redis rate limits, idempotency, list cache, and media uploads remain later work.

## Out of scope for the first POC

Collaborative diaries, teams, rich text, full-text search, offline sync, push notifications, end-to-end encryption, import/export, mobile apps, an admin dashboard, production-grade observability, internationalization, and marketing pages.

## Open decisions

- Render Static Site versus keeping Cloudflare static hosting for the frontend.
- Rate-limit thresholds, idempotency TTL, and cache TTL.
- Redis failure policy for rate limiting if the Redis backend is down.
- Upload size, duration, MIME allowlist, and private-media URL behavior.
- Whether to generate image thumbnails or compress media.
- Discover eligibility and public author labels, tracked in [`frontend/README.md`](./frontend/README.md).

## Authentication and account boundaries

Clerk authenticates **application users only**. It does not replace the operator/deployment accounts or service credentials for Cloudflare, Render, Turso, Upstash, or GitHub. Backend secrets stay in the relevant provider's environment configuration and never go to browser code.

## Provider notes

- [`clerk/README.md`](./clerk/README.md) - Clerk authentication, free tier, and session integration.
- [`turso/README.md`](./turso/README.md) - Turso database overview.
- [`upstash/README.md`](./upstash/README.md) - Upstash Redis and Blob (plus other services); Blob is the initial media-storage choice.
- [`render/README.md`](./render/README.md) - Render static sites and web/container services; retain as a frontend option and possible future container host.
- [`frontend/README.md`](./frontend/README.md) - SolidJS + TypeScript diary UI, Clerk sign-in, mock versus Worker client, and Cloudflare static deploy.
- [`frontend/AGENTS.md`](./frontend/AGENTS.md) - working rules for `frontend/` only.
- [`api/README.md`](./api/README.md) - Worker API, Clerk verification, Turso, remaining Redis/media work, and `cf` deploy.
- [`ws-service/README.md`](./ws-service/README.md) - Go WebSocket gateway, Redis Pub/Sub fan-out, and Render deploy notes.

Fly.io was evaluated and rejected as too restricted for this project; its research directory has been removed. Koyeb is also not a current deployment choice; an existing GitHub-SSO account can be checked later if needed.
