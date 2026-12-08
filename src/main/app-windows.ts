// Settings, Notes, and Canvas windows.
import { BrowserWindow, net, screen, shell, type BrowserWindowConstructorOptions } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { loadNotesWindowState, saveNotesWindowState } from './settings-store';
import { getCanvasLibDir } from './canvas-store';
import { applyLiquidGlass, disableWindowAnimation, shouldUseNativeLiquidGlass } from './glass';
import { enterRegularPolicy, L, loadWindowUrl, preloadPath, restoreOverlayPolicyIfPossible } from './launcher';

export type SettingsNavigation = { tab: 'general' | 'ai' | 'extensions' | 'advanced' };
export const pending = { noteJson: null as string | null, canvasJson: null as string | null };

/** Work area of the display the launcher (or the cursor) is on. */
function currentWorkArea() {
  const b = L.main && !L.main.isDestroyed() ? L.main.getBounds() : null;
  const point = b ? { x: b.x + Math.floor(b.width / 2), y: b.y + Math.floor(b.height / 2) } : screen.getCursorScreenPoint();
  return screen.getDisplayNearestPoint(point).workArea;
}

function centered(width: number, height: number) {
  const area = currentWorkArea();
  return { width, height, x: area.x + Math.floor((area.width - width) / 2), y: area.y + Math.floor((area.height - height) / 2) };
}

/** A standard document window; ⌘W closes it (and Escape when asked). */
function createAppWindow(options: BrowserWindowConstructorOptions, hash: string, closeOnEscape = false): BrowserWindow {
  const win = new BrowserWindow({
    titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 16, y: 16 }, transparent: true, backgroundColor: '#00000000',
    vibrancy: shouldUseNativeLiquidGlass() ? undefined : 'hud', visualEffectState: 'active', show: false,
    webPreferences: { nodeIntegration: false, contextIsolation: true, preload: preloadPath() },
    ...options,
  });
  disableWindowAnimation(win);
  applyLiquidGlass(win, { cornerRadius: 14 });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type.toLowerCase() !== 'keydown') return;
    const key = String(input.key || '').toLowerCase();
    const code = String(input.code || '').toLowerCase();
    const isMac = process.platform === 'darwin';
    const closeShortcut = (key === 'w' || code === 'keyw') && !input.alt && (isMac ? input.meta && !input.control : input.control && !input.meta);
    if (!closeShortcut && !(closeOnEscape && (key === 'escape' || code === 'escape'))) return;
    event.preventDefault();
    if (!win.isDestroyed()) win.close();
  });
  loadWindowUrl(win, hash);
  win.once('ready-to-show', () => win.show());
  return win;
}

export function openSettingsWindow(payload?: SettingsNavigation): void {
  enterRegularPolicy();
  if (L.settings) {
    if (payload) L.settings.webContents.send('settings-tab-changed', payload);
    L.settings.show();
    L.settings.focus();
    return;
  }
  const area = currentWorkArea();
  const win = createAppWindow({
    ...centered(Math.max(900, Math.min(1200, area.width - 96)), Math.max(600, Math.min(760, area.height - 96))),
    minWidth: 800, minHeight: 520, hasShadow: true,
  }, payload ? `/settings?tab=${payload.tab}` : '/settings', true);
  L.settings = win;
  win.once('ready-to-show', () => { if (payload) win.webContents.send('settings-tab-changed', payload); });
  win.on('closed', () => {
    L.settings = null;
    restoreOverlayPolicyIfPossible();
  });
}

// Notes float over every Space, including fullscreen apps. No dock.show():
// the process-type transform would switch away from a fullscreen Space.
function floatOverSpaces(win: BrowserWindow): void {
  try { win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true }); } catch {}
}

