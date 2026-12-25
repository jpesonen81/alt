import { Show, createEffect, onCleanup } from "solid-js";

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

  createEffect(
    () => props.credentials,
    (credentials) => {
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
                <dd><code>{credentials().username}</code></dd>
              </div>
              <div>
                <dt>Password</dt>
                <dd><code>{credentials().password}</code></dd>
              </div>
            </dl>
            <button class="secondary-button compact-button" type="button" onClick={props.onClose}>
              I saved them
            </button>
          </div>
        )}
      </Show>
    </dialog>
  );
}
