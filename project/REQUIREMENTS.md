# Munjuttu Requirements

> Status: draft for review
>
> This document defines the initial proof of concept. It is intentionally implementation-neutral except for the selected POC hosting and data architecture. Unresolved product decisions are marked with **TBD**.

## Current implementation status

- Entries CRUD is implemented with Clerk authentication and owner-scoped Turso/Drizzle queries. Entries default to private; owners can publish a sanitized public post.
- Redis rate limiting, create idempotency, and recent-list caching are deferred to the Redis milestone; the related cache-invalidation and idempotency behavior is not yet active.
- The current list endpoint defaults to 20 items with a maximum of 100 and rejects cursor pagination. Entry writes allow titles up to 100 characters, bodies up to 2,000 characters, and moods up to 50 characters; JSON request bodies are capped at 16 KiB.

## 1. Goal

Build and deploy **Munjuttu**, a small private diary/journal application, to prove:

1. A browser application can be hosted as a static frontend.
2. A stateless HTTP API can run as a Cloudflare Worker.
3. Durable diary data can live in Turso.
4. Redis caching and request controls can be implemented with Upstash Redis.
5. Clerk authentication can identify private application users.
6. Images, videos, and audio can be stored in Upstash Blob and associated with diary entries.
7. The POC can grow into a production application without rewriting every provider boundary.

The primary success criterion is a working end-to-end flow: create a diary entry, retrieve it, update it, and delete it through the deployed frontend and API.

## 2. Scope

### 2.1 In scope

- A minimal responsive web interface
- SolidJS frontend written in TypeScript
- Private diary entry creation
- Chronological entry listing
- Entry detail view
- Entry editing
- Entry deletion
- Opt-in public sharing of an entry, including a shareable public post view
- Clerk authentication for private application users
- Turso persistence
- Upstash Blob media storage
- Image, video, and audio attachments for entries
- Redis rate limiting
- Redis idempotency for entry creation
- Short-lived entry-list caching
- Render static-site deployment for the frontend
- Cloudflare Worker deployment for the API
- Environment-based configuration
- Basic health and readiness checks
- Automated tests for core entry operations
- Documentation for local development and deployment

### 2.2 Out of scope for the first POC

- Collaborative diaries
- Multi-user teams or organization management
- Rich text editor and media embedding
- Full-text search
- Offline-first synchronization
- Push notifications
- End-to-end encryption
- Data migration/import/export
- Mobile applications
- Admin dashboard
- Production-grade observability
- Internationalization
- Marketing pages

Upstash Blob is a first-phase requirement for image, video, and audio attachments.

## 3. Users

### 3.1 POC user

The initial POC may use:

- Clerk email/password or email-code sign-in
- Optional one social provider

Clerk is the selected authentication strategy for the POC.

Every entry is associated with the stable Clerk `user_id`. Private entries stay owner-only. An owner may mark an entry Public; anyone with the post ID can then read the sanitized public projection. The provider account used for application deployment is not the application user's identity.

## 4. Functional requirements

### FR-1: Create an entry

The application shall allow a user to create a diary entry containing:

- Title
- Body
- Optional mood
- Visibility, defaulting to private
- Created timestamp
- Updated timestamp

Titles must be non-empty and at most 100 characters; bodies must be non-empty and at most 2,000 characters. Optional moods are at most 50 characters. JSON request bodies are capped at 16 KiB.

### FR-2: List entries

The application shall list entries belonging to the current user in descending creation-time order.

The POC may use pagination or a fixed recent-entry limit. The expected maximum displayed entries is **TBD**.

### FR-3: View an entry

The application shall allow the user to open a single entry by ID and receive only their own entry.

### FR-4: Update an entry

The application shall allow the user to update title, body, optional mood, and visibility.

The updated entry shall have a new `updated_at` timestamp. When the Redis milestone is implemented, the request shall invalidate or refresh any cached recent-entry list.

### FR-5: Delete an entry

The application shall allow the user to permanently delete an entry.

Deletion shall require confirmation in the UI. When the Redis milestone is implemented, deletion shall invalidate or refresh the cached recent-entry list.

### FR-5.1: Public posts

The application shall let anyone read a Public entry by ID without signing in. Discover may return one random Public post. Public responses shall include only the post ID, title, body, mood, and publication timestamp.

### FR-6: Authentication

The application shall reject unauthenticated create, read, update, or delete operations on private entries. Unauthenticated readers may fetch a public post by ID or a random public post.

The backend shall verify the Clerk session and derive the Clerk user ID. A request shall not be allowed to supply a different user ID that overrides the verified identity.

