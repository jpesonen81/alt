# Munjuttu frontend

Static browser-only diary for Munjuttu, built with SolidJS 2, TypeScript, and Vite. It deploys as Cloudflare Workers Static Assets. This directory has no server code and no provider secrets. Clerk session verification and durable diary data belong to the Worker API in [`../api/`](../api/). Realtime refresh uses the gateway in [`../ws-service/`](../ws-service/).

This file is the product and implementation spec for `frontend/`. The repo overview is [`../README.md`](../README.md).

## Smoke test

```bash
cd frontend
npm test
npm run typecheck
npm run dev
```

Open the Vite URL. Default mock mode should render the public feed and demo sign-in without a socket. With real API/gateway env, check signed-in Diary and two-device Chat; see the phone check below.

`npm test` runs Vitest: pure client/logic tests in Node plus mock-mode DOM component tests in `happy-dom` (`test/dom.test.tsx`), with `@solidjs/vite-plugin` compiling TSX for tests.

<details>
<summary>Detailed product and implementation specification</summary>


## Product

Munjuttu is a quiet, private diary: fast to write in, easy to revisit, and explicit about who can read an entry.

1. **Private by default.** Entries are not public unless the user sets them to Public. A separate one-way friend grant can let a living username read non-public entries.
2. **Browser-only.** Identity comes from the dialog's Disposable flow (username+password, with optional random draft generation) or its Linked flow (Clerk when configured, otherwise demo email/password). Data comes from the local mock, or from the Worker when `VITE_API_BASE_URL` is set.
3. **Small, honest POC.** A few polished flows over many half-finished features.
4. **Clear boundaries.** A public post is a sanitized projection of an entry, never the raw private record.

The UI implements diary plus opt-in sharing: entry CRUD, visibility, image attachments, shareable `/p/:id` links, one-way friend grants, a unified feed, and ZIP export. The Cloudflare testing deploy talks to the Worker for private entry CRUD, visibility, image uploads, and public post reads. When `VITE_WS_BASE_URL` is set, a signed-in Clerk session also opens the WebSocket gateway and refreshes the diary, the signed-in feed, and a matching `/p/:id` view after remote changes. The `/chat` POC uses the same authenticated gateway for live, in-memory direct messages and `#channel` broadcasts. Each socket can hold multiple channel subscriptions, receives only its own subscription snapshot and join/leave acknowledgements, and replays its desired channels after reconnect; there is no channel directory, message history, or attachments. When `VITE_SENTRY_DSN` is set, the browser reports errors, traces, and logs to Sentry with diary content, tokens, emails, and owner/session identifiers scrubbed and deep payloads truncated. Production traces sample at 20% (development keeps 100%). Logs are tagged `service=frontend` and include API network or server failures plus gateway token or socket failures. Mock mode still sends nothing.

## Current behavior

