# WebSocket gateway: runtime and image

## Status

This is a planning note for `ws-service/`, not an implementation commitment. The living contract stays in [`../ws-service/README.md`](../ws-service/README.md). Query product rules stay in [`realtime-queries.md`](./realtime-queries.md). Do not start a cluster, a second hub, Redis-backed chat, or a rewrite of the image from this file.

Pass 1–2 and the per-connection write queue are in the tree on `feat/chat-improvements`: 45s disposable session cache, combined Turso lookup, capped pool, pinned `golang:1.27.5-alpine` builder with `GOTOOLCHAIN=local` and BuildKit caches, and a 16-slot write queue per socket. Chat frame rate limits are still later.

The gateway is already small enough: one Render process, a static Go binary on `scratch`, diary fan-out from Redis, disposable-session lookups in Turso, and an in-memory Chat POC. The leftover work is **runtime cost on that one process** and **faster rebuilds**, not shaving more megabytes off the image.

**Query** remains WebSocket-only live 1:1 (IRC sense). The Chat POC is a separate, process-local room/DM experiment. Optimizations here should not invent query delivery, friend-grant checks, or a grace bag. Those are specified in [`realtime-queries.md`](./realtime-queries.md).

## Current baseline

Hosted as Render web service `munjuttu-ws` at `https://munjuttu-ws.onrender.com`. GitHub Actions builds `linux/amd64`, pushes `docker.io/jeesusbock/munjuttu-ws`, and deploys the digest. Auto-deploy is off. Free-tier spin-down after idle is a Render plan issue, not a Dockerfile one.

The Cloudflare Worker remains the HTTP source of truth. The gateway:

- Verifies Clerk JWTs (`internal/auth/clerk.go`) or hashed Worker disposable tokens `mnj_anon_…` (`internal/auth/guest.go`, `internal/db/session.go`).
- Keys Clerk sockets by JWT subject and disposable sockets by principal ID, matching Worker `ENTRY_CHANGED` targeting.
- Subscribes to Upstash Redis `realtime:events` and fans `ENTRY_CHANGED` / `PUBLIC_POST_CHANGED` into the hub.
- Pings every 30s (10s write timeout). Disposable tokens are re-looked up in Turso before each ping. Clerk JWTs are not re-checked; they expire and reconnect.
- Serves `GET /healthz` as a dumb liveness body `ok` so a Turso blip does not kill the Render health check.
- Accepts Chat POC frames on the same authenticated socket (`internal/chat`, `internal/hub/chat.go`). Channels are in-memory only. One socket may join at most 16 channels. `anonymous` is a reserved display label, not a claimable username. Errors and DM echoes go only to the sending connection. Hub fan-out writes recipients in parallel.

Relevant paths:

| Path | Role |
| --- | --- |
| `ws-service/cmd/server/main.go` | HTTP server, `/healthz`, `/ws` upgrade, read loop, keepalive |
| `ws-service/internal/hub/hub.go` | Connection registry, `write` / `writeAll`, ping mutex |
| `ws-service/internal/hub/chat.go` | Channel and username indexes, membership cap |
| `ws-service/internal/db/session.go` | Turso session and chat-username lookups |
| `ws-service/internal/db/turso.go` | libSQL DSN and `sql.Open` |
| `ws-service/internal/pubsub/redis.go` | Redis subscribe and route |
| `ws-service/internal/auth/clerk.go` | JWKS JWT verify |
| `ws-service/Dockerfile` | Multi-stage `golang:1.27.5-alpine` → `scratch` |
| `.github/workflows/deploy.yaml` | `go test`, `docker build --platform linux/amd64`, Render digest deploy |

## What is already in good shape

Do not redo these for their own sake.

- Final image is `scratch` plus CA certificates plus a static binary. Distroless would be larger, not smaller.
- Build already uses `CGO_ENABLED=0`, `GOOS=linux`, `GOARCH=amd64`, and `-ldflags='-s -w'`.
- `COPY go.mod go.sum` then `go mod download` before `COPY . .` so the module layer can cache.
- `.dockerignore` already drops `.git`, `.env`, `*.md`, and a local `server` binary.
- Chat review fixes already: parallel `writeAll`, 16-channel cap with `connChannels` (disconnect is O(memberships), not O(all channels)), `SendToConn` for errors/echoes, reserved `anonymous`.
- `/healthz` is intentionally dumb. Do not wire Turso or Redis into it on this host.
- HTTP `WriteTimeout` is unset on purpose: it would kill long-lived sockets. `ReadHeaderTimeout` is 10s.
- Control-frame pings share the per-connection write mutex so they cannot race `conn.Write`.
- The browser does not send application pings; it answers WebSocket ping frames.

## Runtime optimizations

Ranked by leverage on one Render instance. A handful of sockets does not need all of these. The first three are the pass worth doing if this branch works on the gateway.

