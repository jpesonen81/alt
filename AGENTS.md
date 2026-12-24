# Munjuttu project context

Keep this file current as project decisions are made. Update it when the application scope, architecture, selected providers, or implementation status materially changes. Keep detailed behavior and unresolved requirements in [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md), and provider research in each provider directory.

## Project

Munjuttu is a private diary/journal application. The current goal is a small end-to-end proof of concept, with diary entries and media owned by authenticated users.

## Current API implementation status

- Milestones 1–4 are implemented: Worker scaffold, Clerk authentication, Drizzle/Turso data layer, and Entries CRUD. Public sharing is implemented in code: visibility on entries plus unauthenticated public post reads.
- Entries CRUD supports list, create, get, partial update, and delete with validation and owner scoping. Entries default to private; owners can set `visibility` to `public`. Redis rate limiting, create idempotency, and recent-list caching are deferred.
- The entry list currently defaults to 20 items with a maximum of 100; cursor pagination is not implemented. Entry writes enforce title/body/mood limits of 100/2,000/50 characters and a 16 KiB JSON body cap; unsupported entry methods return `405`.
- Cross-user entry access returns `403` and missing entries return `404`. Entry content and mutations are owner-scoped; a minimal owner-ID existence check is used only to distinguish those errors.
- Public reads are unauthenticated: `GET /api/posts/:id` and `GET /api/posts/random` return a sanitized `PublicPost` (`id`, `title`, `body`, `mood`, `publishedAt`) and never include `clerkUserId`. Private or missing posts return `404`. The live Turso database received `api/src/db/migrate-visibility.sql` on 2026-12-24.

## Current architecture direction

- **Frontend:** SolidJS + TypeScript + Vite static app. [`frontend/README.md`](./frontend/README.md) is the product and implementation spec; [`frontend/AGENTS.md`](./frontend/AGENTS.md) contains directory-specific working rules.
- **API:** Cloudflare Workers for stateless HTTP endpoints. `api/` uses Hono + TypeScript + the `cf` CLI (`cloudflare.config.ts`, Vite + Cloudflare Vite plugin); see [`project/BACKEND_PLAN.md`](./project/BACKEND_PLAN.md).
- **Authentication:** Clerk for application-user sign-in and identity.
- **Structured data:** Turso is the source of truth for entries and attachment metadata, accessed via Drizzle ORM.
- **Ephemeral data:** Upstash Redis for rate limits, idempotency, and short-lived caching.
- **Media:** Upstash Blob for images, video, and audio; private by default. Upload implementation is deferred, but the planned design is worker-proxied uploads/download authorization through the API (no direct public media access).
- **Realtime:** [`ws-service/`](./ws-service/) is a Go WebSocket gateway intended for Render as a Docker web service. It authenticates Clerk JWTs on `/ws`, fans out Upstash Redis Pub/Sub events from channel `realtime:events`, and opens Turso at startup. The Worker API remains the HTTP source of truth; the frontend is not wired to the gateway yet. See [`ws-service/README.md`](./ws-service/README.md).

This is the working plan and may change with user direction. The root [`README.md`](./README.md) is the high-level architecture overview and [`project/BACKEND_PLAN.md`](./project/BACKEND_PLAN.md) is the backend implementation plan.

## Identity and credentials

- Clerk authenticates Munjuttu users only.
- Derive the application user ID from a verified Clerk session; never trust a client-supplied owner ID.
- Keep Cloudflare, Render, Turso, Upstash, and GitHub operator credentials separate from Clerk sessions.
- Store provider secrets in the relevant deployment environment; never commit secrets or expose backend credentials to browser code.

## Current frontend status

[`frontend/`](./frontend/) is the SolidJS + TypeScript Vite app. [`frontend/README.md`](./frontend/README.md) is its product spec. [`frontend/AGENTS.md`](./frontend/AGENTS.md) is the working guide for that directory only; keep repo-wide status here.

- The UI implements the diary-plus-sharing MVP. Local mock mode still covers visibility, `/p/:id`, Flashback, and Discover. The Cloudflare testing deploy at `https://munjuttu-frontend.munjuttu.workers.dev` uses Clerk and the Worker at `https://munjuttu-api.munjuttu.workers.dev`.
- Without `VITE_CLERK_PUBLISHABLE_KEY`, demo sign-in (valid email, non-empty password) opens that diary and sends nothing. With the key, Clerk sign-in opens the same diary. Clerk login on the Cloudflare testing deploy works; GitHub sign-in was confirmed there, and a signed-in session can list entries from the Worker.
- The Clerk development instance offers email code, GitHub, GitLab, and Google. Google OAuth uses Clerk's shared development credentials and can fail in automated or embedded browsers with Google's "This browser or app may not be secure" page.
- The Worker implements authenticated entry CRUD with `visibility`/`publishedAt`, plus unauthenticated public post reads. JSON is camelCase and private entry responses still include `clerkUserId`. Title/body/mood limits are 100/2,000/50. The Worker client maps that JSON, sends `visibility`, and loads `/p/:id` and Discover from the public post routes.
- Static hosting in this repo is Cloudflare Workers Static Assets (`frontend/cloudflare.config.ts`, deployed with the `cf` CLI). Render Static Site is still an open alternative in [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md).
- Frontend env may contain only the Clerk publishable key and the API base URL. Clerk secrets and provider credentials stay in the Worker environment.

## Working conventions

- Treat [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md) as the current detailed specification and [`project/BACKEND_PLAN.md`](./project/BACKEND_PLAN.md) as the backend implementation plan; resolve TBD decisions with the user rather than silently making major product choices.
- For work under `frontend/`, follow [`frontend/AGENTS.md`](./frontend/AGENTS.md) and use [`frontend/README.md`](./frontend/README.md) as the UI spec; keep this root file focused on repo-wide context.
- Keep provider-specific pricing and free-tier claims sourced and date-stamped in the relevant provider notes.
- Make changes surgical. Preserve demo sign-in and the mock API default in [`frontend/AGENTS.md`](./frontend/AGENTS.md) unless the user asks to change them.
- When adding real authentication or uploads, test ownership boundaries and ensure credentials never reach the client.
- Update this file and the root README when an architectural choice is confirmed or materially revised.
