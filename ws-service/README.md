# Munjuttu WebSocket gateway

Stateless Go WebSocket edge gateway for Munjuttu. It authenticates Clerk JWTs and Worker-issued disposable session tokens (`mnj_anon_…`), keeps connections alive, and fans out Upstash Redis Pub/Sub events. Turso is opened at startup and used to look up hashed disposable sessions.

The Cloudflare Worker API remains the HTTP source of truth. The Worker publishes Redis events after successful writes, and signed-in browsers receive those events here. The repo overview is [`../README.md`](../README.md). The Worker contract is [`../api/README.md`](../api/README.md). Directory working rules are in [`AGENTS.md`](./AGENTS.md).

The testing gateway is the Render web service `munjuttu-ws` at `https://munjuttu-ws.onrender.com`.

## Smoke test

```bash
cd ws-service
go test ./...
go run ./cmd/server
```

In another terminal, `curl -fsS http://127.0.0.1:8080/healthz` should return `ok`. Connect two authenticated clients, join the same known `#channel`, and send a message; both joined sockets should receive it. Missing or invalid tokens return `401`.

<details>
<summary>Detailed gateway protocol and operations</summary>


## Endpoints

- `GET /healthz` — Render health check, returns `200 OK`
- `GET /ws?token=<clerk_jwt|mnj_anon_…>` — authenticated WebSocket upgrade

Missing or invalid tokens return `401` before the upgrade. A disposable token whose Turso session is missing, revoked, expired, or whose disposable owner is past `expires_at` is invalid. The gateway does not burn expired owners. A Turso lookup failure returns `503`. Disposable connect always queries Turso (`sessions JOIN principals` for principal id, username, kind, expiries). Keepalive may reuse that row from a 45-second in-process cache; a cached expiry miss refetches Turso. Failures are not cached. Clerk sockets are keyed by the JWT subject; disposable sockets are keyed by the principal ID, matching Worker `ENTRY_CHANGED` targeting.

## Chat POC

An authenticated socket can exchange small JSON text frames for live chat. The gateway keeps connection, username, and channel indexes in process memory only; there is no channel directory, discovery endpoint, persistent history, attachment upload, or per-channel authorization. Anyone with an authenticated socket who knows a target can join or write to it.

Client commands are JSON objects validated by `chat.ParseFrame`; `chat.FrameType` is the `type` discriminator.

```json
{ "type": "join", "target": "#chan", "payload": { "source": "phone" } }
{ "type": "leave", "target": "#chan", "payload": ["leave"] }
{ "type": "message", "target": "#chan", "text": "hello channel", "payload": { "kind": "reaction", "value": 2 } }
{ "type": "message", "target": "bob", "text": "hello Bob" }
```

| Command | Required fields | Optional fields | Behavior |
| --- | --- | --- | --- |
| `join` | `type`, `target` (a `#channel`) | `payload` (any JSON value) | Subscribes this exact socket to the channel. |
| `leave` | `type`, `target` (a `#channel`) | `payload` (any JSON value) | Removes this exact socket's channel membership. |
| `message` | `type`, `target`, `text` | `payload` (any JSON value) | Sends to a channel or username; channel sending requires membership. |

`join` and `leave` require a channel. A channel target is `#` followed by 1–64 letters, digits, `_`, or `-`, starting with an alphanumeric character. A username target is normalized to lowercase and uses the existing 3–32 character username rules; `anonymous` is reserved for nameless senders and is not a claimable or routable username. Message text is trimmed, must be non-empty, and is limited to 2,000 Unicode characters. A channel message is accepted only when that exact socket has joined the channel; sending does not implicitly join. One socket may join at most 16 channels, and multiple sockets for the same user subscribe independently. On connect, the gateway sends a caller-specific `subscriptions` snapshot containing only that socket's sorted channels. Each `join` or `leave` receives a `joined` or `left` acknowledgement for its target, and channel-specific errors include the same target so clients can correlate them. Direct messages are delivered to every socket registered for the destination username and echoed only on the sending connection. Invalid frames and channel-limit errors are also written only to that connection. Hub fan-out enqueues each recipient on a bounded per-connection write queue so a slow peer does not stall other senders or later recipients. A full queue or failed write closes that socket. The wire message retains the original destination in `target`; the browser keys channel transcripts by `target` and direct-message transcripts by the other conversation participant.

