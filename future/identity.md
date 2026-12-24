# Identity lifetimes

Principal IDs are doing too many jobs. The current code treats one string as the diary owner, the Clerk subject, the friend-grant endpoint, the Blob key prefix, and the realtime routing key. Clerk principals currently *are* the Clerk user id. That puts a provider identifier on a pedestal and makes it look like a social handle.

It is not. A principal id should stay a server-side row key until we explicitly choose otherwise.

## Three different lifetimes

| Layer | What it is | Lifetime | Who may see it |
| --- | --- | --- | --- |
| Subject | How someone authenticates: Clerk user id, later a recovery secret | As long as that login method exists | Server only (`identities.subject`). Never on entries, grants, or HTTP |
| Owner | Who owns diary rows, attachments, Blob objects | As long as that diary exists | Server only (`owner_principal_id`). Random id, not the Clerk user id |
| Session | Proof of this browser/device visit | Hours to a year; revocable | Browser holds the token; server stores a hash |
| Persona / capability | What a friend grant or invite actually binds to | Can be shorter than the owner: invite-scoped, rotatable, or session-scoped | Server-side grant rows. Clients get a one-time invite, never the owner id |

Usernames are unique public handles. See [`accounts.md`](./accounts.md). They are not the owner id. Owner ids stay internal. The old “display names are non-unique labels” line is revoked.

Today guest login collapses owner + session into one durable-enough principal (lose the token, lose the diary). Clerk login collapses owner + subject into the Clerk user id. Friend grants currently point at the owner. Those shortcuts are convenient and they are the pedestal.

## Throwaway owners vs throwaway handles

SQLite cannot make an id "not identifying." If the same owner key sits on every post, image, grant, and Clerk mapping, anyone with the database can join the graph. Rotating the *name* of that key every login does not help unless the old rows are abandoned or rewritten.

**Rotating the diary owner on every login is amnesia, not deniability.** Posts, images, and grants either:

- follow the new id (then the owner was never throwaway; you just renamed it), or
- stay on the old id (then email login opens an empty diary and last week's friends cannot find you).

A boyscout who signs in with email should not get a new owner id "until next login" if we still mean "this is my diary." Email authentication of *this session* can be throwaway in the social sense without throwing away the notebook.

What *can* be a throwaway:

- The session token (already).
- A social persona / invite capability that friend grants bind to. Rotate it and old grants go dark; the diary stays.
- The whole workspace, if the product says so: this session is a new diary, and login does not restore the last one unless the user claims it.

Guest v1 is already that last option. Clerk v1 is the opposite. Those should be explicit product modes, not an accident of Clerk ids being stable.

## Recommendation

Do not mint a new diary owner on every Clerk login.

Do stop using the Clerk user id as `principals.id`. Even a durable owner should be a random id, with `identities.subject` holding the Clerk user id. Entries, Blob keys, and grants then do not print a vendor identifier. This is a no-regret fix while the principals migration is still unapplied.

Do not put owner ids in friend-facing HTTP. Grant-create looks up a living username. The grant table *references* owners internally so the feed stays an index lookup. Query frames are the exception: they route by sender and target principal id. If we later want friends to die when a persona rotates, grants should point at persona rows, not at the owner.

If we want email users to be as disposable as guests, say that as the product: Munjuttu sessions are workspaces; signing in does not restore a previous diary unless the user claims it. That is a coherent deniability story. It is also "the app forgets you," which fights ordinary diary expectations. Do not sneak it in by rotating `principals.id`.

## Current code (uncommitted guest slice)

- Clerk: `ensureClerkPrincipal` sets `principals.id = clerkUserId` and `identities.subject = clerkUserId`.
- Guest: random `principals.id`, session token in `localStorage`, one-year TTL.
- `relationships.from_principal_id` / `to_principal_id` are owner ids.
- Frontend still must not send or store owner ids on HTTP, public posts, or export. Query frames are the exception: they carry sender and target principal ids.

## Open

1. Is a Clerk sign-in a key to a durable diary, or only a way to start a session? **Linked GitHub/GitLab is the durable diary. Disposable dies after seven days of inactivity unless linked. See [`accounts.md`](./accounts.md).**
2. Should guest and Clerk workspaces have the same durability, or is guest the throwaway mode? **Guest becomes street: Random creds, unique name, week clock, hard delete. Export is mandatory.**
3. Do friend grants bind to the owner (survive persona rotation) or to a rotatable persona (go dark when it rotates)? **Bind to owner. Street death deletes grants, posts, files, and comments they authored anywhere. The username may be reused by a new owner afterward.**
4. When, if ever, is an owner id shown to a client? **Query frames:** sender principal id, target principal id, payload. That is the routing key; see [`realtime-queries.md`](./realtime-queries.md). **Everywhere else:** never. Grant-create, public posts, and export stay on living username. The UI still types a username; the socket frame does not.
