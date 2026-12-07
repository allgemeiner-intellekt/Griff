// Window management: the node-window-manager worker, the native window-adjust
// helper, layout geometry, and the renderer-facing IPC.
import { app, ipcMain, screen } from 'electron';
import { fork, execFile, type ChildProcess } from 'child_process';
import * as path from 'path';
import { APP_BUNDLE_ID, APP_NAME } from '../shared/app-identity';
import { nativeBinary, resolvePackagedUnpackedPath } from './native-binary';
import { lastJsonLine, osascriptSync, parseRect } from './proc';

export type Rect = { x: number; y: number; width: number; height: number };
type NodeWindow = { id?: number; title?: string; path?: string; processId?: number; bounds?: Rect; workArea?: Rect };
type Mutation = Rect & { id: string };
export type TargetHint = { bundleId?: string; appPath?: string; windowId?: string; workArea?: Rect | null };

export const WM_PREFIX = 'system-window-management-';
const MIN_W = 120;
const MIN_H = 60;

// Layouts as [x0, x1, y0, y1] in 24ths of the work area.
const LAYOUTS: Record<string, [number, number, number, number]> = {
  left: [0, 12, 0, 24], right: [12, 24, 0, 24], top: [0, 24, 0, 12], bottom: [0, 24, 12, 24], fill: [0, 24, 0, 24],
  'top-left': [0, 12, 0, 12], 'top-right': [12, 24, 0, 12], 'bottom-left': [0, 12, 12, 24], 'bottom-right': [12, 24, 12, 24],
  'first-third': [0, 8, 0, 24], 'center-third': [8, 16, 0, 24], 'last-third': [16, 24, 0, 24],
  'first-two-thirds': [0, 16, 0, 24], 'center-two-thirds': [4, 20, 0, 24], 'last-two-thirds': [8, 24, 0, 24],
  'first-fourth': [0, 6, 0, 24], 'second-fourth': [6, 12, 0, 24], 'third-fourth': [12, 18, 0, 24], 'last-fourth': [18, 24, 0, 24],
  'first-three-fourths': [0, 18, 0, 24], 'center-three-fourths': [3, 21, 0, 24], 'last-three-fourths': [6, 24, 0, 24],
  'top-left-sixth': [0, 8, 0, 12], 'top-center-sixth': [8, 16, 0, 12], 'top-right-sixth': [16, 24, 0, 12],
  'bottom-left-sixth': [0, 8, 12, 24], 'bottom-center-sixth': [8, 16, 12, 24], 'bottom-right-sixth': [16, 24, 12, 24],
};
const SPECIAL_LAYOUTS = ['center', 'center-80', 'maximize-width', 'maximize-height'];
const FINE_TUNE = ['increase-size-10', 'decrease-size-10', ...['left', 'right', 'top', 'bottom'].flatMap((edge) => [`increase-${edge}-10`, `decrease-${edge}-10`]), ...['up', 'down', 'left', 'right'].map((dir) => `move-${dir}-10`)];

const actionOf = (commandId: string) => String(commandId || '').trim().slice(WM_PREFIX.length);
export const isLayoutCommand = (id: string) => String(id).startsWith(WM_PREFIX) && (actionOf(id) in LAYOUTS || SPECIAL_LAYOUTS.includes(actionOf(id)));
export const isFineTuneCommand = (id: string) => String(id).startsWith(WM_PREFIX) && FINE_TUNE.includes(actionOf(id));
export const isPresetCommand = (id: string) => isLayoutCommand(id) || isFineTuneCommand(id) || id === `${WM_PREFIX}auto-organize`;
export const isWindowManagementCommand = (id: string) => id === 'system-window-management' || isPresetCommand(id);

const clamp = (value: number, min: number, max: number) => (!Number.isFinite(value) || max <= min ? min : Math.max(min, Math.min(max, value)));

export function normalizeRect(raw: any): Rect | null {
  const [x, y, width, height] = [raw?.x, raw?.y, raw?.width, raw?.height].map(Number);
  if (![x, y, width, height].every(Number.isFinite)) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
}

