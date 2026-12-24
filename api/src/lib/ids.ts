export function createEntryId(): string {
  return crypto.randomUUID();
}

export function isoTimestamp(): string {
  return new Date().toISOString();
}
