const USERNAME_PATTERN = /^[a-z][a-z0-9_-]{2,31}$/;

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidUsername(value: string): boolean {
  return USERNAME_PATTERN.test(value);
}

export function sanitizeUsernameSource(value: string | null | undefined): string | null {
  if (!value) return null;
  const local = value.split("@")[0] ?? value;
  const stripped = local
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[^a-z]+/, "")
    .replace(/[_-]+$/, "");
  if (!stripped) return null;
  const clipped = stripped.slice(0, 32);
  return isValidUsername(clipped) ? clipped : null;
}

export function recommendLinkedUsername(input: {
  username?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
}): string {
  const fullName = [input.firstName, input.lastName].filter(Boolean).join("");
  return (
    sanitizeUsernameSource(input.username) ??
    sanitizeUsernameSource(fullName) ??
    sanitizeUsernameSource(input.email) ??
    ""
  );
}

export function remainingStreetLabel(expiresAt: string | null | undefined, now = Date.now()): string | null {
  if (!expiresAt) return null;
  const remaining = Date.parse(expiresAt) - now;
  if (!Number.isFinite(remaining)) return null;
  if (remaining <= 0) return "This street name has reached the end of its week.";
  const days = Math.max(1, Math.ceil(remaining / (24 * 60 * 60 * 1000)));
  return days === 1 ? "1 day left on this street name." : `${days} days left on this street name.`;
}
