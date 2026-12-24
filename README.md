# Munjuttu: plan so far

Munjuttu is a small private diary/journal application. These notes describe the cloud services we currently plan to use. [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md) is the detailed, still-evolving specification; unresolved choices remain open for feedback.

## Proposed architecture

```text
Browser
  |
  +--> Static frontend (Render Static Site initially; Cloudflare hosting also possible)
  |
  +--> Cloudflare Worker API (planned serverless compute)
          |
          +--> Clerk: application sign-in and user identity
          +--> Turso: durable entries and attachment metadata
          +--> Upstash Redis: cache, rate limits, idempotency
          +--> Upstash Blob: image, video, and audio objects
```

### Service responsibilities

| Concern | Planned service | Role |
| --- | --- | --- |
| Application identity and sessions | Clerk | User sign-in; supplies the verified user ID used for data ownership |
| Application API | Cloudflare Workers | Stateless HTTP endpoints for diary operations and media authorization/upload coordination |
| Frontend | SolidJS + TypeScript, static deployment | Render Static Site initially; Cloudflare static hosting is also possible |
| Durable structured data | Turso + Drizzle ORM | Source of truth for entries and attachment metadata, accessed through type-safe queries |
| Ephemeral/supporting data | Upstash Redis | Rate limits, idempotency, and short-lived list cache |
| Media files | Upstash Blob | Images, video, and audio, private by default |

This is a working plan, not an irreversible provider commitment. The API should remain stateless and HTTP-based so its runtime can be replaced without changing the data model.

## Core application flow

1. A user signs in through Clerk.
2. The frontend calls the Worker API with the Clerk session.
3. The Worker verifies the session and derives the Clerk user ID; clients cannot choose another identity.
4. The Worker reads/writes diary records in Turso through Drizzle ORM, always scoped to that user ID.
5. Redis may accelerate recent-entry lists and enforce request limits; it is not the source of truth.
6. Media bytes are stored in Blob. Turso stores attachment ownership, entry association, object key, type, and size.

Initial diary operations: create, list, view, update, and delete entries. Attachments should support images, videos, and audio. Upload size/duration limits, MIME allowlist, and cleanup rules still need decisions.

## Current API status

Entries CRUD is implemented with Clerk authentication and owner-scoped Turso/Drizzle queries. Redis rate limiting, idempotency, and recent-list caching are deferred to the Redis milestone. The current list endpoint uses a default limit of 20 (maximum 100) and does not implement cursor pagination.

## Realtime and future growth

The first version only needs ordinary request/response HTTP. WebSockets or SSE for live updates are a future requirement, not a blocker for starting with Workers. If the eventual realtime or long-lived workload is awkward on the chosen Worker setup, add or move that specific component to a container; the rest of the application need not move with it.

## Authentication and account boundaries

Clerk authenticates **application users only**. It does not replace the operator/deployment accounts or service credentials for Cloudflare, Render, Turso, Upstash, or GitHub. Backend secrets stay in the relevant provider's environment configuration and never go to browser code.

## Provider notes

- [`clerk/README.md`](./clerk/README.md) - Clerk authentication, free tier, and session integration.
- [`turso/README.md`](./turso/README.md) - Turso database overview.
- [`upstash/README.md`](./upstash/README.md) - Upstash Redis and Blob (plus other services); Blob is the initial media-storage choice.
- [`render/README.md`](./render/README.md) - Render static sites and web/container services; retain as a frontend option and possible future container host.
- [`frontend/`](./frontend/) - Current static login-to-welcome prototype; SolidJS + TypeScript are selected for the implementation, and Clerk is not integrated yet.
- [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md) - detailed draft requirements and open decisions.
- [`project/BACKEND_PLAN.md`](./project/BACKEND_PLAN.md) - backend implementation plan (Cloudflare Worker `api/`, Hono + TS, Clerk/Turso/Redis; worker-proxied media uploads deferred).

Fly.io was evaluated and rejected as too restricted for this project; its research directory has been removed. Koyeb is also not a current deployment choice; an existing GitHub-SSO account can be checked later if needed.