Server frames use `SubscriptionsFrame`, `MembershipFrame`, `Message`, and `ErrorFrame`:

```json
{ "type": "subscriptions", "channels": ["#chan", "#other"] }
{ "type": "joined", "target": "#chan", "payload": { "source": "phone" } }
{ "type": "left", "target": "#chan", "payload": ["leave"] }
{ "type": "message", "target": "#chan", "sender": "alice", "text": "hello channel", "payload": { "kind": "reaction", "value": 2 } }
{ "type": "error", "error": "not_joined", "target": "#chan", "payload": { "late": true } }
```

| Frame | Required fields | Optional fields |
| --- | --- | --- |
| `subscriptions` | `type`, `channels` (an array, possibly empty) | `payload` (any JSON value) |
| `joined`, `left` | `type`, `target` (a `#channel`) | `payload` (any JSON value) |
| `message` | `type`, `target`, `sender`, `text` | `payload` (any JSON value) |
| `error` | `type`, `error` | `target` for channel-specific errors; `payload` (any JSON value) |

`payload` is optional on every client and server frame. It may be any JSON value, including `null`, and is preserved by the gateway without interpretation. Join/leave acknowledgements and channel-specific errors echo the originating command's payload; initial subscription snapshots currently omit it. Payload shares the 16 KiB frame limit, and only message frames require text. The current chat UI ignores payload for rendering, identity, authorization, routing, and control flow, and does not expose a payload editor.

The sender is the validated display username, or `anonymous` when no safe username is available. Internal principal IDs and Clerk IDs are routing details and are never added to chat messages by the gateway. Payload is untrusted, opaque client-controlled JSON; the gateway does not sanitize it or validate its semantics. Do not use it for identity, authorization, rendering, or control flow, and do not rely on it for owner IDs, Clerk IDs, passwords, tokens, or other secrets. Invalid frames receive `{ "type": "error", "error": "invalid_message" }`. A socket that already holds 16 channel memberships receives `{ "type": "error", "error": "channel_limit", "target": "#chan" }`; a channel message sent before joining receives `not_joined` with the same target. Frames are limited to 16 KiB, and malformed or expired sessions follow the same authentication and keepalive rules as diary sockets.

## Environment

| Variable | Purpose |
| --- | --- |
| `PORT` | Listen port (default `8080`, injected by Render) |
| `CLERK_SECRET_KEY` | Clerk backend secret used to verify session JWTs |
| `UPSTASH_REDIS_URL` | TLS Redis URL (`rediss://default:<password>@<endpoint>:<port>`) |
| `TURSO_DATABASE_URL` | LibSQL URL. A value without a scheme is treated as `libsql://...` |
| `TURSO_AUTH_TOKEN` | Turso database token |
| `ALLOWED_ORIGINS` | Comma-separated frontend origins allowed to open `/ws` |
| `SENTRY_DSN` | Optional Sentry DSN. Blank disables Sentry. A malformed DSN is logged and the gateway still starts. |
| `APP_ENV` | `development` locally, `testing` on the Render testing host |

Shared local secrets belong in the repo-root `.dev.vars` (see [`../.dev.vars.example`](../.dev.vars.example)). On startup, missing process environment variables are filled from the nearest `.dev.vars` file without overriding values already set in the environment. `UPSTASH_REDIS_URL` must be the TLS Redis URL (`rediss://...`). The Worker uses `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` to publish. [`.env.example`](./.env.example) remains a non-secret template. Do not commit real credentials.

Include `https://munjuttu-frontend.munjuttu.workers.dev` plus the local Vite origins in `ALLOWED_ORIGINS`.

## Local run

```bash
cd ws-service
go run ./cmd/server
```

The process fills missing env from the repo-root `.dev.vars`. `PORT` defaults to `8080`. When `SENTRY_DSN` is set, the gateway reports errors, traces, and logs tagged `service=ws`. Logs cover startup, auth rejection, connect and disconnect, ping or write failure, and invalid Pub/Sub JSON. They do not include tokens or Clerk user IDs. Redaction filters credentials in embedded URLs and sensitive assignments while preserving ordinary error text. `/healthz` stays the Render liveness check and is not wrapped in Sentry tracing. Render still keeps the process stdout.

