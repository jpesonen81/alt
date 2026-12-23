# Render: deployment overview

> Research snapshot: 2026-12-23
>
> Pricing and limits can change. Confirm the current plan and dashboard usage before deployment.

Render supports the two deployment surfaces needed by the proposed application:

- **Static sites** for a frontend built with React, Next.js in static-export mode, Vue, Svelte, or another static framework.
- **Web services** for a dynamic API or containerized backend.
- **Background workers** for jobs that do not serve HTTP.
- **Postgres** and **Redis-compatible Key Value** managed data services.
- **Custom Docker containers** for runtimes or dependencies that are not directly supported.

This makes Render a convenient POC platform: the frontend can be hosted globally over a CDN while the API runs as a container or native web service and accesses Turso and Upstash externally.

## Static sites

Render static sites are free to deploy and served over a global CDN. A static site is appropriate for:

- React or Svelte single-page applications
- Static Next.js output
- Vue applications
- Blogs and documentation
- A browser-only frontend that calls a separate API

Useful features include:

- Git-connected automatic deploys
- Pull request preview deployments
- Immediate CDN cache invalidation after successful deploy
- Custom domains and automatic TLS
- Redirects, rewrites, and custom response headers
- Brotli compression and HTTP/2
- DDoS protection

Static sites do not run application server code. A Next.js application that uses server actions, route handlers, middleware, or server-side rendering should be deployed as a web service unless it is configured for static export.

## Container and web-service deployment

Render web services support:

- Node.js, Python, Go, Rust, Ruby, Elixir, and common native runtimes
- Custom Docker containers
- HTTP/2 and TLS
- Custom domains
- Private services on paid plans
- Pull request previews and rollbacks
- Zero-downtime deploys
- Environment variables and secrets
- Managed TLS

A Dockerized backend is the intended fallback if the framework/runtime is not available natively or needs a precise system dependency. The container should listen on the port Render assigns through the `PORT` environment variable.

Free web services support basic deployment features but are not suitable for the POC once it needs reliable availability.

## Free plan

Render offers free static sites and Free compute instances for supported web services, Postgres, and Redis-compatible Key Value services.

### Free web service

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

The 750-hour allowance is workspace-wide. It can cover about one service running continuously for most of a month, but multiple free services consume the allowance faster.

Free web services count against workspace outbound bandwidth and build-pipeline minute allowances. Exceeding bandwidth or build limits can cause supplementary billing or suspension/build disabling depending on workspace payment and spend settings.

### Free static site

Static sites are free to deploy and are served by Render's CDN. They use the workspace's included outbound bandwidth and pipeline minutes. Custom domains and TLS are supported.

Static hosting is suitable for the POC frontend, with no runtime cost for server-side React rendering.

### Free managed data services

Render Postgres:

- 1 GB fixed storage
- One Free database per workspace
- Expires 30 days after creation
- 14-day grace period after expiration before deletion
- No backups
- No managed connection pooling

Render Key Value:

- Redis-compatible
- One Free instance per workspace
- In memory only
- Data is lost after restarts or maintenance
- Data is lost if upgrading the instance

For this application, Turso and Upstash remain preferable to Render Postgres and Render Key Value for their free persistence/Redis-oriented POC characteristics. Render Key Value is ephemeral on the Free plan and should not hold the source of truth.

## Paid compute

The current Render pricing page includes paid web services starting around $7/month for a less-than-1-CPU, 512 MB instance and larger plans as compute and memory increase.

There is no need to choose a paid service for an initial static frontend or a proof-of-concept backend. A paid web service becomes appropriate when:

- Cold starts from spin-down are unacceptable
- The service needs WebSocket clients that keep it active
- Background work or private-network ingress is required
- The backend must handle traffic reliably
- Persistent local disks or scaling are needed

Compute is billed by service and prorated to the second.

## Deployment architecture

Recommended POC layout:

```text
Browser
  |
  | HTTPS
  v
Render Static Site
  |
  | HTTPS API requests
  v
Render Web Service
  |
  +--> Turso: durable application database
  |
  +--> Upstash Redis: cache, rate limits, idempotency
  |
  +--> Upstash Blob: diary images, videos, and audio
```

This keeps the frontend and backend separately deployable:

- Deploy the static frontend to Render as a Static Site.
- Deploy the API or full-stack server application to Render as a Web Service.
- Store durable application records in Turso.
- Store short-lived and supporting state in Upstash Redis.
- Store files in Upstash Blob and keep ownership/metadata in Turso.

For a frontend-only POC, a static site is sufficient. If using Next.js server actions or server-side routes, deploy the application as a web service rather than assuming static export support.

## Render vs application needs

| Requirement | Render feature |
| --- | --- |
| Static frontend | Static Site |
| REST or GraphQL API | Web Service |
| Docker backend | Custom Docker Web Service |
| Preview environments | Pull request previews |
| HTTPS and custom domain | Included for static sites and web services |
| Jobs | Cron Job or paid Background Worker, depending on workload |
| Persistent SQL | Turso or paid Render Postgres |
| Redis-style cache | Upstash Redis or paid Render Key Value |
| Object storage | External provider such as Upstash Blob |

## Cost and reliability cautions

- Free web services spin down after inactivity and lose local filesystem changes.
- The one-minute cold-start target is a POC limitation, not production behavior.
- Free Postgres expires after 30 days and has no backups.
- Free Key Value is memory-only and unsuitable for durable state.
- Free web services cannot receive private-network traffic.
- External API/object-storage traffic may contribute to service-initiated traffic limits.
- Static and dynamic Render services share workspace bandwidth and build-pipeline allowances.
- Use environment variables/secrets for Turso and Upstash credentials.
- Pin and test Docker base-image/runtime versions for repeatable deploys.

## Sources

- [Render pricing](https://render.com/pricing)
- [Render free instances](https://render.com/docs/free)
- [Render static sites](https://render.com/docs/static-sites)
- [Render web services](https://render.com/docs/web-services)
- [Render docs](https://render.com/docs)
