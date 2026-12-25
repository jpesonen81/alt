import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
} from "solid-js";
import {
  MAX_CHAT_TEXT_LENGTH,
  chatMessageMatchesTarget,
  isChatChannel,
  isChatTarget,
  normalizeChatTarget,
  parseChatMessage,
  type ChatMessage,
} from "./lib/chat";
import {
  connectRealtime,
  type RealtimeConnection,
  type RealtimeStatus,
} from "./lib/realtime";

type ChatProps = {
  baseUrl?: string;
  enabled: boolean;
  sessionKey: string | null;
  getToken: () => Promise<string | null>;
  onBack: () => void;
};

function statusLabel(status: RealtimeStatus): string {
  switch (status) {
    case "connected": return "Live";
    case "connecting": return "Connecting…";
    case "reconnecting": return "Reconnecting…";
    case "offline": return "Offline";
    case "paused": return "Paused";
    case "closed": return "Disconnected";
  }
}

export default function Chat(props: ChatProps) {
  const [target, setTarget] = createSignal("");
  const [targetDraft, setTargetDraft] = createSignal("");
  const [draft, setDraft] = createSignal("");
  const [messages, setMessages] = createSignal<ChatMessage[]>([]);
  const [status, setStatus] = createSignal<RealtimeStatus>("closed");
  const [error, setError] = createSignal<string | null>(null);
  const [menuError, setMenuError] = createSignal<string | null>(null);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [connection, setConnection] = createSignal<RealtimeConnection | null>(null);
  const normalizedTarget = createMemo(() => normalizeChatTarget(target()));
  let activeConnection: RealtimeConnection | null = null;
  let joinedTarget = "";
  let generation = 0;
  let transcript: HTMLDivElement | undefined;
  let messageInput: HTMLInputElement | undefined;
  let targetInput: HTMLInputElement | undefined;
  let menuRoot: HTMLDivElement | undefined;

  createEffect(
    () => messages().length,
    () => {
      queueMicrotask(() => {
        if (transcript) transcript.scrollTop = transcript.scrollHeight;
      });
    },
  );

  createEffect(
    () => ({ identity: props.sessionKey, baseUrl: props.baseUrl, enabled: props.enabled }),
    ({ identity, baseUrl, enabled }) => {
      const currentGeneration = ++generation;
      activeConnection?.close();
      activeConnection = null;
      joinedTarget = "";
      setConnection(null);
      setMessages([]);
      setError(null);
      setStatus("closed");
      if (!enabled || !identity || !baseUrl) return;

      setStatus("connecting");
      const next = connectRealtime({
        baseUrl,
        getToken: props.getToken,
        onEvent: () => undefined,
        onFrame: (frame) => {
          if (currentGeneration !== generation) return;
          const message = parseChatMessage(frame);
          if (!message || !chatMessageMatchesTarget(message, normalizedTarget())) return;
          setMessages((current) => [...current.slice(-99), message]);
        },
        onStatus: (nextStatus) => {
          if (currentGeneration === generation) setStatus(nextStatus);
        },
      });
      activeConnection = next;
      setConnection(next);
    },
  );

  createEffect(
    () => ({ connection: connection(), status: status(), target: normalizedTarget() }),
    ({ connection: currentConnection, status: currentStatus, target: nextTarget }) => {
      if (!currentConnection || currentStatus !== "connected") {
        joinedTarget = "";
        return;
      }
      if (joinedTarget && joinedTarget !== nextTarget && isChatChannel(joinedTarget)) {
        currentConnection.send({ type: "leave", target: joinedTarget });
      }
      if (isChatChannel(nextTarget)) {
        currentConnection.send({ type: "join", target: nextTarget });
      }
      joinedTarget = nextTarget;
    },
  );

  const closeMenu = () => {
    setMenuOpen(false);
    setMenuError(null);
  };

  const openMenu = () => {
    setTargetDraft(target());
    setMenuError(null);
    setMenuOpen(true);
    queueMicrotask(() => targetInput?.focus());
  };

  const selectTarget = (event: SubmitEvent) => {
    event.preventDefault();
    const nextTarget = normalizeChatTarget(targetDraft());
    if (!isChatTarget(nextTarget)) {
      setMenuError("Enter a username or #channel.");
      return;
    }
    setTarget(nextTarget);
    setTargetDraft(nextTarget);
    setMessages([]);
    setError(null);
    setMenuError(null);
    setMenuOpen(false);
    queueMicrotask(() => messageInput?.focus());
  };

  const onDocumentClick = (event: MouseEvent) => {
    if (!menuOpen() || !menuRoot || !event.target) return;
    if (!menuRoot.contains(event.target as Node)) closeMenu();
  };

  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && menuOpen()) {
      event.preventDefault();
      closeMenu();
    }
  };

  onSettled(() => {
    document.addEventListener("click", onDocumentClick);
    document.addEventListener("keydown", onDocumentKeyDown);
    return () => {
      document.removeEventListener("click", onDocumentClick);
      document.removeEventListener("keydown", onDocumentKeyDown);
    };
  });

  onCleanup(() => {
    generation += 1;
    activeConnection?.close();
  });

  const sendMessage = (event: SubmitEvent) => {
    event.preventDefault();
    const currentConnection = connection();
    const nextTarget = normalizedTarget();
    const text = draft().trim();
    if (!currentConnection || status() !== "connected") {
      setError("Wait for the chat connection.");
      return;
    }
    if (!isChatTarget(nextTarget)) {
      setError("Choose a username or #channel from the menu.");
      openMenu();
      return;
    }
    if (!text) {
      setError("Write a message first.");
      return;
    }
    if (Array.from(text).length > MAX_CHAT_TEXT_LENGTH) {
      setError(`Messages are limited to ${MAX_CHAT_TEXT_LENGTH} characters.`);
      return;
    }
    if (!currentConnection.send({ type: "message", target: nextTarget, text })) {
      setError("Chat is reconnecting. Try again.");
      return;
    }
    setDraft("");
    setError(null);
  };

  return (
    <section class="chat-home" aria-labelledby="chat-title">
      <header class="chat-header">
        <div class="chat-heading">
          <h1 id="chat-title">{normalizedTarget() || "Chat"}</h1>
        </div>
        <div class="chat-header-tools" ref={menuRoot}>
          <Show when={props.enabled}>
            <p class={`realtime-status realtime-status-${status()}`} role="status">
              <span class="realtime-status-dot" aria-hidden="true" />
              {statusLabel(status())}
            </p>
          </Show>
          <button
            class="chat-menu-button"
            type="button"
            aria-label={menuOpen() ? "Close chat menu" : "Open chat menu"}
            aria-expanded={menuOpen() ? "true" : "false"}
            aria-controls="chat-menu-panel"
            onClick={() => menuOpen() ? closeMenu() : openMenu()}
          >
            <span class="hamburger-icon" aria-hidden="true">
              <span />
              <span />
              <span />
            </span>
          </button>
          <Show when={menuOpen()}>
            <div id="chat-menu-panel" class="chat-menu-panel">
              <button
                class="chat-menu-item"
                type="button"
                onClick={() => {
                  closeMenu();
                  props.onBack();
                }}
              >
                Diary
              </button>
              <Show when={props.enabled}>
                <form class="chat-target-form" onSubmit={selectTarget}>
                  <label for="chat-target">Channel or username</label>
                  <input
                    ref={targetInput}
                    id="chat-target"
                    name="target"
                    type="text"
                    required
                    maxlength={65}
                    placeholder="#chan or username"
                    autocomplete="off"
                    spellcheck={false}
                    value={targetDraft()}
                    onInput={(event) => {
                      setTargetDraft(event.currentTarget.value);
                      setMenuError(null);
                    }}
                  />
                  <button class="secondary-button compact-button" type="submit">
                    Switch chat
                  </button>
                  <Show when={menuError()}>
                    {(message) => <p class="error-note" role="alert">{message()}</p>}
                  </Show>
                </form>
              </Show>
            </div>
          </Show>
        </div>
      </header>

      <Show when={!props.enabled}>
        <p class="prototype-note">Chat needs a Clerk or disposable session on the live gateway. Mock mode and demo sign-in do not open sockets.</p>
      </Show>

      <Show when={props.enabled}>
        <div ref={transcript} class="chat-transcript" role="log" aria-live="polite" aria-relevant="additions">
          <Show
            when={messages().length > 0}
            fallback={<p class="chat-empty">Open the menu to choose a username or #channel. Messages are live only.</p>}
          >
            <ul class="chat-messages">
              <For each={messages()}>
                {(message) => (
                  <li class="chat-message">
                    <div class="chat-message-meta">
                      <span class="chat-sender">{message.sender}</span>
                      <span class="quiet-note">{message.target}</span>
                    </div>
                    <p class="chat-text">{message.text}</p>
                  </li>
                )}
              </For>
            </ul>
          </Show>
        </div>
        <Show when={error()}>
          {(message) => <p class="chat-error error-note" role="alert">{message()}</p>}
        </Show>
        <form class="chat-composer" onSubmit={sendMessage}>
          <input
            ref={messageInput}
            id="chat-message"
            name="message"
            type="text"
            aria-label="Message"
            required
            maxlength={MAX_CHAT_TEXT_LENGTH}
            placeholder={normalizedTarget() ? `Message ${normalizedTarget()}` : "Choose a chat first"}
            autocomplete="off"
            value={draft()}
            onInput={(event) => setDraft(event.currentTarget.value)}
          />
          <button
            class="primary-button compact-button"
            type="submit"
            disabled={status() !== "connected" || !draft().trim() || !isChatTarget(normalizedTarget())}
          >
            Send
          </button>
        </form>
      </Show>
    </section>
  );
}
