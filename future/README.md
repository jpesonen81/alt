# Future design notes

> These documents are mostly exploratory, but street vs linked accounts and the iterative ladder in [`implementation-notes.md`](./implementation-notes.md) are the working plan. Invites, queries, memos, PWA, and offline sync are still later phases, not the next commit.

**Vocabulary:** **query** is WebSocket-only live 1:1 (IRC sense). **Memo** is a persisted note. Do not call a query a chat, DM, or message.

## Smoke check for these notes

Open each linked design note, confirm future proposals are labeled separately from the current baseline, and check that examples contain no real credentials or owner IDs. When a design is implemented, update the owning service README too.

## Documents

- [Anonymous diaries and ephemeral sessions](./anonymous-accounts.md) — persistent anonymous principals, temporary sessions, credentials, Worker-issued tokens, ownership, recovery, and privacy considerations.
- [Identity lifetimes](./identity.md) — owner vs subject vs session vs friend-facing capability; why rotating the diary owner every login is amnesia, not deniability.
- [Street names and set-in-stone users](./accounts.md) — 7-day street usernames vs linked GitHub/GitLab diaries, mandatory export, no email.
- [Invites, relationships, and visibility](./invites-and-relationships.md) — invite flows, plausible deniability, identity linking versus social relationships, implemented one-way friend grants, and future inviter-only communication.
- [Realtime: queries and the gateway](./realtime-queries.md) — **query** = WebSocket-only live 1:1; frame is sender principal id, target principal id, payload (shape later); **memo** = persisted note later.
- [WebSocket gateway runtime and image](./WS.md) — leftover `ws-service` cost on one Render process (Turso session cache, combined lookup, pool, write queue) and Docker/CI rebuilds; not query product rules.
- [Offline mode](./OFFLINE.md) — airplane-mode writing (PWA shell, last snapshot, outbox/replay), Clerk and image constraints, and why this waits on UI work.
- [Implementation notes and roadmap](./implementation-notes.md) — closed decisions, iterative phases A–H, current code touchpoints, test matrix, and remaining open questions.

## Working design assumptions

- For future schema experiments, assume a clean development database unless an operator explicitly approves a migration or backfill. Do not reset live rows or design around preserving them without checking the current Turso state.
- Do not treat one principal id as subject, diary owner, friend handle, and realtime key. Lifetimes are in [`identity.md`](./identity.md).
- Diary ownership and WebSocket routing may share a server-side owner id. Clerk user ids and friend-facing capabilities must not be that id.
- A user identity contains a unique owner id (server-only) and a unique username (public handle). See [`accounts.md`](./accounts.md). The owner id is not a credential and is not shown to other users.

## Current baseline

The application has Clerk GitHub/GitLab sign-in, Worker disposable username+password (Random creds), diary posts with owner-scoped private data and sanitized public posts, one-way friend grants for linked and disposable principals, and a live Chat POC. Street names live on `principals.username`; hashes are `password_credentials`. Street-name migrations are versioned in `turso/drizzle/`; check `npm run db:status` in `turso/` and apply pending versions before disposable sessions rely on them. A grant from Alice to Bob lets Bob read all of Alice's non-public entries; the reverse requires a separate grant. The Own feed includes incoming friends' non-public entries. Invite redemption, friend-specific realtime fanout, future queries, memos, a PWA, and offline sync are still later.

The existing WebSocket gateway is a Redis fan-out service for diary events and an in-memory Chat POC with explicit channel joins. It authenticates Clerk JWTs and hashed disposable sessions. It is not the future query implementation. Runtime and image leftovers are in [`WS.md`](./WS.md). The diary Offline status means the browser is disconnected from the network; it does not mean the diary is cached for offline use.

## Privacy baseline

The discussions explore stronger anonymity and plausible deniability, but do not assume that “100% anonymous” or “100% deniable” can be guaranteed. IP addresses, device or browser metadata, timing, operational logs, and necessary server-side relationship records can still correlate activity. Any future implementation needs an explicit data-minimization and retention policy.
