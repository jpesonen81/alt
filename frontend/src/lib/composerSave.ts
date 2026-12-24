export type ComposerSaveSnapshot = {
  requestId: number;
  identity: string | null;
  entryId: string | null;
  files: File[];
  removals: string[];
};

export function snapshotComposerSave(input: {
  requestId: number;
  identity: string | null;
  entryId: string | null;
  files: File[];
  removals?: string[];
}): ComposerSaveSnapshot {
  return {
    requestId: input.requestId,
    identity: input.identity,
    entryId: input.entryId,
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
