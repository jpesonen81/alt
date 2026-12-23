# Upstash: free-tier overview

> Research snapshot: 2026-12-23
>
> Pricing and limits can change. This document summarizes information published on Upstash's pricing and documentation pages; verify the live console before relying on it for a design or budget.

Upstash offers serverless, managed data and messaging services built primarily for HTTP/serverless applications. It is especially useful as a replacement or complement to AWS managed services because databases are accessed through regional REST endpoints as well as SDKs and common protocols. This makes it convenient for Vercel, Cloudflare Workers, AWS Lambda, Next.js, edge runtimes, and applications that cannot keep a traditional connection pool open.

## Why Upstash is interesting for this project

The most useful AWS alternatives in Upstash's portfolio are:

1. **Redis** for DynamoDB-like caching, counters, sessions, rate limiting, locks, queues, pub/sub, leaderboards, feature data, and short-lived application state.
2. **Blob** for S3-compatible object storage, public or private files, CDN delivery, uploads, images, exports, backups, and generated artifacts.
3. **Vector** for a small semantic-search or embedding index.
4. **QStash** for scheduled jobs and HTTP message delivery.
5. **Workflow** for durable HTTP/serverless workflows.

Redis and Blob are the main candidates for an AWS-light or AWS-free architecture. Vector, QStash, and Workflow are useful adjuncts, but their free quotas are small and should be treated as prototype limits.

## Redis

Upstash Redis is a managed Redis service with per-request billing and serverless HTTP access. The service exposes Redis over HTTP/REST as well as Redis clients and SDKs, so it does not require a long-lived TCP connection in every application environment. It supports standard Redis-style data structures and commands, including strings, hashes, lists, sets, sorted sets, and related primitives.

### Free Redis tier

According to Upstash's current Redis pricing page:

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

For a one-off Redis experiment, Upstash also provides a temporary database created with a POST to `https://upstash.com/start-redis`, with no signup or credit card. That database is deleted after 72 hours unless claimed in the console. It is useful for agents and throwaway prototypes, not for persistent service data.

### Redis use cases

Good fits include:

- **Caching:** API responses, database query results, rendered pages, or third-party responses.
- **Rate limiting:** User, API, or IP-level request quotas.
- **Sessions:** Fast, short-lived web session state.
- **Feature flags and configuration:** Small frequently read values or settings.
- **Counters and leaderboards:** Page views, usage totals, scores, and rankings.
- **Idempotency:** Store processed request IDs for webhooks or payment flows.
- **Temporary locks:** Coordination primitives, although Redis locks are not a substitute for every database transaction.
- **Queues and pub/sub:** Small queues or real-time fan-out, when Redis semantics meet the application's durability requirements.
- **Serverless coordination:** A shared store that is reachable without keeping a database connection alive.
- **Edge applications:** REST access can be useful for Workers and serverless functions.

Redis is an especially strong fit for small applications where 500,000 commands and 250 MB are enough, and where HTTP access is more valuable than a dedicated Redis instance.

### Limitations and gotchas

- **Command and bandwidth counting matter:** A 500,000-command quota is not equivalent to 500,000 application actions if each action performs several Redis commands.
- **Free capacity is small:** 250 MB is suitable for caches and metadata, not for large media or bulk datasets.
- **One database:** The free account is limited to one Redis database.
- **Global replication can cost more:** A write is replicated to the primary, candidate, and configured read regions. The free tier allows up to one read region. Replication is important for write cost and consistency behavior.
- **Eventual consistency for read regions:** Upstash documents global Redis read regions as eventually consistent. A recent write may briefly be stale in a read replica.
- **Choose a primary region carefully:** Place it near write activity and add read regions near heavy read clients.
- **Plan for caps:** The page states that Redis may rate limit or behave differently if bandwidth/storage limits are exceeded unless auto-upgrade is enabled.
- **Do not store secrets unnecessarily:** Use a secrets manager or environment variables for credentials and administrative configuration.

