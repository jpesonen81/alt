# Clerk: application authentication

> Research snapshot: 2026-12-23. Munjuttu usage notes updated 2026-12-24.
>
> Pricing and features can change. Confirm the current Clerk dashboard and plan before provisioning a production application.

Clerk is the authentication service for Munjuttu application users. It provides hosted sign-in, sessions, social and email sign-in, and backend verification. Turso, Upstash, Cloudflare, and Render remain separate infrastructure accounts and credentials.

The repo overview is [`../README.md`](../README.md). The Worker verifies Clerk tokens as described in [`../api/README.md`](../api/README.md). The frontend sign-in flow is in [`../frontend/README.md`](../frontend/README.md). The gateway verifies the same Clerk JWTs; see [`../ws-service/README.md`](../ws-service/README.md).

## Smoke test

1. Open the testing frontend and choose Linked sign-in with a Clerk development method.
2. Confirm the diary loads and an authenticated API request succeeds.
3. Open Chat and confirm the same session connects to the gateway.

Expected: Clerk returns to the app origin, no secret appears in browser storage or logs, and disposable login remains independent.

<details>
<summary>Clerk usage, plan, and integration reference</summary>


## Munjuttu usage

- The frontend uses `@clerk/clerk-js` when `VITE_CLERK_PUBLISHABLE_KEY` is set. Without that key, demo sign-in stays local.
- The Worker verifies Clerk `Authorization: Bearer <token>` with `CLERK_SECRET_KEY` and maps `sub` to an internal principal. Disposable sessions are Worker-issued and do not use Clerk.
- The WebSocket gateway verifies `GET /ws?token=<clerk_jwt>` with the same Clerk secret. Disposable sockets present a Worker `mnj_anon_…` session instead; the gateway looks that hash up in Turso and does not use Clerk for those tokens.
- The Clerk development instance offers email code, GitHub, and GitLab. Google is not a sign-in option.
- Diary sign-in and sign-up stay on the frontend origin. `/sign-up` mounts Clerk sign-up, and fallback redirects return to `/`.
- The Clerk instance allowlists `https://munjuttu-frontend.munjuttu.workers.dev`, `http://localhost:5173`, and `http://127.0.0.1:5173` as redirect URLs and allowed origins.
- Diary ownership uses `owner_principal_id`. Clerk users map to a principal through `identities`; disposable diaries use a Worker session. Passwords and Clerk session secrets stay out of Turso.

```text
Browser / Clerk UI
  | Clerk session
  v
Static frontend
  |
  | authenticated API request, or /ws?token=
  v
Cloudflare Worker API / Render gateway
  | verify Clerk session
  | map Clerk subject through identities
  v
Turso principals/entries through owner_principal_id
```

The backend must:

- Verify Clerk session tokens.
- Derive the internal owner principal from the verified identity through `identities`.
- Reject missing or invalid authentication with `401`.
- Reject access to entries owned by another principal with `403`.
- Map the verified Clerk subject through `identities` to an internal principal; never trust a client-supplied owner ID.

The frontend publishable key is safe in browser builds. The Clerk secret key stays on the Worker and gateway.

## Free Hobby plan

Clerk's Hobby plan is free and has no credit card requirement.

| Feature | Hobby allowance |
| --- | --- |
| Base price | $0 |
| Applications | Unlimited |
| Monthly retained users | 50,000 per app |
| Dashboard seats | Up to 3 |
| Prebuilt UI and APIs | Included |
| Social connections | Up to 3 |
| Email codes and links | Included |
| Password sign-in | Included |
| MFA | Not included |
| Custom session lifetime | Not included; fixed 7-day session |
| Application log retention | 1 day |
| API keys | 1,000 creations and 100,000 verifications/month |
| M2M tokens | 2,500 creations and 100,000 verifications/month |
| Brute-force/basic protections | Included |

Clerk bills retained users, not only the number of sign-ups. A Monthly Retained User (MRU) is a user who returns at least 24 hours after signing up.

Hobby fits a POC or small private application. It has a one-month grace period before the 50,000-MRU limit requires an upgrade.

## Separate authentication for integrated services

| Layer | Authentication |
| --- | --- |
| Application users | Clerk accounts, sessions, and Clerk user IDs |
| Cloudflare Worker and static frontend | Separate Cloudflare account and Worker secrets |
| Render gateway | Separate Render account and service environment secrets |
| Turso database | Separate Turso database URL and authentication token |
| Upstash Redis | Separate Redis REST URL/token for the Worker and TLS Redis URL for the gateway |
| Upstash Blob, when enabled | Separate Blob read/write token |
| GitHub repository | Separate GitHub account access and deployment permissions |

A Clerk session is an application credential. Turso, Upstash, Render, Cloudflare, and GitHub credentials stay in backend and deployment environments.

## Environment

| Variable | Where it belongs |
| --- | --- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Frontend env only |
| `CLERK_SECRET_KEY` | Repo-root `.dev.vars` locally; Worker secrets and Render env when deployed |

Local secrets live in gitignored repo-root `.dev.vars`. See [`../.dev.vars.example`](../.dev.vars.example).

## Data model relationship

Clerk stores identity, authentication methods, and profile state. Turso stores application-owned data associated with the Clerk identity. The current entries table and Turso migration workflow are documented in [`../turso/README.md`](../turso/README.md). The Worker table definitions live in [`../api/src/db/schema.ts`](../api/src/db/schema.ts).

Optional Clerk user metadata or webhooks can later synchronize display names or account state. Entry ownership remains the internal `owner_principal_id`; Clerk identity mapping stays in `identities`.

## Limitations

- The Hobby fixed session lifetime is 7 days.
- The POC does not use organizations or roles.
- Clerk branding is visible on the free plan unless removed by a paid plan.
- MFA and custom session lifetimes require Pro.
- Clerk is not the datastore for diary entries.

## Sources

- [Clerk](https://clerk.com/)
- [Clerk pricing](https://clerk.com/pricing)
- [Clerk documentation](https://clerk.com/docs)
- [Clerk backend framework SDKs](https://clerk.com/docs)
</details>
