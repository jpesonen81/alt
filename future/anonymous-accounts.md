# Anonymous diaries and ephemeral sessions

## Goal

Support two different anonymous experiences without weakening the existing Clerk flow:

1. **Persistent anonymous diaries:** a user can create a diary without a real-world identity and return to it later.
2. **Very anonymous ephemeral sessions:** a user can obtain a temporary session without creating a durable account or retaining a long-term credential.

These are separate product modes. A persistent anonymous diary needs durable ownership and recovery; an ephemeral session should not accidentally become a permanent account or leave durable data behind.

## Current baseline

Clerk sign-up and login work. The Worker derives an owner principal from a Clerk JWT or a hashed guest token. Entries and attachments use `owner_principal_id`. The frontend can send a Clerk token or a Worker guest token. The gateway accepts the same hashed disposable session tokens and keys those sockets by principal id.

As of 2026-12-24, anonymous **guest login is un-deferred**. Clerk development sign-up is painful for testing: ordinary emails are already registered, and the instance is not a disposable test harness. Seed users (`munjuttu.seed.N+clerk_test@example.com`, email code `424242`) remain the Clerk-side test accounts. They do not replace a guest path.

## First slice

Ship **Continue without an account** that talks to the live Worker, not the mock API.

Chosen for this slice:

- Guest sessions **may create durable posts and attachments**. A write-less ephemeral session does not unblock testing.
- No email, username, or Clerk user is required to start.
- The Worker issues the session. The browser stores the token. Clearing site data or losing the token loses the diary until recovery exists.
- Ownership uses an internal principal ID. Do not stuff anonymous strings into `clerk_user_id` as a fake Clerk subject.
- Public posts from a guest still use the existing `PublicPost` allowlist (no owner id).
- Clerk remains available (email code, GitHub, GitLab). Guest is an additional door, not a replacement.
- Gateway fan-out for disposable sessions is implemented: `mnj_anon_…` tokens are looked up in Turso and hub-keyed by principal id.

Out of this slice: recovery codes, Clerk linking, invites, queries, memos, unique usernames, export. The intended next shape is a 7-day street username+password (Random creds) plus Clerk GitHub/GitLab for a real diary, with a full download of the user’s data; see [`accounts.md`](./accounts.md).

Open question 1 is answered for v1: guests may create durable data. Expiry/cleanup policy is still open; until then, treat guest principals like any other owner row.

## Terms

| Term | Meaning |
| --- | --- |
| Principal | The internal user identity that owns data, sessions, and relationships. |
| Principal ID | The unique internal identifier used for ownership, API authentication, database rows, and WebSocket routing. |
| Display name | A non-unique human-readable label, such as `John Lennon`. It is not an identity, login key, or owner ID. |
| Persistent anonymous principal | A durable internal identity with no verified real-world identity. |
| Ephemeral session | A short-lived authentication session without a durable account requirement. |
| Anonymous credential | A high-entropy, server-generated secret used to authenticate a persistent anonymous principal. |
| Combined identity label | An optional internal or UI representation combining the principal ID and display name, such as `5345435km4335m2k3_tmp1/"John Lennon"`. It is not a credential. |
| Session token | A short-lived credential presented to the API or realtime gateway after authentication. |
| Identity linking | Connecting verified authentication methods to the same principal, such as linking Clerk later. |

## Identity model

Each user identity has more than one lifetime. See [`identity.md`](./identity.md). Short version:

- A unique owner id used for diary rows, Blob keys, and (today) WebSocket routing.
- A subject used only to authenticate (Clerk user id, later a recovery secret). It must not be the owner id.
- A session token for this visit.
- A non-unique display name used for presentation, such as `John Lennon`.

An optional combined internal label can contain owner id and display name, for example `5345435km4335m2k3_tmp1/"John Lennon"`. The display name is not unique and the combined label is not a credential. Do not mint a new owner id on every login if the diary is meant to survive. The frontend still must not send or store owner ids.

## Existing data

The live testing Turso already has Clerk-owned seed and live-poster rows. The principals migration backfills those `clerk_user_id` values into `principals` / `identities` and renames the owner column to `owner_principal_id`. New Clerk users are mapped the same way at request time. Do not wipe the testing database to introduce guest login.

## Persistent anonymous diaries

A persistent anonymous diary needs a durable internal principal even though the user has no verified real-world identity.

Possible properties:

- The server generates a unique internal principal ID.
- The server generates a high-entropy anonymous credential, preferably with at least 128 bits of entropy.
- The credential is shown to the user once and stored only as a suitable password hash if it is password-like; plaintext credentials should not be stored.
- The display name may be non-unique and can be user-chosen or generated. It is only a label and must never be used as the ownership or authentication key.
- A unique internal account ID prevents display-name collisions from granting access to another user's data.
- Sessions expire and can be revoked or rotated without changing the principal ID.
- Recovery and later Clerk linking need an explicit verified flow. Losing the anonymous credential must not silently create a new empty diary or merge data with another account.

Possible recovery options to evaluate:

- A one-time recovery code shown during registration, stored only as a hash.
- A later verified Clerk or email link that claims the existing anonymous principal.
- A device-bound recovery mechanism, if the product accepts device dependency.
- No recovery, accepting that lost credentials mean lost access; this is simpler but less user-friendly.