export function layoutBounds(action: string, area: Rect, current?: Rect | null): Rect | null {
  const fractions = LAYOUTS[action];
  if (fractions) {
    const [x0, x1, y0, y1] = fractions.map((k, i) => (i < 2 ? area.x + Math.floor((area.width * k) / 24) : area.y + Math.floor((area.height * k) / 24)));
    return { x: x0, y: y0, width: Math.max(1, x1 - x0), height: Math.max(1, y1 - y0) };
  }
  if (action === 'center' || action === 'center-80') {
    const scale = action === 'center' ? 0.6 : 0.9;
    const width = clamp(Math.round(area.width * scale), MIN_W, area.width);
    const height = clamp(Math.round(area.height * scale), MIN_H, area.height);
    return { x: area.x + Math.round((area.width - width) / 2), y: area.y + Math.round((area.height - height) / 2), width, height };
  }
  if (!current) return null;
  if (action === 'maximize-width') {
    const height = clamp(current.height, MIN_H, area.height);
    return { x: area.x, y: clamp(current.y, area.y, area.y + area.height - height), width: area.width, height };
  }
  if (action === 'maximize-height') {
    const width = clamp(current.width, MIN_W, area.width);
    return { x: clamp(current.x, area.x, area.x + area.width - width), y: area.y, width, height: area.height };
  }
  return null;
}

export function fineTuneBounds(action: string, b: Rect, area: Rect): Rect | null {
  const sx = Math.max(1, Math.round(b.width * 0.1));
  const sy = Math.max(1, Math.round(b.height * 0.1));
  const shrinkW = Math.max(MIN_W, b.width - sx);
  const shrinkH = Math.max(MIN_H, b.height - sy);
  const next: Record<string, Rect> = {
    'increase-size-10': { x: b.x - Math.round(sx / 2), y: b.y - Math.round(sy / 2), width: b.width + sx, height: b.height + sy },
    'decrease-size-10': { x: b.x + Math.round(sx / 2), y: b.y + Math.round(sy / 2), width: shrinkW, height: shrinkH },
    'increase-left-10': { ...b, x: b.x - sx, width: b.width + sx },
    'increase-right-10': { ...b, width: b.width + sx },
    'increase-top-10': { ...b, y: b.y - sy, height: b.height + sy },
    'increase-bottom-10': { ...b, height: b.height + sy },
    'decrease-left-10': { ...b, x: b.x + b.width - shrinkW, width: shrinkW },
    'decrease-right-10': { ...b, width: shrinkW },
    'decrease-top-10': { ...b, y: b.y + b.height - shrinkH, height: shrinkH },
    'decrease-bottom-10': { ...b, height: shrinkH },
    'move-up-10': { ...b, y: b.y - sy },
    'move-down-10': { ...b, y: b.y + sy },
    'move-left-10': { ...b, x: b.x - sx },
    'move-right-10': { ...b, x: b.x + sx },
  };
  const n = next[action];
  if (!n) return null;
  const width = clamp(Math.round(n.width), MIN_W, area.width);
  const height = clamp(Math.round(n.height), MIN_H, area.height);
  return {
    x: clamp(Math.round(n.x), area.x, area.x + area.width - width),
    y: clamp(Math.round(n.y), area.y, area.y + area.height - height),
    width,
    height,
  };
}

// ─── Dock-aware work areas ───────────────────────────────────────────

let dockSettings: { orientation: string; autohide: boolean; reserve: number } | null | undefined;
function readDockSettings() {
  if (process.platform !== 'darwin') return null;
  if (dockSettings !== undefined) return dockSettings;
  const read = (key: string) => {
    try { return String(require('child_process').execFileSync('/usr/bin/defaults', ['read', 'com.apple.dock', key], { encoding: 'utf8', timeout: 400 })).trim(); } catch { return null; }
  };
  const orientation = read('orientation') || 'bottom';
  const tileSize = Number(read('tilesize') ?? NaN);
  dockSettings = {
    orientation: orientation === 'left' || orientation === 'right' ? orientation : 'bottom',
    autohide: ['1', 'true', 'yes'].includes(String(read('autohide') || '').toLowerCase()),
    reserve: Math.max(48, Math.round((Number.isFinite(tileSize) ? tileSize : 45) + 17)),
  };
  return dockSettings;
}

