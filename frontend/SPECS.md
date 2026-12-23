# Munjuttu frontend specs

> Status: **MVP B selected for implementation** · Date: 2026-12-23
> Scope: `frontend/` only — a static SolidJS + TypeScript SPA deployed to Cloudflare static hosting. No backend code, no server secrets.
> The Worker API is **deferred**; the frontend currently runs against a local mock (`src/lib/mockApi.ts`) so product and UI decisions can be made independently.

## 1. Product intent

Munjuttu is a quiet, private diary. The frontend should feel calm and personal: fast to write in, easy to revisit, and never surprising about who can read an entry.

Guiding principles:

1. **Private by default.** Nothing is shared unless the user explicitly chooses to publish it.
2. **Browser-only.** Everything runs as static assets; identity comes from Clerk, data from a future Worker API (or local mock today).
3. **Small, honest POC.** Prefer a few polished flows over many half-finished features.
4. **Clear boundaries.** Public posts are a *sanitized projection* of an entry, never the raw private record. Server-side ownership and visibility checks remain mandatory once the API exists.

## 2. Core concepts and data shapes

Frontend-facing types (see `src/lib/api.ts`):

```ts
type Visibility = "private" | "public";

type Entry = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  visibility: Visibility; // default "private"
  published_at: string | null;
  created_at: string;     // ISO-8601 UTC
  updated_at: string;     // ISO-8601 UTC
};

/** Sanitized projection of a public entry. */
type PublicPost = {
  id: string;              // same as Entry.id under the visibility-flag model
  title: string;
  body: string;
  mood: string | null;
  published_at: string;
  author_label?: string | null; // optional alias, never email or clerk_user_id
};
```

Rules:

- `clerk_user_id` is derived server-side; the frontend never sends or stores an owner ID.
- A `PublicPost` is an explicit allowlist projection: no private entries, created/updated timestamps, email addresses, owner IDs, or object keys.
- Unpublishing (switching `visibility` back to `private`) removes the public post; deleting an entry removes both.
- Public URLs use `/p/:id` and set `noindex, nofollow`.

## 3. Feature possibilities

| Feature | Value | Complexity / risk | Suggested phase |
| --- | --- | --- | --- |
| Private entry CRUD (create, list, view, edit, delete with confirmation) | Core diary loop | Low | **MVP** |
| Mood tagging + chronological list | Light personalization | Low | **MVP** |
| Demo/mock mode (no Clerk, browser-local data) | Lets UI be built and reviewed immediately | Low | **MVP (current)** |
| **Random personal post** ("Flashback" / "Surprise me") | Delightful revisit of your own writing; zero privacy risk | Low | **MVP candidate** |
| **Public/private visibility per entry** | Opt-in sharing without a second content model | Medium: privacy copy, unpublish flow, API authorization | Phase 2 |
| **Random public post** ("Discover" / "A thought from someone") | Serendipity, sense of a shared garden | Medium: needs a public corpus, moderation/abuse policy, empty state | Phase 2 |
| Shareable public link (`/p/:id`) | Lets someone read one public post | Medium: public route, no-index headers, preview metadata | Phase 2 |
| "On this day" / time-based memory resurfacing | High emotional value using data we already have | Low–medium | Phase 2 |
| Mood filter, calendar/timeline, tag chips | Better browsing as volume grows | Medium | Phase 2–3 |
| Plain-text export / import | User agency, backup | Medium | Phase 3 |
| Images / audio / video attachments | Richer entries | High: private media proxy, size/quota limits | Phase 3 |
| Journaling prompts, streaks, reminders | Habit formation | Medium | Later |
| Comments, reactions, public profiles, follows | Community | High: moderation, notifications, abuse handling | Out of POC |
| End-to-end encryption, offline sync, rich text, full-text search | Power features | High | Out of POC |

### Two possible MVPs

- **MVP A — Private diary + flashback (recommended for a quick POC):** entry CRUD, mood, chronological list, and a "Random personal entry" button. No public surface at all, so privacy is simple and the Worker API stays small.
- **MVP B — Diary + opt-in sharing:** everything in A plus public/private visibility, one shareable public post link, and a "Random public post" discovery button. More expressive and closer to the ideas above, but needs explicit public-content rules (opt-in copy, unpublish, abuse/moderation stance) and a larger API.

**Decision (2026-12-23): MVP B — Diary + public sharing & Discover.** The frontend now implements entry CRUD, visibility, shareable public post links, Flashback, and Discover against the mock API. The future Worker API must implement the matching routes listed in §6.

## 4. Screens and interactions

### 4.1 Sign-in / entry gate

- **Clerk configured (`VITE_CLERK_PUBLISHABLE_KEY`):** hosted Clerk sign-in UI; token obtained via `session.getToken()` when talking to the real API.
- **No Clerk key (demo mode):** existing email + non-empty password form opens the welcome view without authenticating or transmitting credentials. With the mock API enabled, this opens a working local diary.
- Clear indication when running on **mock/local data** so nobody mistakes browser-local entries for synced ones.

### 4.2 Entries home

- Chronological list (descending `created_at`), each item showing title, date, body preview, and mood chip.
- Loading, empty ("No entries yet"), error, and offline states.
- Actions: **New entry**, **Refresh**, **Delete** (with confirmation dialog).
- Future extension points: visibility badge (`Private` / `Public`), filter chips, "On this day" banner, **Random personal post** button.

