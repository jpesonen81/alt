# Street names and set-in-stone users

Two account classes, one unique name while it lives, no email.

Owner ids stay internal. The **username is the public handle**. Street is a week-long scratch pad. Linked is the diary. **Export is not optional.**

## The two doors

| | Street | Linked |
| --- | --- | --- |
| How you get in | Username + password on the Worker | Clerk GitHub or GitLab |
| Name | Unique while the account lives, then freed | Unique, kept |
| Owner lifetime | Dies after **seven days of inactivity** | Until the user deletes it |
| Data | Everything under that owner, then **hard-deleted** (posts, files, grants, comments they left on others, later types) | Kept until they delete the account |
| Recovery | Password until expiry. After that, gone unless you exported or linked | OAuth |
| Quota / abuse | Tight | Looser files |
| Label | None. The UI should say it expires | **Linked**, not “supporter”. GitHub is not payment |

Crack-dealer throwaway means the *account* dies after it sits unused. If you want to write and keep a diary, you get a linked account. Linking while it still lives keeps the owner and everything on it. Miss that and go idle for a week: the server deletes **everything under that name**, and only a download you already took remains.

Street death is total, not “their diary only.” The sweeper removes the principal and every row that points at it: entries, attachments, Blob objects, sessions, identities, password hashes, friend grants in either direction, and **comments (or later memos) they authored on other people’s posts**. Queries are never stored, so street death only drops the socket. Other people’s posts stay; the street user’s remarks on them vanish. Do not leave “deleted user” stubs: the name is about to be reusable, and a stub would be a ghost or a lie. Threads on linked diaries may gain holes. That is the cost of a throwaway mouth.

The seven days are a **clock from last activity**, not from creation. Using the diary (sign-in or a write) pushes `expires_at` forward by seven days. Idle for a week and the account dies. Someone who keeps using a disposable nickname can keep that diary; that is the point.

## Export (categorical)

Every signed-in user can download **all of their stuff**: entries, images, and whatever we add later (memos, grants they made, etc.). Queries have nothing to export. Street and linked. Not a roadmap item. Not “if we have time.”

- Visible in the signed-in UI, not buried. Street should shove it in your face as expiry approaches.
- One archive (zip is fine). Text as JSON or Markdown plus a manifest. Images as the real WebP files, not Blob keys or Worker URLs that will 404.
- Include future types by extending the manifest. Old clients can ignore unknown folders. Do not require a format bump that drops old entries.
- Never put passwords, password hashes, session tokens, Clerk ids, Blob tokens, or `owner_principal_id` in the archive. Username and entry timestamps are fine.
- Export is a read of *your* rows. It is not a backup we keep. After a street owner dies, we cannot restore from our side.
- Linked users get the same button. Deleting a linked account should offer the archive first.

A street week without a working export is a trap. Mention-burn shipped on `feat/data-defs` before download; export remains mandatory and is still missing.

## Public username (optional)

A public post **may** show the author’s living username. It is opt-in per post, default off. Unsigned graffiti stays the default; signing is a choice.

`PublicPost` grows an optional `username` (string or omitted/null). It still never includes `ownerPrincipalId`, Clerk ids, or street passwords. Friends-only reads can show the username to people on the grant list; that is not the public allowlist.

Look up the name at **read** time from the living principal. v1 has no rename. Street death deletes the post, so a recycled `bakaneko` does not inherit old public attributions.

Unpublish and street expiry both make the public route 404, name and all.

## Login screen

Keep username and password fields. They are **street login**, not Clerk.

- `bakaneko` / `owuowu` gets in.
- **Every login miss is the same `401` with `invalid username or password`.** That includes: name never existed, living `bakaneko` / `wrongpass`, expired `bakaneko` with the right password, expired with the wrong one. Do not 404 on the session endpoint. Do not say “expired,” “unknown user,” or “wrong password.”
- Living + wrong password: **do not burn.** Guessing `owuowu` must not be a delete button.
- Expired + any password: **401 and burn.** The week is over; they should have exported. The attacker who types `bakaneko` / `nope` after death also triggers the cascade. That is fine — the account was already a corpse.
- Hash even when the name is missing (dummy verify) so timing does not leak that `bakaneko` lives. Rate-limit by IP and by username.

Friend lookup and public author resolve can **404**; those are “this person is not here,” not a login. After a burn they 404 like a name that never existed. If login returned 401 and lookup returned 404 for the same living-wrong-pass vs expired split, a probe would learn which names are alive. Login stays 401. Lookups of a **living** username for grants can still 404 for “no such user” vs 200 for found — that enumerates by design once we have a grant-by-name API. Login must not.
- **Random creds** mints a unique name plus a high-entropy password, signs you in, and shows both once. That button *is* “Continue without an account.”
- GitHub / GitLab beside that. No email code, no `/sign-up` email, no Google.
- Street UI must show remaining time and **Download** / **Keep this diary** (GitHub/GitLab).

