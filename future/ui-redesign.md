# Frontend UI and sign-in redesign

## Goal

Make the public site readable before authentication and move account creation and sign-in into clear, dismissible dialogs. Signed-out visitors see public posts only. Signed-in users get their private diary separately.

This is an implementation plan for the current SolidJS/Vite frontend and Hono/Turso API. It does not implement invites, chat, or account linking yet; those remain in the future design documents.

**Status: implemented in the current working tree.** The public collection and chosen-credential registration contracts, public feed, account menu, native auth dialogs, disposable draft randomization, `/diary` routing, tests, and documentation are in place. Clerk remains the Linked adapter; provider neutrality and the broader identity model are still future work.

## Current problems

- `frontend/src/App.tsx` renders a full-page authentication card when signed out, so the public feed is not the default experience.
- Routing currently sends `/`, `/sign-in`, and `/sign-up` through the same authentication UI instead of separating public browsing from the diary.
- The frontend client has no public-post list method, and the API has no public list endpoint.
- Disposable accounts can currently be created only with a server-generated username and password. The sign-up dialog needs editable credentials and a randomize action.
- The docs use inconsistent account terminology (`disposable`, `persistent`, `linked`, `ephemeral`, and `anonymous`) and disagree about username uniqueness and retention. The UI should use the smaller set `Disposable` and `Linked` until the identity model is settled.

## Information architecture

| Route | Signed out | Signed in |
| --- | --- | --- |
| `/` | Public post feed and an account/menu control | Redirect or link to `/diary`; public feed remains available |
| `/diary` | Open the sign-in dialog and show the public feed | Private entries, public entries, compose, and existing realtime status |
| `/p/:id` | Public post detail without a session | Same public detail |
| `/sign-in` | Open the sign-in dialog over the current page | Replace with `/diary` |
| `/sign-up` | Open the sign-up dialog over the current page | Replace with `/diary` |

The exact redirect behavior can be refined while preserving browser back/forward behavior. `/p/:id` must remain readable without a session and keep `noindex, nofollow`.

## Dialog and menu behavior

- A signed-out header contains the product name, public navigation, and a menu button.
- The menu exposes **Log in**, **Create account**, and public navigation. It does not expose private diary data.
- Login and sign-up use native dialog semantics: a visible heading, X button, Cancel button, Escape dismissal, focus containment, and focus restoration to the invoking control.
- Login submit is labelled **Log in**. Sign-up submit is labelled **Create disposable account** or **Continue with provider**, depending on the selected mode.
- Dialogs have pending and error states. Duplicate submissions are disabled while a request is running.
- Closing a dialog must not discard the underlying public feed or trigger a private-data request.

### Log in

1. **Disposable account** — username and password inputs, plus the existing random-credentials helper where appropriate.
2. **Linked account** — cloud sign-in options. GitHub is the currently supported Clerk option; Google is not presented as supported.
3. Clerk UI is mounted only for the Linked flow while its dialog is open. The existing no-Clerk demo email/password path remains available in mock development. Clerk's script may still initialize at startup so an existing Linked session can be restored.

### Create account

- A Disposable/Linked switch selects the flow; Disposable is the initial sign-up choice.
- **Disposable** shows editable username and password fields and a **Randomize** button. Randomize replaces both fields; the user can edit them before submitting.
- Usernames use the API's existing login-name rules. Passwords are never stored by the frontend or logged.
- A generated password is shown only as part of the explicit randomize interaction; the application does not attempt to recover it later.
- **Linked** shows the supported cloud sign-up option and explains that linking is separate from the disposable-credentials flow.

## API contracts needed by the UI

### Public feed

Add `GET /api/posts?limit=20&cursor=<opaque>` returning a sanitized `PublicPost` page. It must:

- include public posts only, newest first;
- use the existing public-post allowlist and camelCase mapping;
- never require a Clerk or disposable session;
- paginate deterministically without exposing owner principal IDs;
- remain compatible with the existing `/api/posts/random` and `/api/posts/:id` routes.

Add the corresponding frontend client method and mock implementation so blank `VITE_API_BASE_URL` continues to work without network requests or sockets.

### Disposable registration

Add an unauthenticated, rate-limited registration endpoint for a chosen username and password. It must:

- validate and normalize the username with the existing rules;
- enforce the existing password length limits;
- hash the password with the existing PBKDF2 implementation;
- create the internal principal, credential, and first session transactionally;
- return the same principal/session shape as disposable login without exposing password material;
- return a conflict response for an already-used username without revealing password data;
- retain idle expiry and single-use behavior for the principal where those rules already apply.

The registration route must be explicitly included in the public auth bypass. Existing entry routes remain authenticated.

### Identity boundary

The API's internal principal ID remains the owner key for entries, attachments, sessions, relationships, and eventually WebSocket presence. Cloud provider subject IDs stay in identity records and are not copied into public post payloads. This keeps the WebSocket and API identity model aligned and leaves a provider-neutral boundary for a future auth adapter.

## Implementation sequence

1. Add API database queries and routes for public list and disposable registration.
2. Extend API tests for validation, conflicts, password verification, session creation, public-only listing, sanitization, and pagination.
3. Add frontend API and mock-client methods for public listing and disposable registration.
4. Extract or add focused auth-dialog and public-feed components rather than adding more conditionals to the monolithic app component.
5. Update routing, header/menu, signed-out feed, and signed-in diary behavior.
6. Add the required Open Props styles and responsive states.
7. Update `frontend/README.md`, `frontend/AGENTS.md`, root `AGENTS.md`, and this plan where behavior or open decisions change.
8. Run frontend tests, typecheck, and build; run API tests, typecheck, and build; review the final diff.

## Tests and acceptance criteria

- Signed-out `/` renders public posts and no private entries.
- Signed-out `/diary` does not render the private diary.
- Login, sign-up, Cancel, X, and Escape have the intended dialog behavior.
- Disposable sign-up can randomize and then edit both username and password.
- Linked sign-in does not require loading Clerk until that flow is selected.
- Blank `VITE_API_BASE_URL` retains local mock behavior and opens no WebSocket.
- Public list responses contain only the public allowlist.
- Chosen-credential registration creates a working session and rejects invalid or duplicate credentials safely.
- Existing entry ownership, attachment, public-detail, session expiry, and burn tests continue to pass.

## Open decisions to reconcile separately

- Whether disposable usernames are unique login names, non-unique display names, or both.
- Whether disposable principals expire, are deleted, or merely become inaccessible.
- Whether Linked and Disposable identities can later be merged without losing deniability.
- Whether public feeds need infinite scroll, cursor pagination, or a simpler fixed page for the first UI pass.

These decisions should not block the dialog/layout work, but API field names and copy must not accidentally promise behavior that is not implemented.