- **Mock API by default** (blank `VITE_API_BASE_URL`): public feed, registration/login, create, edit, list, share, attach images, delete, and one-way friend grants/feeds against `src/lib/mockApi.ts`, seeded with three sample entries (one public). Entry metadata, mock account state, hashed mock credentials, friend grants, and friend entries stay in `localStorage`; plaintext mock passwords are never persisted, and mock image bytes stay in IndexedDB. Mock friend grants require a living mock username. Lists default to 20 items to match the Worker. The UI labels it as mock. Mock mode opens no WebSocket.
- **Public landing:** signed-out `/` shows only sanitized public posts from `GET /api/posts` (or the mock equivalent), with refresh and cursor-based Load more. The Account menu opens Log in or Create account dialogs. Signed-out `/diary` opens the login dialog over the public feed; private entries are never requested.
- **Diary:** signed-in `/` redirects to `/diary`. The default Public view combines the global public collection with randomly interleaved owner entries; your private entries appear only in your signed-in view and are badged Own. Owner entries use cursor pagination with **Load more posts**. The Own view combines your loaded entries with non-public entries from incoming one-way friend grants, newest first; friend pages use **Load more friends**. Friend rows show their author username, use friend-authorized images, and are read-only; Public view never includes them. The Friends dialog manages outgoing grants by living username and lists incoming grants, with loading and safe error states. Clicking an eligible author opens a compact access panel that separates grants you made from grants you received and lets you grant or revoke only your outgoing access. Public authors appear only when they opted in to disclose their canonical username; authorship remains hidden by default. Rows have a title, body preview, optional mood, image thumbnails, and edit/delete with confirmation for your entries; delete shows pending busy state and cannot be repeated. Public rows have share and view links. A public-post patch inserts a newly public row when it is not already loaded without resetting pagination; in-flight collection responses preserve those patches, and posts older than the loaded cursor stay unloaded. New entries always default to private. `+` opens the compose dialog. On narrow screens, Diary and Account navigation use an accessible hamburger menu with Escape and outside-click dismissal; the Own/Public filter, `+`, and gateway status stay visible, while desktop keeps inline controls. Tab/radio switches and menus support arrow-key navigation. In-app navigation uses real links with SPA interception. When the gateway is configured, the signed-in diary shows the WebSocket status beside the heading: Live, Connecting…, Reconnecting…, Offline, Paused, or Disconnected.
- **Chat POC:** `/chat` is available from the Account menu and the signed-in diary. A signed-out visitor gets the existing auth dialog with a one-tap random disposable option; a random password is shown once in a modal and is not stored. A Clerk or disposable session can move between Diary and Chat without signing in again. Chat uses the full viewport for live messages, with one message input and Send at the bottom. A corner menu switches to Diary, lists only the current socket's joined channels with Leave controls, and chooses a username/`#channel`; the session stays intact when the view changes. Channel subscriptions are connection-scoped and multiple channels can be open at once. The client keeps desired, confirmed, and pending channels separate, waits for the gateway's `joined` acknowledgement before sending to a channel, replays desired channels after reconnect, and keeps a separate in-memory transcript for each channel or direct-message peer. The gateway sends a caller-specific `subscriptions` snapshot on connect and `joined`/`left` acknowledgements; `not_joined` and `channel_limit` errors include the target. There is no channel directory, persistent history, or attachments. Chat requires a real API URL, gateway URL, and a Clerk or disposable session; mock mode and demo sign-in remain socket-free.
- **Author access controls:** claimed usernames on opted-in public posts, incoming friend entries, and Chat senders are interactive for signed-in users. The shared panel reports incoming and outgoing grants independently and offers only the current user's grant/revoke action. Grant copy states that the recipient can read all current and future non-public posts; a reciprocal grant is always separate. Self, anonymous, and invalid identities are never actionable. Grant status is loaded once per signed-in username and refreshed after changes.
- **Images:** an entry can hold up to 6 still images. The picker accepts JPEG, PNG, WebP, and GIF, disables at the 6-image limit, and explains skipped files or dropped excess picks. The browser converts each file to WebP and shrinks it until the result is at most 2 MiB. Safari uses a WebAssembly encoder when canvas cannot write WebP. Upload happens after the entry exists. If create succeeds and an image upload fails, Save retries that same entry, but the failed file is removed from the pending selection and must be chosen again; the draft can be discarded with confirmation (deleting the partial post). Animated GIF becomes a still WebP. Thumbnails load lazily near the viewport, fetch in parallel, cache owner/friend object URLs with release/TTL cleanup, and ignore stale or expired-session responses.
- **Sharing:** `Public` entries get a shareable `/p/:id` page (no sign-in, `noindex, nofollow`, route title) and appear in the public feed. Public responses use a `PublicPost` projection. A public composer checkbox lets the owner disclose their canonical username on that post; it is off by default, available only for public entries, and cleared when a post becomes private. The public API never infers identity from Clerk or an alias. Public images load through unauthenticated Worker reads. A background refresh keeps the loaded post visible when a later refresh fails.
- **Export:** the signed-in diary's **Download** button requests authenticated `GET /api/export` with `Accept: application/zip` and a 30-second timeout, then downloads the returned ZIP. Successful responses with a non-ZIP content type are rejected instead of being downloaded as HTML or JSON. The archive contains sanitized `entries.json`, `manifest.json`, and original WebP files under `images/`; it never contains owner IDs, passwords, session tokens, Clerk IDs, Blob keys, or Worker URLs. The mock creates the same archive locally. The Worker serves that same ZIP.
- **Without `VITE_CLERK_PUBLISHABLE_KEY`:** the Linked dialog's demo sign-in (valid email and non-empty password) opens the local diary. Nothing is authenticated or sent.
- **With `VITE_CLERK_PUBLISHABLE_KEY`:** the Linked dialog mounts Clerk sign-in or sign-up (`@clerk/clerk-js`). Clerk initialization is deferred on the signed-out public home until idle or until auth is needed. `/sign-up` opens the account dialog; choosing Linked shows the cloud flow. After sign-in or sign-up, Clerk returns to the current app origin and the app opens `/diary`. A signed-in visit to `/sign-in` or `/sign-up` replaces the URL with `/diary`. Protected requests send `Authorization: Bearer <Clerk or disposable session token>` when `VITE_API_BASE_URL` is set. Linked users must claim a unique username before the diary opens; that gate is prefilled from GitHub handle, real name, or email. If `/api/me` fails, the gate shows the error and Try again. Disposable sign-up offers editable username/password fields and **Randomize username and password**; randomize only changes the draft, and submit calls `POST /api/sessions/disposable/register`. Disposable passwords have no minimum or maximum length, including an empty password. An empty chosen password is replaced with a random secret that is hashed and never shown; later empty login returns 401. Disposable login calls `POST /api/sessions/disposable`. **Generate at random** in the login flow still mints a nickname and password shown once. The browser stores the token, username, and week clock, never an owner id or password. Losing the token loses that diary until recovery exists. A disposable diary can be linked from the diary menu with **Keep diary with GitHub/GitLab**. Clerk sign-in receives the current disposable token separately in `X-Disposable-Session`; on success the Worker attaches the Clerk identity to the same principal, preserves the diary and username, stops expiry, removes password login, and revokes every disposable session. The browser clears its disposable token and continues with Clerk. A Clerk identity already attached to another diary is rejected without a merge; the disposable diary remains available. The pending link marker stores only the disposable session id in tab-scoped session storage so the flow can resume after OAuth. Mock mode and demo sign-in do not offer account linking. If the signed-in identity changes or the session ends, the diary clears immediately and ignores in-flight results from the previous identity, including a username claim. Unnamed disposable sessions stay open without a claim form. With `VITE_WS_BASE_URL` also set, a Clerk-signed-in or disposable diary reconnects to the gateway and refetches after `ENTRY_CHANGED` or `PUBLIC_POST_CHANGED`.
- **Cloudflare testing deploy:** `https://munjuttu-frontend.munjuttu.workers.dev` uses Clerk, the Worker at `https://munjuttu-api.munjuttu.workers.dev`, and the gateway at `https://munjuttu-ws.onrender.com`. Clerk login works there. A signed-in session can list private entries from the Worker. Public visibility, the unified feed, and `/p/:id` are live. Signed-out pages stay request/response.

