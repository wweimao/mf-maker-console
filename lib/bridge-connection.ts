/** Retry only read-only connection checks, never uploads or paid generation. */
export function createBridgeConnection<T>(options: {
  read: () => Promise<T>;
  onChecking: () => void;
  onConnected: (value: T) => void;
  onError: (message: string) => void;
  schedule: (callback: () => void, delay: number) => number;
  cancel: (timer: number) => void;
}) {
  let stopped = false;
  let busy = false;
  let connected = false;
  let timer: number | null = null;
  async function check() {
    if (stopped || busy || connected) return;
    if (timer !== null) options.cancel(timer);
    timer = null;
    busy = true;
    options.onChecking();
    try {
      const value = await options.read();
      if (stopped) return;
      connected = true;
      options.onConnected(value);
    } catch (error) {
      if (stopped) return;
      options.onError(error instanceof Error ? error.message : '公司网站连接失败');
      timer = options.schedule(() => { void check(); }, 10000);
    } finally { busy = false; }
  }
  return {
    check,
    reconnect: () => { connected = false; void check(); },
    stop: () => { stopped = true; if (timer !== null) options.cancel(timer); timer = null; },
  };
}
