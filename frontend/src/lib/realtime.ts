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

  const setStatus = (next: RealtimeStatus) => {
    if (status === next) return;
    status = next;
    options.onStatus?.(next);
  };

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
    setStatus(status === "connected" || status === "reconnecting" ? "reconnecting" : "connecting");
    let token: string | null;
    try {
      token = await options.getToken();
    } catch {
      logFrontendWarning("realtime_token_failed");
      setStatus("reconnecting");
      scheduleReconnect();
      return;
    }
    if (!token || !canConnect() || paused || socket) {
      if (!token) {
        setStatus("reconnecting");
        scheduleReconnect();
      }
      return;
    }

    socket = makeWS(websocketUrl(options.baseUrl, token));
    socket.addEventListener("open", () => {
      setStatus("connected");
      // A handshake that dies immediately is still a failed connection.
      // Reset backoff and the warning flag only after the socket stays up.
      clearStable();
      stableTimer = window.setTimeout(() => {
        retryMs = INITIAL_RETRY_MS;
        socketErrorLogged = false;
      }, STABLE_CONNECTION_MS);
    });
    socket.addEventListener("message", (event) => {
      if (typeof event.data !== "string") return;
      try {
        const parsed = JSON.parse(event.data) as RealtimeEvent;
        if (parsed && typeof parsed.event_type === "string") {
          options.onEvent(parsed);
        }
      } catch {
        // Ignore malformed gateway payloads.
      }
    });
    socket.addEventListener("close", () => {
      socket = null;
      clearStable();
      if (!closed && canConnect() && !paused) setStatus("reconnecting");
      scheduleReconnect();
    });
    socket.addEventListener("error", () => {
      if (!socketErrorLogged) {
        logFrontendWarning("realtime_socket_error");
        socketErrorLogged = true;
      }
      socket?.close();
    });
  };

  const pause = (reason: "offline" | "paused") => {
    paused = true;
    clearRetry();
    clearStable();
    socket?.close();
    socket = null;
    setStatus(reason);
  };

  const resume = () => {
    if (!canConnect()) return;
    paused = false;
    if (!socket) {
      clearRetry();
      void open();
    }
  };

  const clearConnectivity = makeConnectivityListener((online) => {
    if (!online) {
      pause("offline");
      return;
    }
    resume();
  });

  const clearVisibility =
    typeof document === "undefined"
      ? () => undefined
      : makeEventListener(document, "visibilitychange", () => {
          if (document.visibilityState === "hidden") {
            pause("paused");
            return;
          }
          resume();
        });

  if (!browserOnline()) {
    paused = true;
    setStatus("offline");
  } else if (!pageVisible()) {
    paused = true;
    setStatus("paused");
  } else {
    void open();
  }

  return {
    close: () => {
      closed = true;
      paused = true;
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
