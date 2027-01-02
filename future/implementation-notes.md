# Implementation notes and roadmap

## Status

Product direction is in [`accounts.md`](./accounts.md) and [`identity.md`](./identity.md). Iterative plan is below.

Current status is tracked in the root README and the service READMEs. The implemented baseline includes disposable and linked diaries, entries and images, public posts, ZIP export, realtime diary events, the Chat POC, and one-way friend grants. The phases below are a historical planning ladder, not a statement that every earlier phase is pending. New linked owners use a random UUID; existing Clerk principal ids stay. Apply pending Turso migrations with `db:migrate` before deploying dependent routes.

Offline/PWA, invites, queries, and memos stay later. Friend grants use all non-public entries; there is no separate friends-only visibility value. Clerk email stays until a seed story exists without it.

### Closed enough to iterate

- Two doors: street username+password (Worker) vs linked GitHub/GitLab (Clerk). No email as the product path.
- Disposable dies after **seven days of inactivity**. Linked is the diary. Linking while it still lives keeps the owner. Disposable death deletes **everything under that name**, including comments on other people’s posts. No stubs.
- Unique username while the account lives; street names free after death.
- Owner id must not be the Clerk user id. It stays off HTTP, public posts, and export. Query frames carry sender and target principal ids.
- Friend grants are one-way and look up a living username. HTTP routes, the Friends dialog, and the Own feed are implemented; a grant exposes all of the granter's non-public entries to the reader.
- Export of all user writings and images is mandatory. Do not enforce street death until it works.
- Public posts may optionally show the author’s username (per post, default off). Still never an owner id.
- WebSockets and later queries do **not** need OAuth. Gateway must learn Worker sessions. **Query** = WebSocket-only live 1:1. **Memo** = persisted note. See [`realtime-queries.md`](./realtime-queries.md).
- Random creds replaces Continue without an account.

### Still open (do not block phase A)

- Street images during the week: none vs one file.
- Export zip shape (JSON+WebP+manifest is the recommendation).
- Street session length (a day vs remaining week).
- Exact friend-create UX vs invites.

### Stepping-stone guest (implemented as disposable accounts)

**Continue without an account** on the live frontend: Worker-issued session, real owner-scoped diary (posts and images), no email, Clerk optional. The Worker and frontend changes land with `turso/drizzle/20261224161549_principals/`. Operators still need `npm run db:migrate` on the live Turso before guest writes succeed.

That implies:

- A principal/session abstraction so routes do not assume `clerkUserId` is the only owner.
- Guest diaries **may** create durable posts and attachments. A non-durable ephemeral session that cannot write is useless for testing the app.
- The browser holds the session token. Losing it loses access until recovery exists (recovery is not in this slice).
- Clerk sign-in stays. Do not remove GitHub/GitLab or the seed `+clerk_test` users.
- Gateway anonymous tokens can follow once HTTP guest CRUD works; signed-out guest can stay request/response for v1.

Phase B replaces this button with Random creds. Gateway Worker tokens wait for phase E.

## Complexity estimate

| Scope | Relative complexity | Why |
| --- | --- | --- |
| Ephemeral anonymous session with a short-lived Worker token | Moderate | New session endpoints, token lifecycle, generalized auth middleware, frontend token flow, and gateway token verification |
| Persistent anonymous diary | Moderate–high | Durable principal and credential model, recovery, generic ownership, owner-scoped data, attachments, and realtime behavior |
| Invite generation and redemption | Moderate | Invite storage, expiry, atomic single-use redemption, rate limiting, pseudonymous responses, and privacy metadata |
| Queries over `ws-service` | High | Friend-grant authorization, anonymous gateway authentication, frame routing, and frontend UI. No persistence. |

The largest hidden cost is not token generation. It is making authentication, ownership, realtime routing, and privacy work together across the Worker, database, frontend, and gateway.

## Current code touchpoints

### Worker authentication

- `api/src/middleware/auth.ts` exposes `requireAuth` (and `requireClerkAuth` as an alias). It sets `principalId`, `authKind`, and optionally `clerkUserId`.
- `api/src/index.ts` skips auth for public post reads and `POST /api/sessions/guest`. Every other `/api/*` route needs a Clerk JWT or guest token.

### Ownership and persistence

- `api/src/db/schema.ts` defines `principals`, `identities`, `sessions`, `relationships`, and `owner_principal_id` on entries and attachments. `principals` has a nullable `payload` TEXT column for arbitrary JSON about the user; it is not in the HTTP contract yet. `relationships` is the friend-grant edge table (`from` listed `to`, `kind = 'friend'`) and backs the friend HTTP routes. Do not store friend IDs in `payload`.
- The principals migration backfills existing Clerk owners. Live Turso is not treated as empty-slate.
- Guest sessions create durable posts and attachments. Expiry/cleanup policy is still open.

