import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  GUEST_SESSION_STORAGE_KEY,
  clearGuestSession,
  guestSessionIdentity,
  loadGuestSession,
  saveGuestSession,
} from "../src/lib/guestSession";

const session = {
  token: "mnj_anon_test-token",
  sessionId: "session_1",
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
};

const memory = new Map<string, string>();
const storage = {
  getItem(key: string) {
    return memory.get(key) ?? null;
  },
  setItem(key: string, value: string) {
    memory.set(key, value);
  },
  removeItem(key: string) {
    memory.delete(key);
  },
  clear() {
    memory.clear();
  },
};

beforeEach(() => {
  memory.clear();
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { localStorage: storage },
  });
});

afterEach(() => {
  memory.clear();
});

describe("guest session storage", () => {
  it("round-trips a session without storing an owner id", () => {
    saveGuestSession(session);
    expect(loadGuestSession()).toEqual(session);
    expect(storage.getItem(GUEST_SESSION_STORAGE_KEY)).not.toContain("principal");
    expect(guestSessionIdentity(session)).toBe("disposable:session_1");
  });

  it("drops an expired session", () => {
    saveGuestSession({
      ...session,
      expiresAt: new Date(Date.now() - 1_000).toISOString(),
    });
    expect(loadGuestSession()).toBeNull();
    expect(storage.getItem(GUEST_SESSION_STORAGE_KEY)).toBeNull();
  });

  it("clears malformed or unparseable stored sessions", () => {
    storage.setItem(GUEST_SESSION_STORAGE_KEY, "{not-json");
    expect(loadGuestSession()).toBeNull();
    expect(storage.getItem(GUEST_SESSION_STORAGE_KEY)).toBeNull();

    storage.setItem(GUEST_SESSION_STORAGE_KEY, JSON.stringify({
      ...session,
      expiresAt: "not-a-date",
    }));
    expect(loadGuestSession()).toBeNull();
    expect(storage.getItem(GUEST_SESSION_STORAGE_KEY)).toBeNull();
  });

  it("clears a stored session", () => {
    saveGuestSession(session);
    clearGuestSession();
    expect(loadGuestSession()).toBeNull();
  });

  it("keeps going when localStorage refuses the write", () => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: {
          ...storage,
          setItem() {
            throw new Error("quota");
          },
        },
      },
    });
    expect(() => saveGuestSession(session)).not.toThrow();
  });
});
