# Frontend agent instructions

This file applies only to work inside `frontend/`. It is the working guide for this UI. It does not replace the repository guide.

The root [`AGENTS.md`](../AGENTS.md) holds repo-wide status: API milestones, providers, credentials, and the short frontend status summary. Behavior and file-level rules for this directory are here and in [`README.md`](./README.md). When a frontend task conflicts with the root summary, trust this directory's README and update the root status only when the task includes that file.

## Spec

[`README.md`](./README.md) is the only product and implementation spec for this directory. Update it when frontend behavior, the client contract, or an open decision changes. Do not add a second spec file.

## Working rules

- Preserve the demo sign-in path when `VITE_CLERK_PUBLISHABLE_KEY` is unset: a valid email and non-empty password opens the diary and sends nothing.
- Keep the mock client (`src/lib/mockApi.ts`) as the default. Blank `VITE_API_BASE_URL` must keep working.
- Treat `src/lib/api.ts` as the Worker client. It maps the live API's camelCase entry JSON, sends `visibility`, uploads converted WebP images, and reads public posts from `/api/posts/:id` and `/api/posts/random` without a session token. Public images load from `/api/posts/:id/attachments/:attachmentId`. When `VITE_API_BASE_URL` is set, **Continue without an account** calls `POST /api/sessions/guest` and stores `{ token, sessionId, expiresAt }` in `localStorage` key `munjuttu.guest.session.v1` (`src/lib/guestSession.ts`). Protected Worker calls send that guest token or a Clerk token. Local mock mode stays the default when `VITE_API_BASE_URL` is blank. Do not change `../api/` from a frontend-only task.
- Open the image picker with `@solid-primitives/upload` `createFilePicker`. Do not use `createFileUploader` or `fileSender`. Resize and WebP conversion stay in `src/lib/image.ts` and run after files are chosen, before `uploadAttachment`. Snapshot the composer post ID, pending files, and attachment removals at submit (`src/lib/composerSave.ts`). Keep the dialog open while saving. Ignore a save completion that no longer matches the current composer generation, session identity, or open edit. Keep composer padding on `.composer-panel`. Light-dismiss only when the click is outside the dialog box (`src/lib/composerDialog.ts`); skip it on the full-screen layout.
- Frontend env may contain the Clerk publishable key, `VITE_API_BASE_URL`, `VITE_WS_BASE_URL`, the public `VITE_SENTRY_DSN`, and `VITE_SENTRY_ENVIRONMENT`. Never add Clerk secrets, Turso, Upstash, Blob, Cloudflare tokens, or `SENTRY_AUTH_TOKEN` to this directory.
- Never send or store `clerk_user_id`, `owner_principal_id`, or any other owner id. A guest session token is a credential, not an owner id. Public responses stay a `PublicPost` allowlist.
- Keep `/p/:id` usable without a session, with `noindex, nofollow`.
- This directory stays a static Vite app. Deploy with the `cf` CLI. Do not add a Worker entrypoint, server routes, or secrets to `cloudflare.config.ts`.
- A Cloudflare frontend deploy builds with `VITE_CLERK_PUBLISHABLE_KEY`, `VITE_API_BASE_URL=https://munjuttu-api.munjuttu.workers.dev`, and the deployed `VITE_WS_BASE_URL`. Cloudflare credentials stay outside this directory.
- Keep mock mode free of sockets: blank `VITE_API_BASE_URL` must not open a WebSocket. Mock mode also shows no gateway status.
- The live testing frontend is `https://munjuttu-frontend.munjuttu.workers.dev`. Clerk login works there. GitHub sign-in was confirmed. Google is not a sign-in option.
- After Clerk sign-in, the Worker client talks to `https://munjuttu-api.munjuttu.workers.dev` for private entry CRUD, visibility, and image attachments. `/p/:id` and Discover use the unauthenticated public post and public image routes. A signed-in session may also connect to `VITE_WS_BASE_URL` for live refresh. Signed-out `/p/:id` stays request/response.
- Keep Clerk sign-in and sign-up on the diary. Mount sign-in on `/` and `/sign-in`, and sign-up on `/sign-up`. Point Clerk sign-in, sign-up, and fallback redirect URLs at the current app origin so OAuth returns to the diary. When a session is already signed in, replace `/sign-in` or `/sign-up` with `/`. Leave `/p/:id` unchanged.
- The gateway client lives in `src/lib/realtime.ts`. Create the socket with `@solid-primitives/websocket` `makeWS`. Pause it with `@solid-primitives/connectivity` while the browser is offline, and with `@solid-primitives/event-listener` while the page is hidden. Show Offline whenever the browser is offline, including while the page is hidden. Resume with a fresh Clerk token. Ignore token results from an earlier connection generation after pause, resume, or close. Keep the existing backoff, 5-second stable reset, and Sentry warning behavior.
- When Clerk, the Worker API, and the gateway URL are all set, show the WebSocket status beside Your entries: Live, Connecting…, Reconnecting…, Offline, Paused, or Disconnected. Use `role="status"`.
- Style with Open Props tokens only. Keep the UI mobile-first, IBM Plex Mono, and body text at `--font-size-1` or larger. Stay on Open Props `1.7.23`; do not adopt the stale `2.0.0-beta` line. The signed-in diary is a post list with sticky chrome for Sign out, Own/Public, and `+`; it grows with the viewport up to two `--size-15` columns. The compose dialog is full viewport below `52rem` and `--size-content-3` from that width up. Lift Open Props normalize measure caps so diary copy can use the card width. Sign-in and `/p/:id` stay within `--size-content-3`. Do not add pixel sizes or a second type system.
- Run `npm test` and `npm run typecheck` in this directory after gateway-client, composer-save, guest-session, or layout changes.