Do not put street passwords through Clerk. The Worker already issues guest sessions; street accounts are that path with a name, a hashed password, and death after seven days of inactivity. Clerk is OAuth only.

Do not treat password sharing as a feature. Two mouths, two names.

## Unique names, not forever names

Usernames are unique **among living accounts**. GitHub cannot take `bakaneko` while that street row is alive. After the street owner is deleted, `bakaneko` is free. A later `bakaneko` is a new owner. Friend grants, public posts, and image URLs from the dead row must already be gone, or the new bearer inherits a ghost.

Linked names stay taken until that user deletes the account (export first). v1: no rename.

Exact-name lookup still enumerates living names unless errors are generic. Generated names (`misty-mink-14`) exist so Random creds does not retry forever; user-chosen names are allowed at create.

Store `username` as a real unique column on `principals`, not inside `payload`.

## Files

Street files die with the account (≤ 7 days) and should be capped harder than linked (1×2 MiB, or none, is still defensible). Linked files live with the diary; a longer-than-street TTL is optional later, not a second clock that deletes a real diary’s pictures.

There is no Blob GC yet. Street expiry is also a lie until a sweeper deletes Turso rows **and** Blob objects. Public image routes 404 once the parent is gone.

## Sessions

Street session can be shorter than Clerk’s. Do not make it five minutes; compose will die. A day, with `localStorage` holding the current session, is enough. Expiry of the *account* is the week clock, independent of the session.

Random creds without create/login rate limits is a bot farm. Do not open that door on the public internet until limits exist.

## OAuth is not required for sockets or queries

Street credentials already mint a Worker session. HTTP diary CRUD does not need GitHub. Neither do WebSockets.

The gateway today verifies **Clerk JWTs only**. That is an implementation leftover, not a law of physics. Queries and live diary events need a socket the gateway trusts, keyed by the same owner id the Worker already knows. A street user presents the Worker session (or a short-lived gateway token the Worker issued after checking the password). Linked users can keep presenting a Clerk JWT, or both doors can exchange for the same Worker-issued socket token so `ws-service` has one verifier.

Do not send the street password, the long-lived random-creds secret, or a Clerk refresh token as the WebSocket password. Do not put OAuth in front of queries “because sockets.” GitHub stays the *keep this diary* door, not the *may query* door. Queries are WebSocket only; see [`realtime-queries.md`](./realtime-queries.md).

The work is real: generalize the hub from Clerk user id to owner id, and teach the gateway one extra token check. It is still smaller than forcing every `bakaneko` through OAuth to say hello.

## Linked is the real diary

GitHub/GitLab is how you keep the notebook. Call it **linked**. Save **supporter** for actual payment.

Upgrade: street `bakaneko` clicks GitHub before death. Worker attaches `identities.provider = clerk` to the **same** owner, `kind` becomes `linked`, the week clock stops, name stays, export still works. If that GitHub subject is already linked to another owner: refuse, do not merge.

Miss the window, then sign in with GitHub: that is a **new** empty linked diary, plus whatever zip you downloaded. We do not scrape dead street rows back onto a Clerk user.

## Passwords

- Store only a password hash. Never the password, never in logs, never in `payload`, never in the export zip.
- Random creds: show once, copyable.
- User-chosen: minimum length; no email reset. The screen should say the account dies after a week unused unless they link.
- Worker-safe KDF (WebCrypto PBKDF2 is the honest POC). Per-row salt.

## Schema sketch (not applied)

Yes: **`expires_at` on principals**, nullable.

```text
principals.username     TEXT NOT NULL UNIQUE   -- among living rows
principals.kind         'street' | 'linked'    -- auth/quota, not the death clock
principals.created_at   TEXT NOT NULL
principals.expires_at   TEXT                   -- disposable: last activity + 7d; linked: NULL
identities              street: provider='password', subject=username
                        linked: provider='clerk', subject=clerk user id
password hashes         their own table
```

Do not derive death as `created_at + 7d` in the sweeper. Stamp `expires_at` at mint as now+7d, then refresh it to now+7d on activity (sign-in or a diary write). Linked (and disposable that linked in time) store `NULL`. Sweeper: `WHERE expires_at IS NOT NULL AND expires_at <= now`. Index that column.

`kind` stays about the door and quotas. `expires_at` is the warrant. Linking sets `kind=linked` and `expires_at=NULL`. Do not put this in `payload`. Session rows already have their own `expires_at`; that is the login, not the account.

Owner id remains a random UUID. Stop using the Clerk user id as `principals.id`.

Street death is a hard delete of the owner and **every artifact under that name**, including comments on other people’s posts. Then the unique name is free. New tables must have an owner (or author) column the sweeper can cascade. Do not invent types that survive street death.

