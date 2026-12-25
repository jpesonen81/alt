# Gateway agent instructions

This file applies only to work inside `ws-service/`. It is the working guide for this Go WebSocket gateway. It does not replace the repository guide.

The root [`AGENTS.md`](../AGENTS.md) holds repo-wide status: API milestones, providers, credentials, and the short realtime summary. Behavior and file-level rules for this directory are here and in [`README.md`](./README.md). Query product rules stay in [`../future/realtime-queries.md`](../future/realtime-queries.md). Runtime and image leftovers are in [`../future/WS.md`](../future/WS.md). When a gateway task conflicts with the root summary, trust this directory's README and update the root status only when the task includes that file.

## Spec

[`README.md`](./README.md) is the only product and implementation spec for this directory. Update it when endpoints, auth, hub routing, Chat POC frames, keepalive, or the image contract change. Do not add a second spec file.

## Working rules

- The Cloudflare Worker remains the HTTP source of truth. This process fans Redis events and Chat POC frames; it does not persist diary content or Chat history.
- Authenticate `/ws` with a Clerk JWT or a Worker disposable token `mnj_anon_…` before upgrade. Missing or invalid tokens return `401`. Turso lookup failures return `503`. Do not accept a street password, long-lived secret, or Clerk refresh token as the WebSocket credential.
- Key Clerk sockets by JWT subject and disposable sockets by principal ID, matching Worker `ENTRY_CHANGED` targeting. Do not put owner IDs, Clerk IDs, or session tokens in gateway-generated Chat fields. Client-supplied `payload` is untrusted opaque JSON; do not use it for identity, authorization, rendering, routing, or control flow, or rely on it for secrets.
- Look up disposable sessions in Turso (`internal/db/session.go`) by SHA-256 hash. One query returns principal id, username, kind, and expiries. `/ws` upgrade always queries Turso. Keepalive may reuse a living cached row for 45s; a cached expiry miss refetches so a renewed account is not dropped. Do not cache failures. Invalidate is generation-stamped so an in-flight query cannot restore a revoked row. The cache is capped and expired entries are swept. Clerk JWTs are not re-checked on ping.
- Cap the Turso pool (`MaxOpenConns=4`, `MaxIdleConns=2`, `ConnMaxLifetime=30m`). Lookups already use a 5s timeout.
- Keep `/healthz` a dumb `ok` body so a Turso or Redis blip does not kill the Render health check. Do not wrap it in Sentry tracing.
- Hub fan-out enqueues onto a bounded per-connection write queue (16). A full queue or failed write closes that socket. Chat errors and DM echoes go only to the sending connection. Channel membership belongs to the exact connection: one socket may join at most 16 channels, multiple sockets for one user subscribe independently, and channel messages require an explicit join. Send only the caller's sorted `subscriptions` snapshot on connect, acknowledge `join`/`leave` with `joined`/`left`, and include the target on channel-specific errors. Every frame may carry optional, untrusted opaque payload; echo it in membership acknowledgements and channel-specific errors. Do not use payload for identity, authorization, rendering, routing, or control flow, or rely on it for secrets. Never expose a channel directory. `anonymous` is a reserved display label, not a claimable username.
- Do not invent query delivery, friend-grant checks, a grace bag, Redis-backed Chat, or a second hub from this directory. Those wait on [`../future/realtime-queries.md`](../future/realtime-queries.md).
- Local secrets come from repo-root `.dev.vars`. Do not commit `.env`, `.dev.vars`, tokens, or Clerk user IDs. Logs must not include tokens, cookies, diary bodies, or owner IDs.
- The production image is `scratch` plus CA certificates plus a static `linux/amd64` binary. Keep `CGO_ENABLED=0`, `-trimpath`, `-ldflags='-s -w'`, `GOTOOLCHAIN=local`, and the `golang:1.27.5-alpine` builder. Do not switch to distroless, UPX, or multi-arch. GitHub Actions deploys the digest to Render; auto-deploy stays off.
- Run `go test ./...` in this directory after hub, session, auth, pubsub, or server changes.