### 4.3 Entry editor (create / edit)

- Fields: title (required, non-blank), body (required, non-blank), mood (optional).
- Reasonable limits to be set in `SPECS.md`/API together (e.g. title ≤ 200 chars, body ≤ 50 000 chars).
- Save success and failure feedback; disable submit while saving.
- On create, send a stable `Idempotency-Key` so a retry does not duplicate the entry.
- Future: visibility selector (`Private` by default) with plain-language explanation of what "Public" means, plus an "Unpublish" action on public entries.

### 4.4 Entry detail

- Full title, body, mood, created/updated timestamps.
- Edit and delete actions; delete requires confirmation.

### 4.5 Random personal post ("Flashback")

- Picks one of the current user's own entries, avoiding immediate repeats when more than one entry exists.
- Works on a single-entry list (returns that entry) and shows a friendly empty state with a "Write your first entry" action.
- No privacy implications; can ship in MVP A.

### 4.6 Random public post ("Discover") — only if sharing is adopted

- Fetches a random *public* post from other users (never a private entry, and ideally never the viewer's own post unless explicitly allowed).
- Shows author label (if any), title, body, mood, and publication date; no comments or replies in the POC.
- Empty state when the public corpus has no posts yet ("Be the first to share a thought").
- Requires clear copy: public posts can be read by anyone with the link / in discovery.

### 4.7 Public post link (`/p/:id`) — only if sharing is adopted

- Static SPA route; fetches one public post without a Clerk session.
- Sets a calm reading layout, `noindex` metadata, and no navigation into private areas.
- 404 / unpublished state handled gracefully.

### 4.8 Shared UI requirements

- Responsive from 320 px upward; mobile-friendly touch targets.
- Accessible labels, keyboard operation, visible focus rings, `role="status"` / `role="alert"` feedback.
- Never render raw SQL, provider, stack, or token details in error messages.
- Map API error codes to safe copy: `unauthorized` (session expired → sign in again), `rate_limited` (retry shortly), `not_implemented` (API milestone pending), `network_error` (check connection), other → generic retry message.

## 5. Mock API (current development mode)

`src/lib/mockApi.ts` implements the same `ApiClient` interface as `src/lib/api.ts`:

- **Activation:** used automatically when `VITE_API_BASE_URL` is blank; set `VITE_API_BASE_URL` to switch to the real Worker client.
- **Storage:** `localStorage` under a versioned key, with an in-memory fallback if storage is unavailable. Demo entries are seeded on first use.
- **Behavior:** simulated small latency, `limit`/`cursor` listing, `404 not_found`, `PATCH` updates `updated_at` and visibility, `204` deletes, `Idempotency-Key` deduplication for `POST`, and non-repeating random picks for Flashback/Discover. Seed data includes one public entry so Discover and `/p/:id` work immediately.
- **Isolation:** browser-local only; no tokens, secrets, or Clerk identity stored. Clearing site data or calling `reset()` restores the seed. Public endpoints return only sanitized `PublicPost` projections.
- **Purpose:** lets UI flows, validation, empty/error states, and future visibility/random flows be built and reviewed before the Worker API exists.

## 6. API contract extensions implied by the spec

To be implemented in `api/` later, not now:

| Feature | Endpoint / field |
| --- | --- |
| Visibility | `visibility` on create/patch; server enforces public projection and unpublish rules |
| Random personal post | `GET /api/entries/random` (owner-scoped, returns `Entry` or `404` → `null` in UI) |
| Random public post | `GET /api/posts/random` (public, returns `PublicPost` or `404` → `null` in UI) |
| Public post detail | `GET /api/posts/:id` (public, returns `PublicPost` or `404`) |
| Public listing (optional) | `GET /api/posts?limit=&cursor=` |

All existing protected-route rules remain: `Authorization: Bearer <Clerk token>`, server-derived `clerk_user_id`, `Idempotency-Key` on create, and the JSON error shape `{ "error": { "code", "message", "details" } }`.

## 7. Out of scope for this frontend POC

Server code or secrets in `frontend/`, public sharing without explicit opt-in, comments/follows/notifications, rich-text editing, E2EE, offline sync, full-text search, media uploads, internationalization, and production observability.

## 8. Open decisions

1. ~~**MVP scope:**~~ **Resolved:** MVP B (diary + public sharing & Discover).
2. **Sharing semantics:** *Working assumption:* visibility flag on entries with a sanitized `PublicPost` projection. Confirm before implementing the Worker API.
3. **Random public post eligibility:** exclude the viewer's own posts? Require explicit publish opt-in? Any moderation/reporting affordance for the POC?
4. **Display identity on public posts:** anonymous alias, first name, or no author label? (Currently none.)
5. **Content limits:** title/body max lengths and mood vocabulary (free text vs. fixed set). (Currently 200 / 50 000 chars, free-text mood.)
6. **Delete semantics:** hard delete immediately vs. soft delete with undo? (Currently hard delete with confirmation.)
7. **Demo data:** keep seeded mock entries in demo mode, or start empty with a "Load sample entries" button? (Currently 3 seeded entries, one public.)
