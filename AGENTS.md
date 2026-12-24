# Munjuttu project context

Keep this file current as project decisions are made. Update it when the application scope, architecture, selected providers, or implementation status materially changes. Keep detailed UI behavior in [`frontend/README.md`](./frontend/README.md), the Worker contract in [`api/README.md`](./api/README.md), and provider research in each provider directory.

## Project

Munjuttu is a private diary/journal application. The current goal is a small end-to-end proof of concept, with diary entries and media owned by authenticated users.

## Current API implementation status

- Milestones 1–4 are implemented: Worker scaffold, Clerk authentication, Drizzle/Turso data layer, and Entries CRUD. Public sharing is implemented in code: visibility on entries plus unauthenticated public post reads.
- Entries CRUD supports list, create, get, partial update, and delete with validation and owner scoping. Entries default to private; owners can set `visibility` to `public`. After a successful write, the Worker publishes best-effort Redis events for signed-in realtime clients. Redis rate limiting, create idempotency, and recent-list caching are deferred.
- The entry list currently defaults to 20 items with a maximum of 100; cursor pagination is not implemented. Entry writes enforce title/body/mood limits of 100/2,000/50 characters and a 16 KiB JSON body cap; unsupported entry methods return `405`.
- Cross-user entry access returns `403` and missing entries return `404`. Entry content and mutations are owner-scoped; a minimal owner-ID existence check is used only to distinguish those errors.
- Public reads are unauthenticated: `GET /api/posts/:id` and `GET /api/posts/random` return a sanitized `PublicPost` (`id`, `title`, `body`, `mood`, `publishedAt`, `attachments`) and never include `clerkUserId`. Private or missing posts return `404`. The live Turso database received `turso/migrate-visibility.sql` on 2026-12-24.
- Image attachments are Worker-proxied. The API accepts WebP only, at most 2 MiB each and 6 images per entry. Bytes live in a private Upstash Blob bucket; Turso keeps metadata. Owner image reads require Clerk. Public posts serve images through unauthenticated `GET /api/posts/:id/attachments/:attachmentId`. The Blob secret is `UPSTASH_BLOB_TOKEN`. The browser never receives the Blob token or a Blob URL.
- Mock diary material comes from `api/scripts/seed-mock-data.ts` and `api/scripts/seed-live-posts.ts`. The initial seed creates five Clerk development users with `+clerk_test` emails and deterministic `seed_…` Turso rows, including a few WebP attachments. `--reset` deletes only those seed rows. Seed and reset write the shared development Turso/Blob stack and require `--confirm`. The live poster is a separate long-running script that creates Worker API posts every 2-20 seconds as the seed users, sends `X-Request-Id` on each call, and prints matching Sentry API logs in the same output. `SEED_USER_PASSWORD` and `SENTRY_LOGS_TOKEN` live in gitignored `.dev.vars`. Log queries need a token with `org:read`; the source-map `SENTRY_AUTH_TOKEN` cannot read logs. Live posts to the testing Worker require `--confirm`, and `--api-url` for local posts must be a loopback origin. The frontend mock stays the blank-`VITE_API_BASE_URL` default.

## Current architecture direction