### Frontend authentication

- `frontend/src/lib/api.ts` accepts a token provider that returns a Clerk session token or a Worker guest token.
- Continue without an account persists `{ token, sessionId, expiresAt }` in `localStorage` and never stores an owner id.
- The frontend must never send or store a Clerk user ID or other owner ID. Anonymous display names must remain labels only.

### Realtime gateway

- `ws-service/internal/auth/clerk.go` verifies Clerk JWTs. Disposable `mnj_anon_…` tokens are hashed and looked up in Turso (`internal/db/session.go`).
- `ws-service/internal/hub/hub.go` keys Clerk sockets by Clerk user ID and disposable sockets by principal ID, matching Worker `ENTRY_CHANGED` targeting. Unifying the hub on principal ID for both doors is still later.
- `ws-service/cmd/server/main.go` reads inbound socket messages but does not implement query frames.
- `frontend/src/lib/realtime.ts` reconnects with a Clerk JWT or the stored disposable session token.

### Public and private data

- Public post routes return sanitized projections and must continue to exclude owner IDs and private fields.
- Current friend reads require a living grant and exclude public entries. Future inviter-only visibility, query frames, and memos need separate authorization and routing; none may leak through public routes or broadcasts.

## Iterative plan

Each phase should be shippable. Do not start the next phase’s product surface until the previous gate holds. Chat is last on purpose.

### A. Land the plumbing (landed)

Clerk via `identities`, Worker sessions, guest HTTP for testing, `payload`, empty `relationships`. Prefer random UUID owners (stop `principals.id = clerkUserId`) in this phase if it still fits. Apply live `db:migrate`. Keep GitHub/GitLab. Guest remains unnamed until B.

**Gate:** Clerk diary still works; guest can write on migrated Turso; tests green.

### B. Street names (replaces guest) — implemented

Unique `username` on `principals` (not a names table), password hash table, `kind=disposable|linked`, nullable `expires_at` (mint now+7d, then last activity + 7d), Generate at random + nickname/password login. New linked owners use a UUID. Remaining idle week is shown in the UI. Rate-limit create/login before this is on the public frontend. Linked users claim a recommended name from GitHub handle, real name, or email.

**Gate:** `bakaneko`/`owuowu` works; wrong password fails generically; GitHub cannot steal a living name.

### C. Export (implemented)

`GET` (or POST) archive of the caller’s entries and images. Zip with manifest. No secrets, no owner ids. Button on the signed-in diary for street and linked.

**Gate:** a street user with posts and a WebP can download them and open the files offline.

### D. Link and die (linking implemented)

Street → GitHub/GitLab upgrades the **same** owner through `POST /api/me/link`: the verified Clerk identity is added to the existing principal, its username and diary data stay, the seven-day expiry stops, password credentials are removed, and every disposable session is revoked. The request proves both the Clerk session and current disposable session. If the Clerk identity already belongs to another owner, linking is refused; diaries are never merged. **Delete on mention is live:** any lookup of an expired disposable owner 401s/404s (never “expired”) and burns everything under that name. Turso first, Blob after the response. Minting or claiming the same username burns the corpse then creates. Same `burnPrincipal` as account delete. Optional rare vacuum later for never-mentioned Blob; not required for v1. No Cloudflare cron. Export is implemented and remains mandatory when account linking or deletion changes.

**Gate:** tests confirm the same owner keeps posts, attachments, and grants; linking stops expiry and invalidates disposable sessions; an identity already linked elsewhere never merges; miss the week and the name is free; their remarks on other diaries are gone; public URLs 404.

### E. Street sockets

Gateway accepts Worker session (or a short-lived exchange). Hub keys by owner id. Street gets Live events. No OAuth.

**Gate:** Random creds user sees ENTRY_CHANGED without a GitHub login.

### F. Friends (implemented)

HTTP to add/remove a grant by **living username** is implemented for linked and disposable principals. A grant exposes all of the granter's non-public entries; there is no `visibility=friends` value. The authenticated friends feed and Own-feed UI use the grant, while public routes remain a public-only allowlist. Friend-specific realtime fanout is still deferred.

**Gate:** Alice lists Bob, Bob sees Alice’s non-public posts, reverse is false; expired disposable authors and their grants are cleaned up on mention.

### G. Queries

