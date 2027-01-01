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
  chatConversationKey,
  isChatChannel,
  isChatTarget,
  normalizeChatTarget,
  parseChatControlFrame,
  parseChatMessage,
  type ChatControlFrame,
  type ChatFrame,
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
  localUsername: string | null;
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

function addChannel(channels: string[], channel: string): string[] {
  return channels.includes(channel) ? channels : [...channels, channel];
}

function removeChannel(channels: string[], channel: string): string[] {
  return channels.filter((current) => current !== channel);
}

function chatErrorMessage(code: string, target?: string): string {
  switch (code) {
    case "channel_limit":
      return `You can join at most 16 channels${target ? ` (${target})` : ""}.`;
    case "not_joined":
      return `Join ${target ?? "this channel"} before sending.`;
    case "invalid_message":
      return "Chat could not understand that request.";
    default:
      return "Chat request failed. Try again.";
  }
}

export default function Chat(props: ChatProps) {
  const [target, setTarget] = createSignal("");
  const [targetDraft, setTargetDraft] = createSignal("");
  const [draft, setDraft] = createSignal("");
  const [messagesByTarget, setMessagesByTarget] = createSignal<Map<string, ChatMessage[]>>(new Map());
  const [desiredChannels, setDesiredChannels] = createSignal<string[]>([]);
  const [confirmedChannels, setConfirmedChannels] = createSignal<string[]>([]);
  const [pendingChannels, setPendingChannels] = createSignal<string[]>([]);
  const [status, setStatus] = createSignal<RealtimeStatus>("closed");
  const [error, setError] = createSignal<string | null>(null);
  const [menuError, setMenuError] = createSignal<string | null>(null);
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [connection, setConnection] = createSignal<RealtimeConnection | null>(null);
  const normalizedTarget = createMemo(() => normalizeChatTarget(target()));
  const visibleMessages = createMemo(() => messagesByTarget().get(normalizedTarget()) ?? []);
  const canSend = createMemo(() => {
    const currentTarget = normalizedTarget();
    if (!isChatTarget(currentTarget)) return false;
    return !isChatChannel(currentTarget) || confirmedChannels().includes(currentTarget);
  });
  const emptyMessage = createMemo(() => {
    const currentTarget = normalizedTarget();
    if (!currentTarget) return "Open the menu to choose a username or #channel. Messages are live only.";
    if (isChatChannel(currentTarget) && !confirmedChannels().includes(currentTarget)) {
      return desiredChannels().includes(currentTarget)
        ? `Joining ${currentTarget}…`
        : `Not joined to ${currentTarget}. Open the menu to join again.`;
    }
    return `No live messages in ${currentTarget} yet.`;
  });

  let activeConnection: RealtimeConnection | null = null;
  let generation = 0;
  let transcript: HTMLDivElement | undefined;
  let messageInput: HTMLInputElement | undefined;
  let targetInput: HTMLInputElement | undefined;
  let menuRoot: HTMLDivElement | undefined;
  let menuButton: HTMLButtonElement | undefined;

  // Payload is transport-only. It is never used for membership, routing,
  // identity, authorization, or rendering in this component.
  const handleControlFrame = (frame: ChatControlFrame) => {
    if (frame.type === "subscriptions") {
      setConfirmedChannels(frame.channels);
      setPendingChannels((current) => current.filter((channel) => !frame.channels.includes(channel)));
      setDesiredChannels((current) => frame.channels.reduce(addChannel, current));
      return;
    }

    if (frame.type === "joined") {
      setPendingChannels((current) => removeChannel(current, frame.target));
      if (desiredChannels().includes(frame.target)) {
        setConfirmedChannels((current) => addChannel(current, frame.target));
      }
      return;
    }

    if (frame.type === "left") {
      // A leave followed quickly by a rejoin can produce a stale left ack.
      // Keep the newer desired subscription and wait for its joined ack.
      if (desiredChannels().includes(frame.target)) return;
      const remaining = confirmedChannels().filter((channel) => channel !== frame.target);
      setConfirmedChannels(remaining);
      setDesiredChannels((current) => removeChannel(current, frame.target));
      setPendingChannels((current) => removeChannel(current, frame.target));
      setMessagesByTarget((current) => {
        const next = new Map(current);
        next.delete(frame.target);
        return next;
      });
      if (normalizedTarget() === frame.target) setTarget(remaining[0] ?? "");
      return;
    }

    const target = frame.target;
    if (target) {
      setPendingChannels((current) => removeChannel(current, target));
      setDesiredChannels((current) => removeChannel(current, target));
      const remaining = removeChannel(confirmedChannels(), target);
      setConfirmedChannels(remaining);
      if (normalizedTarget() === target && frame.error === "channel_limit") {
        setTarget(remaining[0] ?? "");
      }
    }
    setError(chatErrorMessage(frame.error, target));
  };

  const handleFrame = (frame: unknown) => {
    const control = parseChatControlFrame(frame);
    if (control) {
      handleControlFrame(control);
      return;
    }

    const message = parseChatMessage(frame);
    if (!message) return;
    if (isChatChannel(message.target) && !desiredChannels().includes(message.target)) return;
    const key = chatConversationKey(message, props.localUsername);
    setMessagesByTarget((current) => {
      const next = new Map(current);
      next.set(key, [...(next.get(key) ?? []).slice(-99), message]);
      return next;
    });
  };

  createEffect(
    () => messagesByTarget().get(normalizedTarget())?.length ?? 0,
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
      setConnection(null);
      setDesiredChannels([]);
      setConfirmedChannels([]);
      setPendingChannels([]);
      setTarget("");
      setTargetDraft("");
      setDraft("");
      setMessagesByTarget(new Map());
      setError(null);
      setMenuError(null);
      setMenuOpen(false);
      setStatus("closed");
      if (!enabled || !identity || !baseUrl) return;

      setStatus("connecting");
      const next = connectRealtime({
        baseUrl,
        getToken: props.getToken,
        onEvent: () => undefined,
        onFrame: (frame) => {
          if (currentGeneration === generation) handleFrame(frame);
        },
        onStatus: (nextStatus) => {
          if (currentGeneration !== generation) return;
          setStatus(nextStatus);
          if (nextStatus !== "connected") {
            setConfirmedChannels([]);
            setPendingChannels([]);
          }
        },
      });
      activeConnection = next;
      setConnection(next);
    },
  );

  createEffect(
    () => ({
      identity: props.sessionKey,
      enabled: props.enabled,
      connection: connection(),
      status: status(),
      desired: desiredChannels(),
      confirmed: confirmedChannels(),
      pending: pendingChannels(),
    }),
    ({ identity, enabled, connection: currentConnection, status: currentStatus, desired, confirmed, pending }) => {
      if (!identity || !enabled || !currentConnection || currentStatus !== "connected") return;
      let nextPending = pending;
      for (const channel of desired) {
        if (confirmed.includes(channel) || nextPending.includes(channel)) continue;
        const command: ChatFrame = { type: "join", target: channel };
        if (currentConnection.send(command)) {
          nextPending = addChannel(nextPending, channel);
        } else {
          setError("Chat is reconnecting. Try again.");
        }
      }
      if (nextPending.length !== pending.length) setPendingChannels(nextPending);
    },
  );

  const closeMenu = (restoreFocus = false) => {
    setMenuOpen(false);
    setMenuError(null);
    if (restoreFocus) queueMicrotask(() => menuButton?.focus());
  };

  const openMenu = () => {
    setTargetDraft(target());
    setMenuError(null);
    setMenuOpen(true);
    queueMicrotask(() => targetInput?.focus());
  };

  const activateTarget = (nextTarget: string) => {
    if (normalizedTarget() !== nextTarget) setDraft("");
    setTarget(nextTarget);
    setTargetDraft(nextTarget);
    setError(null);
    setMenuError(null);
    setMenuOpen(false);
    queueMicrotask(() => messageInput?.focus());
  };

  const selectTarget = (event: SubmitEvent) => {
    event.preventDefault();
    const nextTarget = normalizeChatTarget(targetDraft());
    if (!isChatTarget(nextTarget)) {
      setMenuError("Enter a username or #channel.");
      return;
    }
    if (isChatChannel(nextTarget)) {
      setDesiredChannels((current) => addChannel(current, nextTarget));
    }
    activateTarget(nextTarget);
  };

  const leaveChannel = (channel: string) => {
    const currentConnection = connection();
    if (currentConnection && status() === "connected") {
      const command: ChatFrame = { type: "leave", target: channel };
      if (!currentConnection.send(command)) {
        setError("Chat is reconnecting. Try again.");
        return;
      }
    }
    const remaining = confirmedChannels().filter((current) => current !== channel);
    setDesiredChannels((current) => removeChannel(current, channel));
    setConfirmedChannels(remaining);
    setPendingChannels((current) => removeChannel(current, channel));
    setMessagesByTarget((current) => {
      const next = new Map(current);
      next.delete(channel);
      return next;
    });
    if (normalizedTarget() === channel) setTarget(remaining[0] ?? "");
  };

  const onDocumentClick = (event: MouseEvent) => {
    if (!menuOpen() || !menuRoot || !event.target) return;
    if (!menuRoot.contains(event.target as Node)) closeMenu();
  };

  const onDocumentKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && menuOpen()) {
      event.preventDefault();
      closeMenu(true);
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
    if (isChatChannel(nextTarget) && !confirmedChannels().includes(nextTarget)) {
      setError(`Join ${nextTarget} before sending.`);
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
    const command: ChatFrame = { type: "message", target: nextTarget, text };
    if (!currentConnection.send(command)) {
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
            ref={menuButton}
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
                <Show when={desiredChannels().length > 0}>
                  <div class="chat-channel-list" aria-label="Your channels">
                    <For each={desiredChannels()}>
                      {(channel) => (
                        <div class="chat-channel-row">
                          <button class="chat-menu-item chat-channel-open" type="button" onClick={() => activateTarget(channel)}>
                            {channel}
                          </button>
                          <Show when={!confirmedChannels().includes(channel)}>
                            <span class="quiet-note">Joining…</span>
                          </Show>
                          <button class="chat-leave-button" type="button" aria-label={`Leave ${channel}`} onClick={() => leaveChannel(channel)}>
                            Leave
                          </button>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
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
                    Open / join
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
            when={visibleMessages().length > 0}
            fallback={<p class="chat-empty">{emptyMessage()}</p>}
          >
            <ul class="chat-messages">
              <For each={visibleMessages()}>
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
            disabled={status() !== "connected" || !draft().trim() || !canSend()}
          >
            Send
          </button>
        </form>
      </Show>
    </section>
  );
}
