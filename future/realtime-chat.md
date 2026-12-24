# Realtime chat gateway

## Current state

There is no chat implementation. The application currently has diary posts and diary realtime events.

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

The current connection loop reads inbound WebSocket messages but does not process them as chat commands. The gateway does not currently implement channel membership, message persistence, or chat authorization.

## Could `ws-service` handle simple chat?

Yes, as a **realtime transport**. It should not become the trusted authority for sender identity, channel membership, or durable message storage without a deliberate design.

A recommended flow is:

1. The client writes through the Worker API, or the gateway calls the Worker API to validate and persist the write.
2. The Worker authenticates the sender.
3. The Worker authorizes membership in the pairwise chat channel.
4. The Worker persists the message if history is required.
5. The Worker publishes a sanitized `CHAT_MESSAGE_CREATED` event to Redis.
6. `ws-service` delivers the event only to sockets authorized for that channel.
7. Private chat must not use the existing public broadcast path.

This preserves the current architectural boundary: the Worker API is the HTTP source of truth, while the gateway provides realtime delivery.

An alternative is for the gateway to accept a send frame and call the Worker API for validation and persistence before broadcasting. That can reduce client round trips but adds gateway-to-Worker coupling. Either approach needs the same authorization checks.

## Authentication for anonymous sessions

The current gateway accepts Clerk JWTs only. Anonymous and invited users cannot use that verifier directly.

A future design needs one of these approaches:

- Worker-issued JWTs that the gateway can verify with an appropriate key setup.
- Opaque Worker session tokens that the gateway validates through an introspection endpoint.
- Shared expiring session records that both services can validate.
- A token-exchange flow in which the frontend obtains a short-lived gateway token from the Worker before connecting.

The long-term anonymous credential should not be sent directly as the WebSocket password. Use a short-lived session token, and evaluate secure transport because the current frontend places tokens in the `token` query parameter.

The target model is for the API, database ownership, and WebSocket gateway to use the same internal principal ID. The current Clerk-user-ID connection registry must be generalized to that principal ID. Display names and session IDs must not be used as routing keys, and public clients must not receive owner IDs unless the separate identity-exposure decision explicitly changes that rule.

## Chat authorization

A pairwise chat channel needs server-side authorization independent of diary visibility:

- The sender must be a channel member.
- The recipient or channel must be an authorized pairwise relationship.
- A client must not be able to choose an arbitrary recipient or channel by supplying an owner ID.
- Private messages must not be broadcast to all connected sockets.
- Public diary events and private chat events need separate event types and routing rules.
- Message payloads should use safe projections and pseudonyms, not Clerk IDs or owner IDs.

If messages are ephemeral, persistence can be deferred, but authentication, channel authorization, expiry, and revocation are still required.

## Persistence and recovery

Open product choices:

- Are chat messages ephemeral or durable?
- Is there message history after reconnecting?
- What happens when one participant's session expires?
- Can a participant revoke or leave a pairwise channel?
- How are deleted or expired messages handled for the other participant?
- How are messages recovered if a user later links an account?

These decisions affect whether the Worker API needs chat tables, whether the gateway needs durable state, and how much data must be retained for deniability and recovery.

## Privacy and operational considerations

A pairwise chat relationship necessarily creates a server-side link between two principals. That does not have to expose real identities, but it is not absolute unlinkability.

Future controls should include:

- No inviter or owner IDs in chat payloads.
- Pseudonymous author labels only.
- No tokens, message bodies, or private relationship metadata in logs.
- Minimal IP, device, timing, analytics, and Sentry metadata.
- Explicit retention and deletion policies for channels and messages.
- Rate limits and abuse controls for invites and messaging.
- Careful handling of public post events so private chat cannot leak through existing broadcasts.

## Open decisions

1. Should chat use Worker API writes with gateway fan-out, or gateway send frames validated through the Worker API?
2. How does the gateway verify Worker-issued tokens for Clerk and anonymous principals?
3. Are chat messages ephemeral or persisted?
4. How are pairwise channel membership and revocation enforced?
5. How are anonymous users reconnected without exposing owner IDs?
6. What message history and recovery behavior is required?
7. How are private chat events prevented from entering public diary broadcasts?
8. What retention and logging policy preserves the intended deniability?