### Redis paid scale

Redis also offers:

- **Pay-as-you-go:** $0.20 per 100,000 commands, with storage $0.25 per GB and unlimited monthly commands. Upstash publishes 200 GB/month as free bandwidth on this plan, with egress beyond that billed at $0.03/GB.
- **Fixed plans:** $10/month from 250 MB upward, plus $5 per configured read region on the lowest tier. Fixed plans remove command-count billing and include bandwidth and throughput limits.
- **Storage after upgrade:** Storage is charged daily based on average total data, including replicas and regions.
- **Budgets:** A pay-as-you-go database can have a maximum monthly budget.
- **Prod Pack:** Additional $200/month per database for an uptime SLA, SOC 2, encryption at rest, Prometheus/Datadog, and multi-zone HA.
- **Enterprise:** Custom pricing and dedicated resources.

The precise fixed tiers are documented on Upstash's pricing page. A fixed plan is usually preferable only for predictable high throughput, because command count is no longer the billing variable.

## Upstash Blob

Upstash Blob is a global object-storage service. It is the closest direct S3 object-storage alternative in this portfolio. It has an SDK, public/private buckets, and temporary S3-compatible credentials. It can be used with the AWS SDK or CLI, as well as S3-compatible tools.

Objects are not tied to a region: buckets are global and files are replicated to a worldwide CDN. A single public bucket URL can serve public files, while private buckets require signed reads.

### Free Blob tier

Each bucket has the following monthly free allowance:

| Limit | Free tier, per bucket |
| --- | --- |
| Storage | 1 GB |
| Simple operations | 10,000/month |
| Advanced operations | 2,000/month |
| Egress/bandwidth | 10 GB/month |
| Object size | 5 TB maximum per object |
| Public/private buckets | Supported |

Simple operations include reads, downloads, metadata reads (`HEAD`), and bucket-level reads. Advanced operations include uploads, copies, renames, and listings. Deletes are free.

The free caps reset on the 1st of each UTC month. After an operations or egress cap is reached, the bucket stops serving until the next month. Past 1 GB, the bucket becomes read-only: uploads are refused until enough storage is deleted.

### Blob use cases

Useful scenarios include:

- User avatars and uploaded images
- Attachments and exported documents
- Public web assets
- Small backups or database exports
- Generated reports, PDFs, and invoices
- AI-generated downloads or uploaded analysis files
- Static files that should have a global CDN
- S3-compatible migration staging

Blob is particularly attractive for small public assets because it has no region selection and uses a CDN edge automatically. It is more convenient than configuring regions, replication, and CDN behavior manually.

### Blob limitations and gotchas

- **Free caps are per bucket, not one account-wide pool:** A new bucket gets its own free allowances, but data and operations should still be managed deliberately.
- **Advanced operations are much more limited:** 2,000 uploads/list/copy/rename operations per month is easy to exhaust on frequent automation.
- **Storage is read-only, not deleted, after the cap:** Reads continue; writes stop until storage is reduced.
- **No long-term archive tier:** Blob is general object storage, not a separate cold-storage or backup lifecycle service.
- **Lifecycle policies may need evaluation:** Check the live documentation for retention, multipart, signed URL, CORS, and cache behavior before production use.
- **Public/private design:** Public buckets expose reads to everyone through the bucket URL. Private buckets require credentials or signed access for reads.
- **No replication fee:** Upstash states that CDN replication and cross-region transfer are included rather than separately billed.

### Blob paid scale

After upgrading a bucket to Pay as You Go:

- Storage: $0.02/GB/month, based on monthly average bucket size.
- Simple operations: $0.30 per million.
- Advanced operations: $4.50 per million.
- Egress: 1 TB free per bucket/month, then $0.02/GB.
- Uploads are free.
- Requests rejected on authentication or Upstash-side 5xx failures are not billed.

On the paid plan, storage and operations begin billing from the first unit. The free plan never charges.

