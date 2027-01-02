import { AppError } from "./errors";
import { hashToken } from "./guestToken";
import type { EntryCreateInput } from "./validation";

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function parseEntryIdempotencyKey(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const key = raw.trim();
  if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
    throw new AppError(
      400,
      "validation_error",
      "Idempotency-Key must be 1-128 letters, digits, dots, underscores, or hyphens.",
      { field: "idempotencyKey" },
    );
  }
  return key;
}

/** Hash the owner and client key together; the raw key never reaches storage. */
export async function hashEntryIdempotencyKey(principalId: string, key: string): Promise<string> {
  return hashToken(`${principalId}\0${key}`);
}

/** Fingerprint the exact create fields so a reused key cannot replay a different request. */
export async function hashEntryCreateRequest(input: EntryCreateInput): Promise<string> {
  return hashToken(
    JSON.stringify({
      title: input.title,
      body: input.body,
      mood: input.mood ?? null,
      visibility: input.visibility ?? "private",
      showAuthor: input.showAuthor ?? false,
    }),
  );
}
