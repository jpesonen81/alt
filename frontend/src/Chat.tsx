import { For, Show, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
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
  revealedCredentials: { username: string; password: string } | null;
  onClearCredentials: () => void;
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
  const [draft, setDraft] = createSignal("");
  const [messages, setMessages] = createSignal<ChatMessage[]>([]);
  const [status, setStatus] = createSignal<RealtimeStatus>("closed");
  const [error, setError] = createSignal<string | null>(null);
  const [connection, setConnection] = createSignal<RealtimeConnection | null>(null);
  const normalizedTarget = createMemo(() => normalizeChatTarget(target()));
  let activeConnection: RealtimeConnection | null = null;
  let joinedTarget = "";
  let generation = 0;
  let transcript: HTMLDivElement | undefined;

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

  onCleanup(() => {
    generation += 1;
    activeConnection?.close();
  });

  const updateTarget = (value: string) => {
    setTarget(value);
    setMessages([]);
    setError(null);
  };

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
      setError("Enter a username or #channel.");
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
        <div>
          <p class="eyebrow">Live chat</p>
          <h1 id="chat-title">Chat</h1>
        </div>
        <button class="link-button" type="button" onClick={props.onBack}>
          Diary
        </button>
      </header>

      <Show when={props.revealedCredentials}>
        {(credentials) => (
          <section class="credentials-card" aria-labelledby="chat-credentials-title">
            <h2 id="chat-credentials-title">Write these down</h2>
            <p class="intro">This password is shown once.</p>
            <dl class="credential-list">
              <div><dt>Nickname</dt><dd><code>{credentials().username}</code></dd></div>
              <div><dt>Password</dt><dd><code>{credentials().password}</code></dd></div>
            </dl>
            <button class="secondary-button compact-button" type="button" onClick={props.onClearCredentials}>
              I saved them
            </button>
          </section>
        )}
      </Show>

      <Show when={!props.enabled}>
        <p class="prototype-note">Chat needs a Clerk or disposable session on the live gateway. Mock mode and demo sign-in do not open sockets.</p>
      </Show>

      <Show when={props.enabled}>
        <p class={`realtime-status realtime-status-${status()}`} role="status">
          <span class="realtime-status-dot" aria-hidden="true" />
          {statusLabel(status())}
        </p>
        <div ref={transcript} class="chat-transcript" role="log" aria-live="polite" aria-relevant="additions">
          <Show
            when={messages().length > 0}
            fallback={<p class="chat-empty">Messages are live only. Enter a username or #channel you know.</p>}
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
        <form class="chat-composer" onSubmit={sendMessage}>
          <label for="chat-target">To</label>
          <input
            id="chat-target"
            name="target"
            type="text"
            required
            maxlength={65}
            placeholder="#chan or username"
            autocomplete="off"
            spellcheck={false}
            value={target()}
            onInput={(event) => updateTarget(event.currentTarget.value)}
          />
          <label for="chat-message">Message</label>
          <textarea
            id="chat-message"
            name="message"
            required
            rows={2}
            maxlength={MAX_CHAT_TEXT_LENGTH}
            placeholder="Say something…"
            value={draft()}
            onInput={(event) => setDraft(event.currentTarget.value)}
          />
          <Show when={error()}>
            {(message) => <p class="error-note" role="alert">{message()}</p>}
          </Show>
          <div class="chat-actions">
            <button
              class="primary-button compact-button"
              type="submit"
              disabled={status() !== "connected" || !draft().trim()}
            >
              Send
            </button>
            <button class="link-button" type="button" onClick={props.onBack}>
              Back to diary
            </button>
          </div>
        </form>
      </Show>
    </section>
  );
}