This is potentially economical for a project with less than 1 GB of data and modest traffic. It becomes less suitable if daily uploads or listings exceed the 10,000/2,000 free operation quotas.

## Other Upstash products

### Vector

Upstash Vector is a serverless vector index for embeddings and semantic search.

| Free limit | Value |
| --- | --- |
| Daily query/update limit | 10,000 |
| Maximum vectors | 200 million |
| Maximum dimensions | 1,536 |
| Maximum indexes | 10 |
| Maximum namespaces | 100 |
| Maximum total data | 1 GB |

A useful free tier for prototypes, but Upstash publishes storage charges on paid plans and a 10,000 daily request limit on the free plan. It could be a good fit for a small search, RAG, recommendation, or duplicate-detection prototype. Vector is not a general object store and should not replace Redis or Blob.

### QStash

QStash is an HTTP message broker for scheduled delivery, retries, topics, and delayed jobs.

The free tier includes 1,000 messages per day and 50 GB bandwidth. A delivery attempt is billed as a message, and retries count as additional messages. Publishing to a topic is billed once per subscribed endpoint. A 1 MB maximum message size applies to free usage.

It is useful for serverless webhooks and background tasks, but should be compared with provider-native cron and queue features. QStash becomes less attractive when retry and fan-out traffic increases, because each delivery attempt counts.

### Workflow

Upstash Workflow provides durable workflows built on QStash. The free tier includes 1,000 steps per day, 1 MB messages, 10 concurrent steps, 50 GB bandwidth, and 1,000 workflow runs.

It can be useful for retries, waiting, parallel steps, external HTTP calls, and durable multi-step serverless applications. A retry or a call step consumes extra billed steps; workflow execution may fail or throttle after the daily quota.

## Comparison with AWS services

| Need | AWS concept | Upstash option | Small-project assessment |
| --- | --- | --- | --- |
| Caching/key-value | ElastiCache or DynamoDB | Redis | Excellent for Redis-compatible low-volume state |
| Object storage | S3 | Blob | Excellent for small assets and uploads |
| Vector search | OpenSearch or Bedrock knowledge base components | Vector | Good for prototypes |
| HTTP queues/schedules | SQS + EventBridge | QStash | Good for small serverless jobs |
| Durable workflows | Step Functions | Workflow | Good for 1,000-step/day prototypes |

## Recommended starter architecture

For a small serverless application:

1. Use **one Redis database** for caching, rate limits, sessions, and short-lived counters.
2. Set `EXPIRE` on cache entries and nonessential state to preserve the 250 MB storage quota.
3. Prefer batchable operations and avoid repeating full Redis round trips for one application request.
4. Use **one Blob bucket** for user uploads and static generated assets.
5. Keep public assets in a public bucket; keep private files private and use signed access.
6. Compress or size images before upload and delete abandoned temporary objects.
7. Add QStash only if HTTP retries, delayed delivery, or scheduled webhooks are needed.
8. Add Vector only for a demonstrated semantic-search or embedding need.

## Redis and Blob fit decision

**Choose Redis when** the data needs low-latency reads, Redis commands, counters, expiration, or a shared serverless cache.

**Choose Blob when** the data is a file, export, media object, backup, or downloadable artifact that should be stored independently of the application's database.

**Do not use Redis as the only durable data store** unless its persistence and consistency characteristics match the application's recovery requirements.

**Do not use Blob for structured application records**; it lacks the query and transaction behavior of a database.

## Sources

- [Upstash Redis pricing](https://upstash.com/pricing/redis)
- [Upstash Blob pricing](https://upstash.com/pricing/blob)
- [Upstash Vector pricing](https://upstash.com/pricing/vector)
- [Upstash QStash pricing](https://upstash.com/pricing/qstash)
- [Upstash Workflow pricing](https://upstash.com/pricing/workflow)
- [Upstash Redis global database documentation](https://upstash.com/docs/redis/features/globaldatabase)
- [Upstash documentation index](https://upstash.com/docs/llms.txt)

