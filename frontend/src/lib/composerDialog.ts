export type ComposerDialogRect = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

export function isComposerBackdropClick(
  event: {
    target: EventTarget | null;
    currentTarget: EventTarget | null;
    clientX: number;
    clientY: number;
  },
  rect: ComposerDialogRect,
): boolean {
  if (event.target !== event.currentTarget) return false;
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}