- **Frontend:** SolidJS 2.0.6 + TypeScript + Vite static app. [`frontend/README.md`](./frontend/README.md) is the product and implementation spec; [`frontend/AGENTS.md`](./frontend/AGENTS.md) contains directory-specific working rules. Open Props stays on stable `1.7.23`; the unused `2.0.0-beta` line is not adopted.
- **API:** Cloudflare Workers for stateless HTTP endpoints. `api/` uses Hono + TypeScript + the `cf` CLI (`cloudflare.config.ts`, Vite + Cloudflare Vite plugin); see [`api/README.md`](./api/README.md).
- **Authentication:** Clerk for application-user sign-in and identity.
- **Structured data:** Turso is the shared source of truth for entries and attachment metadata, accessed via Drizzle ORM 1.x RC. It is not Worker-private data. Owner schema files stay with their services; the current Worker tables live in `api/src/db/schema.ts`. Drizzle Kit in `turso/` combines those files and writes timestamped migration folders to `turso/drizzle/`. Operators apply them with `npm run db:migrate` from `turso/`, or baseline an existing current database with `npm run db:baseline`. The Worker and GitHub Actions do not run migrations. The live testing database was baselined on 2026-12-24 after its schema matched the current tables. The first later `db:migrate` upgrades that journal table to the Drizzle 1.x columns and does not replay the initial SQL. Details are in [`turso/README.md`](./turso/README.md).
- **Ephemeral data:** Upstash Redis for realtime Pub/Sub now, and later for rate limits, idempotency, and short-lived caching.
- **Media:** Upstash Blob for private image objects. This pass is image-only WebP, Worker-proxied, with public posts included. Video and audio stay deferred. The browser never talks to Blob directly.
- **Observability:** One Sentry project `munjuttu` on team `munjuttu` is the main logging facility. The frontend, API Worker, and WebSocket gateway send structured Sentry logs with `service=frontend|api|ws`, plus errors and traces. API request logs skip `/health/live` and `/health/ready`. Diary content, tokens, cookies, and Clerk user IDs stay out of logs. Turso, Redis, and Blob failures are logged through the API. Cloudflare Workers Logs stay enabled on `munjuttu-api` as a host-side copy with query-string redaction; they are not exported to Sentry, because that would duplicate the SDK logs. Sentry cannot query Cloudflare's stored Workers Logs. Session replay and the feedback widget stay off. Frontend and API production builds upload hidden source maps when `SENTRY_AUTH_TOKEN` is available.
- **Realtime:** [`ws-service/`](./ws-service/) is the Go WebSocket gateway. The Worker publishes `ENTRY_CHANGED` and sanitized `PUBLIC_POST_CHANGED` events to Redis; the gateway fans them out to Clerk-authenticated sockets. The Worker API remains the HTTP source of truth. The live Worker publishes those events. The gateway is hosted at `https://munjuttu-ws.onrender.com` as the Render web service `munjuttu-ws`. GitHub Actions builds a private `linux/amd64` Docker Hub image and deploys that digest to Render; Render auto-deploy stays off. The signed-in frontend client uses `@solid-primitives/websocket`, `@solid-primitives/connectivity`, and `@solid-primitives/event-listener`. It pauses the socket while the browser is offline or the page is hidden, then reconnects with a fresh Clerk token. When the gateway is configured, the diary shows Live, Connecting…, Reconnecting…, Offline, Paused, or Disconnected.
- **Deploys:** GitHub Actions is the only deploy controller. [`.github/workflows/deploy.yaml`](./.github/workflows/deploy.yaml) rebuilds the frontend when `frontend/src/` or a frontend build input changes, deploys `api/` when `api/` or `turso/` files change, and deploys `ws-service/` only when that component's deployable files change. The API job installs `turso/` dependencies before `npm test`. Test-only and Markdown-only edits never trigger a deploy. Credential-bearing jobs use the `testing` environment, which accepts only `master` and `feat/frontend-integration`. Manual runs from any other branch fail before deploy credentials are used. Cloudflare Workers Builds and Render auto-deploy stay off.
- **Local secrets:** Shared gitignored `.dev.vars` lives at the repo root. `api/.dev.vars` is a symlink to that file because `cf dev` reads secrets from the Worker project directory. `ws-service` fills missing process env from that same file. Frontend and API production builds read `SENTRY_AUTH_TOKEN` from the environment or that file to upload source maps. The token is not a Worker secret and must not enter the browser bundle. `npm run seed:live` reads `SENTRY_LOGS_TOKEN` from that same file to query Sentry logs; that token needs `org:read` and is also not a Worker secret.

This is the working plan and may change with user direction. The root [`README.md`](./README.md) is the high-level architecture overview and [`api/README.md`](./api/README.md) is the backend contract.

## Identity and credentials

- Clerk authenticates Munjuttu users only.
- Derive the application user ID from a verified Clerk session; never trust a client-supplied owner ID.
- Keep Cloudflare, Render, Turso, Upstash, and GitHub operator credentials separate from Clerk sessions.
- Store provider secrets in the relevant deployment environment; never commit secrets or expose backend credentials to browser code.
- Local Worker and ws-service secrets belong in the repo-root `.dev.vars`. Do not commit that file.
- Keep `SEED_USER_PASSWORD` and `SENTRY_LOGS_TOKEN` in that same gitignored file. Do not commit seed-user passwords or Sentry log-query tokens.

