# Munjuttu CI and online services

The testing stack needs these online services:

| Service | Role |
| --- | --- |
| GitHub | Source repo `jpesonen81/alt` and future Actions deploys |
| Clerk | Application sign-in and session identity |
| Cloudflare Workers | Static frontend and HTTP API |
| Turso | Durable entries and attachment metadata |
| Upstash Redis | Realtime Pub/Sub |
| Upstash Blob | Private WebP image objects |
| Render | WebSocket gateway `munjuttu-ws` |
| Docker Hub | Private `linux/amd64` gateway image Render pulls |
| Sentry | Errors, traces, logs, source maps, and uptime checks |

Local secrets stay in gitignored `.dev.vars`. Runtime secrets stay on Cloudflare and Render. GitHub Actions currently has no repository secrets or variables.

## What CI needs

A normal deploy reuses the live runtime secrets. Do not copy `.dev.vars` into GitHub.

Leave these on the Worker `munjuttu-api`: `CLERK_SECRET_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `UPSTASH_BLOB_TOKEN`, `SENTRY_DSN`.

Leave these on Render `munjuttu-ws`: `CLERK_SECRET_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `UPSTASH_REDIS_URL`, `SENTRY_DSN`, `APP_ENV`, `ALLOWED_ORIGINS`.

Store these as GitHub Actions secrets:

| Secret | Purpose |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | `cf` deploy auth; local `cf` browser login cannot be reused in CI |
| `CLOUDFLARE_ACCOUNT_ID` | Selects the Cloudflare account |
| `SENTRY_AUTH_TOKEN` | Frontend and API source-map upload |
| `RENDER_API_KEY` | Deploy the new gateway image |
| `DOCKERHUB_USERNAME` | Push the private gateway image |
| `DOCKERHUB_TOKEN` | Docker Hub access token for that push |

Store these as GitHub Actions variables. They are baked into the frontend bundle:

- `VITE_CLERK_PUBLISHABLE_KEY`
- `VITE_API_BASE_URL=https://munjuttu-api.munjuttu.workers.dev`
- `VITE_WS_BASE_URL=https://munjuttu-ws.onrender.com`
- `VITE_SENTRY_DSN`
- `VITE_SENTRY_ENVIRONMENT=testing`

Add secrets in the repo under Settings → Secrets and variables → Actions, or with `gh secret set NAME` and `gh variable set NAME`. Create a Cloudflare API token with Workers edit rights, a Docker Hub access token, and a Render API key. Render auto-deploy is off and the service runs a digest-pinned private image, so CI must build, push, and deploy that image. A deploy hook alone would restart the old image.

The draft [`.github/workflows/deploy.yaml`](./.github/workflows/deploy.yaml) is only a starting sketch. It still targets `main`, `worker/`, `render-api/`, Wrangler, and Cloudflare Pages. This repo uses `master`, `api/`, `ws-service/`, the `cf` CLI, and the Docker Hub image path above.