export function openNotesWindow(mode?: 'search' | 'create'): void {
  if (L.notes) {
    L.notes.webContents.send('notes-mode-changed', { mode: mode || 'create', noteJson: pending.noteJson });
    pending.noteJson = null;
    // macOS can drop the flag across hide/show cycles.
    floatOverSpaces(L.notes);
    L.notes.show();
    L.notes.focus();
    return;
  }
  const area = currentWorkArea();
  const saved = loadNotesWindowState();
  const onScreen = saved && screen.getAllDisplays().some(({ workArea: wa }) => {
    const cx = saved.x + saved.width / 2;
    const cy = saved.y + saved.height / 2;
    return cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height;
  });
  const bounds = onScreen ? saved : centered(Math.max(520, Math.min(680, area.width - 300)), Math.max(420, Math.min(560, area.height - 250)));
  const win = createAppWindow({ ...bounds, minWidth: 420, minHeight: 360, hasShadow: false, alwaysOnTop: true, fullscreenable: false }, mode ? `/notes?mode=${mode}` : '/notes');
  L.notes = win;
  floatOverSpaces(win);
  // 'pop-up-menu' is the level that stays above native fullscreen apps.
  win.setAlwaysOnTop(true, 'pop-up-menu');
  let persistTimer: NodeJS.Timeout | null = null;
  const persist = () => { if (!win.isDestroyed()) saveNotesWindowState(win.getBounds()); };
  const schedulePersist = () => {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(persist, 250);
  };
  win.on('move', schedulePersist);
  win.on('resize', schedulePersist);
  win.on('close', () => {
    if (persistTimer) clearTimeout(persistTimer);
    persist();
  });
  win.on('closed', () => {
    L.notes = null;
    restoreOverlayPolicyIfPossible();
  });
}

// ─── Canvas ──────────────────────────────────────────────────────────

function extractLibraryUrl(rawUrl: string): string | null {
  try {
    const url = new URL(rawUrl);
    // ?addLibrary=... or Excalidraw's real callback, #addLibrary=...&token=...
    const value = url.searchParams.get('addLibrary') || new URLSearchParams(url.hash.replace(/^#/, '')).get('addLibrary');
    return value ? decodeURIComponent(value) : null;
  } catch {
    return null;
  }
}

async function sendLibrary(libraryUrl: string): Promise<void> {
  try {
    const data: any = await (await net.fetch(libraryUrl)).json();
    L.canvas?.webContents.send('canvas-add-library', { libraryItems: data?.libraryItems ?? data?.library ?? [] });
  } catch (error) {
    console.error('[Canvas] Failed to load library:', error);
  }
}

/**
 * The Excalidraw library browser. referrer=https://excalidraw.com gives the site
 * a known origin (ours is file:// or localhost), and dropping useHash makes it
 * navigate the popup itself to excalidraw.com?addLibrary=..., which we intercept.
 */
function openLibraryBrowser(url: string): void {
  let target = url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set('referrer', 'https://excalidraw.com');
    parsed.searchParams.delete('useHash');
    target = parsed.toString();
  } catch {}
  const libWin = new BrowserWindow({ width: 1200, height: 800, title: 'Excalidraw Libraries', autoHideMenuBar: true, webPreferences: { contextIsolation: true, nodeIntegration: false } });
  disableWindowAnimation(libWin);
  void libWin.loadURL(target);
  const tryImport = (navUrl: string, event?: { preventDefault(): void }) => {
    const libraryUrl = extractLibraryUrl(navUrl);
    if (!libraryUrl) return false;
    event?.preventDefault();
    void sendLibrary(libraryUrl);
    if (!libWin.isDestroyed()) libWin.close();
    return true;
  };
  libWin.webContents.on('will-navigate', (event, navUrl) => tryImport(navUrl, event));
  libWin.webContents.on('will-redirect', (event, navUrl) => tryImport(navUrl, event));
  libWin.webContents.on('did-navigate-in-page', (_event, navUrl) => tryImport(navUrl));
  libWin.webContents.setWindowOpenHandler(({ url: popupUrl }) => {
    if (!tryImport(popupUrl)) shell.openExternal(popupUrl).catch(() => {});
    return { action: 'deny' };
  });
}

/**
 * One canvas per window. Asking for another closes the open one first, through
 * the save-before-close handshake (a failed save keeps it open and drops the
 * request), then opens the next in a new window: a window never swaps drawings.
 */
export function openCanvasWindow(mode?: 'create' | 'edit'): void {
  enterRegularPolicy();
  let requested = '';
  try { requested = String(JSON.parse(pending.canvasJson || '{}').id || ''); } catch {}
  if (L.canvas) {
    // The open canvas again (and no other one waiting for this window to close): just show it.
    if (!mode || (!canvasNext && mode === 'edit' && requested && requested === canvasWindowId)) {
      pending.canvasJson = null;
      L.canvas.show();
      L.canvas.focus();
      return;
    }
    canvasNext = { mode, canvasJson: pending.canvasJson };
    pending.canvasJson = null;
    // A failed close of the previous attempt says nothing about this one.
    canvasClose.failedOnce = false;
    L.canvas.close();
    return;
  }
  const idParam = requested ? `&id=${encodeURIComponent(requested)}` : '';
  canvasWindowId = mode === 'edit' && requested ? requested : null;
  pending.canvasJson = null;
  const area = currentWorkArea();
  const win = createAppWindow({
    ...centered(Math.max(800, Math.min(1200, area.width - 200)), Math.max(600, Math.min(900, area.height - 200))),
    minWidth: 640, minHeight: 480, hasShadow: false, alwaysOnTop: false,
  }, mode ? `/canvas?mode=${mode}${idParam}` : '/canvas');
  L.canvas = win;
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.includes('libraries.excalidraw.com') || url.includes('libs.excalidraw.com')) setImmediate(() => { if (!win.isDestroyed()) openLibraryBrowser(url); });
    else shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  // Let the renderer save first; force-close if it does not answer in 3 s.
  win.on('close', (event) => {
    if (L.quitting) return;
    event.preventDefault();
    if (canvasClose.timer) return;
    canvasClose.timer = setTimeout(() => {
      canvasClose.timer = null;
      if (win.isDestroyed()) return;
      // No answer: an ordinary close goes ahead, but a switch to another canvas keeps this one.
      if (canvasNext) canvasNext = null;
      else win.destroy();
    }, 3000);
    win.webContents.send('canvas-save-before-close');
  });
  win.on('closed', () => {
    if (canvasClose.timer) clearTimeout(canvasClose.timer);
    canvasClose = { timer: null, failedOnce: false };
    L.canvas = null;
    canvasWindowId = null;
    const next = canvasNext;
    canvasNext = null;
    if (next && !L.quitting) {
      pending.canvasJson = next.canvasJson;
      openCanvasWindow(next.mode);
    } else {
      restoreOverlayPolicyIfPossible();
    }
  });
}

