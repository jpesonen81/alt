# Invites, relationships, and visibility

## Goal

Explore off-Clerk onboarding through short-lived invite links or PINs without turning every invite into access to the inviter's diary.

The desired starting point is:

- A logged-in user generates a short-lived invite.
- The invitee redeems it to create a separate anonymous account and an empty diary.
- The invitee does not automatically receive the inviter's entries, attachments, contacts, or identity.
- An invite may optionally represent a narrower relationship, such as permission to communicate with one specific inviter, rather than general friendship.

Invite redemption is still future. One-way friend grants, their HTTP routes, and the Own-feed UI are implemented; they use the existing `private`/`public` visibility values.

## Identity model

Each user has a unique internal owner id and a separate, non-unique display name. The combined internal label can contain both, such as `5345435km4335m2k3_tmp1/"John Lennon"`, but it is not a credential. See [`identity.md`](./identity.md). Invite and relationship records may reference owner ids *inside Turso* so the feed query stays indexed; they must not be the thing a client types, stores, or shows. Friend-facing creation is a capability (invite), not "here is my principal id." Public or invitee-facing responses stay safe display projections.

## Account-only invite flow

A minimal account-only flow could be:

1. An authenticated user requests an invite from the Worker API.
2. The Worker creates a high-entropy, short-lived, single-use invite and returns it to that user.
3. The invitee submits the invite through a public redemption endpoint.
4. The Worker validates expiry, redemption state, and rate limits, then atomically consumes the invite.
5. The Worker creates a new anonymous principal and, if persistent diaries are enabled, an empty separate diary.
6. The Worker issues a short-lived session token or other verified session credential to the invitee.
7. Subsequent requests use that session; the invite is not a reusable login password.

Important boundaries:

- Redemption must be atomic so two requests cannot redeem the same invite twice.
- The invite should expire and be single-use.
- Redemption needs rate limiting and anti-abuse controls.
- The response to the invitee should not include the inviter's Clerk ID, owner ID, private entries, or other identity data.
- Account-only redemption should not automatically create a friendship or other social-graph edge.
- If deniability matters, consider whether redemption status can be stored without a persistent inviter-to-invitee mapping.

## Relationship options

These are candidate models, not decisions:

| Model | Invitee's diary | Invitee can see inviter's non-public posts | Invitee can communicate with others |
| --- | --- | --- | --- |
| Account invite only | Separate and empty | No | No |
| Inviter-only connection | Separate and empty | Only with an explicit, scoped grant | Inviter only |
| Mutual friendship | Separate and distinct | Friends-only posts after mutual acceptance | Depends on the communication policy |
| Public post | Existing account remains distinct | Public through the public-post route | Not implied |

The current application has no query, memo, or reply system. Query permission, memo permission, and post visibility should be designed as separate axes rather than assumed to be the same thing.

## v1 friend grants (chosen)

v1 friendship is **asymmetric**. Putting someone on your list grants them read access to all of your non-public posts (`private`; there is no separate `friends` visibility). It does not subscribe you to theirs. They see your non-public posts only if you listed them; you see theirs only if they listed you.

That is an allowlist of readers, not Facebook-style mutual friendship and not a follow graph. English "friend" implies reciprocity, so keep the product copy honest later; the database row is a one-way grant.

```text
Alice lists Bob  ->  Bob may read Alice's non-public posts
Bob lists Alice  ->  Alice may read Bob's non-public posts
Either edge can exist without the other
```

Do **not** store that list as a JSON array of IDs on `principals.payload` (or any other TEXT column). SQLite has no array type. A JSON array is writable, and `json_each` can query it, but the feed query is a reverse lookup: "which owners listed me?" An array on the granter is cheap for "who did I grant?" and expensive for "who granted me?" Concurrent add/remove is a read-modify-write race. There is no foreign key, uniqueness, or index on membership. `payload` stays a bag for unrelated user JSON.

Store one row per grant:

