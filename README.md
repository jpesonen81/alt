# Munjuttu

## Prepare to create some accounts

- https://github.com/signup — GitHub account itself
- https://dashboard.clerk.com/sign-up — GitHub login: yes
- https://dash.cloudflare.com/sign-up — GitHub login: yes
- https://app.turso.tech/signup — GitHub login: yes
- https://console.upstash.com — GitHub login: yes (one account for Redis and Blob)
- https://dashboard.render.com/register — GitHub login: yes
- https://app.docker.com/signup/ — GitHub login: yes
- https://sentry.io/signup/ — GitHub login: yes

Munjuttu is a private diary/journal application. This repository holds the proof of concept: authenticated diary entries, opt-in public sharing, signed-in realtime refresh, and a live Chat POC.

The root README is the architecture overview. Each service directory keeps its own README.

## Smoke test: whole stack

```bash
curl -fsS https://munjuttu-api.munjuttu.workers.dev/health/live
curl -fsS https://munjuttu-ws.onrender.com/healthz
curl -fsS 'https://munjuttu-api.munjuttu.workers.dev/api/posts?limit=1'
```

Open https://munjuttu-frontend.munjuttu.workers.dev, sign in, and check Diary and Chat. For Chat, use two devices with the same known `#channel`; both joined sockets should receive the message. Expected: API `200`, gateway `ok`, JSON posts, and live updates. Use a disposable test account, never real secrets.

## Directories

| Path | README | Role |
| --- | --- | --- |
| [`frontend/`](./frontend/) | [`frontend/README.md`](./frontend/README.md) | SolidJS 2 public-feed and diary UI, menu-driven auth dialogs, mock or Worker client, Cloudflare static deploy |
| [`api/`](./api/) | [`api/README.md`](./api/README.md) | Cloudflare Worker HTTP API, Clerk verification, Turso, Redis publish |
| [`ws-service/`](./ws-service/) | [`ws-service/README.md`](./ws-service/README.md) | Go WebSocket gateway, Redis Pub/Sub fan-out, Chat POC, Render deploy |
| [`clerk/`](./clerk/) | [`clerk/README.md`](./clerk/README.md) | Clerk authentication notes and free-tier snapshot |
| [`turso/`](./turso/) | [`turso/README.md`](./turso/README.md) | Turso database notes and free-tier snapshot |
| [`upstash/`](./upstash/) | [`upstash/README.md`](./upstash/README.md) | Upstash Redis and Blob notes |
| [`render/`](./render/) | [`render/README.md`](./render/README.md) | Render hosting notes for the WebSocket gateway |
| [`future/`](./future/) | [`future/README.md`](./future/README.md) | Exploratory account, realtime, privacy, and offline design notes |
| [`.github/`](./.github/) | [`.github/README.md`](./.github/README.md) | GitHub Actions deploy workflow and smoke checks |

Agent working rules live in [`AGENTS.md`](./AGENTS.md), with top-level guides in [`frontend/AGENTS.md`](./frontend/AGENTS.md), [`api/AGENTS.md`](./api/AGENTS.md), [`ws-service/AGENTS.md`](./ws-service/AGENTS.md), and the provider/operator directories. Future design notes are indexed in [`future/README.md`](./future/README.md). Online services and GitHub Actions secrets are listed in [`CI.md`](./CI.md).

## Current architecture

```text
Browser
  |
  +--> Static frontend (Cloudflare Workers Static Assets)
  |      https://munjuttu-frontend.munjuttu.workers.dev
  |
  +--> Cloudflare Worker API
  |      https://munjuttu-api.munjuttu.workers.dev
  |      |
  |      +--> Clerk: application sign-in and user identity
  |      +--> Turso: durable entries and attachment metadata
  |      +--> Upstash Redis: realtime Pub/Sub
  |      +--> Upstash Blob: private WebP image objects
  |
  +--> WebSocket gateway (Render)
         https://munjuttu-ws.onrender.com
         authenticated `/ws` (Clerk JWT or disposable session), Redis Pub/Sub fan-out and Chat POC
```

