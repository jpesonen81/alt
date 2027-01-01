# Upstash: Redis and Blob notes

> Research snapshot: 2026-12-23. Munjuttu usage notes updated 2026-12-24.
>
> Pricing and limits can change. This document summarizes information published on Upstash's pricing and documentation pages; verify the live console before relying on it for a design or budget.

Upstash provides the serverless Redis and Blob services in the Munjuttu stack. Redis is live for realtime Pub/Sub. Blob is the private store for Worker-proxied WebP images.

The repo overview is [`../README.md`](../README.md). Worker publish details are in [`../api/README.md`](../api/README.md). Gateway subscribe details are in [`../ws-service/README.md`](../ws-service/README.md). Durable records stay in [`../turso/README.md`](../turso/README.md).

## Smoke test

With the API and gateway configured:

1. Check Worker `GET /health/ready`; Turso must be ready, while Redis or Blob may be `degraded`.
2. Make one diary write and confirm the signed-in gateway client refreshes.
3. Upload one WebP and read it through the Worker; no Blob URL or token should appear in browser responses.

Expected: realtime publish and private image proxying work, and Turso remains authoritative. Test rate limits separately with throwaway accounts.

<details>
<summary>Redis, Blob, and provider reference</summary>


## Munjuttu usage

- The Worker publishes `ENTRY_CHANGED` and sanitized `PUBLIC_POST_CHANGED` events to Redis channel `realtime:events` with the Upstash REST API (`UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN`).
- The Go gateway subscribes with the TLS Redis URL (`UPSTASH_REDIS_URL`, `rediss://...`).
- A publish failure does not fail the HTTP write. Turso remains the source of truth.
- Disposable mint/login rate limiting is implemented; broader write rate limiting and recent-list caching are deferred. Create idempotency is durable in Turso, not Redis.
- Image uploads are Worker-proxied. The API accepts WebP only, at most 2 MiB each and 6 images per entry. The Worker stores bytes in a private bucket with `UPSTASH_BLOB_TOKEN`. Turso keeps attachment metadata. The browser never receives the Blob token or a Blob URL. Public posts read images through unauthenticated Worker routes. Video and audio stay deferred.
- Vector, QStash, and Workflow are unused in this POC.

Local secret names are in [`../.dev.vars.example`](../.dev.vars.example).

## Redis

Upstash Redis is a managed Redis service with HTTP/REST access as well as Redis protocol clients. The Worker uses REST because it cannot keep a TCP subscriber open. The gateway uses a TLS Redis connection.

### Free Redis tier

According to Upstash's Redis pricing page at the 2026-12-23 snapshot:

| Limit | Free tier |
| --- | --- |
| Monthly price | $0 |
| Maximum databases | 1 |
| Data size | 250 MB |
| Monthly bandwidth | 10 GB |
| Monthly commands | 500,000 |
| Read regions | Up to 1 free read region |
| Primary and read region availability | AWS, GCP, and other supported regions |

Operational commands such as `AUTH`, `HELLO`, `SELECT`, `COMMAND`, `CONFIG`, `INFO`, `PING`, `RESET`, and `QUIT` are not charged.

### Redis fit for Munjuttu

Current use:

- Pub/Sub fan-out from the Worker to the gateway.
- Fail-closed disposable session mint/login rate limits.

Later use, still deferred:

- Broader write rate limits
- Short-lived recent-entry cache

Redis stays a supporting store. Durable diary records stay in Turso.

### Limitations and gotchas

- Command and bandwidth counting matter: one application action can use several Redis commands.
- Free capacity is 250 MB and one database.
- Place the primary region near write activity.
- Plan for caps if bandwidth or storage limits are exceeded.
- Keep Redis credentials in Worker secrets and gateway env.

### Redis paid scale

From the same 2026-12-23 snapshot:

- **Pay-as-you-go:** $0.20 per 100,000 commands, with storage $0.25 per GB. Upstash publishes 200 GB/month as free bandwidth on this plan, with egress beyond that billed at $0.03/GB.
- **Fixed plans:** $10/month from 250 MB upward, plus $5 per configured read region on the lowest tier.
- **Prod Pack:** additional $200/month per database for an uptime SLA, SOC 2, encryption at rest, Prometheus/Datadog, and multi-zone HA.

Confirm current tiers on the pricing page before upgrading.

## Upstash Blob

Upstash Blob is the object store for diary images. Objects stay private. The Worker authorizes uploads and downloads. Direct public media access is outside the design. This pass stores still WebP images only.

### Free Blob tier

Each bucket has the following monthly free allowance from the 2026-12-23 snapshot:

| Limit | Free tier, per bucket |
| --- | --- |
| Storage | 1 GB |
| Simple operations | 10,000/month |
| Advanced operations | 2,000/month |
| Egress/bandwidth | 10 GB/month |
| Object size | 5 TB maximum per object |
| Public/private buckets | Supported |

Simple operations include reads, downloads, metadata reads (`HEAD`), and bucket-level reads. Advanced operations include uploads, copies, renames, and listings. Deletes are free.

The free caps reset on the 1st of each UTC month. After an operations or egress cap is reached, the bucket stops serving until the next month. Past 1 GB, the bucket becomes read-only until enough storage is deleted.

### Blob limitations and gotchas

- Free caps are per bucket.
- Advanced operations are limited to 2,000 per month on the free tier.
- Private buckets require credentials or signed access for reads.
- Check live documentation for retention, multipart, signed URL, CORS, and cache behavior. Munjuttu does not use browser signed upload URLs.

### Blob paid scale

After upgrading a bucket to Pay as You Go, from the 2026-12-23 snapshot:

- Storage: $0.02/GB/month
- Simple operations: $0.30 per million
- Advanced operations: $4.50 per million
- Egress: 1 TB free per bucket/month, then $0.02/GB
- Uploads are free

## Sources

- [Upstash Redis pricing](https://upstash.com/pricing/redis)
- [Upstash Blob pricing](https://upstash.com/pricing/blob)
- [Upstash Redis global database documentation](https://upstash.com/docs/redis/features/globaldatabase)
- [Upstash documentation index](https://upstash.com/docs/llms.txt)
</details>
