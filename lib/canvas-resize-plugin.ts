import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/**
 * XYFlow 12.11.5 updates its internal store inside two native resize callbacks,
 * before the app's onNodesChange handler runs. Keep this narrowly scoped build
 * adapter rather than modifying node_modules or replacing the browser global.
 * Exclusion from dependency prebundling ensures the same fix in dev and build.
 */
export function canvasResizePlugin(): Plugin {
  const adapter = fileURLToPath(new URL('./frame-resize-observer.ts', import.meta.url)).replaceAll('\\', '/');
  return {
    name: 'canvas-frame-resize-observer',
    enforce: 'pre',
    config: () => ({
      optimizeDeps: {
        exclude: ['@xyflow/react'],
        // Excluding XYFlow also hides its transitive imports from Vite's scan.
        // Zustand's selector shim is CommonJS and MUST still be prebundled:
        // serving it raw leaves its default import undefined in the browser.
        include: ['use-sync-external-store/shim/with-selector.js'],
        needsInterop: ['use-sync-external-store/shim/with-selector.js'],
      },
    }),
    transform(code, id) {
      if (!/\/@xyflow\/react\/dist\/esm\/index\.(?:js|mjs)$/.test(id.replaceAll('\\', '/').split('?')[0])) return null;
      const constructors = code.match(/new ResizeObserver\(/g) ?? [];
      if (constructors.length !== 2) throw new Error('React Flow 尺寸监听实现已变化，请检查 canvasResizePlugin 后再升级依赖。');
      return {
        code: `import { FrameResizeObserver as CanvasResizeObserver } from ${JSON.stringify(adapter)};\n${code.replaceAll('new ResizeObserver(', 'new CanvasResizeObserver(')}`,
        map: null,
      };
    },
  };
}
