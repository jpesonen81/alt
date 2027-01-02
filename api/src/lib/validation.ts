import { AppError } from "./errors";
import {
  DEFAULT_ENTRY_LIST_LIMIT,
  MAX_ENTRY_BODY_LENGTH,
  MAX_ENTRY_LIST_LIMIT,
  MAX_ENTRY_MOOD_LENGTH,
  MAX_ENTRY_TITLE_LENGTH,
} from "./entryLimits";

export type EntryVisibility = "private" | "public";

export type EntryCreateInput = {
  title: string;
  body: string;
  mood?: string | null;
  visibility?: EntryVisibility;
  showAuthor?: boolean;
};

export type EntryUpdateInput = Partial<EntryCreateInput>;

const ENTRY_FIELDS: readonly string[] = ["title", "body", "mood", "visibility", "showAuthor"];

function validationError(message: string, field?: string): AppError {
  return new AppError(400, "validation_error", message, field ? { field } : undefined);
}

function expectObject(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw validationError("Request body must be a JSON object.");
  }
  return value as Record<string, unknown>;
}

function assertAllowedFields(input: Record<string, unknown>): void {
  const unexpected = Object.keys(input).filter((key) => !ENTRY_FIELDS.includes(key));
  if (unexpected.length > 0) {
    throw validationError(`Unexpected field${unexpected.length === 1 ? "" : "s"}: ${unexpected.join(", ")}.`);
  }
}

function hasOwn(input: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(input, key);
}

function requiredText(value: unknown, field: "title" | "body"): string {
  if (typeof value !== "string" || value.trim() === "") {
    throw validationError(`${field} must be a non-empty string.`, field);
  }
  const maxLength = field === "title" ? MAX_ENTRY_TITLE_LENGTH : MAX_ENTRY_BODY_LENGTH;
  if (value.length > maxLength) {
    throw validationError(`${field} must be at most ${maxLength} characters.`, field);
  }
  return value;
}

function optionalVisibility(value: unknown): EntryVisibility {
  if (value === "private" || value === "public") return value;
  throw validationError('visibility must be "private" or "public".', "visibility");
}

function optionalBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw validationError(`${field} must be a boolean.`, field);
  }
  return value;
}

function optionalMood(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") {
    throw validationError("mood must be a string or null.", "mood");
  }
  if (value.length > MAX_ENTRY_MOOD_LENGTH) {
    throw validationError(`mood must be at most ${MAX_ENTRY_MOOD_LENGTH} characters.`, "mood");
  }
  return value;
}

export function parseEntryCreateInput(value: unknown): EntryCreateInput {
  const input = expectObject(value);
  assertAllowedFields(input);

  const result: EntryCreateInput = {
    title: requiredText(input.title, "title"),
    body: requiredText(input.body, "body"),
  };
  if (hasOwn(input, "mood")) result.mood = optionalMood(input.mood);
  if (hasOwn(input, "visibility")) result.visibility = optionalVisibility(input.visibility);
  if (hasOwn(input, "showAuthor")) result.showAuthor = optionalBoolean(input.showAuthor, "showAuthor");
  if (result.showAuthor && result.visibility !== "public") {
    throw validationError("showAuthor is only available for public entries.", "showAuthor");
  }
  return result;
}

export function parseEntryUpdateInput(value: unknown): EntryUpdateInput {
  const input = expectObject(value);
  assertAllowedFields(input);
  if (Object.keys(input).length === 0) {
    throw validationError("At least one entry field is required.");
  }

  const result: EntryUpdateInput = {};
  if (hasOwn(input, "title")) result.title = requiredText(input.title, "title");
  if (hasOwn(input, "body")) result.body = requiredText(input.body, "body");
  if (hasOwn(input, "mood")) result.mood = optionalMood(input.mood);
  if (hasOwn(input, "visibility")) result.visibility = optionalVisibility(input.visibility);
  if (hasOwn(input, "showAuthor")) result.showAuthor = optionalBoolean(input.showAuthor, "showAuthor");
  return result;
}

export function parseEntryListLimit(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_ENTRY_LIST_LIMIT;
  if (!/^\d+$/.test(raw)) {
    throw validationError("limit must be a positive integer.", "limit");
  }

  const limit = Number(raw);
  if (limit < 1 || limit > MAX_ENTRY_LIST_LIMIT) {
    throw validationError(`limit must be between 1 and ${MAX_ENTRY_LIST_LIMIT}.`, "limit");
  }
  return limit;
}
