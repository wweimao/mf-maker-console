/**
 * React Flow can expand a parent while processing a child's ResizeObserver
 * notification. Apply the entire measurement batch (including parent positions)
 * in the next animation frame, outside the browser's resize delivery phase.
 * Ordinary edits flush older measurements first so a queued position cannot
 * overwrite a newer drag, selection or deletion.
 */
export function createCanvasChangeQueue<T extends { type: string }>(
  apply: (changes: T[]) => void,
  requestFrame: (callback: () => void) => number,
  cancelFrame: (handle: number) => void,
) {
  let frame: number | null = null;
  let pending: T[] = [];

  function flush() {
    if (frame !== null) cancelFrame(frame);
    frame = null;
    const changes = pending;
    pending = [];
    if (changes.length) apply(changes);
  }

  return {
    push(this: void, changes: T[]) {
      if (!changes.length) return;
      if (changes.some((change) => change.type === 'dimensions')) {
        pending.push(...changes);
        if (frame === null) frame = requestFrame(flush);
      } else {
        flush();
        apply(changes);
      }
    },
    cancel(this: void) {
      if (frame !== null) cancelFrame(frame);
      frame = null;
      pending = [];
    },
  };
}
