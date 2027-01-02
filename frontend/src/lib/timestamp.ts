import { format, formatDistanceStrict } from "date-fns";

/**
 * Format a timestamp for diary entry display.
 *
 * - Future dates (clock skew): show absolute time/date
 * - Less than 1 hour ago: relative time ("45 sec ago", "12 min ago")
 * - Same day but >= 1 hour old: time only ("14:30")
 * - Different day, same year: date and time ("Jan 2, 14:30")
 * - Different year: full date and time ("Jan 2, 2026, 14:30")
 */
export function formatEntryTimestamp(value: string, now: Date = new Date()): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;

  const diffMs = now.getTime() - date.getTime();

  // Future dates (clock skew): show absolute time instead of countdown
  if (diffMs < 0) {
    const isSameDay =
      date.getFullYear() === now.getFullYear() &&
      date.getMonth() === now.getMonth() &&
      date.getDate() === now.getDate();
    if (isSameDay) return format(date, "HH:mm");
    return format(date, "MMM d, HH:mm");
  }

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

  // Different year: include year
  if (date.getFullYear() !== now.getFullYear()) {
    return format(date, "MMM d, yyyy, HH:mm");
  }

  // Different day, same year: date and time
  return format(date, "MMM d, HH:mm");
}
