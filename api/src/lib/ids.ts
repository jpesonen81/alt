export function createEntryId(): string {
  return crypto.randomUUID();
}

export function createAttachmentId(): string {
  return crypto.randomUUID();
}

export function createPrincipalId(): string {
  return crypto.randomUUID();
}

export function createIdentityId(): string {
  return crypto.randomUUID();
}

export function createSessionId(): string {
  return crypto.randomUUID();
}

export function createRelationshipId(): string {
  return crypto.randomUUID();
}

export function isoTimestamp(): string {
  return new Date().toISOString();
}
