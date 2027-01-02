import { createSignal, onCleanup } from "solid-js";
import { formatEntryTimestamp } from "./lib/timestamp";

const REFRESH_INTERVAL_MS = 30_000;

/**
 * Reactive timestamp that updates periodically so relative times
 * (e.g. "5 minutes ago") stay current while the element is mounted.
 */
export default function Timestamp(props: {
  value: string;
  class?: string;
  datetime?: string;
}) {
  const [now, setNow] = createSignal(new Date());

  const id = setInterval(() => setNow(new Date()), REFRESH_INTERVAL_MS);
  onCleanup(() => clearInterval(id));

  return (
    <time class={props.class} datetime={props.datetime ?? props.value}>
      {formatEntryTimestamp(props.value, now())}
    </time>
  );
}
