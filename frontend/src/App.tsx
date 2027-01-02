import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  createStore,
  onSettled,
} from "solid-js";
import type { Clerk as ClerkInstance } from "@clerk/clerk-js";
import { createFilePicker } from "@solid-primitives/upload";
import { ApiError, createApiClient } from "./lib/api";
import type { AccountProfile, ApiClient, Entry, Visibility } from "./lib/api";
import { createMockApiClient } from "./lib/mockApi";
import {
  clearGuestSession,
  clearGuestSessionIfMatch,
  guestSessionIdentity,
  loadGuestSession,
  saveGuestSession,
  type GuestSession,
} from "./lib/guestSession";
import {
  ACCEPTED_IMAGE_TYPES,
  MAX_IMAGES_PER_ENTRY,
  convertImageToWebp,
  isAcceptedImage,
} from "./lib/image";
import { isComposerBackdropClick } from "./lib/composerDialog";
import { dedupeEntriesById } from "./lib/feed";
import {
  composerCreateIdempotencyKey,
  composerSaveIsCurrent,
  snapshotComposerSave,
  type ComposerSaveSnapshot,
} from "./lib/composerSave";
import { connectRealtime, type RealtimeEvent, type RealtimeStatus } from "./lib/realtime";
import {
  generateDisposablePassword,
  generateDisposableUsername,
  isValidUsername,
  normalizeUsername,
  recommendLinkedUsername,
  remainingStreetLabel,
} from "./lib/username";
import Chat from "./Chat";
import CredentialsDialog from "./CredentialsDialog";
import FriendsDialog from "./FriendsDialog";
import DiaryFeed from "./DiaryFeed";
import PublicFeed from "./PublicFeed";
import PublicPostView from "./PublicPostView";
import { AuthorActionsProvider, type AuthorActions, type FriendshipStatus } from "./AuthorAction";

type ClerkUser = {
  id: string;
  primaryEmailAddress?: { emailAddress: string } | null;
  firstName?: string | null;
  lastName?: string | null;
  username?: string | null;
};

type ClerkUIConstructor = NonNullable<
  NonNullable<Parameters<ClerkInstance["load"]>[0]>["ui"]
>["ClerkUI"];

declare global {
  interface Window {
    __internal_ClerkUICtor?: ClerkUIConstructor;
  }
}

type Route =
  | { kind: "home" }
  | { kind: "diary" }
  | { kind: "chat" }
  | { kind: "sign-in" }
  | { kind: "sign-up" }
  | { kind: "post"; id: string };
type Feed = "own" | "public";
type LoginTab = "disposable" | "linked";
type EntryForm = {
  title: string;
  body: string;
  mood: string;
  visibility: Visibility;
  showAuthor: boolean;
};

const publishableKey = import.meta.env.VITE_CLERK_PUBLISHABLE_KEY?.trim();
const apiBaseUrl = import.meta.env.VITE_API_BASE_URL?.trim();
const wsBaseUrl = import.meta.env.VITE_WS_BASE_URL?.trim();
const useRealApi = Boolean(apiBaseUrl);
const useRealtime = Boolean(apiBaseUrl && wsBaseUrl && publishableKey);
const clerkEnabled = Boolean(publishableKey);
const PENDING_ACCOUNT_LINK_KEY = "munjuttu.account-link.pending.v1";
const clerkAppearance = {
  variables: {
    colorPrimary: "var(--pink-8)",
    colorText: "var(--stone-12)",
    colorBackground: "var(--purple-0)",
    fontFamily: '"IBM Plex Mono", ui-monospace, monospace',
    fontSize: "1rem",
  },
  elements: {
    rootBox: { width: "100%", maxWidth: "100%" },
    cardBox: { width: "100%", maxWidth: "100%" },
    card: {
      width: "100%",
      maxWidth: "100%",
      paddingInline: "var(--size-fluid-2)",
    },
    modalBackdrop: { width: "100%", maxWidth: "100%" },
    modalContent: { maxWidth: "100%" },
  },
};

function clerkAppUrl(path: string): string {
  return new URL(path, window.location.origin).toString();
}

function ImageFilePicker(props: { onFiles: (files: File[]) => void; disabled?: boolean }) {
  const { selectFiles } = createFilePicker({
    multiple: true,
    accept: ACCEPTED_IMAGE_TYPES,
  });

  return (
    <div class="file-picker">
      <span>Images (optional)</span>
      <button
        class="file-picker-ui"
        type="button"
        disabled={props.disabled}
        onClick={() =>
          selectFiles((picked) => {
            if (props.disabled) return;
            props.onFiles(picked.map((item) => item.file));
          })
        }
      >
        Choose images
      </button>
    </div>
  );

}

function MenuIcon() {
  return (
    <span class="hamburger-icon" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  );
}

function handleSegmentedKeyDown<T extends string>(
  event: KeyboardEvent,
  values: readonly T[],
  current: T,
  onChange: (value: T) => void,
) {
  if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key)) return;
  event.preventDefault();
  const index = Math.max(0, values.indexOf(current));
  let nextIndex = index;
  if (event.key === "Home") nextIndex = 0;
  else if (event.key === "End") nextIndex = values.length - 1;
  else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
    nextIndex = (index - 1 + values.length) % values.length;
  } else nextIndex = (index + 1) % values.length;
  onChange(values[nextIndex]!);
  const container = event.currentTarget instanceof HTMLElement
    ? event.currentTarget.closest(".segmented-switch")
    : null;
  queueMicrotask(() => {
    container?.querySelectorAll<HTMLButtonElement>("button")[nextIndex]?.focus();
  });
}

function handleMenuKeyDown(event: KeyboardEvent) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const container = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
  if (!container) return;
  const items = [
    ...container.querySelectorAll<HTMLElement>('[role="menuitem"], a[href], button:not([disabled])'),
  ].filter((item) => !item.hasAttribute("disabled"));
  if (items.length === 0) return;
  event.preventDefault();
  const currentIndex = items.indexOf(document.activeElement as HTMLElement);
  let nextIndex = 0;
  if (event.key === "End") nextIndex = items.length - 1;
  else if (event.key === "ArrowUp") nextIndex = currentIndex <= 0 ? items.length - 1 : currentIndex - 1;
  else if (event.key === "ArrowDown") nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
  items[nextIndex]?.focus();
}

function LoginSwitch(props: { value: LoginTab; onChange: (value: LoginTab) => void }) {
  return (
    <div class="segmented-switch login-switch" role="tablist" aria-label="Account type">
      <button
        id="login-tab-disposable"
        type="button"
        role="tab"
        aria-controls="login-panel-disposable"
        aria-selected={props.value === "disposable" ? "true" : "false"}
        tabindex={props.value === "disposable" ? 0 : -1}
        onKeyDown={(event) =>
          handleSegmentedKeyDown(event, ["disposable", "linked"] as const, props.value, props.onChange)}
        onClick={() => props.onChange("disposable")}
      >
        Disposable
      </button>
      <button
        id="login-tab-linked"
        type="button"
        role="tab"
        aria-controls="login-panel-linked"
        aria-selected={props.value === "linked" ? "true" : "false"}
        tabindex={props.value === "linked" ? 0 : -1}
        onKeyDown={(event) =>
          handleSegmentedKeyDown(event, ["disposable", "linked"] as const, props.value, props.onChange)}
        onClick={() => props.onChange("linked")}
      >
        Linked
      </button>
    </div>
  );
}

function FeedSwitch(props: { value: Feed; onChange: (value: Feed) => void }) {
  return (
    <div class="segmented-switch" role="radiogroup" aria-label="Post list">
      <button
        type="button"
        role="radio"
        aria-checked={props.value === "own" ? "true" : "false"}
        tabindex={props.value === "own" ? 0 : -1}
        onKeyDown={(event) =>
          handleSegmentedKeyDown(event, ["own", "public"] as const, props.value, props.onChange)}
        onClick={() => props.onChange("own")}
      >
        Own
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={props.value === "public" ? "true" : "false"}
        tabindex={props.value === "public" ? 0 : -1}
        onKeyDown={(event) =>
          handleSegmentedKeyDown(event, ["own", "public"] as const, props.value, props.onChange)}
        onClick={() => props.onChange("public")}
      >
        Public
      </button>
    </div>
  );
}

function VisibilitySwitch(props: {
  labelledBy: string;
  value: Visibility;
  onChange: (value: Visibility) => void;
  disabled?: boolean;
}) {
  return (
    <div class="segmented-switch" role="radiogroup" aria-labelledby={props.labelledBy}>
      <button
        type="button"
        role="radio"
        aria-checked={props.value === "private" ? "true" : "false"}
        tabindex={props.value === "private" ? 0 : -1}
        disabled={props.disabled}
        onKeyDown={(event) => {
          if (props.disabled) return;
          handleSegmentedKeyDown(event, ["private", "public"] as const, props.value, props.onChange);
        }}
        onClick={() => props.onChange("private")}
      >
        Own
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={props.value === "public" ? "true" : "false"}
        tabindex={props.value === "public" ? 0 : -1}
        disabled={props.disabled}
        onKeyDown={(event) => {
          if (props.disabled) return;
          handleSegmentedKeyDown(event, ["private", "public"] as const, props.value, props.onChange);
        }}
        onClick={() => props.onChange("public")}
      >
        Public
      </button>
    </div>
  );
}

function clerkRedirectOptions(returnTo = "/") {
  const homeUrl = clerkAppUrl(returnTo);
  return {
    signInUrl: clerkAppUrl("/sign-in"),
    signUpUrl: clerkAppUrl("/sign-up"),
    signInFallbackRedirectUrl: homeUrl,
    signUpFallbackRedirectUrl: homeUrl,
    afterSignOutUrl: homeUrl,
    allowedRedirectOrigins: [window.location.origin],
  };
}

function loadPendingAccountLink(): string | null {
  try {
    return window.sessionStorage.getItem(PENDING_ACCOUNT_LINK_KEY);
  } catch {
    return null;
  }
}

function savePendingAccountLink(sessionId: string): boolean {
  try {
    window.sessionStorage.setItem(PENDING_ACCOUNT_LINK_KEY, sessionId);
    return window.sessionStorage.getItem(PENDING_ACCOUNT_LINK_KEY) === sessionId;
  } catch {
    return false;
  }
}

function clearPendingAccountLink(): void {
  try {
    window.sessionStorage.removeItem(PENDING_ACCOUNT_LINK_KEY);
  } catch {
    // The in-memory link intent is still cleared.
  }
}

function parseRoute(pathname: string): Route {
  const match = /^\/p\/([^/]+)\/?$/.exec(pathname);
  if (match) {
    try {
      return { kind: "post", id: decodeURIComponent(match[1]) };
    } catch {
      return { kind: "home" };
    }
  }
  if (pathname === "/diary" || pathname.startsWith("/diary/")) {
    return { kind: "diary" };
  }
  if (pathname === "/chat" || pathname.startsWith("/chat/")) {
    return { kind: "chat" };
  }
  if (pathname === "/sign-up" || pathname.startsWith("/sign-up/")) {
    return { kind: "sign-up" };
  }
  if (pathname === "/sign-in" || pathname.startsWith("/sign-in/")) {
    return { kind: "sign-in" };
  }
  return { kind: "home" };
}

function loadClerkUI(domain: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.async = true;
    script.crossOrigin = "anonymous";
    script.src = `https://${domain}/npm/@clerk/ui@1/dist/ui.browser.js`;
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => reject(new Error("Failed to load the Clerk UI bundle.")), { once: true });
    document.head.append(script);
  });
}

function displayName(user: ClerkUser | null | undefined): string {
  return (
    user?.firstName?.trim() ||
    user?.username?.trim() ||
    user?.primaryEmailAddress?.emailAddress ||
    "there"
  );
}

function apiErrorMessage(error: ApiError): string {
  switch (error.code) {
    case "not_implemented":
      return "The API is reachable, but this route is not implemented yet (501).";
    case "unauthorized":
      return "Your session is missing or expired. Sign out and sign in again.";
    case "forbidden":
      return "You do not have permission to do that.";
    case "not_found":
      return "That item no longer exists.";
    case "payload_too_large":
      return "That request was too large. Remove an image or shorten the entry and try again.";
    case "rate_limited":
      return "Too many requests. Wait a moment and try again.";
    case "network_error":
      return "Could not reach the diary. Check your connection and try again.";
    default:
      return "That request could not be completed right now. Please try again.";
  }
}

