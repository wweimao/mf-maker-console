/** One observer for all previews, rather than one observer/scroll handler per node. */
export function createMediaVisibilityRegistry(factory: (notify: (entries: Array<{ target: Element; isIntersecting: boolean }>) => void) => { observe: (target: Element) => void; unobserve: (target: Element) => void; disconnect: () => void }) {
  const listeners = new Map<Element, (visible: boolean) => void>();
  let observer: ReturnType<typeof factory> | undefined;
  return (target: Element, update: (visible: boolean) => void) => {
    observer ??= factory(entries => { for (const entry of entries) listeners.get(entry.target)?.(entry.isIntersecting); });
    listeners.set(target, update); observer.observe(target);
    return () => { if (listeners.get(target) !== update) return; listeners.delete(target); observer?.unobserve(target); if (!listeners.size) { observer?.disconnect(); observer = undefined; } };
  };
}