### 1. Stop hitting Turso on every keepalive

**Done (45s process cache, connect always hits Turso).** Keepalive still calls `recheckSocketAuth` before each 30s ping. Disposable hits go through `Store.LookupCached`, which serves a cached living row when the TTL has not elapsed and the cached expiries are still in the future. `/ws` upgrade uses `Store.Lookup` and always queries Turso, so a revoked token cannot open a new socket from cache. A cached expiry miss refetches so a renewed account is not dropped. `InvalidateToken` bumps a generation so an in-flight query cannot restore the row. The map is capped and expired entries are swept. Failures are not cached. Clerk tokens still return immediately.

Ten disposable sockets is twenty Turso round-trips a minute, before chat or diary traffic. A Turso hiccup already has a soft path (`errSessionStore` logs and keeps the socket); the steady-state cost is still paid when Turso is healthy.

**Do.** Cache `token_hash → {principalID, username, expiresAt, kind}` in process with a short TTL (30–60s), or only recheck every N pings. On cache miss or TTL, run the existing query. Invalidate on `StatusPolicyViolation` close. Do not cache a failed lookup as “valid.” Do not skip expiry: compare cached `expiresAt` to now even when the row is cached.

**Do not.** Recheck Clerk JWTs on ping to “make it fair.” They already reconnect with a fresh token from the browser. Do not push session validity into Redis; the gateway is one process and Turso is the source of truth.

### 2. One query on connect, not two

**Done for disposable.** `Lookup` and `LookupChatUsername` share one `sessions JOIN principals` row (principal id, username, kind, session and principal expiries) and the same cache. Clerk connect may still hit `clerkChatUsernameQuery` (`principals JOIN identities`) so Chat can address them by username; lazy register on the first Chat frame is still optional.

**Do.** Return `principal_id` and `username` (and `kind` / `expires_at`) from a single disposable lookup. Optionally lazy-register the chat username on the first Chat frame so a diary-only tab does not pay the Clerk username query at upgrade.

**Do not.** Put owner ids or Clerk subjects on Chat frames. The wire sender stays a validated username or `anonymous`.

### 3. Cap the Turso pool

**Done.** `db.Open` applies `MaxOpenConns=4`, `MaxIdleConns=2`, and `ConnMaxLifetime=30m` before ping.

The gateway only does short lookups. Combined with 30s rechecks and reconnect storms, an unbounded pool can stampede Turso over HTTP. libSQL is not a local SQLite file.

**Do.** Set a small pool, on the order of a handful of open/idle conns, with a lifetime under an hour so tokens and HTTP connections rotate. Timeouts already exist per lookup (`lookupTimeout` is 5s).

### 4. Per-connection write queue

**Done.** Each socket has a 16-slot outbound queue and one writer goroutine. `writeAll`, Chat fan-out, DM echoes, and pings enqueue. A full queue or failed write closes that connection with going away. A stuck peer cannot spawn a goroutine per message.

**Today (before this pass).** `writeAll` copied the payload and started a goroutine per recipient. That stopped the sender read loop from waiting on the slowest peer, and it stopped sequential writes from delaying later recipients. It did **not** isolate a slow socket from itself: `write` still held that connection’s mutex for up to 5s, so pings and diary events to the same tab waited. A `PUBLIC_POST_CHANGED` broadcast still started one goroutine per connected socket.

**Do.** One buffered outbound channel per connection, one writer goroutine, drop (or close) when the buffer is full. Pings, diary events, and Chat frames all enqueue. A stuck peer only fills its own buffer. This is the usual hub pattern and is enough for this PoC.

**Do not.** Add a global worker pool, write coalescing, or priority queues until a real connection count exists. Do not wait on all recipients from the Redis subscriber; `writeAll` already returns immediately.

### 5. Bound Chat traffic, not just channel count

**Today.** `MaxChannelsPerConn = 16` stops registry growth. `ParseFrame` caps frame bytes (16 KiB) and text runes (2 000). A client can still send unbounded `message` / `join` / `leave` frames.

**Do.** A cheap per-socket token bucket (for example 5 frames/s, burst 10). Over-limit frames drop or get a single `error` code, then continue. Apply it in the read loop before `JoinChannel` / fan-out.

**Do not.** Persist Chat, add a channel directory, or move rooms into Redis because of RAM fear. The 16-channel cap plus a rate limit is the abuse budget for the POC.

### Smaller and later

- Reuse a small `json` buffer for `NewError` frames. Microscopic.
- Skip `ParseFrame` until the socket has registered Chat, if diary tabs start showing up in traces as parse noise. Diary clients send no application frames today.
- `GOMEMLIMIT` on a 512 MiB free instance only after there is a real connection count.
- `/readyz` that pings Redis (and maybe Turso) for operators. Keep `/healthz` dumb so Render does not recycle the process during a provider blip.
- Unify hub keys onto principal ID for both doors when queries land. That is identity work, not a performance pass. See [`identity.md`](./identity.md) and [`realtime-queries.md`](./realtime-queries.md).

