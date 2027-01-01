import { Match, Show, Switch } from "solid-js";
import EntryImages from "./EntryImages";
import type { ApiClient, Entry, PublicPost } from "./lib/api";
import type { FeedItem } from "./lib/feed";

type Props = {
  id: string;
  item: FeedItem;
  api: ApiClient;
  identity: string;
  saving: boolean;
  onEdit: (entry: Entry) => void;
  onDelete: (entry: Entry) => void;
  onShare: (entry: Entry) => void;
  onOpen: (id: string) => void;
};

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function EntryCard(props: {
  entry: Entry;
  api: ApiClient;
  identity: string;
  saving: boolean;
  onEdit: (entry: Entry) => void;
  onDelete: (entry: Entry) => void;
  onShare: (entry: Entry) => void;
  onOpen: (id: string) => void;
}) {
  return (
    <>
      <div class="entry-item-head">
        <span class="entry-title">{props.entry.title}</span>
        <time class="quiet-note" datetime={props.entry.created_at}>
          {formatDate(props.entry.created_at)}
        </time>
      </div>
      <p class={props.entry.authorUsername ? "friend-entry-body" : "entry-preview"}>{props.entry.body}</p>
      <EntryImages
        api={props.api}
        entryId={props.entry.id}
        attachments={props.entry.attachments}
        kind={props.entry.authorUsername ? "friend" : "owner"}
        alt={props.entry.title}
        identity={props.identity}
      />
      <div class="entry-item-foot">
        <div class="entry-badges">
          <Show when={props.entry.authorUsername}>
            <span class="entry-author quiet-note">by {props.entry.authorUsername}</span>
          </Show>
          <span class={`visibility-badge ${props.entry.visibility}`}>
            {props.entry.visibility === "public" ? "Public" : props.entry.authorUsername ? "Friend" : "Own"}
          </span>
          <Show when={props.entry.mood}>
            <span class="entry-mood">{props.entry.mood}</span>
          </Show>
        </div>
        <div class="entry-actions">
          <Show when={props.entry.visibility === "public"}>
            <button class="link-button" type="button" onClick={() => props.onShare(props.entry)}>
              Share
            </button>
            <button
              class="link-button"
              type="button"
              onClick={() => props.onOpen(props.entry.id)}
            >
              View
            </button>
          </Show>
          <Show when={!props.entry.authorUsername}>
            <button
              class="link-button"
              type="button"
              disabled={props.saving}
              onClick={() => props.onEdit(props.entry)}
            >
              Edit
            </button>
            <button
              class="link-button danger-link"
              type="button"
              onClick={() => props.onDelete(props.entry)}
            >
              Delete
            </button>
          </Show>
        </div>
      </div>
    </>
  );
}

function PublicCard(props: { post: PublicPost; api: ApiClient; onOpen: (id: string) => void }) {
  return (
    <>
      <div class="entry-item-head">
        <span class="entry-title">{props.post.title}</span>
        <time class="quiet-note" datetime={props.post.published_at}>
          {formatDate(props.post.published_at)}
        </time>
      </div>
      <p class="public-feed-body">{props.post.body}</p>
      <EntryImages
        api={props.api}
        entryId={props.post.id}
        attachments={props.post.attachments}
        kind="public"
        alt={props.post.title}
      />
      <div class="entry-item-foot">
        <div class="entry-badges">
          <Show when={props.post.author_label}>
            <span class="entry-author quiet-note">by {props.post.author_label}</span>
          </Show>
          <Show when={props.post.mood}>
            <span class="entry-mood">{props.post.mood}</span>
          </Show>
        </div>
        <button class="link-button" type="button" onClick={() => props.onOpen(props.post.id)}>
          Open post →
        </button>
      </div>
    </>
  );
}

/** Render either an owner-scoped entry or a sanitized public post. */
export default function FeedCard(props: Props) {
  const entry = () => props.item.kind === "entry" ? props.item.entry : null;
  const post = () => props.item.kind === "post" ? props.item.post : null;

  return (
    <article class="entry-item" id={props.id} tabindex={-1}>
      <Switch>
        <Match when={entry()}>
          {(entry) => (
            <EntryCard
              entry={entry()}
              api={props.api}
              identity={props.identity}
              saving={props.saving}
              onEdit={props.onEdit}
              onDelete={props.onDelete}
              onShare={props.onShare}
              onOpen={props.onOpen}
            />
          )}
        </Match>
        <Match when={post()}>
          {(post) => <PublicCard post={post()} api={props.api} onOpen={props.onOpen} />}
        </Match>
      </Switch>
    </article>
  );
}