let canvasClose: { timer: ReturnType<typeof setTimeout> | null; failedOnce: boolean } = { timer: null, failedOnce: false };
/** The canvas an edit window was opened for, and the request waiting for the open window to close. */
let canvasWindowId: string | null = null;
let canvasNext: { mode: 'create' | 'edit'; canvasJson: string | null } | null = null;

/**
 * The canvas window's answer to 'canvas-save-before-close'. A failed save keeps
 * the window (and the drawing) open once, showing the error; closing again
 * after a second failure closes it anyway, so the window cannot get stuck.
 */
export function canvasSaveFinished(saved: boolean): void {
  const win = L.canvas;
  if (canvasClose.timer) clearTimeout(canvasClose.timer);
  canvasClose.timer = null;
  if (!win || win.isDestroyed()) return;
  if (saved || canvasClose.failedOnce) return void win.destroy();
  // Kept open, showing the error: a canvas asked for meanwhile is not opened.
  canvasClose.failedOnce = true;
  canvasNext = null;
}

/** Install the Excalidraw bundle: canvas-app/dist in development, else the published tarball. */
export async function installCanvasLib(sender: Electron.WebContents): Promise<void> {
  const libDir = getCanvasLibDir();
  fs.mkdirSync(libDir, { recursive: true });
  // The window that asked may close meanwhile (say, for a new canvas): the install carries on.
  const status = (payload: object) => { if (!sender.isDestroyed()) sender.send('canvas-install-status', payload); };
  status({ status: 'downloading', progress: 0 });
  try {
    const localDist = path.join(__dirname, '..', '..', 'canvas-app', 'dist');
    if (fs.existsSync(path.join(localDist, 'excalidraw-bundle.js'))) {
      status({ status: 'extracting', progress: 80 });
      for (const file of ['excalidraw-bundle.js', 'excalidraw-bundle.css']) {
        if (fs.existsSync(path.join(localDist, file))) await fs.promises.copyFile(path.join(localDist, file), path.join(libDir, file));
      }
    } else {
      const response = await net.fetch('https://supercmd-extensions.s3.amazonaws.com/canvas/excalidraw-bundle.tgz');
      if (!response.ok) throw new Error(`Download failed: ${response.status} ${response.statusText}`);
      status({ status: 'extracting', progress: 80 });
      const tarball = path.join(libDir, 'excalidraw-bundle.tgz');
      fs.writeFileSync(tarball, Buffer.from(await response.arrayBuffer()));
      execFileSync('tar', ['-xzf', tarball, '-C', libDir], { timeout: 30000 });
      fs.unlinkSync(tarball);
    }
    status({ status: 'done', progress: 100 });
  } catch (error: any) {
    console.error('[Canvas] Failed to install canvas lib:', error);
    status({ status: 'error', error: error?.message || 'Download failed' });
    throw error;
  }
}
