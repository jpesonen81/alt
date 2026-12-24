# Munjuttu CI and online services

The testing stack needs these online services:

| Service | Role |
| --- | --- |
| GitHub | Source repo `jpesonen81/alt` and GitHub Actions deploys |
| Clerk | Application sign-in and session identity |
| Cloudflare Workers | Static frontend and HTTP API |
| Turso | Durable entries and attachment metadata |
| Upstash Redis | Realtime Pub/Sub |
| Upstash Blob | Private WebP image objects |
| Render | WebSocket gateway `munjuttu-ws` |
| Docker Hub | Private `linux/amd64` gateway image Render pulls |
| Sentry | Errors, traces, logs, source maps, and uptime checks |

Account signup URLs are at the top of [`README.md`](./README.md).

Local secrets stay in gitignored `.dev.vars`. Runtime secrets stay on Cloudflare and Render. Deploy credentials live only as `testing` environment secrets on `jpesonen81/alt`. Frontend build variables stay repository variables.

## What CI needs

A normal deploy reuses the live runtime secrets. Do not copy `.dev.vars` into GitHub.

Leave these on the Worker `munjuttu-api`: `CLERK_SECRET_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`, `UPSTASH_BLOB_TOKEN`, `SENTRY_DSN`.

Leave these on Render `munjuttu-ws`: `CLERK_SECRET_KEY`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `UPSTASH_REDIS_URL`, `SENTRY_DSN`, `APP_ENV`, `ALLOWED_ORIGINS`.

Store these as GitHub Actions environment secrets on the `testing` environment. That environment accepts deployments only from `master` and `feat/frontend-integration`:

| Secret | Purpose |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | `cf` deploy auth; local `cf` browser login cannot be reused in CI |
| `CLOUDFLARE_ACCOUNT_ID` | Selects the Cloudflare account |
| `TURSO_DATABASE_URL` | Apply pending Turso migrations before an API deploy |
| `TURSO_AUTH_TOKEN` | Turso auth for that migrate step |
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

The `testing` environment secrets and repository variables are stored on `jpesonen81/alt`. The Cloudflare CI token for that environment is the account token `munjuttu-github-actions-testing-env` with Workers Scripts read/write and Account Settings read. Manual workflow runs can deploy only from `master` or `feat/frontend-integration`. Repository-level copies of the deploy secrets are removed so another branch cannot read them. Render auto-deploy is off and the service runs a digest-pinned private image, so CI must build, push, and deploy that image. A deploy hook alone would restart the old image.

GitHub Actions is the only deploy controller. Cloudflare Workers Builds and Render auto-deploy stay off. [`.github/workflows/deploy.yaml`](./.github/workflows/deploy.yaml) runs on push to `master` or `feat/frontend-integration`. The frontend job builds and deploys when `frontend/src/` changes, or when a frontend build input such as `package.json`, `vite.config.ts`, or `index.html` changes. The API job runs when `api/` or `turso/` files change, because API tests import the Turso migrator. The gateway job runs only when `ws-service/` deployable files change. Test files, test config, and Markdown never trigger a deploy by themselves. A `ws-service` code change builds the `linux/amd64` image, pushes a digest to Docker Hub, and deploys that digest to Render. Unrelated component changes skip the matching build. `workflow_dispatch` rebuilds every component, and only from `master` or `feat/frontend-integration`.