| Concern | Service | Role |
| --- | --- | --- |
| Application identity and sessions | Clerk, plus Worker disposable sessions | Linked GitHub/GitLab, or Disposable chosen credentials / Generate at random; the Worker derives the owner principal |
| Application API | Cloudflare Workers | Stateless HTTP endpoints for diary operations |
| Frontend | SolidJS 2 + TypeScript | Static Cloudflare Workers Static Assets deploy |
| Durable structured data | Turso + Drizzle ORM | Source of truth for entries and attachment metadata |
| Ephemeral/supporting data | Upstash Redis | Realtime Pub/Sub and disposable mint/login rate limits now; broader write limits and list cache later |
| Realtime fan-out | Go `ws-service` on Render | Authenticated WebSockets (Clerk JWT or disposable session) that deliver Redis events and Chat POC frames to signed-in browsers |
| Media files | Upstash Blob | Private WebP images, Worker-proxied; video and audio later |
| Observability | Sentry | Main logs, errors, and traces from the frontend, Worker, and gateway; source maps uploaded at build time |

The Worker API stays the HTTP source of truth. Redis carries events; Turso holds the durable records.

## Core application flow

1. A user signs in through Clerk, or with Disposable chosen credentials (sign-up can randomize an editable draft; Generate at random mints both for login).
2. The frontend calls the Worker API with the Clerk session or a Worker disposable session token.
3. The Worker verifies the session and derives the owner principal.
4. The Worker reads and writes diary records in Turso through Drizzle ORM, scoped to the derived owner principal.
5. After a successful write, the Worker publishes a Redis event. The WebSocket gateway delivers owner events to that user's sockets and public-post events to every signed-in socket.
6. The browser converts chosen images to WebP. The Worker validates WebP under 2 MiB, stores bytes in private Blob, and keeps attachment metadata in Turso. Owners and public posts read images through the Worker.

Diary operations: create, list, view, update, and delete entries. Owners can publish a sanitized public post. An entry can hold up to 6 images. Video and audio stay later.

The `/chat` POC uses the same authenticated gateway with explicit `join`, `leave`, and `message` frames. Gateway channel membership and browser transcripts are in memory; there is no public channel directory or persistent chat history. Every frame may carry optional untrusted opaque JSON `payload`, which the current UI ignores for identity, authorization, rendering, routing, and control flow.

## Current status

The testing deploy is live:

- Frontend: `https://munjuttu-frontend.munjuttu.workers.dev`
- API: `https://munjuttu-api.munjuttu.workers.dev`
- Gateway: `https://munjuttu-ws.onrender.com`

Clerk login works on that frontend. A signed-in session can list private entries from the Worker. The Worker implements authenticated entry CRUD with private-by-default visibility. Unauthenticated `GET /api/posts`, `GET /api/posts/:id`, and `GET /api/posts/random` return sanitized public posts. Chosen-credential disposable registration is available at `POST /api/sessions/disposable/register`. The Worker code also supports linking a live disposable diary to a Clerk identity with `POST /api/me/link`, retaining the same owner, username, entries, images, and grants while ending expiry and revoking disposable sessions; existing Clerk identities are never merged. Successful writes publish Redis events. The Cloudflare testing frontend includes `VITE_WS_BASE_URL`, so a signed-in session can open the gateway. The `/chat` POC is also deployed on the testing frontend and gateway; it requires a real API/gateway configuration and a signed-in session, and mock mode remains socket-free.

Linked and disposable users can grant one-way friend access by living username. Alice granting Bob lets Bob read all of Alice's non-public entries and images; it does not give Alice access to Bob's entries. The signed-in Own view combines the user's entries with incoming friends' non-public entries, with cursor-based Load more friends, while public routes remain public-only. Friend rows use usernames, never owner IDs. Friend-specific realtime fanout is deferred; Refresh reloads the friend feed.

