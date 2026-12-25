# Render provider-notes agent instructions

This file applies to the hosting notes in `render/` and Render-specific deployment decisions. Gateway code belongs in `ws-service/`.

The root [`AGENTS.md`](../AGENTS.md) holds repo-wide status. [`README.md`](./README.md) contains the Render research snapshot; [`../ws-service/README.md`](../ws-service/README.md) and [`../CI.md`](../CI.md) contain the gateway and deployment contracts.

## Working rules

- Render hosts the Go WebSocket gateway as a Docker web service. The frontend and HTTP API remain on Cloudflare; Render Postgres and Key Value are unused.
- GitHub Actions builds the static `linux/amd64` image, pushes its digest to Docker Hub, and deploys that digest to Render. Render auto-deploy stays off.
- Keep runtime credentials in Render environment variables or the approved CI environment. Never bake secrets into the image or commit them to the repository.
- Preserve `GET /healthz` as the lightweight health check. Do not assume persistent local disk or always-on free-instance capacity; Chat membership is process-local and in memory.
- Keep pricing and free-tier claims sourced and date-stamped, and verify the Render dashboard before changing plans or service settings.
