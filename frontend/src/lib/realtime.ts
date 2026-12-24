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
  let retryMs = 1000;
  let retryTimer: number | undefined;

  const clearRetry = () => {
    if (retryTimer !== undefined) {
      window.clearTimeout(retryTimer);
      retryTimer = undefined;
    }
  };

  const scheduleReconnect = () => {
    if (closed) return;
    clearRetry();
    retryTimer = window.setTimeout(() => {
      void open();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, 15000);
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
      retryMs = 1000;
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
      scheduleReconnect();
    });
    socket.addEventListener("error", () => {
      logFrontendWarning("realtime_socket_error");
      socket?.close();
    });
  };

  void open();

  return {
    close: () => {
      closed = true;
      clearRetry();
      socket?.close();
      socket = null;
    },
  };
}
