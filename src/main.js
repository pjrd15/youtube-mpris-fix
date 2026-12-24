import { createMprisController } from './controller.js';

const INIT_FLAG = '__ytMprisFixInitialized';

export function bootstrap(win = globalThis.window) {
  if (!win || win[INIT_FLAG]) {
    return null;
  }

  Object.defineProperty(win, INIT_FLAG, {
    value: true,
    configurable: true,
    enumerable: false,
    writable: false,
  });

  const controller = createMprisController({ win, doc: win.document });
  controller.start();
  return controller;
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  bootstrap(window);
}
