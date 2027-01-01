import { For, Show, createEffect, createSignal } from "solid-js";
import type { ApiClient } from "./lib/api";

type Props = {
  api: ApiClient;
  entryId: string;
  attachments: { id: string }[];
  kind: "owner" | "friend" | "public";
  alt: string;
  identity?: string;
};

const ownerObjectUrls = new Map<string, string>();
const ownerObjectUrlReferences = new Map<string, number>();

function ownerCacheKey(
  kind: "owner" | "friend",
  identity: string,
  entryId: string,
  attachmentId: string,
): string {
  return JSON.stringify([kind, identity, entryId, attachmentId]);
}

function releaseOwnerObjectUrl(key: string): void {
  const references = (ownerObjectUrlReferences.get(key) ?? 1) - 1;
  if (references > 0) {
    ownerObjectUrlReferences.set(key, references);
    return;
  }
  const src = ownerObjectUrls.get(key);
  if (src) URL.revokeObjectURL(src);
  ownerObjectUrls.delete(key);
  ownerObjectUrlReferences.delete(key);
}

export default function EntryImages(props: Props) {
  const [sources, setSources] = createSignal<string[]>([]);

  createEffect(
    () => ({
      api: props.api,
      entryId: props.entryId,
      ids: props.attachments.map((item) => item.id),
      kind: props.kind,
      identity: props.identity ?? "",
    }),
    ({ api, entryId, ids, kind, identity }) => {
      let cancelled = false;
      const acquiredKeys = new Set<string>();
      const uniqueIds = [...new Set(ids)];
      setSources([]);

      const retain = (key: string, src: string) => {
        ownerObjectUrls.set(key, src);
        ownerObjectUrlReferences.set(key, 1);
        acquiredKeys.add(key);
      };

      void (async () => {
        const next: string[] = [];
        const authenticatedKind = kind === "public" ? null : kind;
        for (const id of uniqueIds) {
          if (cancelled) return;
          try {
            if (authenticatedKind) {
              const key = ownerCacheKey(authenticatedKind, identity, entryId, id);
              const cached = ownerObjectUrls.get(key);
              if (cached) {
                ownerObjectUrlReferences.set(key, (ownerObjectUrlReferences.get(key) ?? 0) + 1);
                acquiredKeys.add(key);
                next.push(cached);
                continue;
              }
              const src = authenticatedKind === "friend"
                ? await api.getFriendAttachmentObjectUrl(entryId, id)
                : await api.getOwnerAttachmentObjectUrl(entryId, id);
              if (cancelled) {
                URL.revokeObjectURL(src);
                return;
              }
              const existing = ownerObjectUrls.get(key);
              if (existing) {
                URL.revokeObjectURL(src);
                ownerObjectUrlReferences.set(key, (ownerObjectUrlReferences.get(key) ?? 0) + 1);
                acquiredKeys.add(key);
                next.push(existing);
              } else {
                retain(key, src);
                next.push(src);
              }
            } else {
              const src = await api.getPublicAttachmentSrc(entryId, id);
              if (cancelled) return;
              next.push(src);
            }
          } catch {
            if (cancelled) return;
            // Skip a missing image rather than failing the whole entry.
          }
        }
        if (!cancelled) setSources(next);
      })();

      return () => {
        cancelled = true;
        for (const key of acquiredKeys) releaseOwnerObjectUrl(key);
        acquiredKeys.clear();
      };
    },
  );

  return (
    <Show when={sources().length > 0}>
      <ul class="entry-images">
        <For each={sources()}>
          {(src, index) => (
            <li>
              <img src={src} alt={`${props.alt} image ${index() + 1}`} />
            </li>
          )}
        </For>
      </ul>
    </Show>
  );
}