The POC shall support Clerk sign-up/sign-in according to the selected frontend framework. Waitlist, organizations, and production enterprise onboarding are not required.

### FR-7: Rate limiting

Write operations should be rate limited by user or session. Upstash Redis may implement the counters.

The initial limits are **TBD**. The UI/API shall return a clear retry or throttling response when the limit is reached.

### FR-8: Idempotency

Entry creation should accept an idempotency key and prevent duplicate entries when a client retries the same request.

The idempotency key and response should remain associated in Redis for a short TTL.

### FR-9: Cache behavior

The service may cache each user's recent-entry list in Redis.

- Cache misses query Turso.
- Cache hits avoid a Turso query.
- Mutations invalidate or refresh the user's cache.
- Cache entries use a short TTL.
- Redis failures shall not prevent a read or write from reaching the source of truth.

### FR-10: Health

The backend shall expose:

- `GET /health/live` for process liveness
- `GET /health/ready` for configuration and dependency readiness

The implementation of dependency checks and whether Redis/Turso failures mark readiness false are **TBD**.

## 5. Data requirements

### 5.1 Source of truth

Turso is the source of truth for durable application data.

```sql
CREATE TABLE entries (
  id TEXT PRIMARY KEY,
  clerk_user_id TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  mood TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_entries_user_created_at
  ON entries (clerk_user_id, created_at DESC);
```

The final database provider remains Turso unless a requirement or test demonstrates a better fit.

### 5.2 Redis data

Redis shall hold supporting data only:

- Rate-limit counters
- Entry-idempotency keys
- Recent-entry list cache
- Optional short-lived session state

Redis data shall not be treated as authoritative for entry records.

### 5.3 Blob/object storage

Upstash Blob is the initial object-storage provider.

- Files shall be stored as objects rather than Turso rows or binary columns.
- Turso shall store attachment metadata and an object key for each file.
- The application shall use a private bucket by default.
- Uploaded files shall be readable only by the authenticated owner.
- Upload limits, MIME type allowlists, and virus/scanning policy are **TBD**.
- The POC shall support images, video, and audio; no fixed total media quota should be assumed.
- Thumbnailing and transcoding are out of scope for the first POC.
- Deleting an entry should remove or schedule removal of its unattached media objects.

Example attachment metadata:

```sql
CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  clerk_user_id TEXT NOT NULL,
  entry_id TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  file_name TEXT NOT NULL,
  media_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
);

CREATE INDEX idx_attachments_entry
  ON attachments (entry_id);

CREATE INDEX idx_attachments_user
  ON attachments (clerk_user_id);
```

## 6. API requirements

The API shall expose, at minimum:

| Method | Path | Purpose |
| --- | --- | --- |
| `GET` | `/health/live` | Process liveness |
| `GET` | `/health/ready` | Dependency/configuration readiness |
| `GET` | `/api/entries` | List recent entries |
| `POST` | `/api/entries` | Create entry |
| `GET` | `/api/entries/:id` | Get one entry |
| `PUT` or `PATCH` | `/api/entries/:id` | Update entry |
| `DELETE` | `/api/entries/:id` | Delete entry |

Exact framework routing and request/response schemas are **TBD**.

The API shall:

- Use JSON request and response bodies.
- Validate input and return client-readable validation errors.
- Return `401` for missing authentication.
- Return `403` for authenticated access to another user's entry.
- Return `404` for missing entries.
- Return `409` for conflicting operations where applicable.
- Return `429` for rate-limit violations.
- Avoid exposing secrets or internal provider errors.
- Use structured application logs without credentials or entry bodies.

## 7. UI requirements

- Minimal responsive layout
- Clerk sign-in and authenticated-user experience
- Entry form for title, body, and mood
- Chronological entry list
- Entry detail view
- Edit and delete actions
- Loading, empty, validation, and error states
- Confirmation before deletion
- Accessible form labels and keyboard operation
- Mobile-friendly layout
- Clear indication of save success or failure

The visual design system and CSS approach are **TBD**.

## 8. Deployment requirements

### 8.1 Hosting and API runtime

- The API shall be deployable as a Cloudflare Worker.
- The frontend shall use SolidJS and TypeScript.
- The frontend shall initially be deployable as a Render Static Site; Cloudflare static hosting may be used instead.
- The frontend shall receive the backend URL through build-time or runtime configuration.
- Worker secrets and bindings shall be configured through Cloudflare's environment configuration.
- Deployments shall support preview deployments for pull requests where available.

### 8.2 Static frontend

The frontend shall be deployable independently of the API.

The frontend build shall:

