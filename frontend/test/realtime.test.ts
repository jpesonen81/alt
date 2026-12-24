import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectRealtime } from "../src/lib/realtime";
import { logFrontendWarning } from "../src/lib/sentry";

vi.mock("../src/lib/sentry", () => ({
  logFrontendWarning: vi.fn(),
}));

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  readonly listeners = new Map<string, Array<(event?: { data?: unknown }) => void>>();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event?: { data?: unknown }) => void): void {
    const current = this.listeners.get(type) ?? [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  close(): void {
    this.dispatch("close");
  }

  dispatch(type: string, event?: { data?: unknown }): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }
}

async function flushOpen(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("connectRealtime", () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal("window", globalThis);
    vi.stubGlobal("WebSocket", FakeWebSocket);
    vi.useFakeTimers();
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
});
