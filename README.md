# Munjuttu: plan so far

Munjuttu is a small private diary/journal application. These notes describe the cloud services in use for the current proof of concept. [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md) is the detailed, still-evolving specification; unresolved choices remain open for feedback.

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
  |       +--> Upstash Redis: cache, rate limits, idempotency (deferred)
  |       +--> Upstash Blob: image, video, and audio objects (deferred)
  |
  +--> Go WebSocket gateway (`ws-service/`, Render Docker; not deployed yet)
          |
          +--> Clerk JWT verification
          +--> Upstash Redis Pub/Sub (`realtime:events`)
          +--> Turso connectivity check
```

### Service responsibilities

| Concern | Service | Role |
| --- | --- | --- |
| Application identity and sessions | Clerk | User sign-in; supplies the verified user ID used for data ownership |
| Application API | Cloudflare Workers | Stateless HTTP endpoints for diary operations and later media authorization/upload coordination |
| Realtime gateway | Go WebSocket service in `ws-service/` | Authenticated `/ws` connections and Redis Pub/Sub fan-out; planned Render Docker host |
| Frontend | SolidJS + TypeScript, static deployment | Cloudflare Workers Static Assets for the testing deploy; Render Static Site remains an open alternative |
| Durable structured data | Turso + Drizzle ORM | Source of truth for entries and attachment metadata, accessed through type-safe queries |
| Ephemeral/supporting data | Upstash Redis | Rate limits, idempotency, and short-lived list cache; not wired yet |
| Media files | Upstash Blob | Images, video, and audio, private by default; uploads are deferred |

This is a working plan, not an irreversible provider commitment. The API should remain stateless and HTTP-based so its runtime can be replaced without changing the data model.

## Core application flow

1. A user signs in through Clerk.
2. The frontend calls the Worker API with the Clerk session.
3. The Worker verifies the session and derives the Clerk user ID; clients cannot choose another identity.
4. The Worker reads/writes diary records in Turso through Drizzle ORM, always scoped to that user ID.
5. Redis may later accelerate recent-entry lists and enforce request limits; it is not the source of truth.
6. Media bytes will be stored in Blob. Turso will store attachment ownership, entry association, object key, type, and size.

Initial diary operations: create, list, view, update, and delete entries. Attachments should support images, videos, and audio. Upload size/duration limits, MIME allowlist, and cleanup rules still need decisions.

## Current status

The Cloudflare testing deploy is live:

- Frontend: `https://munjuttu-frontend.munjuttu.workers.dev`
- API: `https://munjuttu-api.munjuttu.workers.dev`

Clerk login works on that frontend. GitHub sign-in was confirmed, and a signed-in session can list private entries from the Worker. The Worker implements authenticated entry CRUD with Clerk verification and owner-scoped Turso/Drizzle queries, including private-by-default visibility. Unauthenticated `GET /api/posts/:id` and `GET /api/posts/random` return sanitized public posts. Redis rate limiting, idempotency, and recent-list caching are deferred. The current list endpoint uses a default limit of 20 (maximum 100) and does not implement cursor pagination.

Local frontend development still uses a browser-local mock when `VITE_API_BASE_URL` is blank. Sharing, `/p/:id`, and Discover work in that mock and on the Cloudflare testing deploy.

The Clerk development instance offers email code, GitHub, GitLab, and Google. Google OAuth uses Clerk's shared development credentials and can fail in automated or embedded browsers.

## Realtime and future growth

The Worker API stays request/response HTTP. Live updates are handled by the containerized Go gateway in [`ws-service/`](./ws-service/): browsers open `/ws?token=<clerk_jwt>`, and publishers (including the Worker) send JSON events to Upstash channel `realtime:events`. The frontend is not connected to that gateway yet.

## Authentication and account boundaries

Clerk authenticates **application users only**. It does not replace the operator/deployment accounts or service credentials for Cloudflare, Render, Turso, Upstash, or GitHub. Backend secrets stay in the relevant provider's environment configuration and never go to browser code.

## Provider notes

- [`clerk/README.md`](./clerk/README.md) - Clerk authentication, free tier, and session integration.
- [`turso/README.md`](./turso/README.md) - Turso database overview.
- [`upstash/README.md`](./upstash/README.md) - Upstash Redis and Blob (plus other services); Blob is the initial media-storage choice.
- [`render/README.md`](./render/README.md) - Render static sites and web/container services; retain as a frontend option and possible future container host.
- [`frontend/README.md`](./frontend/README.md) - SolidJS + TypeScript diary UI, Clerk sign-in, mock versus Worker client, and Cloudflare static deploy.
- [`frontend/AGENTS.md`](./frontend/AGENTS.md) - working rules for `frontend/` only.
- [`api/README.md`](./api/README.md) - Worker API, Clerk verification, Turso, and `cf` deploy.
- [`ws-service/README.md`](./ws-service/README.md) - Go WebSocket gateway, Redis Pub/Sub fan-out, and Render Docker image.
- [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md) - detailed draft requirements and open decisions.
- [`project/BACKEND_PLAN.md`](./project/BACKEND_PLAN.md) - backend implementation plan (Cloudflare Worker `api/`, Hono + TS, Clerk/Turso/Redis; worker-proxied media uploads deferred).

Fly.io was evaluated and rejected as too restricted for this project; its research directory has been removed. Koyeb is also not a current deployment choice; an existing GitHub-SSO account can be checked later if needed.
