import { makeConnectivityListener } from "@solid-primitives/connectivity";
import { makeEventListener } from "@solid-primitives/event-listener";
import { makeWS } from "@solid-primitives/websocket";
import { logFrontendWarning } from "./sentry";

export type RealtimeEvent = {
  target_user_id?: string;
  event_type: string;
  data?: {
    entryId?: string;
    id?: string;
    action?: string;
    scope?: "owner" | "friend";
  };
};

export type RealtimeStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline"
  | "paused"
  | "closed";

export type RealtimeConnection = {
  send: (frame: unknown) => boolean;
  close: () => void;
};

const INITIAL_RETRY_MS = 1000;
const MAX_RETRY_MS = 15000;
const STABLE_CONNECTION_MS = 5000;

function websocketUrl(baseUrl: string, token: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  url.search = "";
  url.searchParams.set("token", token);
  return url.toString();
}

function browserOnline(): boolean {
  return typeof navigator === "undefined" || navigator.onLine !== false;
}

function pageVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState !== "hidden";
}

export function connectRealtime(options: {
  baseUrl: string;
  getToken: () => Promise<string | null>;
  onEvent: (event: RealtimeEvent) => void;
  onFrame?: (frame: unknown) => void;
  onStatus?: (status: RealtimeStatus) => void;
}): RealtimeConnection {
  let closed = false;
  let paused = false;
  let socket: WebSocket | null = null;
  let retryMs = INITIAL_RETRY_MS;
  let retryTimer: number | undefined;
  let stableTimer: number | undefined;
  let socketErrorLogged = false;
  let status: RealtimeStatus | null = null;
  let generation = 0;

  const setStatus = (next: RealtimeStatus) => {
    if (status === next) return;
    status = next;
    options.onStatus?.(next);
  };

  const invalidatePending = () => {
    generation += 1;
  };

  const isCurrent = (attempt: number) => attempt === generation;

  const clearRetry = () => {
    if (retryTimer !== undefined) {
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  };

  const clearStable = () => {
    if (stableTimer !== undefined) {
      window.clearTimeout(stableTimer);
      stableTimer = undefined;
    }
  };

  const canConnect = () => !closed && browserOnline() && pageVisible();

  const pauseReason = (): "offline" | "paused" | null => {
    if (!browserOnline()) return "offline";
    if (!pageVisible()) return "paused";
    return null;
  };

  const scheduleReconnect = () => {
    if (!canConnect() || paused) return;
    clearRetry();
    retryTimer = window.setTimeout(() => {
      void open();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  };

  const open = async () => {
    if (!canConnect() || paused || socket) return;
    const attempt = ++generation;
    setStatus(status === "connected" || status === "reconnecting" ? "reconnecting" : "connecting");
    let token: string | null;
    try {
      token = await options.getToken();
    } catch {
      if (!isCurrent(attempt)) return;
      logFrontendWarning("realtime_token_failed");
      setStatus("reconnecting");
      scheduleReconnect();
      return;
    }
    if (!isCurrent(attempt)) return;
    if (!token || !canConnect() || paused || socket) {
      if (!token) {
        setStatus("reconnecting");
        scheduleReconnect();
      }
      return;
    }

    let next: WebSocket;
    try {
      next = makeWS(websocketUrl(options.baseUrl, token));
    } catch {
      if (!isCurrent(attempt)) return;
      logFrontendWarning("realtime_socket_error");
      setStatus("reconnecting");
      scheduleReconnect();
      return;
    }
    socket = next;
    next.addEventListener("open", () => {
      if (!isCurrent(attempt) || socket !== next) return;
      setStatus("connected");
      // A handshake that dies immediately is still a failed connection.
      // Reset backoff and the warning flag only after the socket stays up.
      clearStable();
      stableTimer = window.setTimeout(() => {
        retryMs = INITIAL_RETRY_MS;
        socketErrorLogged = false;
      }, STABLE_CONNECTION_MS);
    });
    next.addEventListener("message", (event) => {
      if (!isCurrent(attempt) || socket !== next) return;
      if (typeof event.data !== "string") return;
      try {
        const parsed = JSON.parse(event.data) as unknown;
        if (parsed && typeof parsed === "object") options.onFrame?.(parsed);
        if (parsed && typeof (parsed as RealtimeEvent).event_type === "string") {
          options.onEvent(parsed as RealtimeEvent);
        }
      } catch {
        // Ignore malformed gateway payloads.
      }
    });
    next.addEventListener("close", () => {
      if (socket === next) socket = null;
      if (!isCurrent(attempt)) return;
      clearStable();
      if (!closed && canConnect() && !paused) setStatus("reconnecting");
      scheduleReconnect();
    });
    next.addEventListener("error", () => {
      if (!isCurrent(attempt) || socket !== next) return;
      if (!socketErrorLogged) {
        logFrontendWarning("realtime_socket_error");
        socketErrorLogged = true;
      }
      next.close();
    });
  };

  const pause = () => {
    const reason = pauseReason();
    if (!reason) return;
    invalidatePending();
    paused = true;
    clearRetry();
    clearStable();
    socket?.close();
    socket = null;
    setStatus(reason);
  };

  const resume = () => {
    if (closed) return;
    if (!canConnect()) {
      pause();
      return;
    }
    paused = false;
    if (!socket) {
      clearRetry();
      void open();
    }
  };

  const syncConnection = () => {
    if (closed) return;
    if (pauseReason()) {
      pause();
      return;
    }
    resume();
  };

  const clearConnectivity = makeConnectivityListener(() => {
    syncConnection();
  });

  const clearVisibility =
    typeof document === "undefined"
      ? () => undefined
      : makeEventListener(document, "visibilitychange", () => {
          syncConnection();
        });

  const initialPause = pauseReason();
  if (initialPause) {
    paused = true;
    setStatus(initialPause);
  } else {
    void open();
  }

  return {
    send: (frame: unknown) => {
      if (!socket || socket.readyState !== 1) return false;
      try {
        socket.send(JSON.stringify(frame));
        return true;
      } catch {
        return false;
      }
    },
    close: () => {
      closed = true;
      paused = true;
      invalidatePending();
      clearRetry();
      clearStable();
      clearConnectivity();
      clearVisibility();
      socket?.close();
      socket = null;
      setStatus("closed");
    },
  };
}
