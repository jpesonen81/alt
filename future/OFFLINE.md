# Offline mode

## Status

This is a future design area. It is not an implementation commitment. The current frontend work is making the signed-in diary usable; do not start a PWA, local cache, or sync queue from this document.

`frontend/README.md` and the root README still list offline sync as out of scope for the POC.

## Goal

Let a signed-in person **read and write their private diary in airplane mode**, then replay onto the Worker when the network and Clerk session are back, without pretending that sign-in, Discover, or public publishing work without the Worker.

The Worker API remains the HTTP source of truth. Offline is a last snapshot plus an outbox that replays into that API.

## Current baseline

- The signed-in diary already shows WebSocket status: Live, Connecting…, Reconnecting…, Offline, Paused, or Disconnected. Mock mode opens no socket and shows no status.
- `frontend/src/lib/realtime.ts` pauses the gateway while `navigator.onLine` is false or the page is hidden, then reconnects with a fresh Clerk token. Offline wins over Paused. That is connectivity handling for live refresh, not an offline diary.
- Blank `VITE_API_BASE_URL` uses `frontend/src/lib/mockApi.ts`: entry metadata in `localStorage` (`munjuttu.mock.entries.v1`) and image bytes in IndexedDB (`munjuttu.mock.images.v1`). That is a local mock of the API, not a cache of the live Worker.
- The Worker client sends `Idempotency-Key` on create, and the Worker honors it with principal-scoped hashed Turso entry fields and a unique index. Update/delete replay keys remain a design decision.
- The frontend is not a PWA: there is a viewport tag and theme color, but no manifest, service worker, or install icons. Cloudflare static hosting can serve SPA HTML for unknown paths; a service worker that precaches `/index.html` needs an explicit hosting decision.
- Owner images are Worker-proxied WebP (2 MiB each, 6 per entry). The browser never receives a Blob token or Blob URL. `EntryImages` keeps object URLs in a module-level Map for the current page session only.

## Terms

| Term | Meaning |
| --- | --- |
| App shell | The Vite HTML, JS, CSS, and fonts needed to boot the UI with no network. |
| Last snapshot | The last successful owner entry list (and any images already fetched) stored on the device. |
| Outbox | Device-local queued creates, updates, deletes, and uploads that have not yet been accepted by the Worker. |
| Replay | Sending outbox items to the Worker once the browser is online and Clerk can mint a token. |
| Source of truth | Turso via the Worker. A local snapshot or outbox is not authoritative. |

## Three different products

These get called “offline” and must not be mixed.

### 1. App shell (PWA)

Cache the static app, IBM Plex Mono, and hashed assets. Do not cache Clerk responses, `/api/entries`, owner images, or public post JSON.

This is “Add to Home Screen” plus airplane-mode launch. The person can open Munjuttu. They cannot trust the diary until a session and a list load have succeeded at least once on that device.

### 2. Read the last diary

After a successful signed-in `GET /api/entries`, keep that snapshot in IndexedDB. Opening the app offline shows the own list as of that fetch, including pending outbox items, not an empty error.

Flashback can pick from the cached own list. Discover, `/p/:id`, share-link copy as a live public URL, and gateway events stay network features.

This layer is a prerequisite for airplane-mode writing, not the product by itself.

### 3. Write now, sync later (chosen)

Creates, edits, deletes, and image uploads land in an IndexedDB outbox first. The UI shows them as pending on that device. When the browser is online and `getToken()` works, replay in order.

This is the product: a private diary that still accepts a new post on a plane. It needs Worker idempotency, conflict rules, and a story for sign-out with pending items. A PWA shell and last snapshot are how you get there; they are not a substitute.

## Product choice

**Airplane-mode writing.** Layers 1 → 2 → 3, in that order, after the live UI is in good shape.

Do not use CRDTs. This is a single-user private diary. Last-write-wins per entry is enough for one device. Two devices editing the same post offline need a later conflict UI, not a merge engine.

## What stays online-only

- Clerk sign-in, sign-up, and token refresh.
- Creating a **public** post, or flipping visibility to Public, in the sense that the public URL and Discover eligibility exist only after the Worker write succeeds. An outbox may hold the intent; it must not show a share link as live.
- Discover (random public posts from the network).
- Unauthenticated `/p/:id` as a live read of the current public projection.
- Gateway Pub/Sub. The socket already pauses; on reconnect, refetch the owner list.

Demo sign-in with the mock API is already fully local. Do not confuse that path with live-Worker offline mode. Keep the mock default when `VITE_API_BASE_URL` is blank.

## Authentication

Clerk session tokens are short-lived. Offline **reads** can use the last snapshot without a token. Offline **writes** must wait in the outbox until `getToken()` succeeds.

If the session is gone when the network returns, show that N pending posts need sign-in. Do not drop the outbox silently. Do not try to sign in offline.

Anonymous or Worker-issued tokens from [`anonymous-accounts.md`](./anonymous-accounts.md) are a separate design. If both ship, the outbox should key by the same internal principal ID the API uses, not by a Clerk user ID in the browser.

## Images

