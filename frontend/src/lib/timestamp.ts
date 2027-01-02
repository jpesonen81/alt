import { format, formatDistanceStrict } from "date-fns";

/**
 * Format a timestamp for diary entry display.
 *
 * - Less than 1 hour ago: relative time ("45 sec ago", "12 min ago")
 * - Same day but >= 1 hour old: time only ("14:30")
 * - Different day: date and time ("Jan 2, 14:30")
 */
export function formatEntryTimestamp(value: string, now: Date = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  const diffMs = now.getTime() - date.getTime();
  const diffMinutes = Math.floor(diffMs / 60_000);

  // Less than 1 hour: relative time via date-fns
  if (diffMinutes < 60) {
    return formatDistanceStrict(date, now, { addSuffix: true });
  }

  // Same day: show time only
  const isSameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (isSameDay) {
    return format(date, "HH:mm");
  }

  // Different day: date and time
  return format(date, "MMM d, HH:mm");
}
