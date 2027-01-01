import { For, Show, createEffect, createMemo, createSignal } from "solid-js";
import type { ApiClient } from "./lib/api";

type Props = {
  api: ApiClient;
  entryId: string;
  attachments: { id: string }[];
  kind: "owner" | "friend" | "public";
  alt: string;
  identity?: string;
};

const OBJECT_URL_TTL_MS = 5 * 60_000;
const MAX_CACHED_OBJECT_URLS = 120;

const ownerObjectUrls = new Map<string, string>();
const ownerObjectUrlReferences = new Map<string, number>();
const ownerObjectUrlExpiry = new Map<string, number>();

function ownerCacheKey(
  kind: "owner" | "friend",
  identity: string,
  entryId: string,
  attachmentId: string,
): string {
  return JSON.stringify([kind, identity, entryId, attachmentId]);
}

function pruneExpiredObjectUrls(now: number): void {
  for (const [key, expiresAt] of ownerObjectUrlExpiry) {
    if (!ownerObjectUrls.has(key)) {
      ownerObjectUrlExpiry.delete(key);
      continue;
    }
    if (expiresAt > now || (ownerObjectUrlReferences.get(key) ?? 0) > 0) continue;
    const src = ownerObjectUrls.get(key);
    if (src) URL.revokeObjectURL(src);
    ownerObjectUrls.delete(key);
    ownerObjectUrlExpiry.delete(key);
  }
  if (ownerObjectUrls.size <= MAX_CACHED_OBJECT_URLS) return;
  for (const [key] of ownerObjectUrls) {
    if (ownerObjectUrls.size <= MAX_CACHED_OBJECT_URLS) break;
    if ((ownerObjectUrlReferences.get(key) ?? 0) > 0) continue;
    const src = ownerObjectUrls.get(key);
    if (src) URL.revokeObjectURL(src);
    ownerObjectUrls.delete(key);
    ownerObjectUrlExpiry.delete(key);
  }
}

function acquireCachedObjectUrl(key: string, now: number): string | null {
  const src = ownerObjectUrls.get(key);
  if (!src) return null;
  const expiresAt = ownerObjectUrlExpiry.get(key) ?? 0;
  if (expiresAt <= now && (ownerObjectUrlReferences.get(key) ?? 0) === 0) {
    URL.revokeObjectURL(src);
    ownerObjectUrls.delete(key);
    ownerObjectUrlExpiry.delete(key);
    return null;
  }
  ownerObjectUrlReferences.set(key, (ownerObjectUrlReferences.get(key) ?? 0) + 1);
  ownerObjectUrlExpiry.set(key, now + OBJECT_URL_TTL_MS);
  return src;
}

function retainObjectUrl(key: string, src: string, now: number): void {
  ownerObjectUrls.set(key, src);
  ownerObjectUrlReferences.set(key, 1);
  ownerObjectUrlExpiry.set(key, now + OBJECT_URL_TTL_MS);
}

function releaseObjectUrl(key: string): void {
  const references = (ownerObjectUrlReferences.get(key) ?? 1) - 1;
  if (references > 0) {
    ownerObjectUrlReferences.set(key, references);
    ownerObjectUrlExpiry.set(key, Date.now() + OBJECT_URL_TTL_MS);
    return;
  }
  ownerObjectUrlReferences.delete(key);
  ownerObjectUrlExpiry.set(key, Date.now() + OBJECT_URL_TTL_MS);
}

export default function EntryImages(props: Props) {
  const [sources, setSources] = createSignal<string[]>([]);
  const idsKey = createMemo(
    () => [...new Set(props.attachments.map((item) => item.id))].join("\u0000"),
  );

  createEffect(
    () => ({
      api: props.api,
      entryId: props.entryId,
      idsKey: idsKey(),
      kind: props.kind,
      identity: props.identity ?? "",
    }),
    ({ api, entryId, idsKey, kind, identity }) => {
      let cancelled = false;
      const acquiredKeys = new Map<string, string>();
      const publicBlobUrls = new Set<string>();
      const uniqueIds = idsKey ? idsKey.split("\u0000") : [];
      setSources([]);

      const now = Date.now();
      pruneExpiredObjectUrls(now);

      const loadOne = async (attachmentId: string): Promise<string | null> => {
        try {
          if (kind === "public") {
            const src = await api.getPublicAttachmentSrc(entryId, attachmentId);
            if (cancelled) {
              if (src.startsWith("blob:")) URL.revokeObjectURL(src);
              return null;
            }
            if (src.startsWith("blob:")) publicBlobUrls.add(src);
            return src;
          }

          const key = ownerCacheKey(kind, identity, entryId, attachmentId);
          const cached = acquireCachedObjectUrl(key, Date.now());
          if (cached) {
            acquiredKeys.set(key, cached);
            return cached;
          }
          const src = kind === "friend"
            ? await api.getFriendAttachmentObjectUrl(entryId, attachmentId)
            : await api.getOwnerAttachmentObjectUrl(entryId, attachmentId);
          if (cancelled) {
            URL.revokeObjectURL(src);
            return null;
          }
          const existing = acquireCachedObjectUrl(key, Date.now());
          if (existing) {
            URL.revokeObjectURL(src);
            acquiredKeys.set(key, existing);
            return existing;
          }
          retainObjectUrl(key, src, Date.now());
          pruneExpiredObjectUrls(Date.now());
          acquiredKeys.set(key, src);
          return src;
        } catch {
          if (cancelled) return null;
          // Skip a missing image rather than failing the whole entry.
          return null;
        }
      };

      void (async () => {
        const loaded = await Promise.all(uniqueIds.map((id) => loadOne(id)));
        if (cancelled) return;
        setSources(loaded.filter((src): src is string => Boolean(src)));
      })();

      return () => {
        cancelled = true;
        for (const key of [...acquiredKeys.keys()]) releaseObjectUrl(key);
        acquiredKeys.clear();
        for (const src of publicBlobUrls) URL.revokeObjectURL(src);
        publicBlobUrls.clear();
      };
    },
  );

  return (
    <Show when={sources().length > 0}>
      <ul class="entry-images">
        <For each={sources()}>
          {(src, index) => (
            <li>
              <img
                src={src}
                alt={`${props.alt} image ${index() + 1}`}
                loading="lazy"
                decoding="async"
              />
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
