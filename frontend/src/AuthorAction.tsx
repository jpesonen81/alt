import { Show, createContext, createSignal, createUniqueId, useContext } from "solid-js";
import type { ParentProps } from "solid-js";
import { ApiError } from "./lib/api";
import type { FriendListResponse } from "./lib/api";
import { isValidUsername } from "./lib/username";

export type FriendshipStatus = "idle" | "loading" | "ready" | "error";

export type AuthorActions = {
  currentUsername: () => string | null;
  canManage: () => boolean;
  relationships: () => FriendListResponse | null;
  relationshipStatus: () => FriendshipStatus;
  refresh: () => Promise<boolean>;
  grant: (username: string) => Promise<boolean>;
  revoke: (username: string) => Promise<boolean>;
};

const AuthorActionsContext = createContext<AuthorActions | null>(null);

export function AuthorActionsProvider(
  props: ParentProps<{ value: AuthorActions }>,
) {
  return (
    <AuthorActionsContext value={props.value}>
      {props.children}
    </AuthorActionsContext>
  );
}

function actionError(error: unknown): string {
  if (!(error instanceof ApiError)) return "Could not update access. Try again.";
  switch (error.code) {
    case "not_found": return "That account is no longer available.";
    case "unauthorized": return "Your session expired. Sign in again.";
    case "rate_limited": return "Too many attempts. Wait a moment and try again.";
    case "network_error": return "Could not reach the diary. Check your connection and try again.";
    default: return "Could not update access. Try again.";
  }
}

type Props = {
  username?: string | null;
  own?: boolean;
  prefix?: string;
};

export default function AuthorAction(props: Props) {
  const actions = useContext(AuthorActionsContext);
  const id = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);

  const username = () => props.own ? actions?.currentUsername() : props.username;
  const validUsername = () => {
    const name = username();
    return typeof name === "string" && isValidUsername(name) ? name : null;
  };
  const isSelf = () =>
    Boolean(
      props.own ||
      (validUsername() && actions?.currentUsername()?.toLowerCase() === validUsername()?.toLowerCase()),
    );
  const relationships = () => actions?.relationships();
  const outgoing = () =>
    Boolean(relationships()?.outgoing.some((friend) => friend.username.toLowerCase() === validUsername()?.toLowerCase()));
  const incoming = () =>
    Boolean(relationships()?.incoming.some((friend) => friend.username.toLowerCase() === validUsername()?.toLowerCase()));

  const perform = async (operation: "grant" | "revoke") => {
    const name = validUsername();
    if (!actions || !name || busy()) return;
    setBusy(true);
    setError(null);
    try {
      const refreshed = await actions[operation](name);
      if (!refreshed) {
        setError(
          operation === "grant"
            ? "Access was granted, but its status could not refresh. Try again."
            : "Access was revoked, but its status could not refresh. Try again.",
        );
        return;
      }
      setOpen(false);
    } catch (reason) {
      setError(actionError(reason));
    } finally {
      setBusy(false);
    }
  };

  const label = () => {
    const name = validUsername();
    if (name) return `${props.prefix ?? "by "}${name}`;
    return props.username ? `${props.prefix ?? "by "}${props.username}` : "";
  };

  return (
    <Show when={label()}>
      <span class="author-action">
        <Show
          when={actions?.canManage() && validUsername() && !isSelf()}
          fallback={<span class="entry-author quiet-note">{label()}</span>}
        >
          <button
            class="author-action-trigger"
            type="button"
            aria-expanded={open() ? "true" : "false"}
            aria-controls={`author-action-${id}`}
            onClick={() => {
              setOpen((current) => !current);
              setError(null);
            }}
          >
            {label()}
          </button>
          <Show when={open()}>
            <div
              id={`author-action-${id}`}
              class="author-action-panel"
              role="group"
              aria-label={`Access to @${validUsername()}`}
            >
              <Show
                when={actions?.relationshipStatus() === "ready"}
                fallback={
                  <div>
                    <p class="quiet-note">
                      {actions?.relationshipStatus() === "loading"
                        ? "Checking access…"
                        : "Friend access could not be checked."}
                    </p>
                    <Show when={actions?.relationshipStatus() === "error"}>
                      <button class="link-button" type="button" onClick={() => void actions?.refresh()}>
                        Try again
                      </button>
                    </Show>
                  </div>
                }
              >
                <Show when={outgoing()}>
                  <p class="quiet-note">
                    @{validUsername()} can read all your current and future non-public posts because you granted access.
                  </p>
                  <button
                    class="link-button danger-link"
                    type="button"
                    disabled={busy()}
                    onClick={() => void perform("revoke")}
                  >
                    {busy() ? "Updating…" : "Revoke their access"}
                  </button>
                </Show>
                <Show when={!outgoing()}>
                  <p class="quiet-note">
                    Granting access lets @{validUsername()} read all your current and future non-public posts.
                    {" "}
                    <Show
                      when={incoming()}
                      fallback={<>You can read theirs only if they grant you access too.</>}
                    >
                      @{validUsername()} already grants you access to their non-public posts. That is separate from this grant.
                    </Show>
                  </p>
                  <button
                    class="secondary-button compact-button"
                    type="button"
                    disabled={busy()}
                    onClick={() => void perform("grant")}
                  >
                    {busy() ? "Granting…" : `Let @${validUsername()} read my posts`}
                  </button>
                </Show>
                <Show when={outgoing() && incoming()}>
                  <p class="quiet-note">@{validUsername()} has granted you access to their non-public posts.</p>
                </Show>
              </Show>
              <Show when={error()}>
                {(message) => <p class="error-note" role="alert">{message()}</p>}
              </Show>
            </div>
          </Show>
        </Show>
      </span>
    </Show>
  );
}
