# Munjuttu frontend (static SolidJS + TypeScript)

Static browser-only frontend for Munjuttu, built with Vite and deployed to Cloudflare static hosting. It contains no server code and no provider secrets; Clerk session verification and diary data belong to the future Worker API (`../api/`).

See [`SPECS.md`](./SPECS.md) for the product/feature specification and open decisions.

## Current behavior

- **Mock API by default** (blank `VITE_API_BASE_URL`): entries are created, edited, listed, shared, and deleted against a browser-local mock (`src/lib/mockApi.ts`) seeded with sample entries (one public). Data is stored in `localStorage` only and is clearly labeled as mock in the UI.
- **Diary + sharing MVP:** private-by-default entries with optional `Public` visibility, a shareable `/p/:id` public post page (no sign-in required, `noindex`), **Flashback** (random personal entry), and **Discover** (random public post). Public responses use a sanitized `PublicPost` projection.
- **Without `VITE_CLERK_PUBLISHABLE_KEY`**: keeps the demo sign-in behavior. A valid email and non-empty password opens the local diary; nothing is authenticated or sent.
- **With `VITE_CLERK_PUBLISHABLE_KEY`**: mounts Clerk's hosted sign-in UI (`@clerk/clerk-js`) and opens the same diary UI. When `VITE_API_BASE_URL` is set, requests switch to the real Worker API with `Authorization: Bearer <Clerk token>`.

## Configuration

Copy `frontend/.env.example` to `frontend/.env.local`:

| Variable | Purpose |
| --- | --- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk publishable key (`pk_test_...` / `pk_live_...`). Required for real sign-in; safe to expose in browser builds. |
| `VITE_API_BASE_URL` | Worker API origin with no trailing slash. Leave blank for the local mock API; set to enable the real Worker client. Same-origin deployments can use the deployed API domain. |

Both values are embedded at build time by Vite. `.env.local` is ignored by Git.

Never put Clerk secret keys, Turso tokens, Upstash tokens, or Blob tokens in frontend env or source files. The Worker derives `clerk_user_id` from the verified session; the frontend never sends an owner/user ID.

## API contract (`src/lib/api.ts` and `src/lib/mockApi.ts`)

Both clients share the `ApiClient` interface:

- Auth: `Authorization: Bearer <Clerk session token>` from `session.getToken()` on protected `/api/*` requests; health endpoints unauthenticated (real client only).
- Request headers stay within the Worker CORS allowlist: `Authorization`, `Content-Type`, `Idempotency-Key`, `X-Request-Id`.
- `POST /api/entries` generates a UUID `Idempotency-Key` (pass your own key to replay a retry safely).
- Endpoints: `GET /health/live`, `GET /health/ready`, `GET /api/entries`, `GET /api/entries/:id`, `GET /api/entries/random`, `POST /api/entries`, `PATCH /api/entries/:id`, `DELETE /api/entries/:id`, `GET /api/posts/random`, `GET /api/posts/:id` (the two `/api/posts/*` routes are unauthenticated public projections).
- Errors follow `{ "error": { "code": "...", "message": "...", "details": ... } }` and are surfaced as `ApiError` with typed codes (`unauthorized`, `not_implemented`, `rate_limited`, `network_error`, etc.).

The Worker `/api/*` routes currently return `501 not_implemented`; keep `VITE_API_BASE_URL` blank until they land.

## Local development

```bash
cd frontend
npm install
npm run dev
```

Other commands:

```bash
npm run typecheck
npm run build   # outputs dist/ (static assets)
npm run preview
```

## Deployment (Cloudflare static hosting)

`wrangler.toml` configures a **static-only** Cloudflare Workers Static Assets deployment from `dist/` with SPA fallback (`not_found_handling = "single-page-application"`). No Worker script or secrets live in this directory.

```bash
cd frontend
npm ci
npm run build
cf deploy dist        # cf CLI 1.0 assets-only deploy
# or: npx wrangler deploy
```

Set `VITE_CLERK_PUBLISHABLE_KEY` at build time (and `VITE_API_BASE_URL` only once the Worker entry API exists). If the API is on a different Cloudflare domain, add the deployed frontend origin to the Worker's `ALLOWED_ORIGINS`.

Alternative: Cloudflare Pages (build command `npm ci && npm run build`, output directory `dist`, with a `/* /index.html 200` SPA fallback in `_redirects`).

## Files

- `SPECS.md` - product spec, feature possibilities, and open decisions.
- `src/App.tsx` - main UI, Clerk/demo auth flow, diary editor, Flashback/Discover.
- `src/PublicPostView.tsx` - standalone `/p/:id` public post view.
- `src/lib/api.ts` - typed Worker API client.
- `src/lib/mockApi.ts` - localStorage-backed mock implementing the same interface.
- `src/styles.css` - visual style built on [Open Props](https://open-props.style/) design tokens (`open-props/style`, `open-props/normalize`, `open-props/durations` imported in `src/index.tsx`).
- `src/index.tsx` - Solid mount point.
- `vite.config.ts`, `wrangler.toml` - static build and Cloudflare static deployment config.