## Screens

The public feed, account menu, auth dialogs, diary, unified feed cards, and compose/edit dialog live in `src/App.tsx`, `src/PublicFeed.tsx`, `src/DiaryFeed.tsx`, and `src/FeedCard.tsx`; `/p/:id` lives in `src/PublicPostView.tsx`. There is no separate private entry-detail route; the diary list shows a body preview, and create or edit opens a dialog.

- **Public landing and account menu.** Signed-out `/` is a public-feed page, not an auth gate. The Account menu contains Public posts, Chat, Log in, and Create account as real links with arrow-key menu navigation. `/sign-in` and `/sign-up` open native dialogs over that feed; X, Cancel, and Escape dismiss them. Signed-out `/diary` or `/chat` opens the login dialog without loading private entries. Signed-in users are routed to `/diary`.
- **Chat.** `src/Chat.tsx` provides a full-height, mobile-first transcript with a single bottom message input. The corner hamburger menu contains a Diary link, the current connection's joined-channel list with Leave controls, and a Channel or username form for switching between known direct-message targets and public, in-memory `#channel` rooms; there is no channel directory or discovery endpoint. A user can join multiple channels on one socket, and switching channels does not leave the previous one. Joining is explicit: the client tracks desired, confirmed, and pending channels, sends `join`, waits for `joined`, and only then enables channel sending. A channel-specific join/leave error removes that target from desired/confirmed/pending state so it is not retried in a loop. The gateway sends a caller-specific `subscriptions` snapshot on connect and `joined`/`left` acknowledgements; desired channels are replayed after reconnect, while stale leave acknowledgements do not undo a newer desired subscription. Escape closes the chat menu and restores focus to its trigger. Transcripts are kept in a `Map` keyed by channel or direct-message peer and are not persisted. Attachments are not part of this POC. The diary realtime socket pauses while Chat is open so the view does not maintain a duplicate socket. The one-time **Write these down** credentials are presented by the shared `CredentialsDialog` native modal in `src/CredentialsDialog.tsx`, including from the diary, with copy buttons for nickname/password, Close, Escape, backdrop, and **I saved them** dismissal.
- **Login and sign-up.** The dialog has **Disposable** and **Linked** tabs, with Disposable selected initially for sign-up. Disposable login has username+password and **Generate at random**. Sign-up has the same fields with **Randomize username and password**, which only generates an editable draft; **Create disposable account** submits it. Linked is Clerk when the publishable key is set, otherwise the demo email/password form. A minted login password is shown once in the **Write these down** modal. Linked Clerk users who have no username yet stay on an auth-card gate, prefilled from handle, name, or email, and cannot open the diary until they keep a name. A failed account load uses that same gate with Try again and Sign out. Disposable diaries show remaining idle days under the username in the diary chrome. Sign-in and writes slide that clock; seven days unused and the next mention deletes the account unless the diary is linked. Mock mode is labeled so browser-local entries are not mistaken for synced ones. The Clerk development instance offers email code plus GitHub and GitLab. Google is not a sign-in option. Clerk cards stay within the dialog on a narrow phone width. Clerk mounts only while Linked is selected and the dialog is open.
- **Public feed.** `src/PublicFeed.tsx` loads only `GET /api/posts`, renders sanitized title/body/mood/date/image cards, shows an author's canonical username only when the post owner opted in, and uses real `/p/:id` links. It has loading, empty, error, refresh, and Load more states. Empty copy appears only when there are no items and no next cursor. If a page returns no living posts while a cursor remains, the feed keeps following that cursor. Mock `listPublicPosts` burns an expired disposable account before listing. It never calls the private entries endpoint while signed out.
- **Entries home.** The default Public view loads `GET /api/posts` with cursor pagination and randomly interleaves the signed-in owner's entries, including private entries visible only to that owner; duplicate own API rows are removed. Owner entries also load with cursor pagination and **Load more posts** (20 per default page, including in the mock). Own shows your entries plus incoming friends' non-public entries newest-first, with friend rows read-only, labeled by `authorUsername`, and showing the full non-public body. Friend pages use cursor-based **Load more friends** while another page remains. The Friends dialog lists incoming grants, manages outgoing grants by living username, and shows safe loading/error/retry states. Clicking an eligible friend or public author opens the same one-way access control used in Chat; self and anonymous identities are not actionable. Live `ENTRY_CHANGED` reloads own and friend entries and resets friend pagination; `PUBLIC_POST_CHANGED` updates loaded public rows in place without resetting public pagination or reshuffling; public edit/create/delete changes refresh loaded public cards and preserve their disclosed username. Refresh also picks a new interleave. Friend-specific realtime fanout is not implemented yet. Sticky chrome keeps Sign out, Download, Refresh, the Own/Public filter, and `+` on screen while the list scrolls; `+` opens the compose dialog. Each row shows title, date, body preview (full body for read-only friend rows), mood, image thumbnails, and an Own/Public badge where applicable. Other actions: edit, delete (confirm with a pending state), and for public entries share-link copy and real view links. Loading, empty, and error states use `role="status"` or `role="alert"`; the whole diary section is not an `aria-live` region. When Clerk, the Worker API, and the gateway URL are all set, the chrome also shows the live WebSocket status beside the heading, including on a phone. From a `52rem` container width the diary list uses two columns.
- **Export.** **Download** is available to signed-in Street/disposable and Linked users. It shows Preparing… while the archive is fetched, then downloads `munjuttu-diary-YYYY-MM-DD.zip` and reports success. Failures use the existing safe API error copy. A stale completion is ignored after sign-out or an identity change.
- **Editor.** Opens in a dialog from `+` or Edit: full screen on a narrow viewport, and capped at `--size-content-3` from `52rem` wide. Dirty edits confirm before Cancel/Close/backdrop discards, and `Discard draft` clears a new draft (with confirmation) including its pending images and partial server post. Save stays on screen in the composer chrome (header and a footer bar); title, body, and the rest of the form scroll under them. Title and body required. Mood optional, free text. The editor caps title at 100 characters, body at 2,000, and mood at 40. The Worker accepts moods up to 50 characters. Visibility is an Own/Public switch and always defaults a blank draft to Own (`private`), regardless of the selected feed. Copy explains that Public posts are readable by link and appear in the public feed. Choose images opens the OS picker through `@solid-primitives/upload` `createFilePicker` and accepts JPEG, PNG, WebP, and GIF, up to 6 images per entry. Resize and WebP conversion stay in `src/lib/image.ts` and run before the Worker upload. Existing images can be removed while editing. While a save is in flight, the dialog cannot be dismissed or replaced: Escape, Close, Cancel, backdrop click, Edit, and `+` stay blocked, and fields, visibility, and image picking stay disabled. Padding lives on the composer panel, so a click inside the dialog box does not dismiss it. The full-screen layout has no light-dismiss; from `52rem` wide, only a click outside the dialog box (the visible backdrop) closes it. Submit snapshots the post ID, pending files, attachment removals, and create idempotency key so later picks cannot join that request and a stale completion cannot clear a later composer session. Create reuses one `Idempotency-Key` across retries of the same create fields, including when the first response is lost; edited fields get a new key, reverting restores the original key, and a successful save, identity change, or blank/new draft clears the draft keys. After a successful save, the dialog closes, the diary shows a confirmation, and the list scrolls back to the saved entry.
- **`/p/:id`.** Public post without a Clerk session, `noindex, nofollow`, route title, and a Back to Munjuttu link. No decorative wordmark. Shows public images and an author username only when the author opted in. A background refresh keeps the loaded post visible. Missing or unpublished posts get a calm not-found message; the robots meta and title are restored on cleanup. Route titles and a site favicon cover the other views.

