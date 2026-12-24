import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectRealtime } from "../src/lib/realtime";
import { logFrontendWarning } from "../src/lib/sentry";

vi.mock("../src/lib/sentry", () => ({
  logFrontendWarning: vi.fn(),
}));

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readonly listeners = new Map<string, Array<(event?: { data?: unknown }) => void>>();
  readyState = 0;

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event?: { data?: unknown }) => void): void {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  send(): void {
    // Munjuttu only receives gateway events.
  }

  close(): void {
    this.readyState = 3;
    this.dispatch("close");
  }

  dispatch(type: string, event?: { data?: unknown }): void {
    if (type === "open") this.readyState = 1;
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

class FakeEventTarget {
  private readonly listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();

  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    const current = this.listeners.get(type) ?? new Set();
    current.add(listener);
    this.listeners.set(type, current);
  }

  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) {
      if (typeof listener === "function") listener(new Event(type));
      else listener.handleEvent(new Event(type));
    }
  }
}

async function flushOpen(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("connectRealtime", () => {
  let windowTarget: FakeEventTarget;
  let documentTarget: FakeEventTarget & { visibilityState: DocumentVisibilityState };
  let navigatorState: { onLine: boolean };

  beforeEach(() => {
    FakeWebSocket.instances = [];
    windowTarget = new FakeEventTarget();
    documentTarget = Object.assign(new FakeEventTarget(), {
      visibilityState: "visible" as DocumentVisibilityState,
    });
    navigatorState = { onLine: true };
    vi.useFakeTimers();
    vi.stubGlobal("window", {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      addEventListener: windowTarget.addEventListener.bind(windowTarget),
      removeEventListener: windowTarget.removeEventListener.bind(windowTarget),
    });
    vi.stubGlobal("document", documentTarget);
    vi.stubGlobal("navigator", navigatorState);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.mocked(logFrontendWarning).mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("warns once and keeps backoff growing across open-then-error cycles", async () => {
    const connection = connectRealtime({
      baseUrl: "https://gateway.example",
      getToken: async () => "token",
      onEvent: () => undefined,
    });

    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(1);

    FakeWebSocket.instances[0]?.dispatch("open");
    FakeWebSocket.instances[0]?.dispatch("error");
    expect(logFrontendWarning).toHaveBeenCalledTimes(1);
    expect(logFrontendWarning).toHaveBeenCalledWith("realtime_socket_error");

    await vi.advanceTimersByTimeAsync(1000);
    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(2);

    FakeWebSocket.instances[1]?.dispatch("open");
    FakeWebSocket.instances[1]?.dispatch("error");
    expect(logFrontendWarning).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(1000);
    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(3);

    FakeWebSocket.instances[2]?.dispatch("open");
    FakeWebSocket.instances[2]?.dispatch("error");
    expect(logFrontendWarning).toHaveBeenCalledTimes(1);

    connection.close();
  });

  it("warns again after a stable connection later fails", async () => {
    const connection = connectRealtime({
      baseUrl: "https://gateway.example",
      getToken: async () => "token",
      onEvent: () => undefined,
    });

    await flushOpen();
    FakeWebSocket.instances[0]?.dispatch("open");
    FakeWebSocket.instances[0]?.dispatch("error");
    expect(logFrontendWarning).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    await flushOpen();
    FakeWebSocket.instances[1]?.dispatch("open");
    await vi.advanceTimersByTimeAsync(5000);
    FakeWebSocket.instances[1]?.dispatch("error");

    expect(logFrontendWarning).toHaveBeenCalledTimes(2);
    connection.close();
  });

  it("pauses the socket while offline and reconnects when the browser is online", async () => {
    const connection = connectRealtime({
      baseUrl: "https://gateway.example",
      getToken: async () => "token",
      onEvent: () => undefined,
    });

    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(1);
    FakeWebSocket.instances[0]?.dispatch("open");

    navigatorState.onLine = false;
    windowTarget.dispatch("offline");
    expect(FakeWebSocket.instances[0]?.readyState).toBe(3);

    await vi.advanceTimersByTimeAsync(15000);
    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(1);

    navigatorState.onLine = true;
    windowTarget.dispatch("online");
    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(2);

    connection.close();
  });

  it("reports connecting, connected, reconnecting, offline, and closed", async () => {
    const statuses: string[] = [];
    const connection = connectRealtime({
      baseUrl: "https://gateway.example",
      getToken: async () => "token",
      onEvent: () => undefined,
      onStatus: (status) => statuses.push(status),
    });

    await flushOpen();
    expect(statuses).toEqual(["connecting"]);

    FakeWebSocket.instances[0]?.dispatch("open");
    expect(statuses).toEqual(["connecting", "connected"]);

    FakeWebSocket.instances[0]?.dispatch("close");
    expect(statuses.at(-1)).toBe("reconnecting");

    navigatorState.onLine = false;
    windowTarget.dispatch("offline");
    expect(statuses.at(-1)).toBe("offline");

    connection.close();
    expect(statuses.at(-1)).toBe("closed");
  });

  it("pauses the socket while the page is hidden and reconnects when it is visible", async () => {
    const connection = connectRealtime({
      baseUrl: "https://gateway.example",
      getToken: async () => "token",
      onEvent: () => undefined,
    });

    await flushOpen();
    FakeWebSocket.instances[0]?.dispatch("open");

    documentTarget.visibilityState = "hidden";
    documentTarget.dispatch("visibilitychange");
    expect(FakeWebSocket.instances[0]?.readyState).toBe(3);

    await vi.advanceTimersByTimeAsync(15000);
    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(1);

    documentTarget.visibilityState = "visible";
    documentTarget.dispatch("visibilitychange");
    await flushOpen();
    expect(FakeWebSocket.instances).toHaveLength(2);

    connection.close();
  });
});
