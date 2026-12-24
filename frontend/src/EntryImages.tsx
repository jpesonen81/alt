import { For, Show, createEffect, createSignal, onCleanup } from "solid-js";
import type { ApiClient } from "./lib/api";

type Props = {
  api: ApiClient;
  entryId: string;
  attachments: { id: string }[];
  kind: "owner" | "public";
  alt: string;
};

export default function EntryImages(props: Props) {
  const [sources, setSources] = createSignal<string[]>([]);

  createEffect(() => {
    const api = props.api;
    const entryId = props.entryId;
    const ids = props.attachments.map((item) => item.id);
    const kind = props.kind;
    let cancelled = false;
    const created: string[] = [];

    void (async () => {
      const next: string[] = [];
      for (const id of ids) {
        try {
          const src =
            kind === "owner"
              ? await api.getOwnerAttachmentObjectUrl(entryId, id)
              : await api.getPublicAttachmentSrc(entryId, id);
          if (src.startsWith("blob:")) created.push(src);
          next.push(src);
        } catch {
          // Skip a missing image rather than failing the whole entry.
        }
      }
      if (cancelled) {
        for (const src of created) URL.revokeObjectURL(src);
        return;
      }
      setSources(next);
    })();

    onCleanup(() => {
      cancelled = true;
      for (const src of created) URL.revokeObjectURL(src);
    });
  });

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