UI constraints: mobile-first layout, usable from a narrow phone width up, labeled controls, keyboard use, visible focus. Chat uses the full viewport, keeps its transcript flexible, and anchors one message input plus Send above the safe-area inset. Auth and composer dialogs, the public feed, and `/p/:id` stay within Open Props `--size-content-3`; auth and composer dialogs are full viewport on narrow screens and capped from `52rem`. The credentials and Friends modals stay capped at `--size-content-3`. The signed-in diary is a post list that grows with the viewport up to two `--size-15` columns and switches to a two-column grid when its container is at least `52rem` wide. Sticky chrome keeps Sign out and `+` on screen while the list scrolls. Composer Save stays visible without scrolling the form. The compose dialog is full viewport below `52rem` and uses `--size-content-3` from that width up. Open Props normalize measure caps on headings, paragraphs, and list items are lifted so diary copy can use the card width. Type is IBM Plex Mono at Open Props `--font-size-1` or larger. Styling stays on Open Props tokens (`--font-size-*`, `--size-*`, `--size-fluid-*`, `--size-content-*`) with no pixel values. The palette uses pink for primary actions and accents, very light purple surfaces, warm brown for links and contrast, and near-black stone for body text. Error copy stays free of SQL, provider, stack, and token details. Map `unauthorized` to sign-in again, `rate_limited` to wait, `not_implemented` to a pending API route, `network_error` to connection, and anything else to a generic retry.

## Data shapes

Defined in `src/lib/api.ts`:

