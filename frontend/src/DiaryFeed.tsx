import { For, Match, Show, Switch, createEffect, createMemo, createSignal } from "solid-js";
import FeedCard from "./FeedCard";
import { ApiError } from "./lib/api";
import type { ApiClient, Entry, PublicPost } from "./lib/api";
import { feedItemId, makeOwnFeedItems, makeSignedInFeedItems, type FeedItem } from "./lib/feed";

type Feed = "own" | "public";

type Props = {
  api: ApiClient;
  feed: Feed;
  identity: string;
  entries: Entry[];
  entriesLoading: boolean;
  entriesLoadingMore: boolean;
  entriesError: ApiError | null;
  entryNextCursor: string | null;
  onLoadMoreEntries: () => void;
  friendEntries: Entry[];
  friendEntriesLoading: boolean;
  friendEntriesLoadingMore: boolean;
  friendEntriesError: ApiError | null;
  friendNextCursor: string | null;
  onLoadMoreFriends: () => void;
  refreshKey: number;
  publicPostPatch?: { id: string; generation: number } | null;
  saving: boolean;
  deletingIds: string[];
  onEdit: (entry: Entry) => void;
  onDelete: (entry: Entry) => void;
  onShare: (entry: Entry) => void;
};

function publicErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.code === "network_error") return "Could not reach the public feed. Check your connection.";
    if (error.code === "rate_limited") return "Too many requests. Wait a moment and try again.";
  }
  return "The public feed could not be loaded right now.";
}

function entriesErrorMessage(error: ApiError): string {
  if (error.code === "network_error") return "Could not reach the diary. Check your connection.";
  if (error.code === "unauthorized") return "Your session is missing or expired. Sign in again.";
  return "Your posts could not be loaded right now.";
}

