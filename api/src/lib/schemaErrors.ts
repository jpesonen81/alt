export function isMissingSchemaError(error: unknown): boolean {
  const messages = collectErrorMessages(error).join(" ").toLowerCase();
  return messages.includes("no such table") || messages.includes("no such column");
}

export function isUniqueConstraintError(error: unknown): boolean {
  return collectErrorMessages(error).some((message) => message.includes("UNIQUE constraint failed"));
}

function collectErrorMessages(error: unknown, into: string[] = []): string[] {
  if (error instanceof Error) {
    into.push(error.message);
    if (error.cause !== undefined) collectErrorMessages(error.cause, into);
  } else if (typeof error === "string") {
    into.push(error);
  }
  return into;
}
