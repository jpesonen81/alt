import { Show, createEffect, createSignal, onCleanup } from "solid-js";

export type RevealedCredentials = {
  username: string;
  password: string;
};

type CredentialsDialogProps = {
  credentials: RevealedCredentials | null;
  onClose: () => void;
};

export default function CredentialsDialog(props: CredentialsDialogProps) {
  let dialog: HTMLDialogElement | undefined;
  const [copied, setCopied] = createSignal<"username" | "password" | null>(null);
  const [copyError, setCopyError] = createSignal<string | null>(null);

  createEffect(
    () => props.credentials,
    (credentials) => {
      setCopied(null);
      setCopyError(null);
      queueMicrotask(() => {
        const node = dialog;
        if (!node) return;
        if (credentials && !node.open) node.showModal();
        if (!credentials && node.open) node.close();
      });
    },
  );

  onCleanup(() => {
    if (dialog?.open) dialog.close();
  });

  const copyValue = async (field: "username" | "password", value: string) => {
    setCopyError(null);
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) {
      setCopied(null);
      setCopyError("Clipboard is unavailable. Select the text and copy it manually.");
      return;
    }
    try {
      await clipboard.writeText(value);
      setCopied(field);
    } catch {
      setCopied(null);
      setCopyError("Could not copy. Select the text and copy it manually.");
    }
  };

  return (
    <dialog
      ref={dialog}
      class="credentials-dialog"
      aria-labelledby="credentials-title"
      aria-describedby="credentials-description"
      onCancel={(event) => {
        event.preventDefault();
        props.onClose();
      }}
      onClose={() => {
        if (props.credentials) props.onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) props.onClose();
      }}
    >
      <Show when={props.credentials}>
        {(credentials) => (
          <div class="credentials-panel">
            <div class="credentials-head">
              <h2 id="credentials-title">Write these down</h2>
              <button class="link-button" type="button" onClick={props.onClose}>
                Close
              </button>
            </div>
            <p id="credentials-description" class="intro">
              This password is shown once. Save it before closing.
            </p>
            <dl class="credential-list">
              <div>
                <dt>Nickname</dt>
                <dd>
                  <code>{credentials().username}</code>
                  <button
                    class="link-button credential-copy"
                    type="button"
                    onClick={() => void copyValue("username", credentials().username)}
                  >
                    {copied() === "username" ? "Copied" : "Copy"}
                  </button>
                </dd>
              </div>
              <div>
                <dt>Password</dt>
                <dd>
                  <code>{credentials().password}</code>
                  <button
                    class="link-button credential-copy"
                    type="button"
                    onClick={() => void copyValue("password", credentials().password)}
                  >
                    {copied() === "password" ? "Copied" : "Copy"}
                  </button>
                </dd>
              </div>
            </dl>
            <Show when={copyError()}>
              {(message) => <p class="error-note" role="alert">{message()}</p>}
            </Show>
            <Show when={copied()}>
              <p class="status-note" role="status">
                Copied {copied() === "username" ? "nickname" : "password"} to the clipboard.
              </p>
            </Show>
            <button class="secondary-button compact-button" type="button" onClick={props.onClose}>
              I saved them
            </button>
          </div>
        )}
      </Show>
    </dialog>
  );
}
