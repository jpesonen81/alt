# Realtime: queries and the gateway

## Term: query

**Query** is the set-in-stone name for live 1:1 talk. IRC sense, not SQL.

- WebSocket **only**. No HTTP POST of the body. No Turso row. No Redis queue “until they come back.”
- If the other socket is down, the line is gone.
- UI, docs, event types, and logs say **query**, not DM, not chat, not message — except **memo**, which is the other product.

Do not call a query a chat, a DM, or a message in new writing. Older notes that still say “chat” mean this split: **query** (live socket) vs **memo** (stored note).

## Current state

There is no query implementation. The application currently has diary posts and diary realtime events.

The existing `ws-service` is a stateless Go WebSocket gateway with these responsibilities:

- Verify Clerk session JWTs before upgrading `/ws` connections.
- Keep connections alive with ping/pong.
- Subscribe to Upstash Redis Pub/Sub.
- Fan out diary events to connected clients.
- Route user-targeted events to sockets registered for a Clerk user ID.
- Broadcast public events to connected clients when the event target is empty.

Relevant code and documentation:

- `ws-service/cmd/server/main.go` — HTTP upgrade, Clerk verification, connection loop, and keepalive.
- `ws-service/internal/auth/clerk.go` — Clerk JWT verification.
- `ws-service/internal/hub/hub.go` — connection registry keyed by Clerk user ID.
- `ws-service/internal/pubsub/redis.go` — Redis subscription.
- `ws-service/README.md` — current endpoint and event contract.
- `frontend/src/lib/realtime.ts` — browser connection, token refresh, pause/resume, and reconnect behavior.

The current connection loop reads inbound WebSocket frames but does not process them as queries. The gateway does not currently implement query authorization.

## Query frame (set in stone)

A query is this request, on the WebSocket only:

| Field | What |
| --- | --- |
| sender principal id | Who is querying |
| target principal id | Who should receive it |
| payload | The body. Shape later. |

Do not add a fourth routing field. Do not substitute usernames, Clerk ids, or session ids on the wire. Username stays the UI handle; the frame routes by principal id, same key as the hub and the grant table.

The gateway stamps sender from the authenticated socket. A client-supplied sender that does not match is a drop, not a rewrite-and-forward. Target must be a living principal the sender is allowed to query (friend grant). `from = to` is a drop.

Payload is opaque until we choose it. Do not invent text vs JSON vs binary, size caps, or mime here. Do not persist it either way.

## Delivery (set in stone)

The gateway pushes the query to the target. That is the whole reply path.

1. Stamp sender from the socket. Drop if the frame’s sender does not match. Drop `from = to`.
2. Authorize the friend grant for `(from, to)`. Unauthorized is a drop.
3. Look up the target principal id in this process’s in-memory hub (`map[principalId]set of sockets`, same shape as today’s `Hub.clients`).
4. If that set is non-empty, pump the frame onto those sockets. Multiple tabs for the same principal all get it, same as `SendToUser` for diary events. Do not invent a second registry.
5. If the target is not connected, keep the frame in **this process’s RAM** and retry.

**Grace:** try every **ten seconds** for **two minutes**, then give up. Also pump immediately if the target registers a socket during that window; do not wait for the next tick. After two minutes, drop. Gateway restart or a new process drops the bag too.

This is still not a memo. Not Turso. Not Redis. Not “until they come back someday.” It is a short in-memory courtesy so a tab refresh or a ten-second blip does not eat the line. Sender disconnect does not cancel the retries; the gateway already accepted the frame.

**Cost:** this is cheap. One process, a handful of frames, twelve map lookups over two minutes, then gone. Do not invent Redis, a Worker queue, or a quota because of RAM fear. If `payload` later turns out huge, cap *that* then. The grace bag itself is not a resource problem.

**Do not write anything back to the sender.** No ACK, no NACK, no echo, no “offline”, no “forbidden”, no “queued for two minutes”. The sender’s other tabs do not get a copy either. The socket stays quiet unless someone is querying *them*.

Do not add a Worker round-trip of the payload or a cluster query bus for v1. One Render gateway process owns the hub and the grace bag today; that is enough.

## Could `ws-service` carry queries?

Yes. Queries **are** those WebSocket frames. The Worker is not the store. A possible flow:

1. The client already has a query socket (phase E token).
2. The frame is sender principal id, target principal id, payload.
3. The gateway authorizes the friend grant for `(from, to)`.
4. If the target is in the in-memory hub, pump. Otherwise retry every ten seconds for two minutes, then drop.
5. Sender hears nothing. Nobody persists the payload past that RAM bag. Public diary broadcast is not the path.

The Worker stays the source of truth for **grants and identity**. The query payload itself never becomes HTTP JSON.

## Authentication for anonymous sessions

The current gateway accepts Clerk JWTs only. Street username+password users and guests cannot use that verifier yet. They do **not** need OAuth to query. They need the gateway to accept a Worker-issued session (or a short-lived token exchanged from one). GitHub remains the durable-diary door, not a WebSocket requirement. See [`accounts.md`](./accounts.md).

