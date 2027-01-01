import { AppError } from "./errors";

export type EntryCursor = {
  createdAt: string;
  id: string;
};

export function entryCursor(entry: EntryCursor): EntryCursor {
  return { createdAt: entry.createdAt, id: entry.id };
}

export function encodeEntryCursor(cursor: EntryCursor): string {
  return btoa(JSON.stringify(cursor))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function decodeEntryCursor(raw: string | undefined): EntryCursor | undefined {
  if (raw === undefined) return undefined;
  try {
    const base64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const value = JSON.parse(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "="))) as unknown;
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      throw new Error("Invalid cursor");
    }
    const record = value as Record<string, unknown>;
    if (
      typeof record.createdAt !== "string" ||
      record.createdAt.length === 0 ||
      typeof record.id !== "string" ||
      record.id.length === 0
    ) {
      throw new Error("Invalid cursor");
    }
    return { createdAt: record.createdAt, id: record.id };
  } catch {
    throw new AppError(400, "validation_error", "Invalid cursor.", { field: "cursor" });
  }
}
