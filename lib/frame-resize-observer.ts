/** Canvas-only observer adapter. Never replaces window.ResizeObserver or hides errors. */
export class FrameResizeObserver implements ResizeObserver {
  private readonly native: ResizeObserver;
  private readonly callback: ResizeObserverCallback;
  private readonly targets = new Set<Element>();
  private readonly pending = new Map<Element, ResizeObserverEntry>();
  private frame: number | null = null;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    this.native = new ResizeObserver((entries) => {
      for (const entry of entries) if (this.targets.has(entry.target)) this.pending.set(entry.target, entry);
      if (this.pending.size && this.frame === null) {
        this.frame = requestAnimationFrame(() => {
          this.frame = null;
          const batch = [...this.pending.values()];
          this.pending.clear();
          if (batch.length) this.callback(batch, this);
        });
      }
    });
  }

  observe(target: Element, options?: ResizeObserverOptions) {
    this.native.observe(target, options);
    this.targets.add(target);
  }

  unobserve(target: Element) {
    this.native.unobserve(target);
    this.targets.delete(target);
    this.pending.delete(target);
    if (!this.pending.size && this.frame !== null) {
      cancelAnimationFrame(this.frame);
      this.frame = null;
    }
  }

  disconnect() {
    this.native.disconnect();
    this.targets.clear();
    this.pending.clear();
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
  }
}