function asApiError(value: unknown): ApiError | null {
  if (!value) return null;
  return value instanceof ApiError
    ? value
    : new ApiError(0, "network_error", "Could not reach the API.");
}

function hasValidUsername(value: string | null | undefined): value is string {
  return typeof value === "string" && isValidUsername(value);
}

function realtimeStatusLabel(status: RealtimeStatus): string {
  switch (status) {
    case "connected":
      return "Live";
    case "connecting":
      return "Connecting…";
    case "reconnecting":
      return "Reconnecting…";
    case "offline":
      return "Offline";
    case "paused":
      return "Paused";
    case "closed":
      return "Disconnected";
  }
}

export default function App() {
  const [route, setRoute] = createSignal<Route>(parseRoute(window.location.pathname));
  const [accountMenuOpen, setAccountMenuOpen] = createSignal(false);
  const [mobileNavOpen, setMobileNavOpen] = createSignal(false);
  const [friendsOpen, setFriendsOpen] = createSignal(false);
  const [email, setEmail] = createSignal("");
  const [password, setPassword] = createSignal("");
  const [demoSignedIn, setDemoSignedIn] = createSignal(false);
  const [guestSession, setGuestSession] = createSignal<GuestSession | null>(
    useRealApi ? loadGuestSession() : null,
  );
  const savedLinkSessionId = loadPendingAccountLink();
  const [linkIntentSessionId, setLinkIntentSessionId] = createSignal(
    savedLinkSessionId && savedLinkSessionId === guestSession()?.sessionId ? savedLinkSessionId : null,
  );
  if (savedLinkSessionId && !linkIntentSessionId()) clearPendingAccountLink();
  const linkingAccount = createMemo(
    () => Boolean(linkIntentSessionId() && guestSession()?.sessionId === linkIntentSessionId()),
  );
  const [linkBusy, setLinkBusy] = createSignal(false);
  const [linkError, setLinkError] = createSignal<string | null>(null);
  const [linkIdentityConflict, setLinkIdentityConflict] = createSignal(false);
  const [linkAuthStep, setLinkAuthStep] = createSignal<"sign-in" | "sign-up">("sign-in");
  const [guestLoading, setGuestLoading] = createSignal(false);
  const [guestError, setGuestError] = createSignal<string | null>(null);
  const [streetUsername, setStreetUsername] = createSignal("");
  const [streetPassword, setStreetPassword] = createSignal("");
  const [loginTab, setLoginTab] = createSignal<LoginTab>("disposable");
  const [account, setAccount] = createSignal<AccountProfile | null>(null);
  const [accountLoading, setAccountLoading] = createSignal(false);
  const [accountError, setAccountError] = createSignal<string | null>(null);
  const [claimName, setClaimName] = createSignal("");
  const [claimLoading, setClaimLoading] = createSignal(false);
  const [claimError, setClaimError] = createSignal<string | null>(null);
  const [revealedCreds, setRevealedCreds] = createSignal<{ username: string; password: string } | null>(null);
  const [clerk, setClerk] = createSignal<ClerkInstance | null>(null);
  const [clerkUser, setClerkUser] = createSignal<ClerkUser | null>(null);
  const [clerkError, setClerkError] = createSignal<string | null>(null);
  const [clerkLoading, setClerkLoading] = createSignal(Boolean(publishableKey));
  const [status, setStatus] = createSignal<string | null>(null);
  const [exporting, setExporting] = createSignal(false);
  const [exportError, setExportError] = createSignal<string | null>(null);
  const [exportNote, setExportNote] = createSignal<string | null>(null);
  let exportRequest = 0;
  const [realtimeStatus, setRealtimeStatus] = createSignal<RealtimeStatus>("connecting");
  const getSessionToken = async (): Promise<string | null> => {
    const guest = guestSession();
    if (guest) return guest.token;
    return (await clerk()?.session?.getToken()) ?? null;
  };

  const handleUnauthorized = (token: string) => {
    const guest = guestSession();
    if (guest) {
      if (guest.token !== token) return;
      clearGuestSession();
      setGuestSession(null);
      setStreetPassword("");
      setRevealedCreds(null);
      setGuestError("Your disposable session expired. Sign in again to continue.");
      applyLocation("/sign-in", { replace: true, scroll: false });
      return;
    }
    void getSessionToken()
      .then((currentToken) => {
        if (currentToken === token && clerkUser()) {
          setStatus("Your session expired. Sign in again.");
        }
      })
      .catch(() => {});
  };

  const [api, setApi] = createSignal<ApiClient>(
    useRealApi
      ? createApiClient({
          baseUrl: apiBaseUrl,
          getToken: getSessionToken,
          onUnauthorized: handleUnauthorized,
        })
      : createMockApiClient(),
  );

  // Derived state
  const signedIn = createMemo(() => {
    if (guestSession()) return true;
    if (clerkEnabled) return Boolean(clerkUser());
    return demoSignedIn();
  });
  const sessionIdentity = createMemo(() => {
    const guest = guestSession();
    if (guest) return guestSessionIdentity(guest);
    if (clerkEnabled) return clerkUser()?.id ?? null;
    return demoSignedIn() ? "demo" : null;
  });
  const userName = createMemo(() => account()?.username || displayName(clerkUser()));
  const [friendRelationships, setFriendRelationships] = createSignal<Awaited<ReturnType<ApiClient["listFriends"]>> | null>(null);
  const [friendshipStatus, setFriendshipStatus] = createSignal<FriendshipStatus>("idle");
  let friendshipRequest = 0;
  const refreshFriendRelationships = async (): Promise<boolean> => {
    const identity = sessionIdentity();
    const client = api();
    const username = account()?.username ?? guestSession()?.username;
    if (!identity || !hasValidUsername(username)) {
      setFriendRelationships(null);
      setFriendshipStatus("idle");
      return false;
    }
    const requestId = ++friendshipRequest;
    setFriendshipStatus("loading");
    try {
      const result = await client.listFriends();
      if (requestId !== friendshipRequest || identity !== sessionIdentity() || client !== api()) return false;
      setFriendRelationships(result);
      setFriendshipStatus("ready");
      return true;
    } catch {
      if (requestId === friendshipRequest && identity === sessionIdentity() && client === api()) {
        setFriendRelationships(null);
        setFriendshipStatus("error");
      }
      return false;
    }
  };
  const performFriendChange = async (
    operation: "grantFriend" | "revokeFriend",
    username: string,
  ): Promise<boolean> => {
    const identity = sessionIdentity();
    if (!identity || !hasValidUsername(account()?.username ?? guestSession()?.username)) return false;
    await api()[operation](username);
    if (identity !== sessionIdentity()) return false;
    return refreshFriendRelationships();
  };
  const authorActions: AuthorActions = {
    currentUsername: () => account()?.username ?? guestSession()?.username ?? null,
    canManage: () => Boolean(signedIn() && hasValidUsername(account()?.username ?? guestSession()?.username)),
    relationships: friendRelationships,
    relationshipStatus: friendshipStatus,
    refresh: refreshFriendRelationships,
    grant: (username) => performFriendChange("grantFriend", username),
    revoke: (username) => performFriendChange("revokeFriend", username),
  };
  const diaryUnlocked = createMemo(() => {
    if (!useRealApi) return true;
    if (sessionIdentity() === "demo") return true;
    const profile = account();
    return Boolean(profile && !profile.needsUsername);
  });
  const streetClock = createMemo(() =>
    remainingStreetLabel(account()?.accountExpiresAt ?? guestSession()?.accountExpiresAt),
  );
  const accountGate = createMemo(() => {
    if (!useRealApi || !signedIn() || sessionIdentity() === "demo") return false;
    if (account()?.needsUsername) return true;
    if (accountError() && !account()) return true;
    return accountLoading() && !account() && !guestSession()?.username;
  });
  const currentPostId = createMemo(() => {
    const current = route();
    return current.kind === "post" ? current.id : null;
  });
  const authDialogOpen = createMemo(() => {
    const kind = route().kind;
    return !signedIn() && (kind === "diary" || kind === "chat" || kind === "sign-in" || kind === "sign-up");
  });

  // Entry list loads for the current identity and clears when that identity changes.
  const [entries, setEntries] = createSignal<Entry[]>([]);
  const [entriesLoading, setEntriesLoading] = createSignal(false);
  const [entriesLoadingMore, setEntriesLoadingMore] = createSignal(false);
  const [entriesError, setEntriesError] = createSignal<ApiError | null>(null);
  const [entryNextCursor, setEntryNextCursor] = createSignal<string | null>(null);
  const [friendEntries, setFriendEntries] = createSignal<Entry[]>([]);
  const [friendEntriesLoading, setFriendEntriesLoading] = createSignal(false);
  const [friendEntriesLoadingMore, setFriendEntriesLoadingMore] = createSignal(false);
  const [friendEntriesError, setFriendEntriesError] = createSignal<ApiError | null>(null);
  const [friendNextCursor, setFriendNextCursor] = createSignal<string | null>(null);
  const [publicFeedRefreshKey, setPublicFeedRefreshKey] = createSignal(0);
  const [publicPostPatch, setPublicPostPatch] = createSignal<{ id: string; generation: number } | null>(null);
  let entriesRequest = 0;
  let entriesMoreRequest = 0;
  let friendFeedRequest = 0;

  const clearEntries = () => {
    entriesRequest += 1;
    entriesMoreRequest += 1;
    friendFeedRequest += 1;
    setFriendsOpen(false);
    setEntries([]);
    setEntriesError(null);
    setEntriesLoading(false);
    setEntriesLoadingMore(false);
    setEntryNextCursor(null);
    setFriendEntries([]);
    setFriendEntriesError(null);
    setFriendEntriesLoading(false);
    setFriendEntriesLoadingMore(false);
    setFriendNextCursor(null);
  };

  const reloadFriendEntries = async () => {
    const identity = sessionIdentity();
    const client = identity ? api() : null;
    if (!client || !identity) return;
    const requestId = ++friendFeedRequest;
    setFriendEntriesLoading(true);
    setFriendEntriesLoadingMore(false);
    setFriendNextCursor(null);
    try {
      const result = await client.listFriendEntries({ limit: 100 });
      if (requestId !== friendFeedRequest || identity !== sessionIdentity()) return;
      setFriendEntries(dedupeEntriesById(result.items));
      setFriendNextCursor(result.nextCursor);
      setFriendEntriesError(null);
    } catch (error) {
      if (requestId !== friendFeedRequest || identity !== sessionIdentity()) return;
      setFriendEntriesError(asApiError(error));
    } finally {
      if (requestId === friendFeedRequest && identity === sessionIdentity()) {
        setFriendEntriesLoading(false);
      }
    }
  };

  const loadEntries = async (client: ApiClient | null = sessionIdentity() ? api() : null) => {
    const identity = sessionIdentity();
    if (!client || !identity) {
      clearEntries();
      return;
    }

    const requestId = ++entriesRequest;
    entriesMoreRequest += 1;
    friendFeedRequest += 1;
    setEntriesLoading(true);
    setEntriesLoadingMore(false);
    setEntryNextCursor(null);
    setFriendEntriesLoading(true);
    setFriendEntriesLoadingMore(false);
    setFriendNextCursor(null);
    const loadOwn = async () => {
      try {
        const result = await client.listEntries({ limit: 20 });
        if (requestId !== entriesRequest || identity !== sessionIdentity()) return;
        setEntries(dedupeEntriesById(result.items));
        setEntryNextCursor(result.nextCursor);
        setEntriesError(null);
      } catch (error) {
        if (requestId !== entriesRequest || identity !== sessionIdentity()) return;
        setEntriesError(asApiError(error));
      } finally {
        if (requestId === entriesRequest && identity === sessionIdentity()) {
          setEntriesLoading(false);
        }
      }
    };
    const loadFriends = async () => {
      try {
        const result = await client.listFriendEntries({ limit: 100 });
        if (requestId !== entriesRequest || identity !== sessionIdentity()) return;
        setFriendEntries(dedupeEntriesById(result.items));
        setFriendNextCursor(result.nextCursor);
        setFriendEntriesError(null);
      } catch (error) {
        if (requestId !== entriesRequest || identity !== sessionIdentity()) return;
        setFriendEntriesError(asApiError(error));
      } finally {
        if (requestId === entriesRequest && identity === sessionIdentity()) {
          setFriendEntriesLoading(false);
        }
      }
    };
    await Promise.all([loadOwn(), loadFriends()]);
  };

  const loadMoreEntries = async () => {
    const identity = sessionIdentity();
    const client = identity ? api() : null;
    const cursor = entryNextCursor();
    if (!client || !identity || !cursor || entriesLoadingMore()) return;

    const requestId = ++entriesMoreRequest;
    setEntriesLoadingMore(true);
    setEntriesError(null);
    try {
      const result = await client.listEntries({ limit: 20, cursor });
      if (requestId !== entriesMoreRequest || identity !== sessionIdentity()) return;
      setEntries((current) => dedupeEntriesById([...current, ...result.items]));
      setEntryNextCursor(result.nextCursor);
    } catch (error) {
      if (requestId === entriesMoreRequest && identity === sessionIdentity()) {
        setEntriesError(asApiError(error));
      }
    } finally {
      if (requestId === entriesMoreRequest && identity === sessionIdentity()) {
        setEntriesLoadingMore(false);
      }
    }
  };

  const loadMoreFriends = async () => {
    const identity = sessionIdentity();
    const client = identity ? api() : null;
    const cursor = friendNextCursor();
    if (!client || !identity || !cursor || friendEntriesLoadingMore()) return;

    const requestId = ++friendFeedRequest;
    setFriendEntriesLoadingMore(true);
    setFriendEntriesError(null);
    try {
      const result = await client.listFriendEntries({ limit: 100, cursor });
      if (requestId !== friendFeedRequest || identity !== sessionIdentity()) return;
      setFriendEntries((current) => {
        const byId = new Map(current.map((entry) => [entry.id, entry]));
        for (const entry of result.items) byId.set(entry.id, entry);
        return [...byId.values()];
      });
      setFriendNextCursor(result.nextCursor);
    } catch (error) {
      if (requestId === friendFeedRequest && identity === sessionIdentity()) {
        setFriendEntriesError(asApiError(error));
      }
    } finally {
      if (requestId === friendFeedRequest && identity === sessionIdentity()) {
        setFriendEntriesLoadingMore(false);
      }
    }
  };

  const revealSavedEntry = (id: string) => {
    const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    requestAnimationFrame(() => {
      const note = document.getElementById("save-note");
      const item = document.getElementById(`entry-${id}`);
      (note ?? item)?.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
      item?.focus({ preventScroll: true });
    });
  };

  // Form state via Solid stores
  const [newEntry, setNewEntry] = createStore<EntryForm>({
    title: "",
    body: "",
    mood: "",
    visibility: "private",
    showAuthor: false,
  });
  const [editEntry, setEditEntry] = createStore<EntryForm>({
    title: "",
    body: "",
    mood: "",
    visibility: "private",
    showAuthor: false,
  });
  const [newImages, setNewImages] = createSignal<File[]>([]);
  const [editImages, setEditImages] = createSignal<File[]>([]);
  const [removedAttachmentIds, setRemovedAttachmentIds] = createSignal<string[]>([]);
  const [pendingCreateId, setPendingCreateId] = createSignal<string | null>(null);

  const [saving, setSaving] = createSignal(false);
  let saveRequest = 0;
  const createIdempotencyKeys = new Map<string, string>();
  const [saveError, setSaveError] = createSignal<string | null>(null);
  const [imageNotice, setImageNotice] = createSignal<string | null>(null);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [editingEntrySnapshot, setEditingEntrySnapshot] = createSignal<Entry | null>(null);
  const [feed, setFeed] = createSignal<Feed>("public");
  const [composerOpen, setComposerOpen] = createSignal(false);
  const editingEntry = createMemo(() => {
    const id = editingId();
    const snapshot = editingEntrySnapshot();
    return id && snapshot?.id === id ? snapshot : null;
  });
  const [shareNote, setShareNote] = createSignal<string | null>(null);
  const [saveNote, setSaveNote] = createSignal<string | null>(null);
  const [deleteError, setDeleteError] = createSignal<string | null>(null);
  const [deletingIds, setDeletingIds] = createSignal<string[]>([]);
  const [postRefreshKey, setPostRefreshKey] = createSignal(0);

  const resetDiaryDrafts = () => {
    setEditingId(null);
    setEditingEntrySnapshot(null);
    setNewEntry(() => ({ title: "", body: "", mood: "", visibility: "private", showAuthor: false }));
    setEditEntry(() => ({ title: "", body: "", mood: "", visibility: "private", showAuthor: false }));
    setNewImages([]);
    setEditImages([]);
    setRemovedAttachmentIds([]);
    setPendingCreateId(null);
    createIdempotencyKeys.clear();
    setSaveError(null);
    setImageNotice(null);
    setSaveNote(null);
    setShareNote(null);
    setDeleteError(null);
    setDeletingIds([]);
    setFeed("public");
    setComposerOpen(false);
  };

  let welcomeTitle: HTMLHeadingElement | undefined;
  let accountMenuRoot: HTMLDivElement | undefined;
  let diaryNavRoot: HTMLElement | undefined;
  let diaryMobileButton: HTMLButtonElement | undefined;
  let signInMount: HTMLDivElement | undefined;
  let linkSignInMount: HTMLDivElement | undefined;
  let authDialog: HTMLDialogElement | undefined;
  let linkDialog: HTMLDialogElement | undefined;
  let composerDialog: HTMLDialogElement | undefined;
  let clerkMounted: { node: HTMLDivElement; kind: "sign-in" | "sign-up" } | null = null;
  let unsubscribe: (() => void) | undefined;
  let accountLinkAttempt: string | null = null;

  const applyLocation = (path: string, options?: { replace?: boolean; scroll?: boolean }) => {
    const url = new URL(path, window.location.origin);
    const next = `${url.pathname}${url.search}${url.hash}`;
    const current = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (url.origin !== window.location.origin) {
      window.location.assign(url.toString());
      return;
    }
    if (current !== next) {
      if (options?.replace) window.history.replaceState({}, "", next);
      else window.history.pushState({}, "", next);
    }
    setRoute(parseRoute(url.pathname));
    if (options?.scroll !== false) {
      setShareNote(null);
      window.scrollTo(0, 0);
    }
  };

  const navigate = (path: string) => applyLocation(path);

  const closeAuthDialog = () => {
    setAccountMenuOpen(false);
    if (authDialogOpen()) applyLocation("/", { replace: true, scroll: false });
  };

  const openAccountLink = () => {
    const guest = guestSession();
    if (!useRealApi || !clerkEnabled || !guest) return;
    if (!savePendingAccountLink(guest.sessionId)) {
      setStatus("Account linking needs session storage in this browser tab. Enable it and try again.");
      return;
    }
    setLinkIntentSessionId(guest.sessionId);
    setLinkError(null);
    setLinkIdentityConflict(false);
    setLinkAuthStep("sign-in");
    setAccountMenuOpen(false);
    setMobileNavOpen(false);
  };

  const cancelAccountLink = () => {
    if (linkBusy()) return;
    clearPendingAccountLink();
    setLinkIntentSessionId(null);
    setLinkError(null);
    setLinkIdentityConflict(false);
    setLinkAuthStep("sign-in");
    accountLinkAttempt = null;
    if (linkDialog?.open) linkDialog.close();
  };

  const tryAnotherLinkedAccount = async () => {
    if (linkBusy()) return;
    const instance = clerk();
    if (!instance?.signOut) return;
    try {
      await instance.signOut();
      setClerkUser(null);
      accountLinkAttempt = null;
      setLinkError(null);
      setLinkIdentityConflict(false);
    } catch (error) {
      setLinkError(error instanceof Error ? error.message : "Could not switch linked accounts.");
    }
  };

  const attemptAccountLink = async () => {
    const guest = guestSession();
    const user = clerkUser();
    const instance = clerk();
    if (
      !linkingAccount() ||
      !guest ||
      !user ||
      !instance ||
      linkBusy() ||
      accountLinkAttempt === `${guest.sessionId}:${user.id}`
    ) {
      return;
    }

    const attemptKey = `${guest.sessionId}:${user.id}`;
    accountLinkAttempt = attemptKey;
    setLinkBusy(true);
    setLinkError(null);
    setLinkIdentityConflict(false);
    let clerkToken: string;
    try {
      clerkToken = (await instance.session?.getToken()) ?? "";
    } catch {
      setLinkError("Could not acquire a Clerk session token. Please try again.");
      accountLinkAttempt = null;
      setLinkBusy(false);
      return;
    }
    if (!clerkToken) {
      setLinkError("Sign in to a linked account to continue.");
      accountLinkAttempt = null;
      setLinkBusy(false);
      return;
    }
    try {
      const profile = await api().linkDisposableAccount(clerkToken, guest.token);
      if (
        guestSessionIdentity(guest) !== sessionIdentity() ||
        linkIntentSessionId() !== guest.sessionId
      ) {
        return;
      }

      setLinkBusy(false);
      clearGuestSessionIfMatch(guest.token);
      setGuestSession(null);
      clearPendingAccountLink();
      setLinkIntentSessionId(null);
      setAccount(profile);
      setAccountError(null);
      setLinkError(null);
      setLinkIdentityConflict(false);
      setStatus("Your diary is linked. Its seven-day expiry has ended.");
      accountLinkAttempt = null;
    } catch (error) {
      if (guestSessionIdentity(guest) !== sessionIdentity()) return;
      const apiError = asApiError(error);
      if (apiError?.status === 409) {
        setLinkIdentityConflict(true);
        setLinkError(`${apiError.message} Your disposable diary has not changed.`);
      } else if (apiError?.status === 401) {
        setLinkError("This disposable session is no longer valid, so the diary could not be linked.");
      } else {
        setLinkError(apiError ? apiErrorMessage(apiError) : "Could not link this diary. Please try again.");
      }
      accountLinkAttempt = null;
    } finally {
      setLinkBusy(false);
    }
  };

  const onPopState = () => {
    setAccountMenuOpen(false);
    setMobileNavOpen(false);
    setRoute(parseRoute(window.location.pathname));
  };

  const onDocumentClick = (event: MouseEvent) => {
    if (!(event.target instanceof Node)) return;
    if (accountMenuOpen() && accountMenuRoot && !accountMenuRoot.contains(event.target)) {
      setAccountMenuOpen(false);
    }
    if (mobileNavOpen() && diaryNavRoot && !diaryNavRoot.contains(event.target)) {
      setMobileNavOpen(false);
    }
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      !(event.target instanceof Element)
    ) {
      return;
    }
    const anchor = event.target.closest("a[href]");
    if (!(anchor instanceof HTMLAnchorElement) || anchor.target || anchor.hasAttribute("download")) {
      return;
    }
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin) return;
    if (
      url.pathname === window.location.pathname &&
      url.search === window.location.search &&
      url.hash
    ) {
      return;
    }
    event.preventDefault();
    setAccountMenuOpen(false);
    setMobileNavOpen(false);
    applyLocation(`${url.pathname}${url.search}${url.hash}`);
  };

  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (accountMenuOpen()) {
      event.preventDefault();
      setAccountMenuOpen(false);
      document.getElementById("account-menu-button")?.focus();
    }
    if (mobileNavOpen()) {
      event.preventDefault();
      setMobileNavOpen(false);
      diaryMobileButton?.focus();
    }
  };

  const onHashChange = () => {
    if (!linkingAccount()) return;
    const hash = window.location.hash;
    if (hash === "#sign-up") setLinkAuthStep("sign-up");
    else if (hash === "#sign-in" || hash === "") setLinkAuthStep("sign-in");
  };

  onSettled(() => {
    window.addEventListener("popstate", onPopState);
    window.addEventListener("hashchange", onHashChange);
    document.addEventListener("click", onDocumentClick);
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("hashchange", onHashChange);
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("keydown", onDocumentKeyDown);
    };
  });

  let startClerk: (() => void) | undefined;

  onSettled(() => {
    if (!publishableKey) return;
    let cancelled = false;
    let started = false;
    let idleHandle: number | undefined;
    let timeoutHandle: number | undefined;

    const begin = () => {
      if (started || cancelled) return;
      started = true;
      void (async () => {
        try {
          const encodedDomain = publishableKey.split("_")[2];
          if (!encodedDomain) {
            throw new Error("The Clerk publishable key is malformed.");
          }

          const clerkDomain = atob(encodedDomain).slice(0, -1);
          await loadClerkUI(clerkDomain);
          if (cancelled) return;
          if (!window.__internal_ClerkUICtor) {
            throw new Error("The Clerk UI bundle loaded without its component constructor.");
          }

          const { Clerk } = await import("@clerk/clerk-js");
          if (cancelled) return;
          const instance = new Clerk(publishableKey);
          const loadOptions = {
            appearance: clerkAppearance,
            ui: { ClerkUI: window.__internal_ClerkUICtor },
            ...clerkRedirectOptions(linkingAccount() ? "/diary" : route().kind === "chat" ? "/chat" : "/"),
            routerPush: (to: string) => applyLocation(to, { scroll: false }),
            routerReplace: (to: string) => applyLocation(to, { replace: true, scroll: false }),
          };
          await instance.load(loadOptions);
          if (cancelled) return;
          setClerk(instance);
          if (useRealApi) {
            setApi(
              createApiClient({
                baseUrl: apiBaseUrl,
                getToken: getSessionToken,
                onUnauthorized: handleUnauthorized,
              }),
            );
          }
          setClerkUser(instance.user ?? null);
          setClerkError(null);

          unsubscribe = instance.addListener?.(({ user }) => {
            setClerkUser(user ?? null);
          });
        } catch (error) {
          if (cancelled) return;
          const message = error instanceof Error ? error.message : "Clerk could not be initialized.";
          setClerkError(message);
        } finally {
          if (!cancelled) setClerkLoading(false);
        }
      })();
    };

    startClerk = begin;
    const needsClerkNow = route().kind !== "home" || authDialogOpen() || linkingAccount();
    if (needsClerkNow) {
      begin();
    } else if (typeof window.requestIdleCallback === "function") {
      idleHandle = window.requestIdleCallback(() => begin(), { timeout: 2000 });
    } else {
      timeoutHandle = window.setTimeout(begin, 1200);
    }

    return () => {
      cancelled = true;
      startClerk = undefined;
      if (idleHandle !== undefined) window.cancelIdleCallback(idleHandle);
      if (timeoutHandle !== undefined) window.clearTimeout(timeoutHandle);
      unsubscribe?.();
      const instance = clerk();
      if (clerkMounted?.kind === "sign-in" && instance?.unmountSignIn) {
        instance.unmountSignIn(clerkMounted.node);
      }
      if (clerkMounted?.kind === "sign-up" && instance?.unmountSignUp) {
        instance.unmountSignUp(clerkMounted.node);
      }
      clerkMounted = null;
    };
  });

  createEffect(
    () => ({ kind: route().kind, dialogOpen: authDialogOpen(), linkOpen: linkingAccount() }),
    ({ kind, dialogOpen, linkOpen }) => {
      if (kind !== "home" || dialogOpen || linkOpen) startClerk?.();
    },
  );

  createEffect(
    () => [sessionIdentity(), api()] as const,
    ([identity, client]) => {
      exportRequest += 1;
      setExporting(false);
      setExportError(null);
      setExportNote(null);
      clearEntries();
      saveRequest += 1;
      setSaving(false);
      resetDiaryDrafts();
      if (!identity) return;
      void loadEntries(client);
    },
  );

  createEffect(
    () => [sessionIdentity(), account()?.username ?? guestSession()?.username ?? null, api()] as const,
    ([identity, username]) => {
      friendshipRequest += 1;
      setFriendRelationships(null);
      setFriendshipStatus("idle");
      if (identity && hasValidUsername(username)) void refreshFriendRelationships();
    },
  );

  const loadAccount = (identity: string) => {
    const client = api();
    const suggested = recommendLinkedUsername({
      username: clerkUser()?.username,
      firstName: clerkUser()?.firstName,
      lastName: clerkUser()?.lastName,
      email: clerkUser()?.primaryEmailAddress?.emailAddress,
    });
    setAccountLoading(true);
    setAccountError(null);
    void (async () => {
      try {
        const profile = await client.getAccount();
        if (sessionIdentity() !== identity) return;
        setAccount(profile);
        if (profile.needsUsername) {
          setClaimName((current) => current || suggested);
        }
      } catch (error) {
        if (sessionIdentity() !== identity) return;
        const apiError = asApiError(error);
        setAccountError(apiError ? apiErrorMessage(apiError) : "Could not load this account.");
      } finally {
        if (sessionIdentity() === identity) setAccountLoading(false);
      }
    })();
  };

  createEffect(
    () => [sessionIdentity(), signedIn()] as const,
    ([identity, isSignedIn]) => {
      setAccount(null);
      setAccountError(null);
      setClaimError(null);
      if (!useRealApi || !isSignedIn || !identity || identity === "demo") {
        setAccountLoading(false);
        return;
      }
      loadAccount(identity);
    },
  );

  let previousRouteKind: Route["kind"] | null = null;
  createEffect(
    () => route().kind,
    (kind) => {
      setMobileNavOpen(false);
      if (kind === "sign-up") setLoginTab("disposable");
      // When leaving Chat, reload entries so friend updates that arrived
      // while Chat's connection was active (and discarded ENTRY_CHANGED)
      // are reflected in the diary.
      if (previousRouteKind === "chat" && kind !== "chat" && signedIn()) {
        void loadEntries();
      }
      previousRouteKind = kind;
    },
  );

  createEffect(
    () => ({ kind: route().kind, signedIn: signedIn() }),
    ({ kind, signedIn: isSignedIn }) => {
      const titles: Record<Exclude<Route["kind"], "post">, string> = {
        home: "munjuttu — your private diary",
        diary: isSignedIn ? "Your diary — munjuttu" : "munjuttu — your private diary",
        chat: "Chat — munjuttu",
        "sign-in": "Log in — munjuttu",
        "sign-up": "Create account — munjuttu",
      };
      if (kind === "post") return;
      document.title = titles[kind];
    },
  );

  createEffect(
    () =>
      [clerk(), clerkUser(), clerkLoading(), route(), loginTab(), authDialogOpen(), linkingAccount(), linkAuthStep()] as const,
    ([instance, user, loading, currentRoute, tab, open, linkOpen, authStep]) => {
      if (loading || !instance) return;
      const unmountClerk = () => {
        if (clerkMounted?.kind === "sign-in" && instance.unmountSignIn) {
          instance.unmountSignIn(clerkMounted.node);
        }
        if (clerkMounted?.kind === "sign-up" && instance.unmountSignUp) {
          instance.unmountSignUp(clerkMounted.node);
        }
        clerkMounted = null;
      };

      const node = linkOpen ? linkSignInMount : signInMount;
      if (!node) {
        unmountClerk();
        return;
      }
      if ((!open && !linkOpen) || user || (!linkOpen && tab !== "linked")) {
        unmountClerk();
        return;
      }

      const nextMount = linkOpen
        ? authStep
        : currentRoute.kind === "sign-up"
          ? "sign-up"
          : "sign-in";
      if (clerkMounted?.node === node && clerkMounted.kind === nextMount) return;

      unmountClerk();
      const redirects = clerkRedirectOptions(linkOpen ? "/diary" : route().kind === "chat" ? "/chat" : "/");
      if (nextMount === "sign-up" && instance.mountSignUp) {
        instance.mountSignUp(node, {
          appearance: clerkAppearance,
          routing: "hash",
          signInUrl: linkOpen ? "#sign-in" : redirects.signInUrl,
          fallbackRedirectUrl: redirects.signUpFallbackRedirectUrl,
        });
        clerkMounted = { node, kind: "sign-up" };
        return;
      }

      if (!instance.mountSignIn) return;
      instance.mountSignIn(node, {
        // Draft wiring: Clerk handles auth UI/flow. Backend API must still verify
        // the Clerk session/JWT and derive user identity server-side.
        appearance: clerkAppearance,
        routing: "hash",
        signUpUrl: linkOpen ? "#sign-up" : redirects.signUpUrl,
        fallbackRedirectUrl: redirects.signInFallbackRedirectUrl,
        signUpFallbackRedirectUrl: redirects.signUpFallbackRedirectUrl,
      });
      clerkMounted = { node, kind: "sign-in" };
    },
  );

  createEffect(
    () => signedIn(),
    (isSignedIn) => {
      if (isSignedIn) queueMicrotask(() => welcomeTitle?.focus());
    },
  );

  createEffect(
    () => composerOpen(),
    (open) => {
      queueMicrotask(() => {
        const node = composerDialog;
        if (!node) return;
        if (open) {
          if (!node.open) node.showModal();
          return;
        }
        if (node.open) node.close();
      });
    },
  );

  createEffect(
    () => authDialogOpen(),
    (open) => {
      queueMicrotask(() => {
        const node = authDialog;
        if (!node) return;
        if (open && !node.open) node.showModal();
        if (!open && node.open) node.close();
      });
    },
  );

  createEffect(
    () => linkingAccount(),
    (open) => {
      queueMicrotask(() => {
        const node = linkDialog;
        if (!node) return;
        if (open && !node.open) node.showModal();
        if (!open && node.open) node.close();
      });
    },
  );

  createEffect(
    () => [signedIn(), route(), linkingAccount()] as const,
    ([isSignedIn, currentRoute, linkOpen]) => {
      if (!isSignedIn) return;
      if (linkOpen) return;
      if (currentRoute.kind === "home") {
        applyLocation("/diary", { replace: true, scroll: false });
        return;
      }
      if (currentRoute.kind !== "sign-in" && currentRoute.kind !== "sign-up") return;
      applyLocation("/diary", { replace: true, scroll: false });
    },
  );

  const refreshPublicPost = (postId: string) => {
    setPublicPostPatch((current) => ({ id: postId, generation: (current?.generation ?? 0) + 1 }));
    if (currentPostId() === postId) {
      setPostRefreshKey((value) => value + 1);
    }
  };

  const handleRealtimeEvent = (event: RealtimeEvent) => {
    if (event.event_type === "ENTRY_CHANGED") {
      // Friend-scoped events only affect the friend feed; reloading own
      // entries would reset the reader's pagination cursor.
      if (event.data?.scope === "friend") {
        void reloadFriendEntries();
      } else {
        void loadEntries();
      }
      return;
    }
    if (event.event_type === "PUBLIC_POST_CHANGED" && event.data?.id) {
      refreshPublicPost(event.data.id);
    }
  };

  createEffect(
    () => [clerk(), clerkUser(), clerkLoading(), guestSession(), route().kind === "chat"] as const,
    ([instance, user, loading, guest, chatActive]) => {
      const disposableReady = Boolean(guest);
      const clerkReady = !loading && Boolean(instance && user);
      if (chatActive || !useRealtime || (!disposableReady && !clerkReady)) {
        setRealtimeStatus("closed");
        return;
      }
      setRealtimeStatus("connecting");
      const connection = connectRealtime({
        baseUrl: wsBaseUrl!,
        getToken: getSessionToken,
        onEvent: handleRealtimeEvent,
        onStatus: setRealtimeStatus,
      });
      return () => connection.close();
    },
  );

  const handleDemoSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    if (!form.reportValidity()) return;

    // Demo-only fallback used when VITE_CLERK_PUBLISHABLE_KEY is not configured.
    // It does not authenticate, store, or send credentials.
    setStatus("Demo sign-in only. Configure Clerk to enable real authentication.");
    setDemoSignedIn(true);
  };

  const addPendingImages = (
    current: File[],
    existingCount: number,
    incoming: File[],
    apply: (files: File[]) => void,
  ) => {
    const accepted = incoming.filter(isAcceptedImage);
    const skippedType = incoming.length - accepted.length;
    const room = Math.max(0, MAX_IMAGES_PER_ENTRY - existingCount - current.length);
    const added = accepted.slice(0, room);
    const dropped = accepted.length - added.length;
    apply([...current, ...added]);
    const notices: string[] = [];
    if (skippedType > 0) {
      notices.push("Skipped files that are not JPEG, PNG, WebP, or GIF.");
    }
    if (dropped > 0) {
      notices.push(`Only ${MAX_IMAGES_PER_ENTRY} images are allowed, so ${dropped} were skipped.`);
    }
    setImageNotice(notices.length > 0 ? notices.join(" ") : null);
  };

  const uploadPendingImages = async (
    entryId: string,
    files: File[],
    onUploaded: (file: File) => void,
    onUploadFailed: (file: File) => void,
    isCurrent: () => boolean,
  ) => {
    for (const file of files) {
      if (!isCurrent()) return;
      try {
        const webp = await convertImageToWebp(file);
        if (!isCurrent()) return;
        await api().uploadAttachment(entryId, webp);
      } catch (error) {
        onUploadFailed(file);
        throw error;
      }
      onUploaded(file);
    }
  };

  const saveIsCurrent = (snapshot: ComposerSaveSnapshot) =>
    composerSaveIsCurrent(snapshot, {
      requestId: saveRequest,
      identity: sessionIdentity(),
      editingId: editingId(),
    });

  const handleCreate = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    if (!form.reportValidity() || saving()) return;

    const write = {
      title: newEntry.title.trim(),
      body: newEntry.body.trim(),
      mood: newEntry.mood.trim() || null,
      visibility: newEntry.visibility,
      showAuthor: newEntry.visibility === "public" && newEntry.showAuthor,
    };
    const idempotencyKey = composerCreateIdempotencyKey(
      createIdempotencyKeys,
      write,
      () =>
        globalThis.crypto?.randomUUID?.() ??
        `create-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    );
    const snapshot = snapshotComposerSave({
      requestId: ++saveRequest,
      identity: sessionIdentity(),
      entryId: null,
      idempotencyKey,
      files: newImages(),
    });
    setSaving(true);
    setSaveError(null);
    setSaveNote(null);
    setShareNote(null);
    try {
      let entryId = pendingCreateId();
      let visibility = write.visibility;
      if (!entryId) {
        const created = await api().createEntry(write, idempotencyKey);
        entryId = created.id;
        visibility = created.visibility;
        if (saveIsCurrent(snapshot)) setPendingCreateId(entryId);
      } else {
        const updated = await api().updateEntry(entryId, write);
        visibility = updated.visibility;
      }
      await uploadPendingImages(
        entryId,
        snapshot.files,
        (file) => {
          if (!saveIsCurrent(snapshot)) return;
          setNewImages((current) => current.filter((item) => item !== file));
        },
        (file) => {
          if (!saveIsCurrent(snapshot)) return;
          setNewImages((current) => current.filter((item) => item !== file));
          setImageNotice("An image could not be uploaded. Choose it again before saving again.");
        },
        () => saveIsCurrent(snapshot),
      );
      if (!saveIsCurrent(snapshot)) return;
      setSaving(false);
      createIdempotencyKeys.clear();
      setPendingCreateId(null);
      setNewEntry(() => ({ title: "", body: "", mood: "", visibility: "private", showAuthor: false }));
      setNewImages([]);
      setComposerOpen(false);
      setSaveNote(visibility === "public" ? "Public entry saved." : "Entry saved.");
      await loadEntries();
      if (sessionIdentity() !== snapshot.identity) return;
      refreshPublicPost(entryId);
      revealSavedEntry(entryId);
    } catch (error) {
      if (!saveIsCurrent(snapshot)) return;
      const message =
        error instanceof Error && !(error instanceof ApiError)
          ? error.message
          : apiErrorMessage(asApiError(error) ?? new ApiError(0, "network_error", "Network error"));
      if (pendingCreateId()) {
        setSaveError(
          `Post saved, but an image could not be uploaded: ${message} Choose the image again to retry, or discard this draft.`,
        );
        void loadEntries();
      } else {
        setSaveError(message);
      }
    } finally {
      if (snapshot.requestId === saveRequest) setSaving(false);
    }
  };

  const discardPartialCreate = async () => {
    const entryId = pendingCreateId();
    if (!entryId || saving()) return;
    if (!window.confirm("Discard this draft? The saved post and its uploaded images will be deleted.")) {
      return;
    }
    setSaveError(null);
    try {
      try {
        await api().deleteEntry(entryId);
      } catch (error) {
        if (!(error instanceof ApiError) || error.status !== 404) throw error;
      }
      createIdempotencyKeys.clear();
      setPendingCreateId(null);
      setNewEntry(() => ({ title: "", body: "", mood: "", visibility: "private", showAuthor: false }));
      setNewImages([]);
      setImageNotice(null);
      setComposerOpen(false);
      await loadEntries();
      refreshPublicPost(entryId);
    } catch (error) {
      setSaveError(
        apiErrorMessage(asApiError(error) ?? new ApiError(0, "network_error", "Network error")),
      );
    }
  };

  const hasNewDraft = () =>
    Boolean(
      pendingCreateId() ||
      newEntry.title ||
      newEntry.body ||
      newEntry.mood ||
      newEntry.visibility !== "private" ||
      newEntry.showAuthor ||
      newImages().length > 0,
    );

  const discardNewDraft = () => {
    if (saving()) return;
    if (pendingCreateId()) {
      void discardPartialCreate();
      return;
    }
    if (!hasNewDraft()) return;
    if (!window.confirm("Discard this draft?")) return;
    saveRequest += 1;
    createIdempotencyKeys.clear();
    setNewEntry(() => ({ title: "", body: "", mood: "", visibility: "private", showAuthor: false }));
    setNewImages([]);
    setImageNotice(null);
    setSaveError(null);
    setComposerOpen(false);
  };

  const startEdit = (entry: Entry) => {
    if (saving()) return;
    saveRequest += 1;
    setEditingId(entry.id);
    setEditingEntrySnapshot(entry);
    setEditEntry(() => ({
      title: entry.title,
      body: entry.body,
      mood: entry.mood ?? "",
      visibility: entry.visibility,
      showAuthor: entry.show_author ?? false,
    }));
    setEditImages([]);
    setRemovedAttachmentIds([]);
    setSaveError(null);
    setImageNotice(null);
    setSaveNote(null);
    setShareNote(null);
    setComposerOpen(true);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditingEntrySnapshot(null);
    setEditImages([]);
    setRemovedAttachmentIds([]);
    setSaveError(null);
    setImageNotice(null);
  };

  const editHasChanges = () => {
    const entry = editingEntry();
    if (!entry) return false;
    return (
      editEntry.title !== entry.title ||
      editEntry.body !== entry.body ||
      editEntry.mood !== (entry.mood ?? "") ||
      editEntry.visibility !== entry.visibility ||
      editEntry.showAuthor !== (entry.show_author ?? false) ||
      editImages().length > 0 ||
      removedAttachmentIds().length > 0
    );
  };

  const closeComposer = () => {
    if (saving()) {
      if (!composerOpen()) return;
      queueMicrotask(() => {
        if (saving() && composerOpen() && composerDialog && !composerDialog.open) {
          composerDialog.showModal();
        }
      });
      return;
    }
    if (editingId() && editHasChanges() && !window.confirm("Discard your unsaved changes?")) {
      return;
    }
    saveRequest += 1;
    setComposerOpen(false);
    if (editingId()) cancelEdit();
  };

  const openCreateComposer = () => {
    if (saving()) return;
    saveRequest += 1;
    cancelEdit();
    setSaveError(null);
    setImageNotice(null);
    if (!pendingCreateId() && !newEntry.title && !newEntry.body && !newEntry.mood) {
      createIdempotencyKeys.clear();
      setNewEntry((draft) => {
        draft.visibility = "private";
        draft.showAuthor = false;
      });
    }
    setComposerOpen(true);
  };

  const handleUpdate = async (event: SubmitEvent) => {
    event.preventDefault();
    const form = event.currentTarget as HTMLFormElement;
    if (!form.reportValidity() || saving()) return;
    const id = editingId();
    if (!id) return;

    const snapshot = snapshotComposerSave({
      requestId: ++saveRequest,
      identity: sessionIdentity(),
      entryId: id,
      files: editImages(),
      removals: removedAttachmentIds(),
    });
    const write = {
      title: editEntry.title.trim(),
      body: editEntry.body.trim(),
      mood: editEntry.mood.trim() || null,
      visibility: editEntry.visibility,
      showAuthor: editEntry.visibility === "public" && editEntry.showAuthor,
    };
    setSaving(true);
    setSaveError(null);
    setSaveNote(null);
    try {
      const updated = await api().updateEntry(id, write);
      for (const attachmentId of snapshot.removals) {
        try {
          await api().deleteAttachment(id, attachmentId);
        } catch (error) {
          if (!(error instanceof ApiError) || error.status !== 404) throw error;
        }
        if (!saveIsCurrent(snapshot)) return;
        setRemovedAttachmentIds((current) => current.filter((item) => item !== attachmentId));
      }
      await uploadPendingImages(
        id,
        snapshot.files,
        (file) => {
          if (!saveIsCurrent(snapshot)) return;
          setEditImages((current) => current.filter((item) => item !== file));
        },
        (file) => {
          if (!saveIsCurrent(snapshot)) return;
          setEditImages((current) => current.filter((item) => item !== file));
          setImageNotice("An image could not be uploaded. Choose it again before saving again.");
        },
        () => saveIsCurrent(snapshot),
      );
      if (!saveIsCurrent(snapshot)) return;
      setSaving(false);
      setEditingId(null);
      setEditImages([]);
      setRemovedAttachmentIds([]);
      setComposerOpen(false);
      setSaveNote(updated.visibility === "public" ? "Public entry updated." : "Entry updated.");
      await loadEntries();
      if (sessionIdentity() !== snapshot.identity) return;
      refreshPublicPost(updated.id);
      revealSavedEntry(updated.id);
    } catch (error) {
      if (!saveIsCurrent(snapshot)) return;
      setSaveError(
        error instanceof Error && !(error instanceof ApiError)
          ? error.message
          : apiErrorMessage(asApiError(error) ?? new ApiError(0, "network_error", "Network error")),
      );
    } finally {
      if (snapshot.requestId === saveRequest) setSaving(false);
    }
  };

  const handleDelete = async (entry: Entry) => {
    if (saving() || deletingIds().includes(entry.id)) return;
    if (!window.confirm(`Delete "${entry.title}"? This cannot be undone.`)) return;
    setShareNote(null);
    setDeleteError(null);
    setDeletingIds((ids) => [...ids, entry.id]);
    try {
      await api().deleteEntry(entry.id);
      if (pendingCreateId() === entry.id) {
        createIdempotencyKeys.clear();
        setPendingCreateId(null);
      }
      await loadEntries();
      refreshPublicPost(entry.id);
    } catch (error) {
      setDeleteError(
        apiErrorMessage(asApiError(error) ?? new ApiError(0, "network_error", "Network error")),
      );
    } finally {
      setDeletingIds((ids) => ids.filter((id) => id !== entry.id));
    }
  };

  const copyShareLink = async (entry: Entry) => {
    const url = `${window.location.origin}/p/${encodeURIComponent(entry.id)}`;
    setShareNote(null);
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) {
      setShareNote(`Share link: ${url}`);
      return;
    }
    try {
      await clipboard.writeText(url);
      setShareNote("Share link copied to clipboard.");
    } catch {
      setShareNote(`Share link: ${url}`);
    }
  };

  const persistStreetSession = (session: GuestSession) => {
    if (linkIntentSessionId() && linkIntentSessionId() !== session.sessionId) {
      clearPendingAccountLink();
      setLinkIntentSessionId(null);
    }
    setGuestSession(session);
    saveGuestSession(session);
  };

  const handleRandomCreds = async () => {
    if (guestLoading()) return;
    setGuestError(null);
    setGuestLoading(true);
    try {
      const session = await api().createDisposableRandomSession();
      const { password, ...stored } = session;
      persistStreetSession(stored);
      setRevealedCreds({ username: session.username, password });
      setStreetUsername("");
      setStreetPassword("");
    } catch (error) {
      const apiError = asApiError(error);
      setGuestError(apiError ? apiErrorMessage(apiError) : "Could not start a disposable diary.");
    } finally {
      setGuestLoading(false);
    }
  };

  const handleRandomizeDraft = () => {
    setStreetUsername(generateDisposableUsername());
    setStreetPassword(generateDisposablePassword());
    setGuestError(null);
  };

  const handleStreetLogin = async (event: SubmitEvent) => {
    event.preventDefault();
    if (guestLoading()) return;
    const form = event.currentTarget as HTMLFormElement;
    if (!form.reportValidity()) return;
    const signingUp = route().kind === "sign-up";
    setGuestError(null);
    setGuestLoading(true);
    try {
      const username = normalizeUsername(streetUsername());
      const session = signingUp
        ? await api().registerDisposableSession(username, streetPassword())
        : await api().loginDisposableSession(username, streetPassword());
      persistStreetSession({
        ...session,
        username: session.username ?? username,
      });
      setStreetPassword("");
      if (signingUp) {
        setRevealedCreds(null);
        applyLocation("/diary", { replace: true, scroll: false });
      }
    } catch (error) {
      const apiError = asApiError(error);
      if (apiError?.code === "unauthorized") {
        setGuestError("Invalid nickname or password.");
      } else if (apiError?.code === "conflict" || apiError?.code === "validation_error") {
        setGuestError(apiError.message);
      } else {
        setGuestError(apiError ? apiErrorMessage(apiError) : "Could not sign in with that nickname.");
      }
    } finally {
      setGuestLoading(false);
    }
  };

  const handleClaimUsername = async (event: SubmitEvent) => {
    event.preventDefault();
    if (claimLoading()) return;
    const username = normalizeUsername(claimName());
    if (!isValidUsername(username)) {
      setClaimError("Choose a username of 3–32 letters, numbers, or hyphens.");
      return;
    }
    const identity = sessionIdentity();
    setClaimError(null);
    setClaimLoading(true);
    try {
      const profile = await api().claimUsername(username);
      if (sessionIdentity() !== identity) return;
      setAccount(profile);
      const guest = guestSession();
      if (guest && guestSessionIdentity(guest) === identity && profile.username) {
        persistStreetSession({ ...guest, username: profile.username });
      }
    } catch (error) {
      if (sessionIdentity() !== identity) return;
      const apiError = asApiError(error);
      if (apiError?.code === "conflict") {
        setClaimError(apiError.message || "That name is taken.");
      } else if (apiError?.code === "validation_error") {
        setClaimError("Choose a username of 3–32 letters, numbers, or hyphens.");
      } else {
        setClaimError(apiError ? apiErrorMessage(apiError) : "Could not claim that name.");
      }
    } finally {
      if (sessionIdentity() === identity) setClaimLoading(false);
    }
  };

  const retryAccount = () => {
    const identity = sessionIdentity();
    if (!identity || !signedIn() || accountLoading() || identity === "demo") return;
    loadAccount(identity);
  };

  const handleExport = async () => {
    if (exporting()) return;
    const requestId = ++exportRequest;
    const identity = sessionIdentity();
    setExporting(true);
    setExportError(null);
    setExportNote(null);
    try {
      const archive = await api().exportDiary();
      if (requestId !== exportRequest || identity !== sessionIdentity()) return;
      const url = URL.createObjectURL(archive);
      const link = document.createElement("a");
      link.href = url;
      link.download = `munjuttu-diary-${new Date().toISOString().slice(0, 10)}.zip`;
      link.style.display = "none";
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1_000);
      setExportNote("Diary archive downloaded.");
    } catch (error) {
      if (requestId !== exportRequest || identity !== sessionIdentity()) return;
      const apiError = asApiError(error);
      setExportError(apiError ? apiErrorMessage(apiError) : "Could not export this diary. Please try again.");
    } finally {
      if (requestId === exportRequest) setExporting(false);
    }
  };

  const handleSignOut = async () => {
    setMobileNavOpen(false);
    clearPendingAccountLink();
    setLinkIntentSessionId(null);
    setLinkError(null);
    setLinkIdentityConflict(false);
    setLinkBusy(false);
    accountLinkAttempt = null;
    exportRequest += 1;
    setExporting(false);
    setExportError(null);
    setExportNote(null);
    setStatus(null);
    setShareNote(null);
    setDeleteError(null);
    saveRequest += 1;
    setSaving(false);
    cancelEdit();
    setComposerOpen(false);
    setStreetUsername("");
    setStreetPassword("");
    setAccount(null);
    setAccountError(null);
    setClaimName("");
    setClaimError(null);
    setRevealedCreds(null);
    const guest = guestSession();
    if (guest) {
      clearGuestSession();
      setGuestSession(null);
      try {
        await api().revokeCurrentSession(guest.token);
      } catch {
        // Local sign-out already happened; a hung revoke must not keep this tab in the diary.
      }
    }
    const instance = clerk();
    if (instance?.signOut && clerkUser()) {
      await instance.signOut();
      setClerkUser(null);
      applyLocation("/", { replace: true, scroll: false });
      return;
    }

    setDemoSignedIn(false);
    setEmail("");
    setPassword("");
    applyLocation("/", { replace: true, scroll: false });
    queueMicrotask(() => document.getElementById("account-menu-button")?.focus());
  };

  return (
    <AuthorActionsProvider value={authorActions}>
    <>
      <CredentialsDialog credentials={revealedCreds()} onClose={() => setRevealedCreds(null)} />
      <dialog
        ref={linkDialog}
        class="auth-dialog"
        aria-labelledby="account-link-title"
        aria-busy={linkBusy() ? "true" : undefined}
        onCancel={(event) => {
          event.preventDefault();
          cancelAccountLink();
        }}
        onClose={() => {
          if (linkingAccount() && !linkBusy()) cancelAccountLink();
        }}
      >
        <div class="auth-dialog-panel">
          <div class="auth-dialog-head">
            <button
              class="link-button"
              type="button"
              aria-label="Cancel account linking"
              disabled={linkBusy()}
              onClick={cancelAccountLink}
            >
              X
            </button>
          </div>
          <section class="auth-card" aria-labelledby="account-link-title">
            <div class="eyebrow">
              <span class="eyebrow-dot" />
              Keep this diary
            </div>
            <h1 id="account-link-title">Link a cloud account.</h1>
            <p class="intro">
              Sign in with GitHub or GitLab to keep this same diary. Your posts, images, username,
              and friend grants stay here, and the seven-day expiry stops. Diaries are never merged.
            </p>
            <Show when={clerkError()}>
              {(message) => <p class="error-note" role="alert">{message()}</p>}
            </Show>
            <Show when={linkBusy()}>
              <p class="status-note" role="status">Linking your diary…</p>
            </Show>
            <Show when={linkError()}>
              {(message) => <p class="error-note" role="alert">{message()}</p>}
            </Show>
            <Show when={linkIdentityConflict() && clerkUser()}>
              <button
                class="secondary-button"
                type="button"
                onClick={() => void tryAnotherLinkedAccount()}
              >
                Try another linked account
              </button>
            </Show>
            <Show when={linkError() && clerkUser() && !linkIdentityConflict()}>
              <button
                class="secondary-button"
                type="button"
                disabled={linkBusy()}
                onClick={() => void attemptAccountLink()}
              >
                Try linking again
              </button>
            </Show>
            <Show when={!clerkUser() && !clerkLoading()}>
              <p class="quiet-note">Choose an existing account or create one to continue.</p>
              <div class="link-auth-toggle">
                <button
                  class={linkAuthStep() === "sign-in" ? "primary-button" : "link-button"}
                  type="button"
                  disabled={linkBusy()}
                  onClick={() => {
                    setLinkAuthStep("sign-in");
                    window.location.hash = "#sign-in";
                  }}
                >
                  Sign in
                </button>
                <button
                  class={linkAuthStep() === "sign-up" ? "primary-button" : "link-button"}
                  type="button"
                  disabled={linkBusy()}
                  onClick={() => {
                    setLinkAuthStep("sign-up");
                    window.location.hash = "#sign-up";
                  }}
                >
                  Sign up
                </button>
              </div>
            </Show>
            <div ref={linkSignInMount} />
            <Show when={clerkUser()}>
              {(user) => {
                const u = user();
                return (
                  <div class="link-confirm">
                    <p class="quiet-note">
                      Linking this diary to <strong>{displayName(u)}</strong>
                      {u.primaryEmailAddress?.emailAddress
                        ? ` (${u.primaryEmailAddress.emailAddress})`
                        : ""}
                      . This cannot be undone.
                    </p>
                    <button
                      class="primary-button"
                      type="button"
                      disabled={linkBusy()}
                      onClick={() => void attemptAccountLink()}
                    >
                      {linkBusy() ? "Linking…" : "Confirm link"}
                    </button>
                    <button
                      class="link-button"
                      type="button"
                      disabled={linkBusy()}
                      onClick={() => void tryAnotherLinkedAccount()}
                    >
                      Use a different account
                    </button>
                  </div>
                );
              }}
            </Show>
            <button
              class="link-button gate-sign-out"
              type="button"
              disabled={linkBusy()}
              onClick={cancelAccountLink}
            >
              Cancel
            </button>
          </section>
        </div>
      </dialog>
      <FriendsDialog
        api={api()}
        open={friendsOpen()}
        onClose={() => setFriendsOpen(false)}
        onChanged={async () => {
          await Promise.all([loadEntries(), refreshFriendRelationships()]);
        }}
      />
      <Show when={route().kind === "chat" && signedIn() && !accountGate()}>
        <main class="page-shell">
          <Chat
            baseUrl={wsBaseUrl}
            enabled={useRealApi && Boolean(wsBaseUrl) && sessionIdentity() !== "demo"}
            sessionKey={sessionIdentity()}
            localUsername={guestSession()?.username ?? account()?.username ?? null}
            getToken={getSessionToken}
          />
        </main>
      </Show>
      <Show when={!signedIn() || route().kind !== "chat" || accountGate()}>
    <Show
      when={currentPostId()}
      fallback={
        <main class="page-shell">
          <Show when={signedIn() && accountGate()}>
            <section class="auth-card" aria-labelledby="account-gate-title">
              <Switch>
                <Match when={account()?.needsUsername}>
                  <div>
                    <div class="eyebrow">
                      <span class="eyebrow-dot" />
                      A name that stays
                    </div>
                    <h1 id="account-gate-title">Choose your name.</h1>
                    <p class="intro">
                      We suggested one from GitHub. You can edit it; once claimed it stays.
                    </p>
                    <form class="auth-form" onSubmit={(event) => void handleClaimUsername(event)}>
                      <label for="claim-username">Username</label>
                      <input
                        id="claim-username"
                        name="claim-username"
                        type="text"
                        autocomplete="username"
                        spellcheck={false}
                        required
                        minlength={3}
                        maxlength={32}
                        value={claimName()}
                        onInput={(e) => setClaimName(e.currentTarget.value)}
                      />
                      <button class="primary-button" type="submit" disabled={claimLoading()}>
                        {claimLoading() ? "Saving…" : "Keep this name"}
                      </button>
                    </form>
                    <Show when={claimError()}>
                      <p class="error-note" role="alert">{claimError()}</p>
                    </Show>
                  </div>
                </Match>
                <Match when={accountError() && !account()}>
                  <div>
                    <div class="eyebrow">
                      <span class="eyebrow-dot" />
                      Hold on
                    </div>
                    <h1 id="account-gate-title">Couldn't open this diary.</h1>
                    <p class="error-note" role="alert">{accountError()}</p>
                    <button
                      class="primary-button"
                      type="button"
                      onClick={retryAccount}
                      disabled={accountLoading()}
                    >
                      {accountLoading() ? "Trying…" : "Try again"}
                    </button>
                  </div>
                </Match>
                <Match when={true}>
                  <div>
                    <h1 id="account-gate-title">Opening your diary.</h1>
                    <p class="status-note" role="status">Loading account…</p>
                  </div>
                </Match>
              </Switch>
              <button class="link-button gate-sign-out" type="button" onClick={() => void handleSignOut()}>
                Sign out
              </button>
            </section>
          </Show>

          <Show
            when={signedIn() && !accountGate()}
            fallback={
              <Show when={!signedIn()}>
                <header class="site-header">
                  <a class="wordmark link-button" href="/">
                    munjuttu
                  </a>
                  <div class="account-menu" ref={accountMenuRoot}>
                    <button
                      id="account-menu-button"
                      class="secondary-button compact-button account-menu-trigger"
                      type="button"
                      aria-label={accountMenuOpen() ? "Close account menu" : "Open account menu"}
                      aria-expanded={accountMenuOpen() ? "true" : "false"}
                      aria-controls="account-menu-items"
                      onKeyDown={(event) => {
                        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                        event.preventDefault();
                        setAccountMenuOpen(true);
                        queueMicrotask(() => {
                          const items = accountMenuRoot?.querySelectorAll<HTMLElement>('[role="menuitem"]');
                          if (!items || items.length === 0) return;
                          items[event.key === "ArrowUp" ? items.length - 1 : 0]?.focus();
                        });
                      }}
                      onClick={() => setAccountMenuOpen((open) => !open)}
                    >
                      <span class="account-menu-label">Account</span>
                      <span class="mobile-nav-icon"><MenuIcon /></span>
                    </button>
                    <Show when={accountMenuOpen()}>
                      <div
                        id="account-menu-items"
                        class="account-menu-items"
                        role="menu"
                        onKeyDown={handleMenuKeyDown}
                      >
                        <a href="/" role="menuitem">
                          Public posts
                        </a>
                        <a href="/chat" role="menuitem">
                          Chat
                        </a>
                        <a href="/sign-in" role="menuitem">
                          Log in
                        </a>
                        <a href="/sign-up" role="menuitem">
                          Create account
                        </a>
                      </div>
                    </Show>
                  </div>
                </header>
                <PublicFeed api={api()} />
                <dialog
                  ref={authDialog}
                  class="auth-dialog"
                  aria-labelledby="login-title"
                  onCancel={(event) => {
                    event.preventDefault();
                    closeAuthDialog();
                  }}
                  onClose={() => {
                    if (authDialogOpen()) closeAuthDialog();
                  }}
                >
                  <div class="auth-dialog-panel">
                    <div class="auth-dialog-head">
                      <button class="link-button" type="button" aria-label="Close dialog" onClick={closeAuthDialog}>
                        X
                      </button>
                    </div>
                    <section class="auth-card" aria-labelledby="login-title">
                <div class="eyebrow">
                  <span class="eyebrow-dot" />
                  A little space for you
                </div>
                <h1 id="login-title">
                  {route().kind === "chat"
                    ? "Chat with a session."
                    : route().kind === "sign-up" ? "Create your account." : "Welcome back."}
                </h1>
                <p class="intro">
                  {route().kind === "chat"
                    ? "Continue with a random disposable session, or use an existing account."
                    : route().kind === "sign-up"
                      ? "Choose a disposable username and password, or continue with a linked cloud account."
                      : loginTab() === "disposable"
                        ? "Use your disposable username and password, or choose a linked cloud account."
                        : "Pick up where your thoughts left off."}
                </p>

                <LoginSwitch value={loginTab()} onChange={setLoginTab} />

                <div
                  id="login-panel-disposable"
                  class="login-panel disposable-auth"
                  role="tabpanel"
                  aria-labelledby="login-tab-disposable"
                  hidden={loginTab() !== "disposable"}
                >
                  <Show when={route().kind === "chat"}>
                    <button
                      class="primary-button"
                      type="button"
                      disabled={guestLoading()}
                      onClick={() => void handleRandomCreds()}
                    >
                      {guestLoading() ? "Creating session…" : "Continue with random disposable"}
                    </button>
                  </Show>
                  <form class="auth-form disposable-auth-form" onSubmit={(event) => void handleStreetLogin(event)}>
                    <label for="nickname">Username</label>
                    <input
                      id="nickname"
                      name="username"
                      type="text"
                      autocomplete="username"
                      spellcheck={false}
                      placeholder="your-username"
                      required
                      minlength={3}
                      maxlength={32}
                      value={streetUsername()}
                      onInput={(e) => setStreetUsername(e.currentTarget.value)}
                    />
                    <label for="disposable-password">Password</label>
                    <input
                      id="disposable-password"
                      name="password"
                      type="password"
                      autocomplete={route().kind === "sign-up" ? "new-password" : "current-password"}
                      placeholder="Enter your password"
                      value={streetPassword()}
                      onInput={(e) => setStreetPassword(e.currentTarget.value)}
                    />
                    <button class="primary-button" type="submit" disabled={guestLoading()}>
                      {guestLoading()
                        ? route().kind === "sign-up" ? "Creating…" : "Signing in…"
                        : route().kind === "sign-up" ? "Create disposable account" : "Log in"}
                    </button>
                  </form>
                  <button
                    class="secondary-button"
                    type="button"
                    disabled={guestLoading()}
                    onClick={() => {
                      if (route().kind === "sign-up") handleRandomizeDraft();
                      else void handleRandomCreds();
                    }}
                  >
                    {route().kind === "sign-up"
                      ? "Randomize username and password"
                      : guestLoading() ? "Generating…" : "Generate at random"}
                  </button>
                  <Show when={route().kind === "sign-up"}>
                    <p class="quiet-note">Randomize creates a draft only. Edit either field before creating the account.</p>
                  </Show>
                  <Show when={guestError()}>
                    <p class="error-note" role="alert">{guestError()}</p>
                  </Show>
                </div>

                <div
                  id="login-panel-linked"
                  class="login-panel"
                  role="tabpanel"
                  aria-labelledby="login-tab-linked"
                  hidden={loginTab() !== "linked"}
                >
                  <Show when={clerkEnabled}>
                    <Show
                      when={!clerkLoading()}
                      fallback={<p class="status-note" role="status">Loading sign-in…</p>}
                    >
                      <Show
                        when={!clerkError()}
                        fallback={
                          <p class="error-note" role="alert">
                            Clerk could not be loaded. Check the publishable key and network access.
                            <br />
                            <span>{clerkError()}</span>
                          </p>
                        }
                      >
                        <div
                          class="clerk-mount"
                          ref={signInMount}
                          aria-label={route().kind === "sign-up" ? "Clerk sign up" : "Clerk sign in"}
                        />
                      </Show>
                    </Show>
                  </Show>

                  <Show when={!clerkEnabled}>
                    <form class="auth-form" onSubmit={handleDemoSubmit}>
                      <label for="email">Email address</label>
                      <input
                        id="email"
                        name="email"
                        type="email"
                        autocomplete="username"
                        placeholder="you@example.com"
                        required
                        value={email()}
                        onInput={(e) => setEmail(e.currentTarget.value)}
                      />

                      <div class="password-label">
                        <label for="password">Password</label>
                        <span class="quiet-note">Your account stays yours</span>
                      </div>
                      <input
                        id="password"
                        name="password"
                        type="password"
                        autocomplete="current-password"
                        placeholder="Enter your password"
                        required
                        value={password()}
                        onInput={(e) => setPassword(e.currentTarget.value)}
                      />

                      <button class="primary-button" type="submit">
                        Sign in <span aria-hidden="true">→</span>
                      </button>
                    </form>

                    <p class="prototype-note">
                      Frontend preview: any valid email and non-empty password will continue.
                      Set <code>VITE_CLERK_PUBLISHABLE_KEY</code> to mount Clerk sign-in instead.
                    </p>
                    <p class="signup-prompt">
                      New to munjuttu? <a href="#email">Create an account</a>
                    </p>
                  </Show>
                </div>
                    </section>
                    <div class="auth-dialog-actions">
                      <button class="secondary-button compact-button" type="button" onClick={closeAuthDialog}>
                        Cancel
                      </button>
                    </div>
                  </div>
                </dialog>
              </Show>
          }
          >
            <section class="diary-home" aria-labelledby="welcome-title">
              <div class="diary-chrome">
                <header class={`diary-head ${mobileNavOpen() ? "mobile-nav-open" : ""}`} ref={diaryNavRoot}>
                  <div class="diary-title">
                    <h1 id="welcome-title" ref={welcomeTitle} tabindex={-1}>
                      {account()?.username
                        || guestSession()?.username
                        || (!guestSession() && clerkUser() ? userName() : "Your diary")}
                    </h1>
                    <Show when={streetClock()}>
                      <p class="quiet-note" role="status">{streetClock()}</p>
                    </Show>
                    <Show when={useRealtime}>
                      <p
                        class={`realtime-status realtime-status-${realtimeStatus()}`}
                        role="status"
                      >
                        <span class="realtime-status-dot" aria-hidden="true" />
                        {realtimeStatusLabel(realtimeStatus())}
                      </p>
                    </Show>
                  </div>
                  <button
                    ref={diaryMobileButton}
                    id="diary-mobile-nav-button"
                    class="mobile-nav-button diary-mobile-toggle"
                    type="button"
                    aria-label={mobileNavOpen() ? "Close diary menu" : "Open diary menu"}
                    aria-expanded={mobileNavOpen() ? "true" : "false"}
                    aria-controls="diary-mobile-nav"
                    onKeyDown={(event) => {
                      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
                      event.preventDefault();
                      setMobileNavOpen(true);
                      queueMicrotask(() => {
                        const items = diaryNavRoot?.querySelectorAll<HTMLElement>(
                          "a[href], button:not([disabled])",
                        );
                        if (!items || items.length === 0) return;
                        items[event.key === "ArrowUp" ? items.length - 1 : 0]?.focus();
                      });
                    }}
                    onClick={() => setMobileNavOpen((open) => !open)}
                  >
                    <MenuIcon />
                  </button>
                  <div id="diary-mobile-nav" class="diary-head-tools" onKeyDown={handleMenuKeyDown}>
                    <a
                      class="link-button"
                      href="/chat"
                      onClick={() => setMobileNavOpen(false)}
                    >
                      Chat
                    </a>
                    <Show when={guestSession() && useRealApi && clerkEnabled}>
                      <button
                        class="link-button"
                        type="button"
                        onClick={openAccountLink}
                      >
                        Keep diary with GitHub/GitLab
                      </button>
                    </Show>
                    <Show when={diaryUnlocked()}>
                      <button
                        class="link-button"
                        type="button"
                        onClick={() => {
                          setMobileNavOpen(false);
                          setFriendsOpen(true);
                        }}
                      >
                        Friends
                      </button>
                    </Show>
                    <Show when={diaryUnlocked()}>
                      <button
                        class="link-button"
                        type="button"
                        aria-label="Download diary archive"
                        onClick={() => {
                          setMobileNavOpen(false);
                          void handleExport();
                        }}
                        disabled={exporting()}
                      >
                        {exporting() ? "Preparing…" : "Download"}
                      </button>
                    </Show>
                    <Show when={diaryUnlocked()}>
                      <button
                        class="link-button"
                        type="button"
                        onClick={() => {
                          setMobileNavOpen(false);
                          setPublicFeedRefreshKey((value) => value + 1);
                          void loadEntries();
                        }}
                        disabled={entriesLoading() || entriesLoadingMore() || friendEntriesLoading() || friendEntriesLoadingMore()}
                      >
                        {entriesLoading() || entriesLoadingMore() || friendEntriesLoading() || friendEntriesLoadingMore() ? "Loading…" : "Refresh"}
                      </button>
                    </Show>
                    <button
                      class="link-button"
                      type="button"
                      onClick={() => {
                        setMobileNavOpen(false);
                        void handleSignOut();
                      }}
                    >
                      {guestSession() || clerkUser() ? "Sign out" : "Back to sign in"}
                    </button>
                  </div>
                </header>
                <Show when={diaryUnlocked()}>
                  <div class="list-toolbar">
                    <FeedSwitch value={feed()} onChange={setFeed} />
                    <button
                      class="compose-button"
                      type="button"
                      aria-label="New post"
                      disabled={saving()}
                      onClick={openCreateComposer}
                    >
                      +
                    </button>
                  </div>
                </Show>
              </div>

              <Show when={status()}>
                <p class="status-note" role="status">{status()}</p>
              </Show>

              <Show when={exportNote()}>
                <p class="status-note" role="status">{exportNote()}</p>
              </Show>
              <Show when={exportError()}>
                {(message) => <p class="error-note" role="alert">{message()}</p>}
              </Show>

              <Show when={!useRealApi}>
                <p class="prototype-note">
                  Mock API: entries are stored in this browser only until the Worker API is wired up.
                </p>
              </Show>

              <Show when={diaryUnlocked()}>
              <section class="api-panel" aria-label={feed() === "public" ? "Public feed and your posts" : "Your posts"}>
                <Show when={saveNote()}>
                  <p class="status-note" id="save-note" role="status">{saveNote()}</p>
                </Show>

                <Show when={shareNote()}>
                  <p class="status-note" role="status">{shareNote()}</p>
                </Show>

                <Show when={deleteError()}>
                  {(message) => <p class="error-note" role="alert">{message()}</p>}
                </Show>

                <DiaryFeed
                  api={api()}
                  feed={feed()}
                  identity={sessionIdentity() ?? ""}
                  entries={entries()}
                  entriesLoading={entriesLoading()}
                  entriesLoadingMore={entriesLoadingMore()}
                  entriesError={entriesError()}
                  entryNextCursor={entryNextCursor()}
                  onLoadMoreEntries={() => void loadMoreEntries()}
                  friendEntries={friendEntries()}
                  friendEntriesLoading={friendEntriesLoading()}
                  friendEntriesLoadingMore={friendEntriesLoadingMore()}
                  friendEntriesError={friendEntriesError()}
                  friendNextCursor={friendNextCursor()}
                  onLoadMoreFriends={() => void loadMoreFriends()}
                  refreshKey={publicFeedRefreshKey()}
                  publicPostPatch={publicPostPatch()}
                  saving={saving()}
                  deletingIds={deletingIds()}
                  onEdit={startEdit}
                  onDelete={(entry) => void handleDelete(entry)}
                  onShare={(entry) => void copyShareLink(entry)}
                />
              </section>
              </Show>

              <dialog
                ref={composerDialog}
                class="composer-dialog"
                aria-labelledby="composer-title"
                aria-busy={saving() ? "true" : undefined}
                onCancel={(event) => {
                  if (saving()) event.preventDefault();
                }}
                onClose={closeComposer}
                onClick={(event) => {
                  if (isComposerBackdropClick(event, event.currentTarget.getBoundingClientRect())) {
                    closeComposer();
                  }
                }}
              >
                <div class="composer-panel">
                <div class="composer-head">
                  <h2 id="composer-title">{editingEntry() ? "Edit post" : "New post"}</h2>
                  <div class="composer-head-actions">
                    <button
                      class="primary-button compact-button"
                      type="submit"
                      form={editingEntry() ? "edit-post-form" : "new-post-form"}
                      disabled={saving()}
                    >
                      {saving() ? "Saving…" : editingEntry() ? "Save changes" : "Save post"}
                    </button>
                    <button class="link-button" type="button" disabled={saving()} onClick={closeComposer}>
                      Close
                    </button>
                  </div>
                </div>

                <Show
                  when={editingEntry()}
                  fallback={
                    <form
                      id="new-post-form"
                      class="entry-form"
                      onSubmit={handleCreate}
                      aria-label="New post"
                    >
                      <div class="composer-fields">
                      <label for="entry-title">Title</label>
                      <input
                        id="entry-title"
                        name="title"
                        type="text"
                        required
                        maxlength={100}
                        placeholder="A small moment"
                        autofocus
                        disabled={saving()}
                        value={newEntry.title}
                        onInput={(e) => setNewEntry((draft) => { draft.title = e.currentTarget.value; })}
                      />
                      <label for="entry-body">Body</label>
                      <textarea
                        id="entry-body"
                        name="body"
                        required
                        rows={4}
                        maxlength={2000}
                        placeholder="What would you like to remember?"
                        disabled={saving()}
                        value={newEntry.body}
                        onInput={(e) => setNewEntry((draft) => { draft.body = e.currentTarget.value; })}
                      />
                      <label for="entry-mood">Mood (optional)</label>
                      <input
                        id="entry-mood"
                        name="mood"
                        type="text"
                        maxlength={40}
                        placeholder="calm, grateful, reflective…"
                        disabled={saving()}
                        value={newEntry.mood}
                        onInput={(e) => setNewEntry((draft) => { draft.mood = e.currentTarget.value; })}
                      />
                      <span class="field-label" id="entry-visibility-label">Visibility</span>
                      <VisibilitySwitch
                        labelledBy="entry-visibility-label"
                        value={newEntry.visibility}
                        disabled={saving()}
                        onChange={(value) => setNewEntry((draft) => {
                          draft.visibility = value;
                          if (value !== "public") draft.showAuthor = false;
                        })}
                      />
                      <Show when={newEntry.visibility === "public"}>
                        <label class="author-disclosure-option">
                          <input
                            type="checkbox"
                            checked={newEntry.showAuthor}
                            disabled={saving() || !hasValidUsername(account()?.username ?? guestSession()?.username)}
                            onChange={(event) =>
                              setNewEntry((draft) => { draft.showAuthor = event.currentTarget.checked; })
                            }
                          />
                          <span>
                            Show my username on this public post
                            <small>Your name stays hidden unless you opt in. You need a claimed username.</small>
                          </span>
                        </label>
                      </Show>
                      <ImageFilePicker
                        disabled={saving() || newImages().length >= MAX_IMAGES_PER_ENTRY}
                        onFiles={(picked) => {
                          addPendingImages(newImages(), 0, picked, setNewImages);
                        }}
                      />
                      <Show when={imageNotice()}>
                        {(message) => <p class="quiet-note" role="status">{message()}</p>}
                      </Show>
                      <Show when={newImages().length >= MAX_IMAGES_PER_ENTRY}>
                        <p class="quiet-note">Image limit reached. Remove one to choose another.</p>
                      </Show>
                      <Show when={newImages().length > 0}>
                        <ul class="pending-images">
                          <For each={newImages()}>
                            {(file, index) => (
                              <li>
                                <span>{file.name}</span>
                                <button
                                  class="link-button"
                                  type="button"
                                  disabled={saving()}
                                  onClick={() => setNewImages((files) => files.filter((_, i) => i !== index()))}
                                >
                                  Remove
                                </button>
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                      <p class="quiet-note">
                        Up to 6 images. JPEG, PNG, WebP, or GIF. Each image is converted to WebP under 2 MiB.
                      </p>
                      <p class="quiet-note">
                        Public posts can be read by anyone with the link and appear in the public feed.
                      </p>
                      </div>
                      <div class="composer-actions">
                      <Show when={saveError()}>
                        <p class="error-note" role="alert">{saveError()}</p>
                      </Show>
                      <Show when={hasNewDraft()}>
                        <button
                          class="secondary-button compact-button"
                          type="button"
                          disabled={saving()}
                          onClick={discardNewDraft}
                        >
                          Discard draft
                        </button>
                      </Show>
                      <button class="primary-button" type="submit" disabled={saving()}>
                        {saving() ? "Saving…" : "Save post"}
                      </button>
                      </div>
                    </form>
                  }
                >
                  {(entry) => (
                    <form
                      id="edit-post-form"
                      class="entry-form"
                      onSubmit={handleUpdate}
                      aria-label="Edit post"
                    >
                      <div class="composer-fields">
                      <label for={`edit-title-${entry().id}`}>Title</label>
                      <input
                        id={`edit-title-${entry().id}`}
                        type="text"
                        required
                        maxlength={100}
                        autofocus
                        disabled={saving()}
                        value={editEntry.title}
                        onInput={(e) => setEditEntry((draft) => { draft.title = e.currentTarget.value; })}
                      />
                      <label for={`edit-body-${entry().id}`}>Body</label>
                      <textarea
                        id={`edit-body-${entry().id}`}
                        required
                        rows={4}
                        maxlength={2000}
                        disabled={saving()}
                        value={editEntry.body}
                        onInput={(e) => setEditEntry((draft) => { draft.body = e.currentTarget.value; })}
                      />
                      <label for={`edit-mood-${entry().id}`}>Mood (optional)</label>
                      <input
                        id={`edit-mood-${entry().id}`}
                        type="text"
                        maxlength={40}
                        disabled={saving()}
                        value={editEntry.mood}
                        onInput={(e) => setEditEntry((draft) => { draft.mood = e.currentTarget.value; })}
                      />
                      <span class="field-label" id={`edit-visibility-label-${entry().id}`}>Visibility</span>
                      <VisibilitySwitch
                        labelledBy={`edit-visibility-label-${entry().id}`}
                        value={editEntry.visibility}
                        disabled={saving()}
                        onChange={(value) => setEditEntry((draft) => {
                          draft.visibility = value;
                          if (value !== "public") draft.showAuthor = false;
                        })}
                      />
                      <Show when={editEntry.visibility === "public"}>
                        <label class="author-disclosure-option">
                          <input
                            type="checkbox"
                            checked={editEntry.showAuthor}
                            disabled={saving() || !hasValidUsername(account()?.username ?? guestSession()?.username)}
                            onChange={(event) =>
                              setEditEntry((draft) => { draft.showAuthor = event.currentTarget.checked; })
                            }
                          />
                          <span>
                            Show my username on this public post
                            <small>Your name stays hidden unless you opt in. You need a claimed username.</small>
                          </span>
                        </label>
                      </Show>
                      <Show when={entry().attachments.length > 0}>
                        <ul class="pending-images">
                          <For each={entry().attachments.filter((item) => !removedAttachmentIds().includes(item.id))}>
                            {(attachment) => (
                              <li>
                                <span>Saved image</span>
                                          <button
                                            class="link-button danger-link"
                                            type="button"
                                            disabled={saving()}
                                            onClick={() =>
                                              setRemovedAttachmentIds((ids) => [...ids, attachment.id])
                                            }
                                          >
                                  Remove
                                </button>
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                      <ImageFilePicker
                        disabled={
                          saving() ||
                          entry().attachments.length - removedAttachmentIds().length + editImages().length >=
                            MAX_IMAGES_PER_ENTRY
                        }
                        onFiles={(picked) => {
                          const remaining =
                            entry().attachments.length - removedAttachmentIds().length;
                          addPendingImages(editImages(), remaining, picked, setEditImages);
                        }}
                      />
                      <Show when={imageNotice()}>
                        {(message) => <p class="quiet-note" role="status">{message()}</p>}
                      </Show>
                      <Show
                        when={
                          entry().attachments.length - removedAttachmentIds().length + editImages().length >=
                          MAX_IMAGES_PER_ENTRY
                        }
                      >
                        <p class="quiet-note">Image limit reached. Remove one to choose another.</p>
                      </Show>
                      <Show when={editImages().length > 0}>
                        <ul class="pending-images">
                          <For each={editImages()}>
                            {(file, index) => (
                              <li>
                                <span>{file.name}</span>
                                <button
                                  class="link-button"
                                  type="button"
                                  disabled={saving()}
                                  onClick={() =>
                                    setEditImages((files) => files.filter((_, i) => i !== index()))
                                  }
                                >
                                  Remove
                                </button>
                              </li>
                            )}
                          </For>
                        </ul>
                      </Show>
                      <p class="quiet-note">
                        Up to 6 images. JPEG, PNG, WebP, or GIF. Each image is converted to WebP under 2 MiB.
                      </p>
                      </div>
                      <div class="composer-actions">
                      <Show when={saveError()}>
                        <p class="error-note" role="alert">{saveError()}</p>
                      </Show>
                      <div class="entry-actions">
                        <button class="primary-button compact-button" type="submit" disabled={saving()}>
                          {saving() ? "Saving…" : "Save changes"}
                        </button>
                        <button class="link-button" type="button" disabled={saving()} onClick={closeComposer}>
                          Cancel
                        </button>
                      </div>
                      </div>
                    </form>
                  )}
                </Show>
                </div>
              </dialog>
            </section>
          </Show>

          <footer class="page-footer">
            <span>Private by nature.</span>
            <span>Take your time.</span>
          </footer>
        </main>
      }
    >
      {(id) => (
        <PublicPostView
          api={api()}
          id={id()}
          refreshKey={postRefreshKey()}
        />
      )}
    </Show>
      </Show>
    </>
    </AuthorActionsProvider>
  );
}
