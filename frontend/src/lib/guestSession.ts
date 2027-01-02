export const GUEST_SESSION_STORAGE_KEY = "munjuttu.guest.session.v1";

export type GuestSession = {
  token: string;
  sessionId: string;
  expiresAt: string;
  username?: string;
  accountExpiresAt?: string;
};

function isGuestSession(value: unknown): value is GuestSession {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.token === "string" &&
    record.token.length > 0 &&
    typeof record.sessionId === "string" &&
    record.sessionId.length > 0 &&
    typeof record.expiresAt === "string" &&
    Number.isFinite(Date.parse(record.expiresAt)) &&
    (record.username === undefined || typeof record.username === "string") &&
    (record.accountExpiresAt === undefined || typeof record.accountExpiresAt === "string")
  );
}

export function guestSessionIdentity(session: GuestSession): string {
  return `disposable:${session.sessionId}`;
}

export function loadGuestSession(): GuestSession | null {
  try {
    const raw = window.localStorage.getItem(GUEST_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isGuestSession(parsed)) {
      clearGuestSession();
      return null;
    }
    if (Date.parse(parsed.expiresAt) <= Date.now()) {
      clearGuestSession();
      return null;
    }
    return parsed;
  } catch {
    clearGuestSession();
    return null;
  }
}

export function saveGuestSession(session: GuestSession): void {
  try {
    window.localStorage.setItem(GUEST_SESSION_STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Quota or private-mode storage: keep the in-memory session for this tab.
  }
}

export function clearGuestSession(): void {
  try {
    window.localStorage.removeItem(GUEST_SESSION_STORAGE_KEY);
  } catch {
    // Storage can be unavailable; in-memory sign-out still proceeds.
  }
}

export function clearGuestSessionIfMatch(token: string): void {
  try {
    const raw = window.localStorage.getItem(GUEST_SESSION_STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!isGuestSession(parsed)) return;
    if (parsed.token !== token) return;
    window.localStorage.removeItem(GUEST_SESSION_STORAGE_KEY);
  } catch {
    // Storage can be unavailable; in-memory sign-out still proceeds.
  }
}
