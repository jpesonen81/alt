# Upstash provider-notes agent instructions

This file applies to the Redis and Blob notes in `upstash/` and related usage decisions. Application code remains in `api/` and `ws-service/`.

The root [`AGENTS.md`](../AGENTS.md) holds repo-wide status. [`README.md`](./README.md) is the provider research snapshot; [`../api/README.md`](../api/README.md) and [`../ws-service/README.md`](../ws-service/README.md) are the service contracts.

## Working rules

- Redis carries diary Pub/Sub and the implemented disposable mint/login rate limits. Turso remains authoritative for entries and durable create idempotency; broader write limits and recent-list caching remain deferred unless explicitly implemented.
- The Worker publishes through the Upstash REST API and the gateway subscribes through the TLS Redis URL. Keep diary event publish best-effort and preserve the documented fail-closed login rate-limit behavior.
- Blob stores private WebP objects only. The Worker proxies authorized owner and public-image reads; browsers must never receive the Blob token or a direct Blob URL.
- Preserve the 2 MiB per-image and six-image entry limits. Video and audio remain deferred.
- Keep Redis REST, TLS, and Blob credentials server-side in the root `.dev.vars`, Worker secrets, Render env, or approved CI environment. Never put them in frontend code.
- Keep pricing and free-tier claims sourced and date-stamped, and update `README.md` when actual usage changes.