/** Signed-in feed: own entries on demand, or public posts with random owner flashbacks. */
export default function DiaryFeed(props: Props) {
  const [posts, setPosts] = createSignal<PublicPost[]>([]);
  const [nextCursor, setNextCursor] = createSignal<string | null>(null);
  const [publicLoading, setPublicLoading] = createSignal(true);
  const [publicError, setPublicError] = createSignal<string | null>(null);
  const [items, setItems] = createSignal<FeedItem[]>([]);
  let request = 0;
  let resetLayout = true;
  let previousItems: FeedItem[] = [];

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
    const byId = new Map<string, PublicPost>();
    for (const post of [...existing, ...added]) {
      if (!byId.has(post.id)) byId.set(post.id, post);
    }
    return { items: [...byId.values()], nextCursor: next };
  };

  const loadFirst = async (client: ApiClient) => {
    const requestId = ++request;
    setPublicLoading(true);
    setPublicError(null);
    try {
      const result = await fillLivingPage(client, null, []);
      if (requestId !== request) return;
      resetLayout = true;
      setPosts(result.items);
      setNextCursor(result.nextCursor);
    } catch (reason) {
      if (requestId !== request) return;
      resetLayout = true;
      setPosts([]);
      setNextCursor(null);
      setPublicError(publicErrorMessage(reason));
    } finally {
      if (requestId === request) setPublicLoading(false);
    }
  };

  createEffect(
    () => [props.api, props.feed, props.identity, props.refreshKey] as const,
    ([client, feed]) => {
      if (feed !== "public") {
        request += 1;
        resetLayout = true;
        setPosts([]);
        setNextCursor(null);
        setPublicLoading(false);
        return;
      }
      void loadFirst(client);
    },
  );

  const requestedPatches = new Map<string, number>();
  let patchEpoch = 0;

  createEffect(
    () => ({ api: props.api, identity: props.identity, feed: props.feed }),
    () => {
      patchEpoch += 1;
      requestedPatches.clear();
    },
  );

  createEffect(
    () => ({
      patch: props.publicPostPatch,
      feed: props.feed,
      client: props.api,
      identity: props.identity,
    }),
    ({ patch, feed, client, identity }) => {
      if (!patch || feed !== "public") return;
      const epoch = patchEpoch;
      const generation = patch.generation;
      requestedPatches.set(patch.id, generation);
      void (async () => {
        const isFresh = () =>
          epoch === patchEpoch &&
          props.feed === "public" &&
          props.api === client &&
          props.identity === identity &&
          requestedPatches.get(patch.id) === generation;
        try {
          const updated = await client.getPublicPost(patch.id);
          if (!isFresh()) return;
          setPosts((current) => {
            const index = current.findIndex((post) => post.id === patch.id);
            if (index === -1) {
              return [...current, updated].sort((left, right) =>
                right.published_at.localeCompare(left.published_at) || right.id.localeCompare(left.id),
              );
            }
            const next = [...current];
            next[index] = updated;
            return next;
          });
        } catch (reason) {
          if (!isFresh()) return;
          if (reason instanceof ApiError && reason.code === "not_found") {
            setPosts((current) => current.filter((post) => post.id !== patch.id));
          }
        }
      })();
    },
  );

  createEffect(
    () => ({ feed: props.feed, entries: props.entries, friendEntries: props.friendEntries, loaded: posts() }),
    ({ feed, entries, friendEntries, loaded }) => {
      if (feed === "own") {
        previousItems = makeOwnFeedItems(entries, friendEntries);
        setItems(previousItems);
        return;
      }
      const previous = resetLayout ? [] : previousItems;
      previousItems = makeSignedInFeedItems(entries, loaded, Math.random, previous);
      resetLayout = false;
      setItems(previousItems);
    },
  );

  const loadMore = async () => {
    const cursor = nextCursor();
    if (!cursor || publicLoading() || props.feed !== "public") return;
    const requestId = ++request;
    setPublicLoading(true);
    setPublicError(null);
    try {
      const result = await fillLivingPage(props.api, cursor, posts());
      if (requestId !== request) return;
      setPosts(result.items);
      setNextCursor(result.nextCursor);
    } catch (reason) {
      if (requestId === request) setPublicError(publicErrorMessage(reason));
    } finally {
      if (requestId === request) setPublicLoading(false);
    }
  };

  const error = createMemo(() => {
    if (props.feed === "own") {
      const reason = props.entriesError ?? props.friendEntriesError;
      return reason ? entriesErrorMessage(reason) : null;
    }
    return publicError() ?? (props.entriesError ? entriesErrorMessage(props.entriesError) : null);
  });
  const loading = createMemo(() =>
    props.feed === "own"
      ? props.entriesLoading || props.entriesLoadingMore || props.friendEntriesLoading || props.friendEntriesLoadingMore
      : publicLoading() || props.entriesLoading,
  );
  const emptyMessage = createMemo(() => {
    if (props.feed === "public") {
      return nextCursor() ? null : "No public posts yet. Mark one Public, or write a new one.";
    }
    return props.entryNextCursor || props.friendNextCursor
      ? null
      : "No posts yet. Tap + to write one.";
  });

  return (
    <div>
      <Show when={error()}>
        {(message) => <p class="error-note" role="alert">{message()}</p>}
      </Show>

      <Switch
        fallback={
          <Show when={!error() && (loading() || emptyMessage())}>
            <p class="status-note" role="status">
              {loading() ? "Loading posts…" : emptyMessage()}
            </p>
          </Show>
        }
      >
        <Match when={items().length > 0}>
          <ul class="entry-list">
            <For each={items()} keyed={feedItemId}>
              {(item) => (
                <li>
                  <FeedCard
                    id={`entry-${feedItemId(item())}`}
                    item={item()}
                    api={props.api}
                    identity={props.identity}
                    saving={props.saving}
                    deleting={props.deletingIds.includes(feedItemId(item()))}
                    onEdit={props.onEdit}
                    onDelete={props.onDelete}
                    onShare={props.onShare}
                  />
                </li>
              )}
            </For>
          </ul>
        </Match>
      </Switch>

      <Show when={props.feed === "own" && props.entriesLoadingMore && items().length > 0}>
        <p class="status-note" role="status">Loading more posts…</p>
      </Show>
      <Show when={props.feed === "own" && props.friendEntriesLoadingMore && items().length > 0}>
        <p class="status-note" role="status">Loading more friends…</p>
      </Show>
      <Show when={props.feed === "public" && publicLoading() && items().length > 0}>
        <p class="status-note" role="status">Loading more posts…</p>
      </Show>
      <Show when={props.feed === "own" && props.entryNextCursor}>
        <button
          class="secondary-button compact-button"
          type="button"
          disabled={props.entriesLoading || props.entriesLoadingMore}
          onClick={props.onLoadMoreEntries}
        >
          {props.entriesLoadingMore ? "Loading more posts…" : "Load more posts"}
        </button>
      </Show>
      <Show when={props.feed === "own" && props.friendNextCursor}>
        <button
          class="secondary-button compact-button"
          type="button"
          disabled={props.friendEntriesLoading || props.friendEntriesLoadingMore}
          onClick={props.onLoadMoreFriends}
        >
          {props.friendEntriesLoadingMore ? "Loading more friends…" : "Load more friends"}
        </button>
      </Show>
      <Show when={props.feed === "public" && nextCursor()}>
        <button
          class="secondary-button compact-button"
          type="button"
          disabled={publicLoading()}
          onClick={() => void loadMore()}
        >
          Load more
        </button>
      </Show>
    </div>
  );
}
