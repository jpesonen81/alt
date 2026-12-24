import { For, Show, createEffect, createSignal } from "solid-js";
import type { ApiClient } from "./lib/api";

type Props = {
  api: ApiClient;
  entryId: string;
  attachments: { id: string }[];
  kind: "owner" | "public";
  alt: string;
};

const ownerObjectUrls = new Map<string, string>();

function ownerCacheKey(entryId: string, attachmentId: string): string {
  return `${entryId}:${attachmentId}`;
}

export default function EntryImages(props: Props) {
  const [sources, setSources] = createSignal<string[]>([]);

  createEffect(
    () => ({
      api: props.api,
      entryId: props.entryId,
      ids: props.attachments.map((item) => item.id),
      kind: props.kind,
    }),
    ({ api, entryId, ids, kind }) => {
      let cancelled = false;

      void (async () => {
        const next: string[] = [];
        const liveKeys = new Set(ids.map((id) => ownerCacheKey(entryId, id)));
        if (kind === "owner") {
          for (const [key, src] of ownerObjectUrls) {
            if (key.startsWith(`${entryId}:`) && !liveKeys.has(key)) {
              URL.revokeObjectURL(src);
              ownerObjectUrls.delete(key);
            }
          }
        }
        for (const id of ids) {
          try {
            if (kind === "owner") {
              const key = ownerCacheKey(entryId, id);
              const cached = ownerObjectUrls.get(key);
              if (cached) {
                next.push(cached);
                continue;
              }
              const src = await api.getOwnerAttachmentObjectUrl(entryId, id);
              ownerObjectUrls.set(key, src);
              next.push(src);
            } else {
              next.push(await api.getPublicAttachmentSrc(entryId, id));
            }
          } catch {
            // Skip a missing image rather than failing the whole entry.
          }
        }
        if (cancelled) return;
        setSources(next);
      })();

      return () => {
        cancelled = true;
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