```sql
CREATE TABLE relationships (
  id TEXT PRIMARY KEY,
  from_principal_id TEXT NOT NULL REFERENCES principals(id), -- granter, owns the list
  to_principal_id TEXT NOT NULL REFERENCES principals(id),   -- allowed reader
  kind TEXT NOT NULL, -- 'friend' for this grant
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX idx_relationships_from_to_kind
  ON relationships (from_principal_id, to_principal_id, kind);
CREATE INDEX idx_relationships_to_kind
  ON relationships (to_principal_id, kind);
```

`idx_relationships_to_kind` is the feed index: the friend feed reads entries with `visibility != 'public'` when a `kind = 'friend'` row has `to_principal_id = me`. `kind` keeps later memo or invite-only grants off this index. Queries use the living `friend` grant and never get their own table. The query frame is sender principal id, target principal id, payload; see [`realtime-queries.md`](./realtime-queries.md).

The `relationships` table is in `api/src/db/schema.ts` and [`turso/drizzle/20261224163040_relationships/`](../turso/drizzle/20261224163040_relationships/) and now backs the friend HTTP routes and Friends dialog. Entry writes still accept only `private` and `public`; there is no `visibility = 'friends'` value. Public post routes remain public-only, and friend reads require a living grant. Invite redemption is not implemented.

How a grant is created: look up a **living** unique username, write owner ids only inside Turso. See [`accounts.md`](./accounts.md). Street death deletes grants in both directions, plus that user’s comments on other people’s posts, and frees the name; a later `bakaneko` is a different owner. Do not leave deleted-user stubs. Invites remain useful for first contact without a typed name. The frontend must not send or store owner ids on HTTP. Query frames are the exception (sender and target principal ids). Reject `from = to`. Mutual friendship, pending requests, and block lists stay later.

The grant table pointing at owner ids does not make those ids social handles. If friend access should die when a persona rotates, grants should point at a persona/capability row instead; rotating `principals.id` on login is the wrong lever.

## Inviter-only and pairwise communication

An invite may be more than account creation. A future invite could create a private, pairwise communication relationship between two pseudonymous principals.

Possible properties:

- The invitee sees only the inviter's pseudonym, not a Clerk ID or other owner identifier.
- The inviter sees only the invitee's pseudonym, unless the product explicitly chooses otherwise.
- The relationship grants communication with that one principal, not access to the inviter's diary or contacts.
- It does not imply general friendship, public visibility, or permission to interact with other users.
- Query authorization must be checked server-side against the living grant. Queries are WebSocket frames; they do not create a second relationship row.
- A friend grant (or a later invite-scoped grant) is already a private server-side record linking two principals. Deniability comes from hiding real identities and minimizing metadata, not from having no record at all.

A useful distinction is:

- **Post visibility:** who can read a diary post.
- **Query permission:** who may send WebSocket-only live 1:1 frames while both sockets are up. See [`realtime-queries.md`](./realtime-queries.md).
- **Memo permission:** who may leave a persisted note. Separate product, later ladder rung.
- **Identity linkage:** whether authentication methods belong to the same principal.

None of these should be inferred from another without an explicit product decision.

## Identity linking versus social linking

These concepts should remain separate:

- **Identity linking** answers whether two authentication methods belong to the same person. It requires verified ownership and may merge sessions or recovery methods, but should not silently merge diaries.
- **Social linking** answers whether two distinct principals may see or interact with each other's content. It does not merge their accounts or identities.

For example, userA and userB can be distinct principals with a one-way friendship grant. userB can then see userA's non-public posts without userA becoming public or their accounts being merged.

Anonymous users need a persistent internal identity and a verified claim flow if friendships or other relationships are expected to survive session loss.

## Candidate visibility and authorization model

A future model could use an internal user ID, verified identity records, relationship records, and entry visibility. The Worker would authorize every read and memo server-side. Query frames are authorized on the gateway against the living grant, never stored.