`relationships` still stores owner ids. Create-grant looks up a **living** username.

## Sweeps (delete on mention)

Primary janitor: **the next request that mentions an expired street owner burns them**, then answers as if they never existed.

“Mention” means any lookup that would have used that living name or owner: street login, Random creds / register taking the same username, friend-grant lookup, public post author resolve, comment-author resolve, session auth whose `expires_at` is past. Linked owners (`expires_at` NULL) are never burned this way.

Response: **401** on street login (same body as a bad password). **404** on person lookups (grant, public author, comments). Never “expired.” Do not wait for Blob. Order:

1. If `expires_at <= now`, start `burnPrincipal` (idempotent).
2. **Turso first** — total cascade, including comments on other people’s posts — so the unique name is free and public reads 404.
3. Return 404/401 on the original request.
4. Best-effort Blob + Redis unpublish **after** the response (Worker `waitUntil`, or a fire-and-forget the client does not see).

Taking a name is a mention: minting `bakaneko` while a corpse still holds it **burns the corpse, then creates**. That is how names recycle without a timer process.

Two requests mentioning the same corpse at once must both survive: deletes are “if still there.” Never burn a living row because someone typed the name.

Holes this does **not** fill until something mentions them: a dead street user with only private unread posts, never commented, never granted, nobody retries the name — Blob bytes and a reserved unique row sit until then. Accept that for v1, or add a **rare** Render cron later as a vacuum, not the clock. No Cloudflare Cron Trigger. No hourly Render janitor required for the week to mean something on any path that actually touches the name.

`burnPrincipal` is the same function as “delete my account.” Tests: expire a row, GET something that mentions it, 404, row gone, a later mint of that username succeeds.

## What this does to the uncommitted guest slice

**Random creds** should replace **Continue without an account**. An unnamed year-long `mnj_anon_` token is the wrong third class: no name, no week clock, no export.

Demo sign-in without Clerk can stay mock until street login talks to the Worker.

Clerk email stays on until the dashboard turns it off. Seed `+clerk_test` users are email-shaped testing debt.

## Argue-against pile (rejected)

- **Street text forever.** Then it is a diary, and unique names can never recycle.
- **Sliding week from last login.** Then street is a diary you babysit.
- **Five-minute accounts or sessions.** Compose dies; export becomes a joke.
- **Expire without download.** Trapping someone’s writing is the opposite of this app.
- **Clerk username+password.** Pulls email back in.
- **GitHub may reuse a living street name.** Impersonation while the scratch pad still exists.
- **Restore a dead street row onto a later GitHub login.** The week has to mean something.
- **Leave “deleted user” comments on other people’s posts.** The name is about to be recycled; a stub is a ghost. Holes in threads are acceptable.
- **Supporter = GitHub.** Badge inflation.
- **Wrong password logs the attacker into a fake bakaneko that other users can see.** Spice, not v1. It confirms the name exists, burns Random-creds quota, and lets friends talk to a doppelganger. See below.

## Spice (parking lot, not the ladder)

Wrong-password **fake login that only other people see**: the thief still gets generic `401`. Somewhere else — owner’s diary chrome, friends feed, Discover — a short-lived ghost appears: “someone tried to be bakaneko.” Or a hollow public persona with no real posts.

Why it is funny: kamikaze without the typo-`rm -rf`. The vault stays shut; the neighborhood sees the clown.

Why it is dangerous:

- Any visible ghost **admits the name lives**, which is what identical `401`s were built to hide.
- Each try is a write. Brute force becomes a factory of ghosts (and Blob/Turso/rate-limit cost).
- Friends might grant or query the fake. Street death then has to cascade ghosts too.
- Public ghosts are shame-as-a-feature. Fine as opt-in later; rotten as default.

Safer cousin, still not v1: **owner-only canary** (“door rattled N times”). That needs a **memo**, not a query. A query cannot tell offline bakaneko anything. Do not invent memos just for this honeypot. Duress/kamikaze *password* (deliberate second secret that burns) is a different spice; do not confuse it with a typo.

Do not put any of this on phases A–H.

## Open

1. Street image policy during the week: none, or 1 short-lived file?
2. May friends-only / public posts show the username while the account lives? **Public: optional per post, default off. Friends-only: username is fine for granted readers.**
3. Street session length (a day vs the remaining week)?
4. Exact export shape: zip of Markdown + `images/`, or zip of JSON + files? Recommendation: JSON entries + WebP files + `manifest.json`.
5. Warning schedule: banner from day one, louder in the last 24h?
6. Turn off Clerk email, and what replaces seed users?
7. Sweeper: Worker cron vs a tiny operator script? **Delete on mention. 404 (or generic auth miss), Turso burn, Blob after the response. Name mint burns a corpse of the same username. Optional rare Render vacuum later for never-mentioned Blob. No Cloudflare cron.**
