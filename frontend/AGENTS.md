# Frontend agent instructions

This file applies only to work inside `frontend/`. It is the working guide for this UI. It does not replace the repository guide.

The root [`AGENTS.md`](../AGENTS.md) holds repo-wide status: API milestones, providers, credentials, and the short frontend status summary. Behavior and file-level rules for this directory are here and in [`README.md`](./README.md). When a frontend task conflicts with the root summary, trust this directory's README and update the root status only when the task includes that file.

## Spec

[`README.md`](./README.md) is the only product and implementation spec for this directory. Update it when frontend behavior, the client contract, or an open decision changes. Do not add a second spec file.

## Working rules

- Preserve the demo sign-in path when `VITE_CLERK_PUBLISHABLE_KEY` is unset: a valid email and non-empty password opens the diary and sends nothing.
- Keep the mock client (`src/lib/mockApi.ts`) as the default. Blank `VITE_API_BASE_URL` must keep working.
- Treat `src/lib/api.ts` as the Worker client. It maps the live API's camelCase entry JSON, sends `visibility`, uploads converted WebP images, and reads public posts from `/api/posts/:id` and `/api/posts/random` without a Clerk token. Public images load from `/api/posts/:id/attachments/:attachmentId`. Local mock mode stays the default when `VITE_API_BASE_URL` is blank. Do not change `../api/` from a frontend-only task.
- Frontend env may contain the Clerk publishable key, `VITE_API_BASE_URL`, `VITE_WS_BASE_URL`, the public `VITE_SENTRY_DSN`, and `VITE_SENTRY_ENVIRONMENT`. Never add Clerk secrets, Turso, Upstash, Blob, Cloudflare tokens, or `SENTRY_AUTH_TOKEN` to this directory.
- Never send or store `clerk_user_id` or any other owner id. Public responses stay a `PublicPost` allowlist.
- Keep `/p/:id` usable without a session, with `noindex, nofollow`.
- This directory stays a static Vite app. Deploy with the `cf` CLI. Do not add a Worker entrypoint, server routes, or secrets to `cloudflare.config.ts`.
- A Cloudflare frontend deploy builds with `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_API_BASE_URL=https://munjuttu-api.munjuttu.workers.dev`, and the deployed `VITE_WS_BASE_URL`. Cloudflare credentials stay outside this directory.
- Keep mock mode free of sockets: blank `VITE_API_BASE_URL` must not open a WebSocket.
- The live testing frontend is `https://munjuttu-frontend.munjuttu.workers.dev`. Clerk login works there. GitHub sign-in was confirmed; Google can fail in automated or embedded browsers because Clerk development Google OAuth uses shared credentials.
- After Clerk sign-in, the Worker client talks to `https://munjuttu-api.munjuttu.workers.dev` for private entry CRUD, visibility, and image attachments. `/p/:id` and Discover use the unauthenticated public post and public image routes. A signed-in session may also connect to `VITE_WS_BASE_URL` for live refresh. Signed-out `/p/:id` stays request/response.
- Style with Open Props tokens only. Keep the UI mobile-first, IBM Plex Mono, and body text at `--font-size-1` or larger. Let the signed-in diary grow with the viewport up to two `--size-15` columns, and switch to those columns when the diary shell is at least `52rem` wide. Lift Open Props normalize measure caps so diary copy can use the card width. Do not add pixel sizes or a second type system.
