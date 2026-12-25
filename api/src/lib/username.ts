const USERNAME_PATTERN = /^[a-z][a-z0-9_-]{2,31}$/;
const RESERVED_USERNAMES = new Set(["anonymous"]);
const ADJECTIVES = [
  "amber", "brisk", "calm", "dusk", "ember", "faint", "gentle", "hazy",
  "ivory", "jolly", "keen", "lucky", "misty", "noble", "olive", "pale",
  "quiet", "rapid", "soft", "tidal", "umber", "vivid", "warm", "young",
] as const;
const NOUNS = [
  "brook", "cedar", "dove", "elm", "finch", "grove", "heron", "iris",
  "jay", "kite", "lark", "mink", "newt", "otter", "pine", "quail",
  "reed", "swan", "tern", "vine", "wren", "yarn", "zenith", "asp",
] as const;

export function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidUsername(value: string): boolean {
  return USERNAME_PATTERN.test(value) && !RESERVED_USERNAMES.has(value);
}

/** Turn an email local-part, given name, or GitHub handle into a candidate username. */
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
}): string | null {
  const fullName = [input.firstName, input.lastName].filter(Boolean).join("");
  return (
    sanitizeUsernameSource(input.username) ??
    sanitizeUsernameSource(fullName) ??
    sanitizeUsernameSource(input.email)
  );
}

function pick<T extends readonly string[]>(list: T, bytes: Uint8Array, index: number): T[number] {
  return list[bytes[index]! % list.length]!;
}

export function generateStreetUsername(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const n = (bytes[2]! << 8) + bytes[3]!;
  return `${pick(ADJECTIVES, bytes, 0)}-${pick(NOUNS, bytes, 1)}-${n % 90 + 10}`;
}

export function nextUsernameCandidate(base: string, attempt: number): string {
  if (attempt <= 0) return base;
  const suffix = `-${attempt + 1}`;
  const clipped = base.slice(0, Math.max(3, 32 - suffix.length));
  const candidate = `${clipped}${suffix}`;
  return isValidUsername(candidate) ? candidate : generateStreetUsername();
}
