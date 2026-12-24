# Implementation notes and roadmap

## Status

This is a future design area. The user explicitly deferred implementation of anonymous diaries, ephemeral anonymous sessions, off-Clerk invites, and chat. These notes are for a later design and implementation pass.

## Complexity estimate

| Scope | Relative complexity | Why |
| --- | --- | --- |
| Ephemeral anonymous session with a short-lived Worker token | Moderate | New session endpoints, token lifecycle, generalized auth middleware, frontend token flow, and gateway token verification |
| Persistent anonymous diary | Moderate–high | Durable principal and credential model, recovery, generic ownership, owner-scoped data, attachments, and realtime behavior |
| Invite generation and redemption | Moderate | Invite storage, expiry, atomic single-use redemption, rate limiting, pseudonymous responses, and privacy metadata |
| Pairwise chat over `ws-service` | High | Channel authorization, anonymous gateway authentication, routing, optional persistence/history, and frontend UI |

The largest hidden cost is not token generation. It is making authentication, ownership, realtime routing, and privacy work together across the Worker, database, frontend, and gateway.

## Current code touchpoints

### Worker authentication

- `api/src/middleware/auth.ts` currently exposes `requireClerkAuth` and sets `clerkUserId` and optionally `clerkSessionId`.
- `api/src/index.ts` applies Clerk authentication to every non-public `/api/*` route. Public post reads are the exception.
- Routes currently rely on Clerk-derived identity. A future auth abstraction needs a principal type and a generic owner ID while preserving Clerk behavior.

### Ownership and persistence

- `api/src/db/schema.ts` currently defines `entries.clerkUserId` and `attachments.clerkUserId` as required columns.
- Persistent anonymous diaries need a generic owner principal. The database is currently empty and will be reset, so a clean generic schema can be introduced without a backfill.
- Ephemeral sessions that create no durable data may avoid some ownership changes.

### Frontend authentication

- `frontend/src/lib/api.ts` currently accepts a token provider documented as returning a fresh Clerk session token.
- The sign-in UI and session persistence need an anonymous login flow, credential handling, expiry handling, and logout behavior.
- The frontend must never send or store a Clerk user ID or other owner ID. Anonymous display names must remain labels only.

### Realtime gateway

- `ws-service/internal/auth/clerk.go` verifies Clerk JWTs only.
- `ws-service/internal/hub/hub.go` currently keys connections by Clerk user ID. The target is the same internal principal ID used by the API and database.
- `ws-service/cmd/server/main.go` reads inbound socket messages but does not implement chat commands.
- `frontend/src/lib/realtime.ts` obtains tokens and reconnects, but its token provider currently assumes Clerk sessions.
- Anonymous sessions need a verified token exchange and a gateway validation strategy before realtime access can work.

### Public and private data

- Public post routes return sanitized projections and must continue to exclude owner IDs and private fields.
- Future friends-only, inviter-only, and chat data need separate authorization and routing; they must not leak through public routes or broadcasts.

## Recommended implementation phases

### Phase 0: product decisions

Before schema or API work, decide:

- Whether ephemeral sessions are completely non-durable or may create temporary data.
- Whether persistent anonymous diaries need credential recovery and later Clerk linking.
- Whether an invite creates only an account or also a scoped relationship.
- What visibility and communication permissions each relationship grants.
- Whether chat is ephemeral or persisted.
- What privacy, retention, and logging guarantees are required.

### Phase 1: general authentication abstraction

- Introduce a principal/session abstraction that supports Clerk and non-Clerk authentication.
- Preserve existing Clerk routes and behavior.
- Define short-lived token format, expiry, revocation, and validation.
- Decide how `ws-service` will validate Worker-issued tokens.
- Add tests proving existing Clerk flows remain unchanged.

### Phase 2: ephemeral anonymous sessions

- Add Worker-generated anonymous session creation and login.
- Add short-lived opaque tokens or another explicitly chosen token design.
- Define expiry, logout, revocation, and temporary-data behavior.
- Add frontend anonymous sign-in and token handling.
- Add gateway support only after the token validation design is settled.