## Current frontend status

[`frontend/`](./frontend/) is the SolidJS 2 + TypeScript Vite app. [`frontend/README.md`](./frontend/README.md) is its product spec. [`frontend/AGENTS.md`](./frontend/AGENTS.md) is the working guide for that directory only; keep repo-wide status here.

- The UI implements the diary-plus-sharing MVP. Local mock mode still covers visibility, `/p/:id`, Flashback, and Discover. The Cloudflare testing deploy at `https://munjuttu-frontend.munjuttu.workers.dev` uses Clerk and the Worker at `https://munjuttu-api.munjuttu.workers.dev`.
- Without `VITE_CLERK_PUBLISHABLE_KEY`, demo sign-in (valid email, non-empty password) opens that diary and sends nothing. With the key, Clerk sign-in opens the same diary. Clerk login on the Cloudflare testing deploy works; GitHub sign-in was confirmed there, and a signed-in session can list entries from the Worker.
- The Clerk development instance offers email code, GitHub, GitLab, and Google. Google OAuth uses Clerk's shared development credentials and can fail in automated or embedded browsers with Google's "This browser or app may not be secure" page.
- The Worker implements authenticated entry CRUD with `visibility`/`publishedAt`, image attachments, plus unauthenticated public post and public image reads. JSON is camelCase and private entry responses still include `clerkUserId`. Title/body/mood limits are 100/2,000/50. Images are WebP, 2 MiB each, 6 per entry. The Worker client maps that JSON, sends `visibility`, uploads converted WebP files, and loads `/p/:id` and Discover from the public post routes.
- Static hosting in this repo is Cloudflare Workers Static Assets (`frontend/cloudflare.config.ts`, deployed with the `cf` CLI). Render Static Site remains an open alternative.
- On `feat/ha-experiments`, the signed-in diary grows with the viewport up to two `--size-15` columns and switches to those columns when the diary shell is at least `52rem` wide. Open Props normalize measure caps are lifted so diary copy can use the card width. Sign-in and `/p/:id` stay within `--size-content-3`.
- The signed-in gateway client uses `@solid-primitives/websocket` `2.0.0`, `@solid-primitives/connectivity` `1.0.2`, and `@solid-primitives/event-listener` `3.0.1`. It pauses while offline or hidden and shows the WebSocket status beside Your entries. Mock mode opens no socket and shows no gateway status.
- Frontend tests live in `frontend/test/realtime.test.ts`. `npm test` and `npm run typecheck` in `frontend/` cover the gateway client.
- The layout, primitive, pause, and status work is on `feat/ha-experiments` in [PR #8](https://github.com/jpesonen81/alt/pull/8). The live testing frontend still serves the last `master` deploy until that pull request is merged and GitHub Actions rebuilds it. HA experiments were deferred.
- Frontend env may contain the Clerk publishable key, the API base URL, the WebSocket gateway URL, the public Sentry DSN, and `VITE_SENTRY_ENVIRONMENT`. Clerk secrets, provider credentials, and the Worker/gateway Sentry DSN stay in the Worker and gateway environments.

## Working conventions

- Treat [`frontend/README.md`](./frontend/README.md) as the UI specification and [`api/README.md`](./api/README.md) as the Worker contract; resolve TBD decisions with the user rather than silently making major product choices.
- For work under `frontend/`, follow [`frontend/AGENTS.md`](./frontend/AGENTS.md) and use [`frontend/README.md`](./frontend/README.md) as the UI spec; keep this root file focused on repo-wide context.
- Keep provider-specific pricing and free-tier claims sourced and date-stamped in the relevant provider notes.
- Make changes surgical. Preserve demo sign-in and the mock API default in [`frontend/AGENTS.md`](./frontend/AGENTS.md) unless the user asks to change them.
- When adding real authentication or uploads, test ownership boundaries and ensure credentials never reach the client.
- Update this file and the root README when an architectural choice is confirmed or materially revised.
