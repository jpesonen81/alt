import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import { ApiError } from "./lib/api";
import type { ApiClient, FriendPrincipal } from "./lib/api";

type Props = {
  api: ApiClient;
  open: boolean;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
};

function errorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) return "Could not update friends right now.";
  switch (error.code) {
    case "validation_error":
      return "Choose a valid username.";
    case "not_found":
      return "That username or grant could not be found.";
    case "conflict":
      return "That change conflicts with an existing grant.";
    case "unauthorized":
      return "Your session expired. Sign in again.";
    case "rate_limited":
      return "Too many attempts. Wait a moment and try again.";
    case "network_error":
      return "Could not reach the diary. Check your connection and try again.";
    default:
      return "Could not update friends right now.";
  }
}

export default function FriendsDialog(props: Props) {
  let dialog: HTMLDialogElement | undefined;
  const [outgoing, setOutgoing] = createSignal<FriendPrincipal[]>([]);
  const [incoming, setIncoming] = createSignal<FriendPrincipal[]>([]);
  const [username, setUsername] = createSignal("");
  const [loading, setLoading] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  let loadGeneration = 0;
  let mutationGeneration = 0;

  const load = async (client: ApiClient = props.api) => {
    if (!props.open) return;
    const generation = ++loadGeneration;
    setLoading(true);
    setError(null);
    try {
      const result = await client.listFriends();
      if (generation !== loadGeneration || client !== props.api || !props.open) return;
      setOutgoing(result.outgoing);
      setIncoming(result.incoming);
      setLoaded(true);
    } catch (reason) {
      if (generation === loadGeneration && client === props.api && props.open) {
        setLoaded(false);
        setError(errorMessage(reason));
      }
    } finally {
      if (generation === loadGeneration && client === props.api && props.open) {
        setLoading(false);
      }
    }
  };

  createEffect(
    () => [props.open, props.api] as const,
    ([open, client]) => {
      loadGeneration += 1;
      mutationGeneration += 1;
      setOutgoing([]);
      setIncoming([]);
      setUsername("");
      setLoading(false);
      setLoaded(false);
      setBusy(false);
      setError(null);
      queueMicrotask(() => {
        const node = dialog;
        if (!node) return;
        if (open && !node.open) node.showModal();
        if (!open && node.open) node.close();
      });
      if (open) void load(client);
    },
  );

  onCleanup(() => {
    loadGeneration += 1;
    mutationGeneration += 1;
    if (dialog?.open) dialog.close();
  });

  const changed = async () => {
    await load();
    await props.onChanged();
  };

  const grant = async (event: SubmitEvent) => {
    event.preventDefault();
    if (busy()) return;
    const client = props.api;
    const generation = ++mutationGeneration;
    setBusy(true);
    setError(null);
    try {
      await client.grantFriend(username());
      if (generation !== mutationGeneration || client !== props.api || !props.open) return;
      setUsername("");
      await changed();
    } catch (reason) {
      if (generation === mutationGeneration && client === props.api && props.open) {
        setError(errorMessage(reason));
      }
    } finally {
      if (generation === mutationGeneration) setBusy(false);
    }
  };

  const revoke = async (friend: FriendPrincipal) => {
    if (busy()) return;
    const client = props.api;
    const generation = ++mutationGeneration;
    setBusy(true);
    setError(null);
    try {
      await client.revokeFriend(friend.username);
      if (generation !== mutationGeneration || client !== props.api || !props.open) return;
      await changed();
    } catch (reason) {
      if (generation === mutationGeneration && client === props.api && props.open) {
        setError(errorMessage(reason));
      }
    } finally {
      if (generation === mutationGeneration) setBusy(false);
    }
  };

  return (
    <dialog
      ref={dialog}
      class="credentials-dialog friends-dialog"
      aria-labelledby="friends-title"
      aria-describedby="friends-description"
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      onClose={() => {
        if (props.open) props.onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <Show when={props.open}>
        <div class="credentials-panel">
          <div class="credentials-head">
            <h2 id="friends-title">Friends</h2>
            <button class="link-button" type="button" onClick={props.onClose}>
              Close
            </button>
          </div>
          <p id="friends-description" class="intro">
            Grants are one-way. Adding someone lets them read your non-public posts; it does not give you theirs.
          </p>

          <form class="auth-form friends-form" onSubmit={(event) => void grant(event)}>
            <label for="friend-username">Add by username</label>
            <input
              id="friend-username"
              name="username"
              type="text"
              autocomplete="off"
              required
              minlength={3}
              maxlength={32}
              value={username()}
              onInput={(event) => setUsername(event.currentTarget.value)}
            />
            <button class="primary-button" type="submit" disabled={busy()}>
              {busy() ? "Working…" : "Grant access"}
            </button>
          </form>

          <Show when={error()}>
            <p class="error-note" role="alert">{error()}</p>
          </Show>
          <Show when={error() && !loaded() && !loading()}>
            <button class="secondary-button compact-button" type="button" onClick={() => void load()}>
              Try again
            </button>
          </Show>
          <Show when={loading()}>
            <p class="status-note" role="status">Loading friends…</p>
          </Show>

          <section class="friend-section" aria-labelledby="outgoing-friends-title">
            <h3 id="outgoing-friends-title">People you granted</h3>
            <p class="quiet-note">They can read your non-public posts.</p>
            <Show
              when={loaded()}
              fallback={
                <Show when={!loading()}>
                  <p class="quiet-note">Friends could not be loaded.</p>
                </Show>
              }
            >
              <Show
                when={outgoing().length > 0}
                fallback={<p class="quiet-note">No outgoing grants.</p>}
              >
                <ul class="friend-list">
                  <For each={outgoing()}>
                    {(friend) => (
                      <li>
                        <span>{friend.username}</span>
                        <button
                          class="link-button danger-link"
                          type="button"
                          disabled={busy()}
                          onClick={() => void revoke(friend)}
                        >
                          Remove
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </Show>
          </section>

          <section class="friend-section" aria-labelledby="incoming-friends-title">
            <h3 id="incoming-friends-title">People who granted you</h3>
            <p class="quiet-note">Their non-public posts appear in your Own feed.</p>
            <Show
              when={loaded()}
              fallback={
                <Show when={!loading()}>
                  <p class="quiet-note">Friends could not be loaded.</p>
                </Show>
              }
            >
              <Show
                when={incoming().length > 0}
                fallback={<p class="quiet-note">No incoming grants.</p>}
              >
                <ul class="friend-list">
                  <For each={incoming()}>
                    {(friend) => <li><span>{friend.username}</span></li>}
                  </For>
                </ul>
              </Show>
            </Show>
          </section>
        </div>
      </Show>
    </dialog>
  );
}
