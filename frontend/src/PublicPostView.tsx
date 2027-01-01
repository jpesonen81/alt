import { Show, createEffect, createSignal, onSettled } from "solid-js";
import EntryImages from "./EntryImages";
import { ApiError } from "./lib/api";
import type { ApiClient, PublicPost } from "./lib/api";

type Props = {
  api: ApiClient;
  id: string;
  refreshKey?: number;
  onHome: () => void;
};

const DEFAULT_TITLE = "munjuttu — your private diary";

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.code === "not_found";
}

/** Standalone view for a shared public post (/p/:id). No sign-in required. */
export default function PublicPostView(props: Props) {
  const [post, setPost] = createSignal<PublicPost | null>(null);
  const [postError, setPostError] = createSignal<unknown>(null);
  const [postLoading, setPostLoading] = createSignal(true);
  let postRequest = 0;
  let loadedId: string | null = null;
  let previousTitle = DEFAULT_TITLE;

  createEffect(
    () => ({ id: props.id, api: props.api, refreshKey: props.refreshKey ?? 0 }),
    ({ id, api }) => {
      const requestId = ++postRequest;
      if (loadedId !== id) {
        setPost(null);
        loadedId = id;
        document.title = DEFAULT_TITLE;
      }
      setPostLoading(true);
      setPostError(null);
      void api.getPublicPost(id).then(
        (next) => {
          if (requestId !== postRequest) return;
          setPost(next);
          setPostError(null);
          setPostLoading(false);
          document.title = `${next.title} — munjuttu`;
        },
        (error: unknown) => {
          if (requestId !== postRequest) return;
          if (isNotFound(error)) setPost(null);
          setPostError(error);
          setPostLoading(false);
        },
      );
    },
  );

  onSettled(() => {
    previousTitle = document.title;
    let meta = document.querySelector('meta[name="robots"]');
    const existingContent = meta?.getAttribute("content") ?? null;
    const created = !meta;
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "robots");
      document.head.append(meta);
    }
    meta.setAttribute("content", "noindex, nofollow");
    return () => {
      document.title = previousTitle;
      if (created) meta?.remove();
      else if (existingContent === null) meta?.removeAttribute("content");
      else meta?.setAttribute("content", existingContent);
    };
  });

  const fatalError = () => {
    const error = postError();
    return Boolean(error && (isNotFound(error) || !post()));
  };
  const errorMessage = () =>
    isNotFound(postError())
      ? "This post is no longer public or does not exist."
      : "This post could not be loaded right now.";

  return (
    <main class="page-shell">
      <section class="auth-card public-card" aria-labelledby="post-title" aria-busy={postLoading() ? "true" : undefined}>
        <div class="eyebrow">
          <span class="eyebrow-dot" />
          A shared thought
        </div>

        <Show when={fatalError()}>
          <p class="error-note" role="alert">{errorMessage()}</p>
        </Show>
        <Show when={postLoading() && !post()}>
          <p class="status-note" role="status">Loading post…</p>
        </Show>
        <Show when={post()}>
          {(item) => (
            <div class="public-body">
              <h1 id="post-title">{item().title}</h1>
              <p class="intro public-meta">
                <time datetime={item().published_at}>{formatDate(item().published_at)}</time>
                <Show when={item().author_label}>
                  {" · "}{item().author_label}
                </Show>
              </p>
              <p class="public-text">{item().body}</p>
              <EntryImages
                api={props.api}
                entryId={item().id}
                attachments={item().attachments}
                kind="public"
                alt={item().title}
              />
              <Show when={item().mood}>
                <span class="entry-mood">{item().mood}</span>
              </Show>
            </div>
          )}
        </Show>
        <Show when={postError() && post() && !isNotFound(postError())}>
          <p class="error-note" role="alert">
            This post could not be refreshed right now. Showing the last loaded version.
          </p>
        </Show>

        <button class="link-button back-link" type="button" onClick={props.onHome}>
          ← Back to Munjuttu
        </button>
      </section>

      <footer class="page-footer">
        <span>Private by nature.</span>
        <span>Take your time.</span>
      </footer>
    </main>
  );
}
