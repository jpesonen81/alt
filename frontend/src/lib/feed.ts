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

/**
 * Combine the global public collection with the signed-in owner's entries.
 * Own entries replace their public API counterparts and are inserted at random
 * positions, so a refresh can resurface old writing without duplicating rows.
 * `entries` must be owner-scoped: private own entries are rendered only to their
 * owner, while every other row comes from the sanitized public collection.
 */
export function makeSignedInFeedItems(
  entries: Entry[],
  posts: PublicPost[],
  random: () => number = Math.random,
): FeedItem[] {
  const ownIds = new Set(entries.map((entry) => entry.id));
  const items: FeedItem[] = posts
    .filter((post) => !ownIds.has(post.id))
    .map((post) => ({ kind: "post", post }));

  for (const entry of shuffled(entries, random)) {
    const index = Math.max(0, Math.min(items.length, Math.floor(random() * (items.length + 1))));
    items.splice(index, 0, { kind: "entry", entry });
  }
  return items;
}