function dockVisibleOn(bounds: Rect): boolean {
  try {
    const frame = parseRect(osascriptSync('tell application "System Events" to tell process "Dock" to get {position, size} of list 1', { timeout: 400 }));
    if (!frame) return false;
    const overlap = (a0: number, a1: number, b0: number, b1: number) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
    return overlap(frame.x, frame.x + frame.width, bounds.x, bounds.x + bounds.width) > 4
      && overlap(frame.y, frame.y + frame.height, bounds.y, bounds.y + bounds.height) > 4;
  } catch {
    return false;
  }
}

/** A display's work area, leaving room for an auto-hidden Dock on that display. */
export function displayWorkArea(display: { bounds?: any; workArea?: any } | null | undefined): Rect | null {
  const area = normalizeRect(display?.workArea);
  const bounds = normalizeRect(display?.bounds);
  const dock = readDockSettings();
  if (!area || !bounds || !dock?.autohide || !dockVisibleOn(bounds)) return area;
  const half = Math.floor(dock.reserve / 2);
  if (dock.orientation === 'left') {
    return area.x - bounds.x >= half ? area : { ...area, x: area.x + dock.reserve, width: Math.max(1, area.width - dock.reserve) };
  }
  if (dock.orientation === 'right') {
    return bounds.x + bounds.width - (area.x + area.width) >= half ? area : { ...area, width: Math.max(1, area.width - dock.reserve) };
  }
  return bounds.y + bounds.height - (area.y + area.height) >= half ? area : { ...area, height: Math.max(1, area.height - dock.reserve) };
}

// ─── Worker ──────────────────────────────────────────────────────────

let worker: ChildProcess | null = null;
let workerSeq = 0;
let restartTimer: NodeJS.Timeout | null = null;
const pending = new Map<number, { resolve: (value: any) => void; reject: (reason: any) => void; timer: NodeJS.Timeout }>();
const alive = (proc: ChildProcess | null): proc is ChildProcess => !!proc && proc.exitCode === null && !proc.killed && proc.connected;

function rejectPending(message: string): void {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(new Error(message));
    pending.delete(id);
  }
}

export function ensureWindowManagerWorker(): ChildProcess | null {
  if (alive(worker)) return worker;
  try {
    const proc = fork(resolvePackagedUnpackedPath(path.join(__dirname, 'window-manager-worker.js')), [], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [] });
    worker = proc;
    proc.on('message', (message: any) => {
      const entry = pending.get(Number(message?.id));
      if (!entry) return;
      clearTimeout(entry.timer);
      pending.delete(Number(message.id));
      if (message.ok) entry.resolve(message.result);
      else entry.reject(new Error(String(message.error || 'window manager worker request failed')));
    });
    proc.on('exit', (_code, signal) => {
      if (worker !== proc) return;
      worker = null;
      rejectPending(`[WindowManager] Worker exited (${signal ? `signal ${signal}` : 'unknown exit'}).`);
      restartTimer ??= setTimeout(() => { restartTimer = null; ensureWindowManagerWorker(); }, 500);
    });
    proc.on('error', (error) => {
      if (worker !== proc) return;
      rejectPending('[WindowManager] Worker error.');
      console.error('[WindowManager] Worker process error:', error);
    });
    return proc;
  } catch (error) {
    console.error('[WindowManager] Failed to spawn worker:', error);
    return null;
  }
}

export function stopWindowManagerWorker(): void {
  if (restartTimer) clearTimeout(restartTimer);
  restartTimer = null;
  rejectPending('[WindowManager] App is quitting.');
  try { worker?.kill('SIGKILL'); } catch {}
  worker = null;
}

