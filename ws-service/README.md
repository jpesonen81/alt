# realtime-ws-gateway

Stateless Go WebSocket edge gateway for Munjuttu. It authenticates Clerk clients, keeps connections alive, and fans out Upstash Redis Pub/Sub events. Turso is opened at startup so the process can later read durable state; the current POC only verifies connectivity.

The Cloudflare Worker API remains the HTTP source of truth. This service is the containerized realtime companion: the Worker publishes Redis events after successful writes, and signed-in browsers receive those events here.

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

Shared local secrets belong in the repo-root `.dev.vars` (see [`../.dev.vars.example`](../.dev.vars.example)). On startup, missing process environment variables are filled from the nearest `.dev.vars` file without overriding values already set in the environment. `UPSTASH_REDIS_URL` must be the TLS Redis URL (`rediss://...`), not the Worker REST URL. [`.env.example`](./.env.example) remains a non-secret template. Do not commit real credentials.

## Local run

```bash
cd ws-service
go run ./cmd/server
```

The process fills missing env from the repo-root `.dev.vars`. `PORT` defaults to `8080`.

## Event schema

The gateway subscribes to Redis channel `realtime:events`. Publishers send JSON:

```json
{
  "target_user_id": "user_123",
  "event_type": "ENTRY_CHANGED",
  "data": { "entryId": "entry_123", "action": "created" }
}
```

Public updates use an empty `target_user_id` and `PUBLIC_POST_CHANGED` with a sanitized `{ "id", "action" }` payload.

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

## Render deploy

The testing gateway is the Render web service `munjuttu-ws` at `https://munjuttu-ws.onrender.com`. It currently runs a private `linux/amd64` image from Docker Hub because Render cannot yet clone the private GitHub repo. A Git-backed Docker service from [`Dockerfile`](./Dockerfile) is the intended long-term path once Render has GitHub access to `jpesonen81/alt`. Set `CLERK_SECRET_KEY`, `UPSTASH_REDIS_URL`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and `ALLOWED_ORIGINS` in the Render environment. Include `https://munjuttu-frontend.munjuttu.workers.dev` plus the local Vite origins. `TURSO_DATABASE_URL` must include the `libsql://` scheme for the currently pushed gateway code. Render injects `PORT`. Health checks should use `/healthz`.

Free Render instances spin down after idle time, so the first WebSocket connection after a pause can wait for a cold start.
