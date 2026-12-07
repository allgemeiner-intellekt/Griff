// Child process that owns node-window-manager so a native crash cannot take
// down the main process. Speaks {id, method, payload} → {id, ok, result|error}.
type Rect = { x: number; y: number; width: number; height: number };

let api: any | null = null;
function windowManager(): any | null {
  if (api) return api;
  try {
    const mod = require('node-window-manager');
    api = mod?.windowManager || mod;
  } catch (error) {
    console.error('[WindowManagerWorker] Failed to load node-window-manager:', error);
  }
  return api;
}

function rect(raw: any): Rect | undefined {
  const [x, y, width, height] = [raw?.x, raw?.y, raw?.width, raw?.height].map(Number);
  if (![x, y, width, height].every(Number.isFinite)) return undefined;
  return { x: Math.round(x), y: Math.round(y), width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

function describe(win: any) {
  if (!win) return null;
  const info = win.getInfo?.() || {};
  let workArea = info.workArea;
  if (!workArea) try { workArea = win.getMonitor?.()?.getWorkArea?.(); } catch {}
  const id = Number(info.id ?? win.id);
  if (!Number.isFinite(id)) return null;
  const processId = Number(info.processId ?? win.processId);
  return {
    id,
    title: String(info.title || win.getTitle?.() || ''),
    path: String(info.path ?? win.path ?? ''),
    processId: Number.isFinite(processId) ? processId : undefined,
    bounds: rect(win.getBounds?.() ?? info.bounds),
    workArea: rect(workArea),
  };
}

// Runs unpacked outside app.asar, so it cannot import src/shared; keep in sync
// with APP_NAME in src/shared/app-identity.ts.
function isOwnWindow(info: ReturnType<typeof describe>): boolean {
  if (!info) return false;
  if (info.processId && info.processId === process.ppid) return true;
  if (info.path) return info.path.includes('/Griff.app/');
  return info.title === 'Griff' || info.title.startsWith('Griff ');
}

const allWindows = (): any[] => (Array.isArray(windowManager()?.getWindows?.()) ? api.getWindows() : []);
const foreign = (win: any) => { const info = describe(win); return isOwnWindow(info) ? null : info; };

function findWindow(rawId: string): any | null {
  const id = Number(rawId);
  if (!Number.isFinite(id)) return null;
  for (const key of [id, String(Math.trunc(id))]) {
    try {
      const direct = windowManager()?.getWindow?.(key);
      if (direct && describe(direct)?.id === id) return direct;
    } catch {}
  }
  return allWindows().find((win) => describe(win)?.id === id) || null;
}

function handle(method: string, payload: any): any {
  const wm = windowManager();
  if (!wm) throw new Error('window manager unavailable');
  switch (method) {
    case 'request-accessibility':
      if (process.platform === 'darwin') wm.requestAccessibility?.();
      return true;
    case 'list-windows':
      return allWindows().map(foreign).filter(Boolean);
    case 'get-active-window':
      return foreign(wm.getActiveWindow?.());
    case 'get-window-by-id':
      return payload?.id ? foreign(findWindow(String(payload.id))) : null;
    case 'set-window-bounds': {
      const bounds = rect(payload?.bounds);
      if (!payload?.id || !bounds) throw new Error('invalid payload');
      const win = findWindow(String(payload.id));
      if (typeof win?.setBounds !== 'function' || !foreign(win)) return false;
      win.setBounds(bounds);
      return true;
    }
  }
  throw new Error('unknown method');
}

process.on('message', (message: any) => {
  if (typeof message?.id !== 'number' || !message.method) return;
  let response;
  try {
    response = { id: message.id, ok: true, result: handle(message.method, message.payload) };
  } catch (error: any) {
    response = { id: message.id, ok: false, error: String(error?.message || error || 'window manager worker error') };
  }
  try { process.send?.(response); } catch {}
});
process.on('uncaughtException', (error) => console.error('[WindowManagerWorker] Uncaught exception:', error));
process.on('unhandledRejection', (reason) => console.error('[WindowManagerWorker] Unhandled rejection:', reason));
