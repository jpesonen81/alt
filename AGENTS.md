# Munjuttu project context

Keep this file current as project decisions are made. Update it when the application scope, architecture, selected providers, or implementation status materially changes. Keep detailed behavior and unresolved requirements in [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md), and provider research in each provider directory.

## Project

Munjuttu is a private diary/journal application. The current goal is a small end-to-end proof of concept, with diary entries and media owned by authenticated users.

## Current API implementation status

- Milestones 1–4 are implemented: Worker scaffold, Clerk authentication, Drizzle/Turso data layer, and Entries CRUD.
- Entries CRUD supports list, create, get, partial update, and delete with validation and owner scoping. Redis rate limiting, create idempotency, and recent-list caching are deferred to milestone 5.
- The entry list currently defaults to 20 items with a maximum of 100; cursor pagination is not implemented. Entry writes enforce title/body/mood limits of 100/2,000/50 characters and a 16 KiB JSON body cap; unsupported entry methods return `405`.
- Cross-user entry access returns `403` and missing entries return `404`. Entry content and mutations are owner-scoped; a minimal owner-ID existence check is used only to distinguish those errors.

## Current architecture direction

- **Frontend:** SolidJS + TypeScript; deploy as a static site, with Render Static Site as the initial hosting option and Cloudflare static hosting still possible.
- **API:** Cloudflare Workers for stateless HTTP endpoints. `api/` uses Hono + TypeScript + the `cf` CLI (`cloudflare.config.ts`, Vite + Cloudflare Vite plugin); see [`project/BACKEND_PLAN.md`](./project/BACKEND_PLAN.md).
- **Authentication:** Clerk for application-user sign-in and identity.
- **Structured data:** Turso is the source of truth for entries and attachment metadata, accessed via Drizzle ORM.
- **Ephemeral data:** Upstash Redis for rate limits, idempotency, and short-lived caching.
- **Media:** Upstash Blob for images, video, and audio; private by default. Upload implementation is deferred, but the planned design is worker-proxied uploads/download authorization through the API (no direct public media access).
- **Future realtime:** WebSockets or SSE are expected later, not a first-phase requirement. Add a containerized component if the eventual realtime workload calls for it; do not make that a blocker for the initial Worker API.

This is the working plan and may change with user direction. The root [`README.md`](./README.md) is the high-level architecture overview and [`project/BACKEND_PLAN.md`](./project/BACKEND_PLAN.md) is the backend implementation plan.

## Identity and credentials

- Clerk authenticates Munjuttu users only.
- Derive the application user ID from a verified Clerk session; never trust a client-supplied owner ID.
- Keep Cloudflare, Render, Turso, Upstash, and GitHub operator credentials separate from Clerk sessions.
- Store provider secrets in the relevant deployment environment; never commit secrets or expose backend credentials to browser code.

## Current frontend prototype

[`frontend/`](./frontend/) is a SolidJS + TypeScript (Vite) static frontend.

- Without `VITE_CLERK_PUBLISHABLE_KEY`, it preserves the demo behavior: a valid email and non-empty password shows a welcome view. The form does not authenticate, send, or persist credentials.
- With `VITE_CLERK_PUBLISHABLE_KEY`, it mounts a draft Clerk sign-in UI (`@clerk/clerk-js`) and shows a signed-in/signed-out state.
- Clerk is for Munjuttu user identity only. The Worker/API must verify Clerk sessions/JWTs server-side and derive `clerk_user_id`; never trust a client-supplied owner ID. Keep provider/operator secrets out of frontend code.

## Working conventions

- Treat [`project/REQUIREMENTS.md`](./project/REQUIREMENTS.md) as the current detailed specification and [`project/BACKEND_PLAN.md`](./project/BACKEND_PLAN.md) as the backend implementation plan; resolve TBD decisions with the user rather than silently making major product choices.
- Keep provider-specific pricing and free-tier claims sourced and date-stamped in the relevant provider notes.
- Make changes surgical and preserve the current demo behavior unless the user asks to change it.
- When adding real authentication or uploads, test ownership boundaries and ensure credentials never reach the client.
- Update this file and the root README when an architectural choice is confirmed or materially revised.
