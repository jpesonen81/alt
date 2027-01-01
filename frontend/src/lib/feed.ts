import type { Entry, PublicPost } from "./api";

/** A row in the signed-in diary feed. */
export type FeedItem =
  | { kind: "entry"; entry: Entry }
  | { kind: "post"; post: PublicPost };

function shuffled<T>(items: T[], random: () => number): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = Math.floor(random() * (index + 1));
    [result[index], result[other]] = [result[other]!, result[index]!];
  }
  return result;
}

/** Stable identity for a feed row, used to key list rendering. */
export function feedItemId(item: FeedItem): string {
  return item.kind === "entry" ? item.entry.id : item.post.id;
}

/** Sort public posts newest first, with id as the deterministic tie-breaker. */
export function comparePublicPosts(left: PublicPost, right: PublicPost): number {
  return right.published_at.localeCompare(left.published_at) || right.id.localeCompare(left.id);
}

/** Remove repeated entry rows by id while keeping the first occurrence in order. */
export function dedupeEntriesById(entries: Entry[]): Entry[] {
  const seen = new Set<string>();
  return entries.filter((entry) => {
    if (seen.has(entry.id)) return false;
    seen.add(entry.id);
    return true;
  });
}

/** Own entries plus non-public entries from incoming friend grants, newest first. */
export function makeOwnFeedItems(ownEntries: Entry[], friendEntries: Entry[]): FeedItem[] {
  const seen = new Set<string>();
  const items: FeedItem[] = [];
  for (const entry of [...ownEntries, ...friendEntries]) {
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    items.push({ kind: "entry", entry });
  }
  return items.sort((left, right) => {
    if (left.kind !== "entry" || right.kind !== "entry") return 0;
    const dateOrder = right.entry.created_at.localeCompare(left.entry.created_at);
    return dateOrder || right.entry.id.localeCompare(left.entry.id);
  });
}

/**
 * Combine the global public collection with the signed-in owner's entries.
 * Own entries replace their public API counterparts. New owner rows are
 * inserted at random positions; pass `previous` to keep already-shown rows
 * in place across live updates and Load more. A refresh omits `previous`
 * so old writing can resurface without duplicating rows.
 * `entries` must be owner-scoped: private own entries are rendered only to
 * their owner, while every other row comes from the sanitized public collection.
 */
export function makeSignedInFeedItems(
  entries: Entry[],
  posts: PublicPost[],
  random: () => number = Math.random,
  previous: FeedItem[] = [],
  priorityPostIds: readonly string[] = [],
): FeedItem[] {
  const uniqueEntries = dedupeEntriesById(entries);
  const ownIds = new Set(uniqueEntries.map((entry) => entry.id));
  const entryById = new Map(uniqueEntries.map((entry) => [entry.id, entry]));
  const postById = new Map(
    posts.filter((post) => !ownIds.has(post.id)).map((post) => [post.id, post]),
  );

  const kept: FeedItem[] = [];
  const seen = new Set<string>();
  for (const item of previous) {
    if (item.kind === "entry") {
      const entry = entryById.get(item.entry.id);
      if (!entry) continue;
      kept.push({ kind: "entry", entry });
      seen.add(entry.id);
      continue;
    }
    const post = postById.get(item.post.id);
    if (!post) continue;
    kept.push({ kind: "post", post });
    seen.add(post.id);
  }

  const unseenPosts = posts.filter((post) => !ownIds.has(post.id) && !seen.has(post.id));
  const priority = new Set(priorityPostIds);
  const priorityPosts = unseenPosts.filter((post) => priority.has(post.id));
  const items: FeedItem[] = [...kept];
  if (priorityPosts.length > 0) {
    if (!items.some((item) => item.kind === "post")) {
      items.unshift(...priorityPosts.map((post) => ({ kind: "post" as const, post })));
    } else {
      for (const post of priorityPosts) {
        const item: FeedItem = { kind: "post", post };
        const index = items.findIndex((existing) =>
          existing.kind === "post" && comparePublicPosts(post, existing.post) < 0,
        );
        if (index >= 0) items.splice(index, 0, item);
        else items.push(item);
      }
    }
  }
  items.push(
    ...unseenPosts
      .filter((post) => !priority.has(post.id))
      .map((post) => ({ kind: "post" as const, post })),
  );

  for (const entry of shuffled(uniqueEntries.filter((entry) => !seen.has(entry.id)), random)) {
    const index = Math.max(0, Math.min(items.length, Math.floor(random() * (items.length + 1))));
    items.splice(index, 0, { kind: "entry", entry });
  }
  return items;
}