async function callWorker<T>(method: string, payload?: any, timeoutMs = 1400): Promise<T> {
  const attempt = () => new Promise<T>((resolve, reject) => {
    const proc = ensureWindowManagerWorker();
    if (!alive(proc)) return reject(new Error('window manager worker unavailable'));
    const id = ++workerSeq;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`[WindowManager] Worker request timed out (${method}).`)); }, Math.max(250, timeoutMs));
    pending.set(id, { resolve, reject, timer });
    try {
      proc.send({ id, method, payload }, (error) => {
        if (!error || !pending.has(id)) return;
        clearTimeout(timer);
        pending.delete(id);
        reject(error);
      });
    } catch (error) {
      clearTimeout(timer);
      pending.delete(id);
      reject(error);
    }
  });
  try {
    return await attempt();
  } catch (error: any) {
    if (!String(error?.message || '').includes('worker unavailable')) throw error;
  }
  await new Promise((resolve) => setTimeout(resolve, 90));
  return attempt();
}

function toNodeWindow(raw: any): NodeWindow | null {
  const id = Number(raw?.id);
  if (!raw || !Number.isFinite(id)) return null;
  const processId = Number(raw.processId);
  return {
    id,
    title: String(raw.title || ''),
    path: String(raw.path || ''),
    processId: Number.isFinite(processId) ? processId : undefined,
    bounds: normalizeRect(raw.bounds) || undefined,
    workArea: normalizeRect(raw.workArea) || undefined,
  };
}

function isOwnWindow(win: NodeWindow | null): boolean {
  if (!win) return false;
  if (win.processId && win.processId === process.pid) return true;
  if (win.path) return win.path === app.getPath('exe') || win.path.includes(`${app.getName()}.app`) || win.path.includes(`${APP_NAME}.app`);
  return win.title === APP_NAME || !!win.title?.startsWith(`${APP_NAME} `);
}

const foreign = (raw: any) => { const win = toNodeWindow(raw); return win && !isOwnWindow(win) ? win : null; };
const activeWindow = () => callWorker<any>('get-active-window').then(foreign, () => null);
const windowById = (id: string) => (id ? callWorker<any>('get-window-by-id', { id }).then(foreign, () => null) : Promise.resolve(null));
async function listWindows(): Promise<NodeWindow[]> {
  try {
    const raw = await callWorker<any[]>('list-windows');
    return (Array.isArray(raw) ? raw : []).map(foreign).filter(Boolean) as NodeWindow[];
  } catch {
    return [];
  }
}

let accessRequested = false;
async function ensureAccess(): Promise<void> {
  if (process.platform !== 'darwin' || accessRequested) return;
  try {
    await callWorker('request-accessibility');
    accessRequested = true;
  } catch (error) {
    console.warn('[WindowManager] Accessibility request failed:', error);
  }
}

// ─── Target window ───────────────────────────────────────────────────

/** The window the user was working in when a window command started. */
export const wmTarget: { windowId: string | null; workArea: Rect | null } = { windowId: null, workArea: null };
/** Frontmost app, used to pick its window when no window id was captured. */
let frontmostHint: () => { name?: string; path?: string } | null = () => null;
export function setFrontmostHint(getter: typeof frontmostHint): void { frontmostHint = getter; }

const cursorDisplayArea = () => displayWorkArea(screen.getDisplayNearestPoint(screen.getCursorScreenPoint()));

export async function captureWindowManagementTarget(): Promise<void> {
  try {
    const info = await activeWindow();
    if (!info) return;
    if (info.id) wmTarget.windowId = String(info.id);
    const display = info.bounds ? screen.getDisplayMatching(info.bounds) : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const area = displayWorkArea(display) || normalizeRect(info.workArea);
    if (area) wmTarget.workArea = area;
  } catch (error) {
    console.warn('[WindowManager] Failed to capture target window:', error);
  }
}

async function snapshot(): Promise<{ target: NodeWindow | null; windows: NodeWindow[] }> {
  const windows = await listWindows();
  const byId = (id: unknown) => windows.find((win) => win.id === Number(id)) || null;
  let target = wmTarget.windowId ? byId(wmTarget.windowId) : null;
  const front = frontmostHint();
  if (!target && front?.path) target = windows.find((win) => win.path === front.path) || null;
  const name = String(front?.name || '').trim().toLowerCase();
  if (!target && name) target = windows.find((win) => `${win.title}`.toLowerCase().includes(name) || `${win.path}`.toLowerCase().includes(name)) || null;
  if (!target) {
    const active = await activeWindow();
    target = active ? byId(active.id) || active : null;
  }
  return { target, windows };
}

