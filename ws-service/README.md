# realtime-ws-gateway

Stateless Go WebSocket edge gateway for Munjuttu. It authenticates Clerk clients, keeps connections alive, and fans out Upstash Redis Pub/Sub events. Turso is opened at startup so the process can later read durable state; the current POC only verifies connectivity.

The Cloudflare Worker API remains the HTTP source of truth. This service is the containerized realtime companion described in the project architecture notes.

## Endpoints

- `GET /healthz` — Render health check, returns `200 OK`
- `GET /ws?token=<clerk_jwt>` — authenticated WebSocket upgrade

Missing or invalid tokens return `401` before the upgrade.

## Environment

| Variable | Purpose |
| --- | --- |
| `PORT` | Listen port (default `8080`, injected by Render) |
| `CLERK_SECRET_KEY` | Clerk backend secret used to verify session JWTs |
| `UPSTASH_REDIS_URL` | TLS Redis URL (`rediss://default:<password>@<endpoint>:<port>`) |
| `TURSO_DATABASE_URL` | LibSQL URL (`libsql://<db-name>-<org>.turso.io`) |
| `TURSO_AUTH_TOKEN` | Turso database token |
| `ALLOWED_ORIGINS` | Comma-separated frontend origins allowed to open `/ws` |

Shared local secrets belong in the repo-root `.dev.vars` (see [`../.dev.vars.example`](../.dev.vars.example)). This service still reads process environment variables; [`.env.example`](./.env.example) remains the current local template until realtime work loads the root file. Do not commit real credentials.

## Event schema

The gateway subscribes to Redis channel `realtime:events`. Publishers send JSON:

```json
{
  "target_user_id": "user_123",
  "event_type": "NOTIFICATION",
  "data": { "message": "hello" }
}
```

If `target_user_id` is empty, the event is broadcast to every connected client. Otherwise it is delivered only to that Clerk user's sockets.

## Publish from a Cloudflare Worker

Workers cannot keep a Redis TCP subscriber open, so they publish with the Upstash REST API. Use the REST URL and token from the Upstash console (`UPSTASH_REDIS_REST_URL` / `UPSTASH_REDIS_REST_TOKEN`), not the `rediss://` URL used by this gateway.

```bash
curl -X POST "$UPSTASH_REDIS_REST_URL/publish/realtime:events" \
  -H "Authorization: Bearer $UPSTASH_REDIS_REST_TOKEN" \
  -H "Content-Type: application/json" \
  --data-binary '{"target_user_id":"user_123","event_type":"NOTIFICATION","data":{"message":"hello"}}'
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
    event_type: "DATA_SYNC",
    data: { entryId },
  }),
});
```

A successful publish returns JSON such as `{ "result": 1 }`, where the number is the subscriber count.

## Local build

```bash
cd ws-service
go test ./...
CGO_ENABLED=0 go build -o server ./cmd/server
```

## Docker

```bash
cd ws-service
docker build -t realtime-ws-gateway .
docker run --rm -p 8080:8080 --env-file .env realtime-ws-gateway
curl -i http://127.0.0.1:8080/healthz
```

The production image is a multi-stage `scratch` build with CA certificates copied in for Clerk, Upstash, and Turso TLS. The builder image is `golang:1.26-alpine` because the current Clerk, websocket, and Redis modules require a newer toolchain than Go 1.22.