The word is **query**. WebSocket **only**. Frame is sender principal id, target principal id, payload (shape later). Authorize `(from, to)` with the friend grant. Gateway stamps sender from the socket, looks up the target in the in-memory hub, pumps if present. Miss: retry every **ten seconds** for **two minutes**, then drop; also pump on connect during that window. **Nothing is written back to the sender.** No Turso, no HTTP body, no Redis mailbox. The grace bag is cheap (one process, RAM, twelve lookups); do not invent a queue for it. See [`realtime-queries.md`](./realtime-queries.md).

**Gate:** two living, connected users can query; a reconnect within two minutes still lands; after that, gone; sender’s socket stays silent; public broadcast is not the path.

### H. Memos — after G, not instead

Worker-stored notes to a living username. Exportable. `burnPrincipal` deletes theirs. Door-rattled, if ever, is a system memo, not a query.

**Gate:** leave a note while the other is offline; they read it later; street death leaves holes, not stubs.

### Later / not this ladder

Invites as an alternate on-ramp, PWA/offline, turning off Clerk email (needs a new seed story), Blob TTL independent of account death, supporter as payment, Redis rate-limit if B shipped only to testing. Document actual deniability rather than claiming absolute anonymity.

## Test matrix

At minimum, future implementation should cover:

- Existing Clerk sign-in, diary CRUD, public posts, and realtime events remain unchanged.
- Anonymous login, logout, expiry, revocation, and token refresh.
- Persistent anonymous diary recovery and credential rotation.
- Display-name collisions do not expose another principal's data.
- Ephemeral data is deleted or retained according to the chosen policy.
- Invite expiry, single-use redemption, replay attempts, revocation, and rate limits.
- Inviter and invitee cannot access each other's diaries unless an explicit scoped grant exists.
- Private, friend-granted non-public, and public posts enforce the correct authorization; any future inviter-only or friends-only visibility remains separately tested.
- Public projections never contain owner IDs or private identity data.
- Queries are restricted to living friend grants, WebSocket only, and do not use public broadcast. Missing target retries every ten seconds for two minutes, then silent drop. Sender gets no reply. Reconnect after the grace shows no history.
- Clerk and anonymous tokens both work with the gateway after the token design is implemented.
- Empty-slate reset recreates the schema and seed data correctly.
- API, database ownership, and WebSocket routing use the same internal principal ID.
- Logs and error responses do not contain credentials, tokens, owner IDs, or query/memo bodies.

## Open decisions

1. Should ephemeral sessions be completely non-durable, or may they create temporary posts and attachments?
2. What happens to ephemeral data when the session expires?
3. Can an ephemeral user later claim or upgrade into a persistent anonymous diary?
4. How are anonymous credentials generated, shown, hashed, recovered, rotated, and revoked?
5. How are non-unique display names disambiguated without using them as identity or ownership keys?
6. How can users recover access or link Clerk later without unexpectedly merging diaries?
7. Does an invite create only an anonymous account, or does it also create a friend grant (and therefore query permission) or other scoped relationship?
8. Is inviter-only access one-directional? Can the invitee see the inviter's non-public posts, or only communicate with the inviter?
9. What does “communicate” mean: replies, comments, queries, memos, a shared feed, or something else? **Queries are WebSocket-only live 1:1. Memos are the persisted product.**
10. Must friendships be mutual and explicitly accepted by both users? **v1: no.** One-directional grants in `relationships`; mutual read is two rows.
11. What invite redemption and pairwise-relationship metadata is retained, and who can access it?
12. Which logs, analytics, and operational records are necessary, and how can they avoid creating a link between inviter and invitee?
13. Should queries be ephemeral or persisted, and how should history be recovered? **Ephemeral, WebSocket only. No history. Memos are the persisted product. See [`realtime-queries.md`](./realtime-queries.md).**
14. How does the gateway verify Worker-issued tokens for both Clerk and anonymous principals?
15. What retention and deletion policy applies to anonymous principals, invites, relationships, and memos? Queries have no stored body.
16. Should the principal ID or combined principal-ID/display-name label be exposed to other users, or remain internal? **Internal on HTTP, public posts, and export. Query frames carry sender and target principal ids.** See [`identity.md`](./identity.md) and [`realtime-queries.md`](./realtime-queries.md).
17. Is a Clerk sign-in a key to a durable diary, or only a way to start a throwaway session? **Linked is the durable diary. Disposable dies after seven days of inactivity unless linked. Export is mandatory. See [`accounts.md`](./accounts.md).**

## Suggested next step

Keep the chosen one-way grant semantics for current friends. Before future inviter-only, query, or memo work, update the permission matrix covering each principal type, relationship type, visibility level, communication capability, expiry behavior, and recovery path. Include cross-user tests for private, friend-granted non-public, public, and any future visibility or communication types before implementation begins.