The 2 MiB × 6 cap is **12 MiB per post**. On a modern phone that is nothing: tens of gigabytes free is normal, and origin storage (IndexedDB / Cache Storage) is allowed to use a large fraction of remaining disk. A hundred full-size posts at the cap is still only about 1.2 GiB, which is a heavy diary, not a storage emergency. Realistic posts are smaller; client-side WebP conversion already aims under 2 MiB each, and most entries will have zero to two images.

The size limits are spartan **on purpose for the network and the Worker**, not because the device cannot hold the bytes:

- A Worker request that proxies six WebPs has CPU, memory, and wall-clock limits.
- Cell upload of 12 MiB on a bad link is already slow; original camera HEIC/JPEG would be worse, which is why conversion stays in the browser.
- Upstash Blob and Turso metadata stay bounded per write.
- Public posts can be read anonymously; a small image budget is also an abuse budget.
- The JSON body cap (16 KiB) is separate; images never ride in that JSON.

So an airplane-mode cache can keep **full WebP bytes** for the own diary and the outbox without inventing thumbnail-only rationing on day one. Still:

- Continue Worker-proxied reads when online. The browser still never talks to Blob.
- Do not cache Clerk or API JSON in the service worker; IndexedDB is the diary store.
- Watch `navigator.storage.estimate()` and persist() if the origin is evicting data, not because 12 MiB is large.
- Revoke object URLs on identity change the same way the live list already clears on session change.

## Conflicts and identity

- Key the snapshot and outbox by signed-in session identity (Clerk user id in the live app, `"demo"` only in mock). Clear both on sign-out and on identity change, except a confirmed “send pending after sign-in” flow.
- If `ENTRY_CHANGED` or a refetch shows a server `updatedAt` newer than a queued local edit, do not silently overwrite. Last-write-wins is the default when the server has not moved; prompt when it has.
- Cross-user isolation stays as it is today: never show another principal’s snapshot.

## Idempotency

Create replay is handled by the Worker's principal-scoped hashed Turso entry fields, unique index, and retry reconciliation. Update/delete replay still needs a stable client mutation id and conflict rules. The outbox must not assume those are covered.

## Hosting notes for a later PWA

- Static hosting is Cloudflare Workers Static Assets (`frontend/cloudflare.config.ts`).
- A service worker should cache the shell, fonts, and hashed assets only.
- Cloudflare `html_handling` can answer `/index.html` with a redirect or SPA fallback; a precache of `/index.html` needs a URL the host actually serves.
- `vite-plugin-pwa` is a candidate for Vite 8; it is not adopted.

## Suggested phases

### Phase 0: product decision

Chosen: airplane-mode writing (outbox + replay). Do not implement until the live UI is in good shape.

### Phase 1: app shell

Manifest, icons, service worker for static assets, installability. Offline launch shows sign-in or a “you have not loaded a diary on this device” empty state, not a forged list.

### Phase 2: last snapshot

IndexedDB for the owner list and already-fetched own images. Flashback from cache is allowed. Discover and `/p/:id` stay network. Mutating controls write to the outbox once phase 4 exists; until then this layer is incomplete for the chosen product.

### Phase 3: Worker idempotency

Create idempotency is implemented in Turso. Decide update/delete replay keys and conflict behavior before building the outbox.

### Phase 4: outbox

Queue create/update/delete and image uploads. Pending UI. Replay when online and authed. Warn on sign-out with pending items. Public visibility in the outbox does not mint a live share link until replay succeeds.

### Phase 5: multi-device conflicts

Only if more than one device is in real use.

## Current code touchpoints

- `frontend/src/lib/realtime.ts` — online/offline/hidden pause and Offline status.
- `frontend/src/lib/api.ts` — Worker client, `Idempotency-Key` on create.
- `frontend/src/lib/mockApi.ts` — local metadata + IndexedDB images (mock only).
- `frontend/src/EntryImages.tsx` — in-memory object URL cache.
- `frontend/src/App.tsx` — session identity, list load, composer save snapshots.
- `api/README.md` — create idempotency contract and deferred list cache.
- `frontend/cloudflare.config.ts` — static deploy.

## Open decisions

1. Airplane-mode writing vs read-only snapshot? **Chosen: airplane-mode writing.**
2. One device or several?
3. How long may a last snapshot live before it is treated as missing?
4. Cache full own-diary WebPs (fits the 12 MiB cap) vs a tighter media budget? **Bias: full own WebPs; the cap is for the Worker and the network, not the phone.**
5. May Flashback use the cached own list while Discover stays online-only? **Bias: yes.**
6. If a queued post is Public, is the share link withheld until replay succeeds? **Bias: yes.**
7. What happens to the outbox on sign-out, identity change, or a failed Clerk refresh?
8. Last-write-wins vs an explicit conflict screen when the server entry moved?
9. Should implementation wait until the live UI is in good shape? **Yes.**

## Relationship to other future notes

Offline mode is independent of anonymous accounts, invites, queries, and memos. Do not block a PWA shell or last-snapshot cache on those designs. If anonymous principals ship first, store snapshots and outboxes under the internal principal ID, never as a browser-visible owner id. Queries are WebSocket-only; an offline browser cannot query.
