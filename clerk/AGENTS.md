# Clerk provider-notes agent instructions

This file applies to the provider notes in `clerk/`. It does not replace the repository guide or the service contracts.

The root [`AGENTS.md`](../AGENTS.md) holds repo-wide status. The application contracts are [`../api/README.md`](../api/README.md), [`../frontend/README.md`](../frontend/README.md), and [`../ws-service/README.md`](../ws-service/README.md); [`README.md`](./README.md) is the Clerk-specific research and usage note.

## Working rules

- Clerk is the linked-account identity provider. Disposable accounts and their `mnj_anon_…` sessions are issued by the Worker and stored in Turso; they are not fake Clerk users.
- Map a verified Clerk subject through `identities` to an internal owner principal. Do not use a Clerk user ID as the diary owner ID or expose it in public posts or Chat fields; private Worker responses must follow the API allowlist.
- The Clerk publishable key may be used by the frontend. The Clerk secret key stays server-side in the Worker, gateway, and deployment environments; never commit it or put it in frontend env.
- Keep sign-in, sign-up, OAuth fallback, and allowed-origin changes synchronized with the frontend, API, and gateway documentation.
- Keep pricing and feature claims sourced and date-stamped in `README.md`, and verify the live Clerk dashboard before provisioning or changing a plan.