function toRendererWindow(win: NodeWindow | null, active: boolean) {
  if (!win?.id || !win.bounds) return null;
  const appPath = String(win.path || '');
  return {
    id: String(win.id),
    title: String(win.title || ''),
    active,
    bounds: { position: { x: win.bounds.x, y: win.bounds.y }, size: { width: win.bounds.width, height: win.bounds.height } },
    desktopId: '1',
    positionable: true,
    resizable: true,
    fullScreenSettable: true,
    application: { name: appPath ? path.basename(appPath).replace(/\.app$/i, '') : '', path: appPath, bundleId: '' },
  };
}

// ─── Mutations ───────────────────────────────────────────────────────

let queued = new Map<string, Mutation>();
let waiters: Array<(ok: boolean) => void> = [];
let flushTimer: NodeJS.Timeout | null = null;
let flushing = false;

function scheduleFlush(): void {
  if (!flushTimer && !flushing && queued.size) flushTimer = setTimeout(() => void flush(), 6);
}

async function flush(): Promise<void> {
  flushTimer = null;
  flushing = true;
  const batch = [...queued.values()];
  const done = waiters;
  queued = new Map();
  waiters = [];
  let ok = true;
  await ensureAccess();
  for (const { id, ...bounds } of batch) {
    try {
      await callWorker('set-window-bounds', { id, bounds }, 1800);
    } catch (error) {
      ok = false;
      console.warn('[WindowManager] Failed setBounds for window:', id, error);
    }
  }
  done.forEach((resolve) => resolve(ok));
  flushing = false;
  scheduleFlush();
}

/** Batch rapid repeats (held hotkeys) into one setBounds per window. */
function queueMutations(entries: Mutation[]): Promise<boolean> {
  if (!entries.length) return Promise.resolve(false);
  for (const entry of entries) queued.set(entry.id, entry);
  const result = new Promise<boolean>((resolve) => waiters.push(resolve));
  scheduleFlush();
  return result;
}

// ─── Commands ────────────────────────────────────────────────────────

let nativeSupported: boolean | null = null;

async function runNativeAdjust(action: string, hint?: TargetHint): Promise<boolean | null> {
  if (process.platform !== 'darwin' || nativeSupported === false) return null;
  const helper = nativeBinary('window-adjust');
  if (!helper) return (nativeSupported = false), null;
  const args = [action];
  const bundleId = String(hint?.bundleId || '').trim();
  const appPath = String(hint?.appPath || '').trim();
  const windowId = Math.trunc(Number(hint?.windowId));
  const area = normalizeRect(hint?.workArea);
  if (bundleId && bundleId !== APP_BUNDLE_ID) args.push('--bundle-id', bundleId);
  if (appPath && !appPath.includes(`/${APP_NAME}.app`)) args.push('--app-path', appPath);
  if (windowId > 0) args.push('--window-id', String(windowId));
  if (area) args.push('--area-x', `${area.x}`, '--area-y', `${area.y}`, '--area-width', `${area.width}`, '--area-height', `${area.height}`);
  const result = await new Promise<any>((resolve) => {
    execFile(helper, args, { encoding: 'utf8', timeout: app.isPackaged ? 1500 : 600 }, (error, stdout) => {
      if (!String(stdout || '').trim() && error) {
        if (String(error.message).includes('ENOENT')) nativeSupported = false;
        else console.warn(`[WindowManager] Native window helper failed (${action}):`, error.message);
      }
      resolve(lastJsonLine(stdout));
    });
  });
  if (typeof result?.ok !== 'boolean') return null;
  nativeSupported = true;
  return result.ok;
}

