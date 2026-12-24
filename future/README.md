# Future: anonymous and invite-based accounts

> These documents are exploratory notes, not implementation commitments. They preserve design discussions for a later implementation pass; no anonymous account, invite, or chat feature is authorized by this directory.

## Documents

- [Anonymous diaries and ephemeral sessions](./anonymous-accounts.md) — persistent anonymous principals, temporary sessions, credentials, Worker-issued tokens, ownership, recovery, and privacy considerations.
- [Invites, relationships, and visibility](./invites-and-relationships.md) — invite flows, plausible deniability, identity linking versus social relationships, friend-only visibility, and inviter-only communication.
- [Realtime chat gateway](./realtime-chat.md) — the current `ws-service` role, a possible chat transport, authentication requirements, and the Worker API boundary.
- [Implementation notes and roadmap](./implementation-notes.md) — complexity estimates, current code touchpoints, phased implementation options, test matrix, and open decisions.

## Current baseline

The application currently has Clerk sign-up/login and diary posts with owner-scoped private data and sanitized public posts. It does not currently have anonymous accounts, invite redemption, friendship relationships, or chat.

The existing WebSocket gateway is a Clerk-authenticated Redis fan-out service for diary events. It is not a chat implementation.

## Privacy baseline

The discussions explore stronger anonymity and plausible deniability, but do not assume that “100% anonymous” or “100% deniable” can be guaranteed. IP addresses, device or browser metadata, timing, operational logs, and necessary server-side relationship records can still correlate activity. Any future implementation needs an explicit data-minimization and retention policy.