```ts
type Visibility = "private" | "public";

type EntryAttachment = {
  id: string;
  media_type: string;
  byte_size: number;
  created_at: string;
};

type Entry = {
  id: string;
  title: string;
  body: string;
  mood: string | null;
  visibility: Visibility; // default "private"
  show_author?: boolean; // opt-in; only meaningful while public
  published_at: string | null;
  created_at: string; // ISO-8601 UTC
  updated_at: string; // ISO-8601 UTC
  attachments: EntryAttachment[];
  authorUsername?: string; // only on friend-readable rows; never an owner ID
};

type FriendListResponse = {
  outgoing: { username: string }[];
  incoming: { username: string }[];
};

type PublicPost = {
  id: string; // same as Entry.id
  title: string;
  body: string;
  mood: string | null;
  published_at: string;
  attachments: { id: string }[];
  authorUsername?: string | null; // only when the public author opted in
};

type PublicPostListResponse = {
  items: PublicPost[];
  nextCursor: string | null;
};
```

- The frontend never sends or stores `clerk_user_id` or `owner_principal_id`. The Worker derives the owner from the verified Clerk or disposable session. A disposable session token may be stored in `localStorage`; it is a credential, not an owner id. Passwords from random generation or chosen-credential registration are not stored by the real frontend; a randomly minted password is shown once.
- `PublicPost` is an allowlist: no private entries, no created/updated timestamps, no email, no owner id, no object keys, no Blob URLs.
- Export uses `entries.json` for the explicit entry/attachment projection, `manifest.json` for the format version and image paths, and `images/<entry-id>/<attachment-id>.webp` for original image bytes. The JSON projection excludes owner IDs and credentials.
- Setting visibility back to private removes the public post. Deleting an entry removes both, including its images.
- Public URLs are `/p/:id`.
- Owner images are fetched with the Clerk bearer token and shown through object URLs, because `<img>` cannot send `Authorization`. Public images use `<img src="{API}/api/posts/:id/attachments/:attachmentId">`.

## API

`src/lib/api.ts` (Worker client) and `src/lib/mockApi.ts` (browser mock) share one `ApiClient` interface.

Protected calls send `Authorization: Bearer <Clerk session token or disposable session token>`. Health checks, public post reads, and disposable session create/login/registration are unauthenticated. Request headers stay inside the Worker CORS allowlist: `Authorization`, `Content-Type`, `Idempotency-Key`, `X-Request-Id`. `POST /api/entries` sends a UUID `Idempotency-Key`; the composer keeps that key stable across retries of the same create fields.

Worker routes (the client wraps the subset the UI needs; health and single-entry reads stay API-only):

- `GET /health/live`, `GET /health/ready`
- `POST /api/sessions/disposable/random` (unauthenticated Generate at random)
- `POST /api/sessions/disposable/register` (unauthenticated chosen-credential disposable sign-up)
- `POST /api/sessions/disposable` (unauthenticated disposable username+password login)
- `DELETE /api/sessions/current` (revoke the current disposable session)
- `GET /api/me`, `PUT /api/me/username` (account profile and one-shot username claim)

