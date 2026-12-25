# Render: gateway hosting notes

> Research snapshot: 2026-12-23. Munjuttu usage notes updated 2026-12-24.
>
> Pricing and limits can change. Confirm the current plan and dashboard usage before deployment.

Render hosts the Munjuttu WebSocket gateway. The frontend and Worker API run on Cloudflare. The repo overview is [`../README.md`](../README.md). Gateway deploy steps are in [`../ws-service/README.md`](../ws-service/README.md).

## Smoke test

```bash
curl -fsS https://munjuttu-ws.onrender.com/healthz
```

Expected: `ok`. Then open the testing frontend, sign in, and confirm Diary live status and Chat reconnect after a Render cold start. Check the Render dashboard for deploys and logs if it fails.

<details>
<summary>Render usage, limits, and provider reference</summary>


## Munjuttu usage

- The testing gateway is the Render web service `munjuttu-ws` at `https://munjuttu-ws.onrender.com`.
- The service is a Docker web service. It runs a private `linux/amd64` image from Docker Hub. GitHub Actions builds and deploys that image; Render auto-deploy stays off.
- Health checks use `GET /healthz`.
- Runtime env includes `CLERK_SECRET_KEY`, `UPSTASH_REDIS_URL`, `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, and `ALLOWED_ORIGINS`. Render injects `PORT`.
- The current instance uses Render's free web plan.
- Turso and Upstash remain the data services. Render Postgres and Render Key Value are unused.

## Web services

Render web services support custom Docker containers, HTTP/2, TLS, custom domains, environment variables, and managed TLS. The container listens on the port Render assigns through `PORT`.

## Free web service

| Limitation | Free tier behavior |
| --- | --- |
| Cost | $0 |
| RAM | 512 MB |
| Instance hours | 750 hours/workspace/month |
| Idle behavior | Spins down after 15 minutes without inbound HTTP or WebSocket traffic |
| Wake-up | A request restarts it, typically taking about one minute |
| Scaling | One instance only |
| Persistent disk | Not supported |
| Local filesystem | Ephemeral; lost on redeploy, restart, or spin-down |
| Private network ingress | Not supported |
| Shell/SSH | Not supported |
| Service jobs | One-off jobs are not supported |
| Production suitability | Not recommended |

The 750-hour allowance is workspace-wide. Free web services count against workspace outbound bandwidth and build-pipeline minute allowances.

Free-instance spin-down matters for the gateway: the first WebSocket connection after a pause can wait for a cold start. Render documents inbound HTTP or WebSocket traffic as the activity that keeps a free instance awake. Keepalive ping/pong frames are WebSocket control frames; confirm current Render behavior if always-on availability becomes a requirement.

## Paid compute

The 2026-12-23 Render pricing snapshot listed paid web services starting around $7/month for a less-than-1-CPU, 512 MB instance. A paid web service becomes appropriate when cold starts are unacceptable or the gateway must stay available.

Compute is billed by service and prorated to the second.

## Other Render products

Render also offers static sites, background workers, Postgres, and Redis-compatible Key Value. Munjuttu currently uses Cloudflare Workers Static Assets for the frontend and Cloudflare Workers for the API. Turso holds durable records. Upstash Redis holds realtime Pub/Sub. Those Render data services stay unused: free Postgres expires after 30 days, and free Key Value is memory-only.

## Sources

- [Render pricing](https://render.com/pricing)
- [Render free instances](https://render.com/docs/free)
- [Render web services](https://render.com/docs/web-services)
- [Render docs](https://render.com/docs)
</details>