## Very anonymous ephemeral sessions

An ephemeral session is intended to be temporary and minimally identifying.

Possible properties:

- The Worker creates a random session identifier and a short-lived opaque token.
- The session has a short expiry, such as minutes or hours; the exact TTL is a product decision.
- No persistent username, email address, or real-world identity is required.
- The session can be revoked, and expiry should invalidate API and realtime access.
- If no durable diary is created, no long-term owner record is needed. If temporary posts are created, the system needs an explicit temporary-workspace or cleanup policy.
- Expiry behavior for posts, attachments, invitations, and memos must be defined. Queries have no stored body. Possible choices for stored types are delete on expiry, retain temporarily for recovery, or require an explicit claim before expiry.
- A user who wants to keep data can be offered an upgrade to a persistent anonymous principal or a verified account link before the session expires.

Do not silently treat an ephemeral session as a persistent anonymous account. That would create unexpected retention and recovery obligations.

## Worker-generated short-lived tokens

There are two different credential lifetimes to keep separate:

- The long-term anonymous credential used to establish a persistent session.
- The short-lived session token used for API and WebSocket requests after login.

Possible token designs:

| Design | Advantages | Costs |
| --- | --- | --- |
| Opaque random session token stored server-side | Easy expiry and revocation; no signing-key management | API and gateway need a way to validate the token |
| Worker-signed JWT | Self-contained verification with a suitable key setup | Key rotation, issuer/audience/expiry validation, and gateway key management |
| Shared session record in Redis or Turso | Centralized expiry and revocation | Adds coupling and availability requirements for the gateway |

The current `ws-service` verifies Clerk JWTs locally. Accepting Worker tokens requires one of those validation strategies, or a Worker introspection endpoint. This is a real integration task, not just a token-generation function.

Additional token rules to consider:

- Use high-entropy random values and appropriate expiry.
- Store only hashes or otherwise protect reusable session records.
- Support revocation and rotation.
- Refresh tokens before they expire where the product requires long-running sessions.
- Avoid putting long-lived credentials in WebSocket URLs. The current frontend puts the token in the `token` query parameter; query strings can appear in logs, so a future design should evaluate headers, subprotocols, or another secure transport.
- Never log session tokens, anonymous credentials, cookies, or entry/query/memo bodies.

## Ownership and schema implications

Persistent anonymous diaries cannot simply reuse the current `clerk_user_id` column with arbitrary anonymous strings without considering the existing schema and queries.

A future logical model could include:

- `principals`: unique internal ID, kind, and creation time.
- `identities`: verified provider/subject links to a principal.
- `credentials`: anonymous credential hashes and rotation metadata, if applicable.
- `sessions`: protected session references, principal, expiry, and revocation.
- `entries` and `attachments`: a generic owner principal reference and visibility.
- `invites`, `relationships`, and later memo tables, evaluated separately for privacy. Queries have no table.

The first slice implemented `principals`, `identities`, `sessions`, and `owner_principal_id`, with a backfill of existing Clerk owners.

Guest sessions in this slice create durable posts. Recovery, Clerk linking, and gateway guest tokens remain later.

## Privacy and deniability

Anonymous credentials and separate diaries can provide much stronger deniability, but “100%” is too strong a guarantee.

Relevant risks and mitigations:

- IP addresses and network metadata can correlate sessions.
- Device, browser, timing, and behavioral metadata can correlate activity.
- Operational logs, analytics, Sentry, and provider records can contain identifiers.
- A persistent anonymous principal is linkable across that user's own sessions by design.
- A pairwise invite or friend grant necessarily requires some server-side relationship record. A query does not add another.
- Non-unique display names do not provide anonymity by themselves and can collide.

To preserve the intended boundary:

- Do not put a real identity or inviter ID on an anonymous user's entries, attachments, sessions, or public posts.
- Use unique internal IDs for ownership and random pseudonyms only for display.
- Do not automatically create a social relationship when an account-only invite is redeemed.
- Minimize identifying metadata in logs, analytics, Sentry, and operational records.
- Define retention and deletion behavior for ephemeral data.
- Recognize that absolute unlinkability against an operator with log access requires a separate architectural and operational design.

## Open questions for anonymous accounts

1. Should ephemeral sessions be completely non-durable, or may they create temporary posts and attachments? **First slice: guests may create durable posts and attachments.**
2. What happens to ephemeral data when the session expires?
3. Can an ephemeral user later claim or upgrade into a persistent anonymous diary?
4. How are anonymous credentials generated, shown, hashed, recovered, rotated, and revoked?
5. How are non-unique display names presented without exposing owner IDs?
6. Should anonymous users be able to link Clerk later without merging diaries unexpectedly?
7. What session TTLs and renewal rules are appropriate for API and WebSocket use?
8. How should token transport avoid query-string logging?
9. What retention and deletion policy applies to anonymous principals and their data?
10. Should the principal ID or combined identity label be visible to other users, or remain internal? **Default: internal.** See [`identity.md`](./identity.md).
11. Is a Clerk sign-in a key to a durable diary, or only a way to start a throwaway session?