A future design needs one of these approaches:

- Worker-issued JWTs that the gateway can verify with an appropriate key setup.
- Opaque Worker session tokens that the gateway validates through an introspection endpoint.
- Shared expiring session records that both services can validate.
- A token-exchange flow in which the frontend obtains a short-lived gateway token from the Worker before connecting.

The long-term anonymous credential should not be sent directly as the WebSocket password. Use a short-lived session token, and evaluate secure transport because the current frontend places tokens in the `token` query parameter.

The target model is for the API, database ownership, and WebSocket gateway to use the same internal principal ID. The current Clerk-user-ID connection registry must be generalized to that principal ID. Display names, usernames, and session IDs must not be used as query routing keys.

Query frames are the chosen exception to “owner id never leaves the server”: they carry sender and target principal ids because that is how the hub and `relationships` already key people. Public HTTP, export, and grant-create still use living **username**, never an owner id. See [`identity.md`](./identity.md).

## Query authorization

A query needs server-side authorization independent of diary visibility:

- Sender is the authenticated socket principal, not a client-claimed id.
- Target is a principal id, not a username on the frame.
- Both parties have a living grant (or a later explicit accept).
- Private queries must not use the public diary broadcast.

Authentication, grant checks, and street death still apply even though the payload is never stored. The friend grant **is** membership. Queries do not get a channel table, a history table, or a Redis mailbox.

## Queries vs memos (chosen split)

Do not build one pipe that is both tears-in-the-rain and a mailbox. IRC already split this:

| | **Query** (WebSocket only) | **Memo** (persistent note) |
| --- | --- | --- |
| When it exists | Target on this hub, or they appear within two minutes | Until read, deleted, or street death |
| Server stores body | **No** (gateway RAM for at most two minutes) | **Yes**, Worker/Turso |
| Offline recipient | Retry every 10s for two minutes, then gone | Waiting in the box |
| Reconnect history | None, except that two-minute grace | List from the Worker |
| Export | Nothing to export | Include in the zip |
| Street death | Drop the socket and the grace bag | Delete their sent *and* received memos in the cascade |
| Logs/Sentry | Never the body | Never the body |

**Query** is the default mouth and **WebSocket only**. If bakaneko is gone for more than two minutes, the line is smoke. Do not queue queries in Redis or accept them over `/api/*`. That would be a memo. The two-minute bag is courtesy, not a mailbox.

**Memo** is the thing people mean when they want persistence: a short note to a living username, friends-grant or explicit accept, rate-limited. It is a tiny diary directed at one person, not a log of queries. Door-rattled, if we ever want it, is a **system memo** (or a counter on the owner). You cannot deliver it with queries-only unless bakaneko is online. That is a good reason not to ship door-rattled before memos, and a good reason not to invent memos just for a honeypot.

Phase G is **queries**: sockets (phase E) plus authorize-by-grant, no history table. Memos are a later ladder rung, same `burnPrincipal` rules as comments. Channels/rooms stay even later.

## Persistence and recovery

Queries: no recovery past the two-minute grace. Missed is missed. Linking GitHub does not resurrect a query that was never stored. Gateway restart empties the bag.

Memos: survive link-in-time (same owner). Die with street burn. The other party’s thread gains holes, same as comments. No “deleted user” stub.

## Privacy and operational considerations

A query does not create its own stored relationship. The friend grant already links two principals. That does not have to expose real identities, but it is not absolute unlinkability.

Future controls should include:

- Query frames carry principal ids by design. They still must not carry Clerk ids, session tokens, or inviter metadata.
- UI shows living usernames. Do not print principal ids in diary chrome.
- No tokens or query payloads in logs.
- Minimal IP, device, timing, analytics, and Sentry metadata.
- Queries live at most two minutes in gateway RAM. Memo retention follows `burnPrincipal`.
- Rate limits and abuse controls for invites, queries, and memos.
- Query frames never enter the public diary broadcast or the Redis public channel.

## Open decisions

Chosen, not open:

- Queries are ephemeral WebSocket frames. Memos are the persisted product. Do not mix.
- The frame is sender principal id, target principal id, payload. Payload shape later.
- Gateway looks up the target in the in-memory connection set and pumps. Miss: retry every ten seconds for two minutes, then drop. Pump immediately on connect during that window. Nothing is written back to the sender.
- Queries have no history and no recovery. Memos list from the Worker.
- The friend grant is query membership. Revoke the grant, drop the frames. No channel table for queries.
- Private query frames never enter public diary broadcasts.

Still open:

1. How does the gateway authorize the friend grant (local check vs Worker call) without storing the payload?
2. How does the gateway verify Worker-issued tokens for Clerk and anonymous principals?
3. How does the UI map a living username to the target principal id without putting owner ids on public HTTP, export, or grant-create?
4. What is inside `payload`?
5. What rate limits apply to query frames?
6. What logging policy preserves the intended deniability when the payload is never stored but connect/authorize still happens?
