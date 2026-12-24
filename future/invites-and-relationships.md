# Invites, relationships, and visibility

## Goal

Explore off-Clerk onboarding through short-lived invite links or PINs without turning every invite into access to the inviter's diary.

The desired starting point is:

- A logged-in user generates a short-lived invite.
- The invitee redeems it to create a separate anonymous account and an empty diary.
- The invitee does not automatically receive the inviter's entries, attachments, contacts, or identity.
- An invite may optionally represent a narrower relationship, such as permission to communicate with one specific inviter, rather than general friendship.

No invite or relationship implementation currently exists.

## Identity model

Each user has a unique internal principal ID and a separate, non-unique display name. The combined internal label can contain both, such as `5345435km4335m2k3_tmp1/"John Lennon"`, but it is not a credential. Invite and relationship records should reference the principal ID, while public or invitee-facing responses should use safe display projections rather than owner IDs unless the exposure decision changes.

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

The current application has no messaging or reply system. Communication and post visibility should be designed as separate permission axes rather than assumed to be the same thing.

## Inviter-only and pairwise communication

An invite may be more than account creation. A future invite could create a private, pairwise communication relationship between two pseudonymous principals.

Possible properties:

- The invitee sees only the inviter's pseudonym, not a Clerk ID or other owner identifier.
- The inviter sees only the invitee's pseudonym, unless the product explicitly chooses otherwise.
- The relationship grants communication with that one principal, not access to the inviter's diary or contacts.
- It does not imply general friendship, public visibility, or permission to interact with other users.
- Channel membership and message authorization must be checked server-side.
- A pairwise chat relationship necessarily requires a private server-side record linking the two principals. Deniability comes from hiding real identities and minimizing metadata, not from having no record at all.

A useful distinction is:

- **Post visibility:** who can read a diary post.
- **Communication permission:** who can send or receive messages or replies.
- **Identity linkage:** whether authentication methods belong to the same principal.

None of these should be inferred from another without an explicit product decision.

## Identity linking versus social linking

These concepts should remain separate:

- **Identity linking** answers whether two authentication methods belong to the same person. It requires verified ownership and may merge sessions or recovery methods, but should not silently merge diaries.
- **Social linking** answers whether two distinct principals may see or interact with each other's content. It does not merge their accounts or identities.

For example, a future userA and userB could be distinct principals with a friendship relationship. userB could then see userA's friends-only posts without userA becoming public and without merging their accounts.

Anonymous users need a persistent internal identity and a verified claim flow if friendships or other relationships are expected to survive session loss.

## Candidate visibility and authorization model

A future model could use an internal user ID, verified identity records, relationship records, and entry visibility. The Worker would authorize every read and message server-side.

Candidate visibility levels include:

- `private`: owner only.
- `inviter-only`: owner and a specifically authorized inviter relationship, if that grant is explicitly chosen.
- `friends`: owner and accepted mutual friends.
- `public`: the existing sanitized, unauthenticated public-post projection.

Friend-only and inviter-only posts must not leak through public routes. The frontend should receive safe author labels and post projections, not owner IDs or other private identity data.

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
- For pairwise chat, keep the required relationship record private and scoped, and separate it from public identity.
- Minimize identifying metadata in logs, analytics, Sentry, and other operational records.

Application-level separation can be enforced directly. Absolute unlinkability against someone with operator or log access is a stronger guarantee and requires a separate logging and retention design.

## Possible logical data model

A future implementation might need records resembling:

- principals and verified identities.
- invites with inviter, expiry, redemption state, and an optional scope.
- relationships with two principals, a type, direction, and status.
- entries with an owner principal and visibility.
- future chat channels and messages tied to an authorized relationship.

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
- Careful logging that does not record invite codes, session tokens, or message bodies.

## Open decisions

1. Does an invite create only an anonymous account, or does it also create a pairwise chat or other scoped relationship?
2. Is inviter-only access one-directional? Can the invitee see the inviter's non-public posts, or only communicate with the inviter?
3. What does “communicate” mean: replies, comments, messages, a shared feed, or something else?
4. Must friendships be mutual and explicitly accepted by both users?
5. Can an invitee recover access or link Clerk later without unexpectedly merging diaries?
6. What invite redemption and pairwise-relationship metadata is retained, and who can access it?
7. Which logs, analytics, and operational records are necessary, and how can they avoid creating a link between inviter and invitee?
8. Should invites be revocable after redemption, and what happens to existing relationships or messages?
9. How are anonymous and invited users prevented from abusing public sharing or discovering one another?
