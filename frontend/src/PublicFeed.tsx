import { For, Show, createEffect, createSignal } from "solid-js";
import EntryImages from "./EntryImages";
import { ApiError } from "./lib/api";
import type { ApiClient, PublicPost } from "./lib/api";

type Props = {
  api: ApiClient;
  onOpen: (id: string) => void;
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "network_error") return "Could not reach the public feed. Check your connection.";
    if (error.code === "rate_limited") return "Too many requests. Wait a moment and try again.";
  }
  return "The public feed could not be loaded right now.";
}

/** Signed-out landing feed. It only calls the unauthenticated public-list API. */
export default function PublicFeed(props: Props) {
  const [posts, setPosts] = createSignal<PublicPost[]>([]);
  const [nextCursor, setNextCursor] = createSignal<string | null>(null);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  let request = 0;

  const fillLivingPage = async (
    client: ApiClient,
    cursor: string | null,
    existing: PublicPost[],
  ) => {
    let added: PublicPost[] = [];
    let next = cursor;
    let hops = 0;
    do {
      const result = await client.listPublicPosts({
        limit: 20,
        ...(next ? { cursor: next } : {}),
      });
      added = [...added, ...result.items];
      next = result.nextCursor;
      hops += 1;
    } while (added.length === 0 && next && hops < 8);
    return { items: [...existing, ...added], nextCursor: next };
  };

  const loadFirst = async (client: ApiClient) => {
    const requestId = ++request;
    setLoading(true);
    setError(null);
    try {
      const result = await fillLivingPage(client, null, []);
      if (requestId !== request) return;
      setPosts(result.items);
      setNextCursor(result.nextCursor);
    } catch (reason) {
      if (requestId !== request) return;
      if (posts().length === 0) {
        setNextCursor(null);
      }
      setError(errorMessage(reason));
    } finally {
      if (requestId === request) setLoading(false);
    }
  };

  createEffect(
    () => props.api,
    (client) => {
      void loadFirst(client);
    },
  );

  const loadMore = async () => {
    const cursor = nextCursor();
    if (!cursor || loading()) return;
    const requestId = ++request;
    setLoading(true);
    setError(null);
    try {
      const result = await fillLivingPage(props.api, cursor, posts());
      if (requestId !== request) return;
      setPosts(result.items);
      setNextCursor(result.nextCursor);
    } catch (reason) {
      if (requestId === request) setError(errorMessage(reason));
    } finally {
      if (requestId === request) setLoading(false);
    }
  };

  return (
    <section class="public-feed" aria-labelledby="public-feed-title">
      <div class="public-feed-head">
        <div>
          <div class="eyebrow"><span class="eyebrow-dot" /> Shared publicly</div>
          <h2 id="public-feed-title">Public posts</h2>
        </div>
        <button class="link-button" type="button" disabled={loading()} onClick={() => void loadFirst(props.api)}>
          {loading() ? "Loading…" : "Refresh"}
        </button>
      </div>

      <Show when={error()}>
        {(message) => <p class="error-note" role="alert">{message()}</p>}
      </Show>
      <Show when={loading() && posts().length === 0 && !error()}>
        <p class="status-note" role="status">Loading posts…</p>
      </Show>
      <Show when={!loading() && posts().length === 0 && !error() && !nextCursor()}>
        <p class="status-note" role="status">No public posts yet. Check back soon.</p>
      </Show>
      <ul class="public-feed-list">
        <For each={posts()}>
          {(post) => (
            <li>
              <article class="public-feed-card">
                <div class="entry-item-head">
                  <h3>{post.title}</h3>
                  <time class="quiet-note" datetime={post.published_at}>
                    {formatDate(post.published_at)}
                  </time>
                </div>
                <p class="public-feed-body">{post.body}</p>
                <EntryImages
                  api={props.api}
                  entryId={post.id}
                  attachments={post.attachments}
                  kind="public"
                  alt={post.title}
                />
                <div class="entry-item-foot">
                  <div class="entry-badges">
                    <Show when={post.author_label}>
                      <span class="entry-author quiet-note">by {post.author_label}</span>
                    </Show>
                    <Show when={post.mood}><span class="entry-mood">{post.mood}</span></Show>
                  </div>
                  <button class="link-button" type="button" onClick={() => props.onOpen(post.id)}>
                    Open post →
                  </button>
                </div>
              </article>
            </li>
          )}
        </For>
      </ul>
      <Show when={loading() && posts().length > 0}>
        <p class="status-note" role="status">Loading more posts…</p>
      </Show>
      <Show when={nextCursor()}>
        <button class="secondary-button compact-button" type="button" disabled={loading()} onClick={() => void loadMore()}>
          Load more
        </button>
      </Show>
    </section>
  );
}