- `GET /api/export` (authenticated ZIP archive of the caller's diary)
- `GET /api/friends` (incoming and outgoing username grants)
- `PUT /api/friends/grants/:username`, `DELETE /api/friends/grants/:username` (one-way grant management)
- `GET /api/friends/feed` (incoming friends' non-public entries with cursor pagination)
- `GET /api/friends/entries/:id`, `GET /api/friends/entries/:id/attachments/:attachmentId` (authorized friend reads)
- `GET /api/entries`, `GET /api/entries/:id`
- `POST /api/entries`, `PATCH /api/entries/:id`, `DELETE /api/entries/:id`
- `POST /api/entries/:id/attachments`, `GET /api/entries/:id/attachments/:attachmentId`, `DELETE /api/entries/:id/attachments/:attachmentId`
- `GET /api/posts` (unauthenticated public collection with `limit` and opaque `cursor`)
- `GET /api/posts/:id` (unauthenticated public read)
- `GET /api/posts/:id/attachments/:attachmentId` (unauthenticated public image read)

Errors use `{ "error": { "code", "message", "details" } }` and surface as `ApiError`.

### Worker today

The Cloudflare testing deploy sets `VITE_API_BASE_URL` to `https://munjuttu-api.munjuttu.workers.dev`. Local `npm run dev` can still leave it blank and use the mock. The Worker `ALLOWED_ORIGINS` includes that frontend origin.

The Worker client maps the live API:

- Create and patch send `title`, `body`, `mood`, and `visibility`.
- Responses use camelCase fields including `visibility` and `publishedAt`. The client maps them to the UI `Entry` shape and drops `clerkUserId` if present. Disposable session responses omit `clerkUserId` and never include `ownerPrincipalId`.
- Public posts come from unauthenticated `GET /api/posts` and `GET /api/posts/:id`. Those responses are a `PublicPost` allowlist, including `attachments: [{ id }]`; the collection returns `{ items, nextCursor }`.
- Export sends the current Clerk or disposable bearer token and `Accept: application/zip` to `GET /api/export`, with a 30-second timeout. It accepts `application/zip` or `application/x-zip-compressed` (including media-type parameters) and rejects other successful content types. The Worker builds the sanitized archive server-side; mock mode builds the same zip locally.
- After create or save, the client converts chosen images to WebP and `POST`s each raw WebP body to `/api/entries/:id/attachments` with `Content-Type: image/webp`.
- Owner image bytes come from authenticated `GET /api/entries/:id/attachments/:attachmentId`. Friend image bytes come from the grant-checked `GET /api/friends/entries/:id/attachments/:attachmentId`. Public image bytes come from unauthenticated `GET /api/posts/:id/attachments/:attachmentId`.
- The browser never receives a Blob token or a Blob URL.
- The owner entry list calls `GET /api/entries` with the Worker default limit of 20 and follows `nextCursor` with **Load more posts**, deduplicating rows. The Own view loads incoming friend entries from `GET /api/friends/feed` in pages of up to 100 and follows `nextCursor` with **Load more friends**. The signed-in Public view also calls `GET /api/posts` with `limit=20` and follows its opaque cursor for Load more. Mock lists use the same default 20-item page size.
- `Idempotency-Key` is sent and honored by the Worker for create retries. The key is retained in the composer snapshot rather than regenerated after a failed or lost create response.
- Public, friend, and owner entry pagination all send `cursor` and render Load more controls while a next cursor remains. Protected fetches default to a 20-second timeout (export 30 seconds); a 401 clears an expired disposable session and sends the user to sign in again.
- A signed-in Clerk session on the testing deploy can list entries from the Worker.

### Realtime

`src/lib/realtime.ts` opens `GET /ws?token=<Clerk JWT or mnj_anon_ session>` on `VITE_WS_BASE_URL` when the API URL, gateway URL, and Clerk publishable key are all set and a Clerk user or disposable session is signed in. The socket is created with `@solid-primitives/websocket` `makeWS`. The client reconnects with backoff up to 15 seconds. Backoff resets only after the socket stays open for 5 seconds, so a handshake that opens and then fails keeps increasing the delay. `@solid-primitives/connectivity` pauses the socket while the browser is offline, and a `visibilitychange` listener pauses it while the page is hidden; both resume with a fresh Clerk JWT or disposable session token when the page can connect again. Offline takes precedence over Paused when both apply, including after the page is hidden and shown again. A token request that finishes after pause, resume, or close is ignored, so it cannot open a socket or replace the paused or closed status. The first socket error in a failure streak sends one Sentry warning; later failures in that streak stay quiet until a stable connection succeeds. `ENTRY_CHANGED` reloads own and incoming friend entries and resets friend pagination without resetting public pagination or reshuffling the signed-in feed. There is no friend-specific grant/feed event yet, so grant changes and friends' writes require Refresh. `PUBLIC_POST_CHANGED` patches a loaded public row in place (or removes it when unpublished) and refreshes a matching `/p/:id` view. The gateway sends WebSocket ping frames; the browser answers them. The diary reports that socket as Live, Connecting…, Reconnecting…, Offline, Paused, or Disconnected. Signed-out `/p/:id` stays request/response. Mock mode shows no gateway status.

### Chat POC

The same `connectRealtime` client exposes `send()` and raw `onFrame` delivery for chat while retaining the diary event handler. Client commands use the discriminated `ChatFrame` union in `src/lib/chat.ts`:

```json
{ "type": "join", "target": "#chan", "payload": { "source": "phone" } }
{ "type": "leave", "target": "#chan", "payload": ["leave"] }
{ "type": "message", "target": "#chan", "text": "hello", "payload": { "kind": "reaction", "value": 2 } }
{ "type": "message", "target": "username", "text": "hello" }
```

| Command | Required fields | Optional fields |
| --- | --- | --- |
| `join` | `type`, `target` (a `#channel`) | `payload` (any JSON value) |
| `leave` | `type`, `target` (a `#channel`) | `payload` (any JSON value) |
| `message` | `type`, `target`, `text` | `payload` (any JSON value) |

Server frames use `ChatServerFrame` (`ChatMessage | ChatControlFrame`):

```json
{ "type": "subscriptions", "channels": ["#chan", "#other"] }
{ "type": "joined", "target": "#chan", "payload": { "source": "phone" } }
{ "type": "left", "target": "#chan", "payload": ["leave"] }
{ "type": "message", "target": "#chan", "sender": "alice", "text": "hello", "payload": { "kind": "reaction", "value": 2 } }
{ "type": "error", "error": "not_joined", "target": "#chan", "payload": { "late": true } }
```

| Frame | Required fields | Optional fields |
| --- | --- | --- |
| `subscriptions` | `type`, `channels` (an array, possibly empty) | `payload` (any JSON value) |
| `joined`, `left` | `type`, `target` (a `#channel`) | `payload` (any JSON value) |
| `message` | `type`, `target`, `sender`, `text` | `payload` (any JSON value) |
| `error` | `type`, `error` | `target` for channel-specific errors; `payload` (any JSON value) |

Channels match `#` followed by 1–64 letters, digits, `_`, or `-` (with the first character alphanumeric). Usernames are normalized to lowercase; `anonymous` is reserved for nameless senders and cannot be claimed or used as a DM target. The gateway limits frames to 16 KiB and text to 2,000 Unicode characters. Direct messages retain the original destination in `target`; the browser keys channel transcripts by `target` and direct-message transcripts by the other participant so both sides of a conversation can render them. A nameless own-echo (`sender` `anonymous`) files under the recipient, not under `anonymous`. If a leave cannot be sent while the socket is connected, the UI shows `Chat is reconnecting. Try again.` and keeps the desired subscription.

`payload` is optional arbitrary JSON on every chat frame in both directions. It may be an object, array, string, number, boolean, or `null`; the gateway preserves it without interpretation and the browser validates its JSON shape and preserves it in parsed frames; message payloads are also retained in transcripts. Join/leave acknowledgements and channel-specific errors echo the originating command's payload; initial subscription snapshots currently omit it. Payload shares the 16 KiB frame limit, only message frames require text, and the current UI ignores it for rendering, identity, authorization, routing, and control flow. Payload is untrusted, opaque client-controlled JSON; do not rely on it for owner IDs, Clerk IDs, passwords, tokens, or other secrets. Gateway-generated fields contain no owner ID, Clerk ID, or password. There is no channel directory or message history. The gateway's [Chat POC schema](../ws-service/README.md#chat-poc) is authoritative for validation and routing behavior.

### Mock

Used when `VITE_API_BASE_URL` is blank.

- Storage key `munjuttu.mock.entries.v1`, with an in-memory fallback if `localStorage` is unavailable. First visit seeds three entries, one public.
- Mock account state, friend grants, living usernames, and credential hashes persist under `<storageKey>.state.v1`. Passwords are stored only as SHA-256 (or a non-cryptographic fallback when SubtleCrypto is unavailable), never plaintext; mock accounts survive a reload and can log in again.
- Mock image bytes live in IndexedDB (`munjuttu.mock.images.v1`) because `localStorage` cannot hold several 2 MiB images. Entry metadata still lists attachment ids. Public and friend image object URLs are revoked by `EntryImages` when a component unmounts or a stale request resolves.
- Small simulated latency, sanitized public-list pages with 20-item default pages, chosen-credential registration/login, ZIP export with uploaded image bytes, `404` for missing or non-public posts, visibility updates `published_at`, delete returns empty, and create dedupes on `Idempotency-Key`. Mock friend grants reject self-grants and unknown usernames. The signed-in feed applies the same owner-entry merge and random interleaving as the Worker-backed UI.
- No real tokens, secrets, or Clerk identity; mock session tokens are local placeholders. Clearing site data restores the seed on next load. Demo sign-in still sends nothing.

## Configuration

Copy `frontend/.env.example` to `frontend/.env.local`:

| Variable | Purpose |
| --- | --- |
| `VITE_CLERK_PUBLISHABLE_KEY` | Clerk publishable key (`pk_test_...` / `pk_live_...`). Required for real sign-in. Safe in browser builds. |
| `VITE_API_BASE_URL` | Worker origin, no trailing slash. Blank uses the mock. The Cloudflare testing build sets `https://munjuttu-api.munjuttu.workers.dev`. |
| `VITE_WS_BASE_URL` | WebSocket gateway origin, no trailing slash. Chat uses it with `VITE_API_BASE_URL` and a Clerk or disposable session; diary live refresh retains the existing Clerk-key requirement. Blank keeps request/response only. The testing build sets `https://munjuttu-ws.onrender.com`. |
| `VITE_SENTRY_DSN` | Public Sentry DSN. Blank disables Sentry so mock and demo mode stay unchanged. |
| `VITE_SENTRY_ENVIRONMENT` | Sentry environment tag. Blank uses `development` in Vite dev and `testing` in production builds. |

Vite embeds these at build time. `.env.local` is gitignored.

Frontend env and source hold the Clerk publishable key, public service URLs, and the public Sentry DSN only. Clerk secret keys, Turso tokens, Upstash tokens, Blob tokens, and `SENTRY_AUTH_TOKEN` stay off the browser bundle.

## Local development

```bash
cd frontend
npm install
npm run dev
```

```bash
npm run typecheck
npm run build   # outputs dist/
npm run preview
```

### Phone POC check

For a local two-device test, build with the real API and gateway URLs and a publishable Clerk key (or use an existing disposable session), then serve Vite on the machine's LAN address:

```bash
VITE_API_BASE_URL=https://your-api.example \
VITE_WS_BASE_URL=https://your-gateway.example \
VITE_CLERK_PUBLISHABLE_KEY=pk_test_your_key \
npm run dev -- --host
```

Open the displayed LAN URL on each phone. The gateway's `ALLOWED_ORIGINS` must include that exact origin, including the port. On each device choose **Account → Chat → Continue with random disposable**, save the nickname/password from the modal, open the chat menu, enter the same known `#channel` on both devices, and choose **Open / join**. Wait for the channel to appear in the menu's joined-channel list, then send messages from the bottom input. You can join several channels on each socket and switch between them without leaving the others. Direct messages use the other device's nickname. Switching to Diary from the menu and back must keep the session and replay desired channels after a reconnect; there is still no public channel directory or persistent history. Do not put the pasted development secrets in frontend env or commit them.

## Deployment

`cloudflare.config.ts` is a static-only Cloudflare Workers Static Assets deploy, with SPA fallback (`assets.notFoundHandling: "single-page-application"`). No Worker script or secrets live here. Deploy with the `cf` CLI.

```bash
cd frontend
npm ci
VITE_API_BASE_URL=https://munjuttu-api.munjuttu.workers.dev \
VITE_WS_BASE_URL=https://munjuttu-ws.onrender.com \
VITE_SENTRY_DSN=<public DSN> \
VITE_SENTRY_ENVIRONMENT=testing \
npm run build
cf deploy dist        # assets-only deploy of the Vite output
```

When `SENTRY_AUTH_TOKEN` is set in the environment or the repo-root `.dev.vars`, the production build uploads hidden source maps to Sentry and deletes the `.map` files from `dist/`. A source-map upload failure warns and does not fail the build. The token stays off the browser bundle.

`public/_headers` is copied into `dist` and adds a Content-Security-Policy allowlist for self, Clerk, Cloudflare Turnstile, the Worker API, the WebSocket gateway, and Sentry; `Strict-Transport-Security`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`, `Permissions-Policy`, and `Cross-Origin-Opener-Policy`; and `Cache-Control: public, max-age=31536000, immutable` for hashed `/assets/*` files. `public/favicon.svg` is served as the site icon.

The GitHub Actions deploy workflow runs `npm test` and `npm run typecheck` in `frontend/` before `npm run build` and `cf deploy dist`.

Set `VITE_CLERK_PUBLISHABLE_KEY` at build time. The Worker `ALLOWED_ORIGINS` and gateway `ALLOWED_ORIGINS` must include `https://munjuttu-frontend.munjuttu.workers.dev`.

The current testing hosts are:

- Frontend: `https://munjuttu-frontend.munjuttu.workers.dev`
- API: `https://munjuttu-api.munjuttu.workers.dev`
- Gateway: `https://munjuttu-ws.onrender.com`

## Out of scope

Server code or secrets in `frontend/`, public sharing without an explicit Public choice, comments, follows, notifications, rich text, end-to-end encryption, offline sync (exploratory notes in [`../future/OFFLINE.md`](../future/OFFLINE.md)), full-text search, video or audio uploads, and internationalization.

Later product ideas, not in this UI: "on this day", mood filters, calendar, import, video and audio attachments, prompts, and streaks.

## Open decisions

1. **Public feed moderation.** Any report/moderation control in the POC? The Worker currently returns any public post; the signed-in feed intentionally includes the viewer's own entries.
2. **Delete.** Hard delete with confirmation is what the UI does now. Soft delete with undo is undecided.
3. **Seed data.** Demo mode starts with three seeded entries. An empty diary plus "Load sample entries" is an alternative.

## Files

- `src/App.tsx` — account menu, auth dialogs, diary shell, editor, Chat routing, and session handoff.
- `src/DiaryFeed.tsx` — signed-in Own/Public feed loading, friend-entry merging, pagination, errors, and random owner-entry interleaving.
- `src/FeedCard.tsx` — owner, read-only friend, and sanitized-public-post cards with the appropriate images and actions.
- `src/lib/feed.ts` — pure signed-in feed merge and deduplication logic.
- `src/FriendsDialog.tsx` — incoming/outgoing grant lists and username-based grant management.
- `src/AuthorAction.tsx` — shared author chip and directional friend-grant panel for diary and Chat.
- `src/Chat.tsx` — full-height chat transcript, interactive claimed-username senders, corner navigation/target menu, bottom composer, and live socket lifecycle.
- `src/CredentialsDialog.tsx` — shared one-time credential modal for Chat and Diary.
- `src/lib/chat.ts` — chat target validation, message parsing, and conversation keys.
- `src/PublicFeed.tsx` — signed-out public collection, refresh, and cursor pagination.
- `src/PublicPostView.tsx` — `/p/:id`.
- `src/lib/api.ts` — Worker client and shared types.
- `src/lib/export.ts` — dependency-free ZIP creation and sanitized diary archive projection.
- `src/lib/image.ts` — browser WebP conversion under 2 MiB. File picking uses `@solid-primitives/upload` `createFilePicker`; this module still does resize and encode.
- `src/lib/mockApi.ts` — `localStorage` mock of the same interface with persisted account state and credential hashes, IndexedDB image bytes, and friend-grant validation.
- `public/_headers`, `public/favicon.svg` — static security/cache headers and favicon.
- `src/EntryImages.tsx` — owner, friend-authorized, and public image thumbnails.
- `src/lib/realtime.ts` — signed-in WebSocket client using the current `@solid-primitives/websocket`, `@solid-primitives/connectivity`, and `@solid-primitives/event-listener` packages.
- `src/styles.css` — mobile-first layout on [Open Props](https://open-props.style/) (`open-props/style`, `open-props/normalize`, `open-props/durations` imported from `src/index.tsx`). IBM Plex Mono is self-hosted through `@fontsource/ibm-plex-mono`.
- `src/index.tsx` — Solid mount and font/style imports.
- `vite.config.ts`, `cloudflare.config.ts` — static build and Cloudflare static deploy.
- `AGENTS.md` — instructions for agents working in this directory.
</details>