## Event schema

The gateway subscribes to Redis channel `realtime:events`. Publishers send JSON:

```json
{
  "target_user_id": "user_123",
  "event_type": "ENTRY_CHANGED",
  "data": { "entryId": "entry_123", "action": "created" }
}
```

`ENTRY_CHANGED` actions are `created`, `updated`, or `deleted`. Public updates use an empty `target_user_id`:

```json
{
  "target_user_id": "",
  "event_type": "PUBLIC_POST_CHANGED",
  "data": { "id": "entry_123", "action": "published" }
}
```

`PUBLIC_POST_CHANGED` actions are `published`, `updated`, or `unpublished`. Public payloads omit `clerkUserId`, private timestamps, and private entry bodies.

If `target_user_id` is empty, the event is broadcast to every connected client. Otherwise it is delivered only to sockets registered for that id: a Clerk user ID for linked writers, or a disposable principal ID otherwise. A user may have several sockets, for example several browser tabs.

## Keepalive

After a signed-in socket connects, the gateway sends a WebSocket ping every 30 seconds and waits up to 10 seconds for the pong. Before each ping it re-validates a disposable `mnj_anon_` token from the in-process cache, or Turso on a miss, after the 45-second TTL, or when a cached expiry has lapsed. A revoked or expired session closes the socket and drops that cache entry so an in-flight lookup cannot restore it. A Turso lookup failure is logged and the connection stays up. Clerk JWTs are not re-checked on ping. Writes use a 5 second timeout. The Turso pool is capped at 4 open / 2 idle connections with a 30-minute lifetime. The browser answers ping control frames automatically. The frontend client in [`../frontend/src/lib/realtime.ts`](../frontend/src/lib/realtime.ts) reconnects after a close, presenting a Clerk JWT or a disposable session token.

## Publish from a Cloudflare Worker

Workers cannot keep a Redis TCP subscriber open, so they publish with the Upstash REST API. Use the REST URL and token (`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`).

```bash
curl -X POST "$UPSTASH_REDIS_REST_URL/publish/realtime:events" \
  -H "Authorization: Bearer $UPSTASH_REDIS_REST_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary '{"target_user_id":"user_123","event_type":"ENTRY_CHANGED","data":{"entryId":"entry_123","action":"created"}}'
```

A Worker can issue the same request:

```ts
await fetch(`${env.UPSTASH_REDIS_REST_URL}/publish/realtime:events`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    target_user_id: clerkUserId,
    event_type: "ENTRY_CHANGED",
    data: { entryId, action: "created" },
  }),
});
```

A successful publish returns JSON such as `{ "result": 1 }`, where the number is the subscriber count. The live Worker publishes these events from [`../api/src/lib/realtime.ts`](../api/src/lib/realtime.ts).

## Local build

```bash
cd ws-service
go test ./...
CGO_ENABLED=0 go build -o server ./cmd/server
```

## Docker

```bash
cd ws-service
docker build -t munjuttu-ws .
docker run --rm -p 8080:8080 --env-file ../.dev.vars munjuttu-ws
curl -i http://127.0.0.1:8080/healthz
```

The production image is a multi-stage `scratch` build with CA certificates copied in for Clerk, Upstash, and Turso TLS. The builder image is `golang:1.27.5-alpine` with `GOTOOLCHAIN=local` so the compile uses that toolchain only. The build is `CGO_ENABLED=0`, `-trimpath`, `-ldflags='-s -w'`, and uses BuildKit module/compile caches. Tests, Markdown, and `.env` files stay out of the build context. The Docker build targets `linux/amd64`.

## Render deploy

The testing service runs a private `linux/amd64` image from Docker Hub. GitHub Actions builds that image, pushes a digest, and deploys it to Render. Render auto-deploy stays off.

Set `CLERK_SECRET_KEY`, `UPSTASH_REDIS_URL`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and `ALLOWED_ORIGINS` in the Render environment. Render injects `PORT`. Health checks use `/healthz`.

The current service uses Render's free web instance. Free instances spin down after about 15 minutes without inbound HTTP or WebSocket traffic, so the first connection after a pause can wait for a cold start. Render's free-instance docs are summarized in [`../render/README.md`](../render/README.md).
</details>
