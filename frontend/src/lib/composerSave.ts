export type ComposerSaveSnapshot = {
  requestId: number;
  identity: string | null;
  entryId: string | null;
  idempotencyKey: string | null;
  files: File[];
  removals: string[];
};

export function snapshotComposerSave(input: {
  requestId: number;
  identity: string | null;
  entryId: string | null;
  idempotencyKey?: string | null;
  files: File[];
  removals?: string[];
}): ComposerSaveSnapshot {
  return {
    requestId: input.requestId,
    identity: input.identity,
    entryId: input.entryId,
    idempotencyKey: input.idempotencyKey ?? null,
    files: input.files.slice(),
    removals: (input.removals ?? []).slice(),
  };
}

export function composerSaveIsCurrent(
  snapshot: Pick<ComposerSaveSnapshot, "requestId" | "identity" | "entryId">,
  current: { requestId: number; identity: string | null; editingId: string | null },
): boolean {
  if (snapshot.requestId !== current.requestId) return false;
  if (snapshot.identity !== current.identity) return false;
  if (snapshot.entryId) return current.editingId === snapshot.entryId;
  return current.editingId === null;
}

export type ComposerCreateFields = {
  title: string;
  body: string;
  mood: string | null;
  visibility: string;
  showAuthor?: boolean;
};

/** Reuse a key for identical create fields, including after editing and reverting. */
export function composerCreateIdempotencyKey(
  keys: Map<string, string>,
  fields: ComposerCreateFields,
  generate: () => string,
): string {
  const fingerprint = JSON.stringify({
    title: fields.title,
    body: fields.body,
    mood: fields.mood,
    visibility: fields.visibility,
    showAuthor: fields.showAuthor ?? false,
  });
  const existing = keys.get(fingerprint);
  if (existing) return existing;
  const key = generate();
  keys.set(fingerprint, key);
  return key;
}