- Install dependencies reproducibly.
- Define one or more environment variables for API configuration.
- Produce deployable static output.
- Redirect navigation to HTTPS.
- Not embed provider credentials or private secrets.

### 8.3 Worker API

The Worker API shall:

- Support local development with the Cloudflare Workers development tooling.
- Use HTTP request/response semantics for the initial application.
- Be stateless; durable state belongs in Turso, Redis, or Blob.
- Fail fast when required provider configuration is missing.
- Use HTTPS for provider endpoints.

The Worker API remains HTTP request/response. A separate Go WebSocket gateway in `ws-service/` authenticates Clerk clients and fans out Upstash Redis Pub/Sub events. Frontend wiring to that gateway is still pending.

## 9. Configuration

Required environment variables should be defined in an environment template but not contain real credentials.

Initial groups:

| Group | Example variables |
| --- | --- |
| Application | `APP_ENV`, `PORT`, `PUBLIC_APP_URL`, `API_BASE_URL` |
| Clerk authentication | Clerk publishable key, Clerk secret key, and optional webhook signing secret |
| Turso | `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` |
| Upstash Redis | `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` |
| Upstash Blob | `BLOB_READ_WRITE_TOKEN` or SDK/provider-specific variables |

Names are **TBD** until the project is scaffolded.

## 10. Security requirements

- Application authentication shall use Clerk separately from infrastructure account authentication.
- Clerk sessions shall authenticate application users only; they shall not authenticate Render, Turso, Upstash, or GitHub operations.
- Render, Turso, and Upstash credentials shall be separate provider secrets and shall not be exposed in browser code.
- Provider credentials shall be Render environment secrets, not source files.
- Frontend code shall contain no server credentials.
- All browser traffic shall use HTTPS.
- Auth-protected API routes shall verify identity and ownership.
- SQL writes shall use parameterized queries or an ORM.
- Redis keys shall be namespaced and include user/request identifiers safely.
- Idempotency keys shall be unguessable or scoped to a user.
- CORS shall allow only the deployed frontend and required local origins.
- Response bodies shall not leak SQL, provider, stack, or environment details.
- Uploaded files shall remain private unless public access is explicitly required.

## 11. Reliability and resilience

- Turso is the source of truth; provider outages may block mutations.
- Redis outages may degrade caching/rate limiting, but core entry operations should prefer Turso when cache operations fail.
- Retries for database and provider calls should be bounded.
- Mutations shall avoid duplicate writes using idempotency where practical.
- Cache writes should be best-effort.
- Render deploys shall be atomic and roll back to the previous build if health checks fail.

## 12. Testing requirements

The POC shall include:

- Unit tests for validation and entry ownership
- Unit/integration tests for Turso operations
- Tests for Redis cache hit/miss and TTL behavior
- Tests for idempotency behavior
- Tests for rate limiting
- API tests for create/read/update/delete
- Frontend tests for create/edit/delete flows
- Local end-to-end smoke test
- Frontend and Worker preview-deployment smoke test

Tests that require live provider credentials should be separated from the default unit suite and clearly documented.

## 13. Acceptance criteria

The POC is complete when:

- A static frontend is deployed on Render or Cloudflare.
- The API is deployed as a Cloudflare Worker.
- A user can create, list, view, edit, and delete a diary entry.
- Entries persist in Turso across backend restarts.
- Entries cannot be read or changed by another user.
- Redis is used for at least caching or rate limiting.
- Entry creation can tolerate a retry without creating duplicate entries.
- Required provider credentials are stored in environment secrets.
- A Clerk-authenticated user can upload and retrieve an image, video, or audio attachment.
- File bytes are stored in Upstash Blob, while attachment metadata and ownership are stored in Turso.
- One user cannot access another user's attachment object or metadata.
- A fresh deployment can be bootstrapped from documentation.
- Core automated tests pass.
- A deployed smoke test can complete the entry lifecycle.

## 14. Open decisions

1. Backend framework and language.
2. Render Static Site versus Cloudflare static hosting for the frontend.
3. Clerk sign-in methods and one optional social provider.
4. Pagination or fixed recent-entry limit.
5. Rate-limit thresholds.
6. Idempotency key TTL.
7. Cache TTL.
8. Health/readiness behavior for provider outages.
9. Cloudflare plan limits and required runtime compatibility.
10. Upload size and duration limits for images, video, and audio.
11. MIME types and filename validation rules.
12. Private-media URL or signed-read behavior.
13. Whether to generate image thumbnails or compress media.
14. Whether to use a monorepo or separate frontend/backend repositories.
