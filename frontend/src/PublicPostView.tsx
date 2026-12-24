import { Match, Show, Switch, createEffect, createSignal, onSettled } from "solid-js";
import EntryImages from "./EntryImages";
import { ApiError } from "./lib/api";
import type { ApiClient, PublicPost } from "./lib/api";

type Props = {
  api: ApiClient;
  id: string;
  refreshKey?: number;
  onHome: () => void;
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

/** Standalone view for a shared public post (/p/:id). No sign-in required. */
export default function PublicPostView(props: Props) {
  const [post, setPost] = createSignal<PublicPost | null>(null);
  const [postError, setPostError] = createSignal<unknown>(null);
  const [postLoading, setPostLoading] = createSignal(true);
  let postRequest = 0;
  let loadedId: string | null = null;

  createEffect(
    () => ({ id: props.id, api: props.api, refreshKey: props.refreshKey ?? 0 }),
    ({ id, api }) => {
      const requestId = ++postRequest;
      if (loadedId !== id) {
        setPost(null);
        loadedId = id;
      }
      setPostLoading(true);
      setPostError(null);
      void api.getPublicPost(id).then(
        (next) => {
          if (requestId !== postRequest) return;
          setPost(next);
          setPostLoading(false);
        },
        (error: unknown) => {
          if (requestId !== postRequest) return;
          setPost(null);
          setPostError(error);
          setPostLoading(false);
        },
      );
    },
  );

  onSettled(() => {
    let meta = document.querySelector('meta[name="robots"]');
    if (!meta) {
      meta = document.createElement("meta");
      meta.setAttribute("name", "robots");
      document.head.append(meta);
    }
    meta.setAttribute("content", "noindex, nofollow");
  });

  const errorMessage = () =>
    postError() instanceof ApiError && (postError() as ApiError).code === "not_found"
      ? "This post is no longer public or does not exist."
      : "This post could not be loaded right now.";

  return (
    <main class="page-shell">
      <header class="wordmark" aria-label="munjuttu home">
        <span class="wordmark-mark" aria-hidden="true">
          m
        </span>
        <span>munjuttu</span>
      </header>

      <section class="auth-card public-card" aria-labelledby="post-title" aria-live="polite">
        <div class="eyebrow">
          <span class="eyebrow-dot" />
          A shared thought
        </div>

        <Switch
          fallback={
            postLoading() && !post() ? (
              <p class="status-note" role="status">Loading post…</p>
            ) : null
          }
        >
          <Match when={postError()}>
            <p class="error-note" role="alert">{errorMessage()}</p>
          </Match>
          <Match when={post()}>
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
          </Match>
        </Switch>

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
