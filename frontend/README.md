# Munjuttu frontend (SolidJS + TypeScript)

This is the Munjuttu frontend, migrated from the static HTML/CSS/JS prototype to a small SolidJS + TypeScript app built with Vite.

## Current behavior

- **Without Clerk configured** (no `VITE_CLERK_PUBLISHABLE_KEY`): keeps the original prototype behavior. A valid email and non-empty password shows the welcome view. This is demo-only and does **not** authenticate or send credentials.
- **With Clerk configured**: mounts Clerk's hosted sign-in UI (`@clerk/clerk-js`) as a draft integration point. After Clerk sign-in, the UI shows a signed-in welcome state and can sign out via Clerk.

## Clerk draft wiring

Get the publishable key from your Clerk application in the Clerk Dashboard under **API Keys**. Copy `frontend/.env.example` to `frontend/.env.local` and set the value there:

```bash
VITE_CLERK_PUBLISHABLE_KEY=pk_test_...
```

Notes:

- `.env.local` is ignored by Git. Use a development/test instance key locally and configure the production instance key in the deployment environment.
- Only the Clerk **publishable** key belongs in frontend env. Never put Clerk secret keys, Turso tokens, Upstash tokens, or Blob tokens in frontend code.
- The frontend must treat Clerk as the user identity source only. The API must verify the Clerk session/JWT and derive the `clerk_user_id` server-side (never trust a client-supplied user ID).
- For API calls, send a Clerk token (for example from `session.getToken()`) to the Worker API and have the Worker verify it before reading/writing Turso/Redis/Blob resources.
- This is a draft UI integration, not a complete auth flow: route protection, API client, session-expiry handling, and sign-up/profile settings should be added when the app routes are scaffolded.

## Local development

```bash
cd frontend
npm install
npm run dev
```

Other commands:

```bash
npm run typecheck
npm run build
npm run preview
```

## Files

- `src/App.tsx` - main UI and Clerk/demo auth flow.
- `src/styles.css` - existing visual style.
- `src/index.tsx` - Solid mount point.
- `vite.config.ts` - Vite + Solid plugin config.
