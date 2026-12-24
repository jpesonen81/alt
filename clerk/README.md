# Clerk: application authentication

> Research snapshot: 2026-12-23
>
> Pricing and features can change. Confirm the current Clerk dashboard and plan before provisioning a production application.

Clerk is an authentication and user-management service for web and native applications. It provides hosted sign-in/sign-up flows, prebuilt UI components, user sessions, social and password sign-in, user management, and backend SDK support.

It is the first authentication choice for Munjuttu. Turso, Upstash, and Render remain separate infrastructure accounts and credentials.

## Why Clerk

Clerk can reduce the POC work needed for:

- Email/password sign-in
- Social sign-in
- Prebuilt sign-in, sign-up, account, and profile UI
- Session creation and verification
- Stable application user IDs
- Password handling and basic account protections
- User metadata and profile management
- Backend verification of browser/API requests
- Webhooks for synchronizing user lifecycle events

For this application, the important result is a stable Clerk `user_id` that can be stored in Turso and used to scope every diary entry.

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

Hobby is a good fit for a POC or small private application. It has a one-month grace period before the 50,000-MRU limit requires an upgrade.

## Session and API model

The browser obtains an authenticated Clerk session. It sends that session with API requests, and the Cloudflare Worker verifies the session before changing data.

```text
Browser / Clerk UI
  | Clerk session
  v
Static frontend
  |
  | authenticated API request
  v
Cloudflare Worker API
  | verify Clerk session
  | get Clerk user_id
  v
Turso entries where user_id = Clerk user_id
```

The backend must:

- Verify Clerk session tokens or use an appropriate Clerk backend SDK/helper.
- Derive `user_id` from the verified identity, never from an arbitrary browser-supplied user ID.
- Reject missing or invalid authentication with `401`.
- Reject access to entries owned by another Clerk user with `403`.
- Use Clerk IDs only as application identifiers; do not use Clerk secrets as database keys.

The frontend may render Clerk components and session state, but its publishable key is not an authorization secret.

## Separate authentication for integrated services

The application should use **separate authentication domains**:

| Layer | Authentication |
| --- | --- |
| Application users | Clerk accounts, sessions, and Clerk user IDs |
| Render deployment/operator | Separate Render account and service environment secrets |
| Turso database | Separate Turso database URL and authentication token |
| Upstash Redis | Separate Redis REST URL and REST token |
| Upstash Blob, if later enabled | Separate Blob read/write token |
| GitHub repository | Separate GitHub account access and deployment permissions |

Do not use a user's Clerk session as:

- A Turso database credential
- An Upstash Redis/Blob credential
- A Render deployment credential
- A GitHub credential

This keeps provider credentials in the backend and deployment environment. A compromised Clerk session must not grant direct access to infrastructure.

## Environment secrets

Typical Clerk variables depend on the selected framework. They commonly include:

- Frontend publishable key
- Backend secret key
- A frontend API/base URL
- Optional webhook signing secret

Examples of framework variable names include:

- `VITE_CLERK_PUBLISHABLE_KEY`
- `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`
- `CLERK_SECRET_KEY`
- `CLERK_WEBHOOK_SIGNING_SECRET`

Use the variable names required by the chosen framework and keep real values in Render environment secrets or local `.env.local` files excluded from Git.

## Data model relationship

Clerk stores identity, authentication methods, and profile state.

Turso stores application-owned data associated with the Clerk identity:

```sql
CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  clerk_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  mood TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_entries_user_created_at
  ON entries (clerk_user_id, created_at DESC);
```

The POC should not duplicate passwords or Clerk session secrets in Turso.

Optional Clerk user metadata or webhooks can later synchronize display names or account state, but the source of truth for entry ownership remains the verified Clerk user ID in Turso.

## Social and email sign-in

For the smallest POC, enable:

- Email and password, or
- Email code
- One social provider if setup is straightforward

The Hobby plan supports up to three social connections. The first POC does not need a social provider unless it improves the demo.

## Limitations

- The Hobby fixed session lifetime is 7 days.
- The initial POC may not need organizations or roles.
- No POC requirement needs enterprise SSO.
- Clerk branding is visible on the free plan unless removed by a paid plan.
- Users can use one Clerk identity across the chosen application domains; satellite domains require an additional paid add-on.
- Clerk is not the datastore for diary entries.
- Clerk sessions are not infrastructure credentials.
- MFA and custom session lifetimes require Pro.

## Fit for Munjuttu

Clerk is a strong fit if the POC needs:

- Fast private-user authentication
- Prebuilt sign-in and account UI
- Stable user IDs for Turso ownership
- A testable backend identity model
- A low-cost prototype with up to 50,000 MRUs

It is not necessary to use Clerk organizations for a single-user diary. The POC should use one Clerk user to own entries, with no organization or team model in the first implementation.

## Sources

- [Clerk](https://clerk.com/)
- [Clerk pricing](https://clerk.com/pricing)
- [Clerk documentation](https://clerk.com/docs)
- [Clerk React quickstart](https://clerk.com/docs/react/getting-started/quickstart.md)
- [Clerk backend framework SDKs](https://clerk.com/docs)
