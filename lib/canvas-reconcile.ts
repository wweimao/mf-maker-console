/** A network read must not freeze the local version used to decide whether to restore. */
export async function readCanvasForReconcile<T>(read: () => Promise<T>, currentSnapshot: () => string, cancelled: () => boolean) {
  const remote = await read();
  if (cancelled()) return null;
  return { remote, localSnapshot: currentSnapshot() };
}