## Docker and CI

The **final** image barely changes if these land. The win is builder time and reproducible toolchains.

### Pin the toolchain

**Done, digest pin still open.** `Dockerfile` uses `golang:1.27.5-alpine` and `GOTOOLCHAIN=local`. Prefer a digest pin when the tag moves.

### BuildKit caches

**Done in the Dockerfile and for Buildx.** Module and compile caches use Dockerfile `--mount=type=cache`. CI runs `docker/setup-buildx-action@v3` and `docker buildx build --platform linux/amd64 --load`. GitHub Actions `cache-from` / `cache-to` is still later, so those mounts only help a warm builder on the same runner.

In the Dockerfile:

```dockerfile
RUN --mount=type=cache,target=/go/pkg/mod \
    --mount=type=cache,target=/root/.cache/go-build \
    CGO_ENABLED=0 GOOS=linux GOARCH=amd64 \
    go build -trimpath -ldflags='-s -w' -o /app/server ./cmd/server
```

`-trimpath` helps reproducibility; it does not shrink the binary much beyond `-s -w`.

In `.github/workflows/deploy.yaml`, `docker/setup-buildx-action` plus GitHub Actions cache (`cache-from` / `cache-to`) is the deploy-time win. Keep `--platform linux/amd64`; Render is not arm64.

### Builder image contents

**Done.** Builder installs `ca-certificates` only and sets `GOPROXY=https://proxy.golang.org,direct`. Keep those certs in the `scratch` image: Clerk JWKS, Redis TLS, Turso, and Sentry all need them.

`tzdata` is not required. `isoNow` formats UTC without zone names.

### `.dockerignore`

**Done.** `.dockerignore` drops `**/*_test.go`, `.env.example`, Markdown, and the Dockerfile itself. Keep `go.mod` / `go.sum` as the first copy so the dependency layer stays cached when only server code changes.

### CI nits

Every gateway deploy downloads the Render CLI zip (`cli_2.46.1_linux_amd64.zip`) from GitHub releases. Cache that install or pin an action; it is often slower than the image build itself.

`docker inspect` for the repo digest works but is brittle. `docker buildx build --push --provenance=false` with a digest file is simpler if the workflow is touched anyway.

### Do not

| Idea | Why not |
| --- | --- |
| Distroless instead of `scratch` | Larger, not smaller. |
| Docker `HEALTHCHECK` | Render already hits `/healthz`. |
| UPX or other packers | Slow start, AV false positives, tiny gain on a stripped binary. |
| Multi-arch (`arm64`) | Render runs `linux/amd64`. |
| Putting Sentry behind a build tag to shrink the binary | Logs and errors are the point of the testing host. |
| Switching registry for size | Docker Hub vs GHCR does not change the image; it is an ops choice. |

Non-root in `scratch` (`nobody` in `/etc/passwd` + `USER`) is a small hardening tweak, not a size win. Optional if the Dockerfile is open.

## Operational notes (not image work)

- Free Render web services can spin down after ~15 minutes without inbound traffic. An open socket is not documented as enough. Periodic `/healthz` from outside may keep it warmer. Paid compute does not spin down the same way.
- A Render deploy hook without a new digest redeploys the old image. Gateway code changes need a rebuild and digest deploy, which GitHub Actions already does from `master`.
- `feat/chat-improvements` and other feature branches do not auto-deploy. Testing `munjuttu-ws` stays on the last `master` digest until merge.

## Suggested pass if this branch works on the gateway

1. Session cache + combined disposable lookup + Turso pool. **Done.**
2. Dockerfile toolchain pin, `GOTOOLCHAIN=local`, BuildKit caches, tighter `.dockerignore`. **Done.** GitHub Actions cache-from/to is still open.
3. Per-connection write queue. **Done.** Chat frame rate limit only if Chat stays and load shows up.

Query grace bags, friend-grant authorization, and hub-key unification wait for the query phase. Do not fold them into a performance PR.

## Open questions

- Cache TTL vs ping interval: equal to the ping (30s) vs a bit longer (60s) vs every N pings.
- Cache invalidation on Worker revoke: today the next ping sees Turso; a cache can delay that by one TTL. Is 30–60s after revoke acceptable for disposable sockets?
- Lazy Chat username: worth an extra round-trip on first Chat frame to keep diary connects cheaper?
- `/readyz` vs keeping a single `/healthz`.
- Whether GitHub Actions cache for `docker buildx` is worth the extra workflow secrets/permissions.
- Non-root `scratch` user: do it when the Dockerfile is rewritten, or never for this PoC.