/** Run a layout or fine-tune command: native helper first, worker fallback. */
export async function runWindowCommand(commandId: string, options: { preferNative: boolean; hint?: TargetHint }): Promise<boolean> {
  const action = actionOf(commandId);
  const fineTune = isFineTuneCommand(commandId);
  if (!fineTune && !isLayoutCommand(commandId)) return false;
  if (options.preferNative && (await runNativeAdjust(action, options.hint)) === true) return true;
  try {
    await ensureAccess();
    await captureWindowManagementTarget();
    const target = (wmTarget.windowId && (await windowById(wmTarget.windowId))) || (await activeWindow()) || (await snapshot()).target;
    if (!target?.id || !target.bounds) return false;
    wmTarget.windowId = String(target.id);
    const center = { x: target.bounds.x + target.bounds.width / 2, y: target.bounds.y + target.bounds.height / 2 };
    const area = displayWorkArea(screen.getDisplayMatching(target.bounds)) || normalizeRect(target.workArea) || normalizeRect(wmTarget.workArea)
      || displayWorkArea(screen.getDisplayNearestPoint(center)) || cursorDisplayArea() || displayWorkArea(screen.getPrimaryDisplay());
    if (!area) return false;
    wmTarget.workArea = area;
    const next = fineTune ? fineTuneBounds(action, target.bounds, area) : layoutBounds(action, area, target.bounds);
    return next ? await queueMutations([{ id: String(target.id), ...next }]) : false;
  } catch (error) {
    console.error('Failed to execute window command:', error);
    return false;
  }
}

// ─── IPC ─────────────────────────────────────────────────────────────

export function registerWindowManagementIpc(): void {
  const quiet = <T>(label: string, fallback: T, run: () => Promise<T>) => async () => {
    try {
      return await run();
    } catch (error: any) {
      if (!/worker (unavailable|exited|request timed out)/i.test(String(error?.message))) console.error(`Failed to ${label}:`, error);
      return fallback;
    }
  };
  ipcMain.handle('window-management-get-active-window', quiet('get active window', null, async () => toRendererWindow(await activeWindow(), true)));
  ipcMain.handle('window-management-get-target-window', quiet('get target window', null, async () => toRendererWindow((await snapshot()).target, true)));
  ipcMain.handle('window-management-get-windows-on-active-desktop', quiet('get windows', [], async () =>
    (await listWindows()).map((win) => toRendererWindow(win, false)).filter(Boolean)));
  ipcMain.handle('window-management-get-context', quiet('get window management context', { target: null, workArea: null }, async () => {
    const { target } = await snapshot();
    const workArea = (target?.bounds && displayWorkArea(screen.getDisplayMatching(target.bounds)))
      || normalizeRect(target?.workArea) || normalizeRect(wmTarget.workArea) || cursorDisplayArea();
    if (target?.id) wmTarget.windowId = String(target.id);
    wmTarget.workArea = normalizeRect(workArea);
    return { target: toRendererWindow(target, true), workArea };
  }));
  ipcMain.handle('window-management-get-desktops', () => {
    const active = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    return screen.getAllDisplays().map((display, index) => {
      const bounds = normalizeRect(display.bounds) || { x: 0, y: 0, width: 0, height: 0 };
      const workArea = displayWorkArea(display) || bounds;
      return { id: String(index + 1), active: display.id === active?.id, screenId: String(display.id), bounds, workArea, size: { width: workArea.width, height: workArea.height }, type: 'user' };
    });
  });
  ipcMain.handle('window-management-set-window-layout', async (_event, items: any[]) => {
    const entries = (Array.isArray(items) ? items : []).map((item) => {
      const id = String(item?.id || '').trim();
      const bounds = normalizeRect({ x: item?.bounds?.position?.x, y: item?.bounds?.position?.y, width: item?.bounds?.size?.width, height: item?.bounds?.size?.height });
      return id && bounds ? { id, ...bounds } : null;
    }).filter(Boolean) as Mutation[];
    try {
      await ensureAccess();
      return await queueMutations(entries);
    } catch (error) {
      console.error('Failed to set window layout:', error);
      return false;
    }
  });
}