### Phase 3: persistent anonymous diaries

- Add durable anonymous principals and protected credentials.
- Add non-unique display names as labels only; they may be user-chosen or generated.
- Define generic principal ownership directly in the clean schema; no legacy backfill is needed under the current empty-slate assumption.
- Add recovery, rotation, revocation, and optional verified account linking.
- Test ownership isolation for entries, attachments, public projections, and realtime events.

### Phase 4: invites and relationships

- Add invite creation, expiry, atomic redemption, revocation, and rate limits.
- Add account-only invite redemption first.
- Add explicit relationship and friendship models only after consent and privacy semantics are settled.
- Add inviter-only or pairwise permissions as separate scoped grants, not implicit friendship.

### Phase 5: realtime chat

- Define chat channels, messages, membership, and event schemas.
- Implement Worker-side authorization and optional persistence.
- Extend the gateway with channel-aware routing and anonymous token verification.
- Add frontend chat UI only after the permission matrix and privacy behavior are tested.

### Phase 6: privacy and operations hardening

- Review logs, analytics, Sentry, IP/device metadata, retention, and deletion.
- Test replay, expiry, revocation, collision, and cross-user cases.
- Document the actual deniability and recovery guarantees rather than claiming absolute anonymity.

## Test matrix

At minimum, future implementation should cover:

- Existing Clerk sign-in, diary CRUD, public posts, and realtime events remain unchanged.
- Anonymous login, logout, expiry, revocation, and token refresh.
- Persistent anonymous diary recovery and credential rotation.
- Display-name collisions do not expose another principal's data.
- Ephemeral data is deleted or retained according to the chosen policy.
- Invite expiry, single-use redemption, replay attempts, revocation, and rate limits.
- Inviter and invitee cannot access each other's diaries unless an explicit scoped grant exists.
- Private, inviter-only, friends-only, and public posts enforce the correct authorization.
- Public projections never contain owner IDs or private identity data.
- Pairwise chat is restricted to authorized channel members and does not use public broadcast.
- Clerk and anonymous tokens both work with the gateway after the token design is implemented.
- Empty-slate reset recreates the schema and seed data correctly.
- API, database ownership, and WebSocket routing use the same internal principal ID.
- Logs and error responses do not contain credentials, tokens, owner IDs, or message bodies.

## Open decisions

1. Should ephemeral sessions be completely non-durable, or may they create temporary posts and attachments?
2. What happens to ephemeral data when the session expires?
3. Can an ephemeral user later claim or upgrade into a persistent anonymous diary?
4. How are anonymous credentials generated, shown, hashed, recovered, rotated, and revoked?
5. How are non-unique display names disambiguated without using them as identity or ownership keys?
6. How can users recover access or link Clerk later without unexpectedly merging diaries?
7. Does an invite create only an anonymous account, or does it also create a pairwise chat or other scoped relationship?
8. Is inviter-only access one-directional? Can the invitee see the inviter's non-public posts, or only communicate with the inviter?
9. What does “communicate” mean: replies, comments, messages, a shared feed, or something else?
10. Must friendships be mutual and explicitly accepted by both users?
11. What invite redemption and pairwise-relationship metadata is retained, and who can access it?
12. Which logs, analytics, and operational records are necessary, and how can they avoid creating a link between inviter and invitee?
13. Should chat messages be ephemeral or persisted, and how should history be recovered?
14. How does the gateway verify Worker-issued tokens for both Clerk and anonymous principals?
15. What retention and deletion policy applies to anonymous principals, invites, relationships, and messages?
16. Should the principal ID or combined principal-ID/display-name label be exposed to other users, or remain internal?

## Suggested next step

Choose the product semantics before choosing the schema. A useful first artifact is a permission matrix covering each principal type, relationship type, visibility level, communication capability, expiry behavior, and recovery path. Include cross-user tests for private, inviter-only, friends-only, public, and pairwise chat data before implementation begins.