Candidate visibility levels include:

- `private`: owner only.
- `inviter-only`: owner and a specifically authorized inviter relationship, if that grant is explicitly chosen.
- `friends`: a candidate future visibility value, not used by the current friend grants. Current grants read all non-public entries instead.
- `public`: the existing sanitized, unauthenticated public-post projection, plus optional `username` when the author opts in on that post (default off).

Any future friends-only or inviter-only posts must not leak through public routes. Current friend-granted reads are limited to non-public entries and never use public routes. Public `username` is the living handle, never an owner id. Friend-granted responses may show the living username to the granted reader.

Possible relationship states to evaluate:

- pending invitation or friend request.
- accepted mutual friendship.
- revoked or blocked relationship.
- expiring inviter-only communication grant.
- one-directional follow versus mutual friendship; these have different privacy semantics.

## Privacy and plausible deniability

A separate diary alone does not provide deniability if invite records permanently connect the inviter and invitee.

To preserve the intended boundary:

- Do not put the inviter ID on the invitee's identity, session, entries, attachments, or public posts.
- Do not automatically create a friendship or other social-graph edge when an account-only invite is redeemed.
- Do not return the inviter's identity or private data to the invitee.
- Consider storing only invite redemption status, without a persistent inviter-to-invitee mapping, for account-only invites.
- For queries, keep the friend grant private and scoped, and separate it from public identity. Do not add a query-channel table.
- Minimize identifying metadata in logs, analytics, Sentry, and other operational records.

Application-level separation can be enforced directly. Absolute unlinkability against someone with operator or log access is a stronger guarantee and requires a separate logging and retention design.

## Possible logical data model

A future implementation might need records resembling:

- principals and verified identities.
- invites with inviter, expiry, redemption state, and an optional scope.
- relationships with two principals, a type, direction, and status.
- entries with an owner principal and visibility.
- later memos tied to an authorized relationship. Queries have no Turso table.

This is not a proposed schema. Before choosing tables, evaluate:

- Whether inviter and invitee IDs must be stored together.
- Whether redemption status can be retained without identifying the invitee.
- How relationship revocation and expiry are enforced.
- How anonymous account recovery and later identity linking affect existing relationships.
- What logs and operational records would recreate the linkage that the product wants to avoid.

## Abuse and security considerations

Invite systems need controls beyond authentication:

- Rate limits on invite creation and redemption.
- High-entropy invite values rather than guessable short numeric codes.
- If a numeric PIN is used for usability, treat it as a single-use, expiring invite with strict attempt limits, never as a reusable login.
- Atomic redemption and replay protection.
- Revocation of unused invites.
- Limits on invite creation per user and per time period.
- Protection against using invites to spam, harass, or enumerate users.
- Safe error responses that do not reveal whether an invite or account exists.
- Careful logging that does not record invite codes, session tokens, or query/memo bodies.

## Open decisions

1. Does an invite create only an anonymous account, or does it also create a friend grant (and therefore query permission) or other scoped relationship?
2. Is inviter-only access one-directional? Can the invitee see the inviter's non-public posts, or only query / memo the inviter?
3. What does “communicate” mean: replies, comments, queries, memos, a shared feed, or something else? **Queries are WebSocket-only live 1:1. Memos are the persisted product.**
4. Must friendships be mutual and explicitly accepted by both users? **v1: no.** A friend grant is one-directional. Mutual read access is two independent rows. No accept/pending state in this slice.
5. Can an invitee recover access or link Clerk later without unexpectedly merging diaries?
6. What invite redemption and pairwise-relationship metadata is retained, and who can access it?
7. Which logs, analytics, and operational records are necessary, and how can they avoid creating a link between inviter and invitee?
8. Should invites be revocable after redemption, and what happens to existing relationships or memos? Queries have no stored body; revoke the grant and drop the socket.
9. How are anonymous and invited users prevented from abusing public sharing or discovering one another?
