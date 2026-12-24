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

export function connectRealtime(options: {
  baseUrl: string;
  getToken: () => Promise<string | null>;
  onEvent: (event: RealtimeEvent) => void;
}): RealtimeConnection {
  let closed = false;
  let socket: WebSocket | null = null;
  let retryMs = INITIAL_RETRY_MS;
  let retryTimer: number | undefined;
  let stableTimer: number | undefined;
  let socketErrorLogged = false;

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

  const scheduleReconnect = () => {
    if (closed) return;
    clearRetry();
    retryTimer = window.setTimeout(() => {
      void open();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  };

  const open = async () => {
    if (closed) return;
    let token: string | null;
    try {
      token = await options.getToken();
    } catch {
      logFrontendWarning("realtime_token_failed");
      scheduleReconnect();
      return;
    }
    if (!token || closed) {
      scheduleReconnect();
      return;
    }

    socket = new WebSocket(websocketUrl(options.baseUrl, token));
    socket.addEventListener("open", () => {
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

  void open();

  return {
    close: () => {
      closed = true;
      clearRetry();
      clearStable();
      socket?.close();
      socket = null;
    },
  };
}