Author identity stays hidden on public posts unless the owner opts in per entry. Opted-in posts disclose only the canonical username. Diary author chips and claimed Chat senders open the same one-way grant panel, with incoming and outgoing access shown separately; self and anonymous identities cannot be granted.

The entry list defaults to 20 items (maximum 100) and supports owner-scoped opaque cursor pagination using `(createdAt, id)` keyset ordering; the public post collection supports opaque cursors too. Entry writes allow titles up to 100 characters, bodies up to 2,000 characters, and moods up to 50 characters. JSON request bodies are capped at 16 KiB. Image uploads accept WebP only, at most 2 MiB each and 6 images per entry. Disposable mint/login rate limiting and durable, owner-scoped create idempotency are implemented in Turso; Redis is not required for creates. Broader write rate limiting and recent-list caching remain deferred.

Local frontend development still uses a browser-local mock when `VITE_API_BASE_URL` is blank. The public feed, chosen-credential registration/login, sharing, `/p/:id`, and the unified signed-in feed work in that mock and on the testing deploy. The signed-in diary defaults to public posts with randomly interleaved owner entries, including owner-only private entries; new entries remain private by default.

For Worker-backed diary material, `api/` has a TypeScript seeder. `npm run seed -- --target local --confirm` creates five Clerk development users (`munjuttu.seed.N+clerk_test@example.com`, code `424242`) and backdated private and public entries, including a few WebP images. Set `SEED_USER_PASSWORD` in gitignored `.dev.vars`. Re-running seed updates the same `seed_…` rows. `npm run seed:reset -- --target local --confirm` deletes only that initial seed data. Seed and reset write the shared development Turso/Blob stack, so they need `--confirm`. After the seed, `npm run seed:live -- --target local` posts through the Worker every 2 to 20 seconds so signed-in clients refresh like real traffic, and prints matching Sentry API logs by request ID. `--target testing` needs `--confirm` for live posts. Log tailing needs `SENTRY_LOGS_TOKEN` with `org:read`. Details are in [`api/README.md`](./api/README.md).

The Clerk development instance offers email code, GitHub, and GitLab. Google is not a sign-in option.

## Local secrets

Shared local secrets live in gitignored `.dev.vars` at the repo root. Copy [`.dev.vars.example`](./.dev.vars.example) and fill in values. The Worker loads `api/.dev.vars` under `cf dev`, so that path is a symlink to `../.dev.vars`. [`ws-service/`](./ws-service/) fills missing process environment variables from that same root file.

Frontend env may contain the Clerk publishable key, the API base URL, the WebSocket gateway URL, the public Sentry DSN, and `VITE_SENTRY_ENVIRONMENT`. Clerk secrets and provider credentials stay in the Worker and gateway environments. Keep `SEED_USER_PASSWORD` and `SENTRY_LOGS_TOKEN` in gitignored `.dev.vars`. `SENTRY_LOGS_TOKEN` needs `org:read` so `npm run seed:live` can query Sentry logs. The source-map `SENTRY_AUTH_TOKEN` cannot read logs.

## Authentication and account boundaries

Clerk authenticates application users only. Operator credentials for Cloudflare, Render, Turso, Upstash, and GitHub stay separate from Clerk sessions. Backend secrets stay in the relevant provider environment and never go to browser code.

## Open decisions

- Broader write rate-limit thresholds and cache TTL.
- Redis failure policy for any future broader rate limits if the Redis backend is down.
- Video and audio upload size, duration, and MIME allowlist.
- Public feed moderation.

## Out of scope for the first POC

Persistent chat history and a public channel directory, collaborative diaries, teams, rich text, full-text search, offline sync, push notifications, end-to-end encryption, import, mobile apps, an admin dashboard, internationalization, and marketing pages.
