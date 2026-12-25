const USERNAME_PATTERN = /^[a-z][a-z0-9_-]{2,31}$/;
const RESERVED_USERNAMES = new Set(["anonymous"]);

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidUsername(value: string): boolean {
  return USERNAME_PATTERN.test(value) && !RESERVED_USERNAMES.has(value);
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

export function generateDisposableUsername(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const value = ((bytes[2]! << 8) + bytes[3]!) % 900000 + 100000;
  return `user-${value}`;
}

export function generateDisposablePassword(): string {
  const bytes = new Uint8Array(18);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function remainingStreetLabel(expiresAt: string | null | undefined, now = Date.now()): string | null {
  if (!expiresAt) return null;
  const remaining = Date.parse(expiresAt) - now;
  if (!Number.isFinite(remaining)) return null;
  if (remaining <= 0) return "This nickname has reached the end of its week.";
  const days = Math.max(1, Math.ceil(remaining / (24 * 60 * 60 * 1000)));
  return days === 1 ? "1 day left on this nickname." : `${days} days left on this nickname.`;
}
