// The launcher window and the cursor-prompt window: creation, show/hide,
// modes, positioning, and recovery from renderer crashes.
import { app, BrowserWindow, clipboard, dialog, ipcMain, screen } from 'electron';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { APP_BUNDLE_ID } from '../shared/app-identity';
import { clearWindowState, loadSettings, loadWindowState, saveWindowState } from './settings-store';
import { applyLiquidGlass, disableWindowAnimation, hasLiquidGlassApi, isGlassyUiStyleEnabled, shouldUseNativeLiquidGlass } from './glass';
import { shouldSuppressOpeningShortcutInput } from './hotkeys';
import { evaluateRendererCrash, getRendererCrashState, RENDERER_RECOVERY_DELAY_MS } from './renderer-recovery';
import { shouldRepeatCommand, shouldRetryShow } from './launcher-show';
import { createClipboardSessions } from './clipboard-session';
import { createClipboardThumbnails } from './clipboard-thumbnails';
import { copyItemToClipboard, getClipboardHistoryStore, renderClipboardThumbnail } from './clipboard-manager';
import { captureWindowManagementTarget, isWindowManagementCommand, normalizeRect, wmTarget, type Rect } from './window-management';
import {
  activateLastFrontmostApp, captureFrontmostAppContext, captureSelectionBeforeShow, cloneFrontmostApp, divertToPrompt,
  frontmost, keystrokePaste, nativeActivateAndPaste, recentSelection, selection, type FrontmostApp,
} from './text-input';
import { sleep } from './proc';

export type LauncherMode = 'default' | 'onboarding';
const isMac = process.platform === 'darwin';
const WM_POPUP_NAME = 'supercmd-window-manager-window';
const PROMPT_SIZE = { width: 500, height: 100 };

export const L = {
  main: null as BrowserWindow | null,
  prompt: null as BrowserWindow | null,
  settings: null as BrowserWindow | null,
  notes: null as BrowserWindow | null,
  canvas: null as BrowserWindow | null,
  visible: false,
  mode: 'default' as LauncherMode,
  quitting: false,
  /** Keep the launcher open on blur (file dialogs). */
  suppressBlurHide: false,
  showCount: 0,
  blurGraceUntil: 0,
  /** What the user was working in when the launcher opened. */
  entry: { app: null as FrontmostApp | null, windowId: null as string | null, workArea: null as Rect | null },
};

const alive = (win: BrowserWindow | null): win is BrowserWindow => !!win && !win.isDestroyed();

export function loadWindowUrl(win: BrowserWindow, hash = ''): void {
  if (process.env.NODE_ENV === 'development') void win.loadURL(`http://localhost:5173/#${hash}`);
  else void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), { hash });
}

export const preloadPath = () => path.join(__dirname, 'preload.js');

/** Workspace and dialog helpers shared by the other windows. */
export function getDialogParentWindow(event?: { sender?: any }): BrowserWindow | undefined {
  const sender = event?.sender && BrowserWindow.fromWebContents(event.sender);
  return [sender, BrowserWindow.getFocusedWindow(), L.settings, L.main].find(alive) || undefined;
}

export function broadcast(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    try { if (!win.isDestroyed()) win.webContents.send(channel, ...args); } catch {}
  }
}

/** Run with blur-to-hide suspended (for dialogs opened from the launcher). */
export async function withDialog<T>(run: () => Promise<T>): Promise<T> {
  L.suppressBlurHide = true;
  try {
    return await run();
  } finally {
    L.suppressBlurHide = false;
  }
}

// ─── Activation policy ───────────────────────────────────────────────

function setActivationPolicy(policy: 'regular' | 'accessory'): void {
  if (!isMac) return;
  try { (app as any).setActivationPolicy(policy); } catch {}
  try { policy === 'regular' ? app.dock?.show() : app.dock?.hide(); } catch {}
}

/**
 * AeroSpace binds regular-app windows to a workspace. While only overlays are
 * open, stay an accessory app so the launcher behaves like a popup.
 */
export const enterOverlayPolicy = () => setActivationPolicy('accessory');
export const enterRegularPolicy = () => setActivationPolicy('regular');
export function restoreOverlayPolicyIfPossible(): void {
  if (!L.quitting && L.mode !== 'onboarding' && !L.settings && !L.canvas) enterOverlayPolicy();
}

export function prepareWindowsForAppQuit(): void {
  L.quitting = true;
  if (isMac) try { (app as any).setActivationPolicy('regular'); } catch {}
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.isDestroyed()) continue;
    try { win.setClosable(true); win.setMinimizable(true); win.setMaximizable(true); } catch {}
  }
}

// ─── Clipboard sessions ──────────────────────────────────────────────

export const clipboardSessions = createClipboardSessions({
  store: getClipboardHistoryStore,
  thumbnails: createClipboardThumbnails({ render: renderClipboardThumbnail }),
  timeoutMs: () => loadSettings().popToRootSearchTimeoutSeconds * 1000,
  isLauncherVisible: () => L.visible,
  hideLauncher: () => hideWindow(),
  // With the AI prompt open, text goes into its textarea instead.
  divertPaste: (item) => (item.type === 'text' || item.type === 'url')
    && divertToPrompt(L.prompt, item.content, () => { if (L.visible) hideWindow(); }),
  writeToPasteboard: copyItemToClipboard,
  hideAndPaste: () => hideAndPaste(),
});

// Older builds wrote probe tokens to the clipboard; never paste one back.
export function scrubInternalClipboardProbe(reason: string): void {
  try {
    if (!/^__supercmd_[a-z0-9_]+_probe__\d+_[a-z0-9]+$/i.test(clipboard.readText().trim())) return;
    clipboard.writeText('');
    console.warn(`[Clipboard] Cleared internal probe token (${reason}).`);
  } catch {}
}

// ─── Launcher window ─────────────────────────────────────────────────

let rendererGaveUp = false;

// A dead or wedged renderer cannot draw its own error UI; offer a relaunch.
async function giveUpOnRenderer(message: string): Promise<void> {
  console.error(`[WindowManager] ${message}`);
  if (rendererGaveUp || L.quitting) return;
  rendererGaveUp = true;
  try {
    const { response } = await dialog.showMessageBox({
      type: 'error', buttons: ['Relaunch', 'Quit'], defaultId: 0, cancelId: 1, noLink: true,
      title: 'Griff needs to restart', message: 'Griff ran into a problem',
      detail: 'The launcher stopped responding and could not recover on its own. Relaunch to continue.',
    });
    if (response === 0) app.relaunch();
  } catch (error) {
    console.error('[WindowManager] Failed to show renderer recovery dialog:', error);
  }
  // quit() (not exit) so teardown kills the helper processes; force-exit if it stalls.
  app.quit();
  setTimeout(() => {
    console.error('[WindowManager] Graceful quit stalled after give-up; forcing exit.');
    app.exit(0);
  }, 5000).unref();
}

function isWindowManagerPopup(details: { frameName?: string; url?: string }): boolean {
  if (String(details.frameName || '').startsWith(WM_POPUP_NAME)) return true;
  try {
    return new URL(String(details.url || '')).searchParams.get('sc_detached') === WM_POPUP_NAME;
  } catch {
    return false;
  }
}

function setOverlayTopmost(): void {
  if (!alive(L.main)) return;
  L.main.setAlwaysOnTop(true);
  // Without the process-type transform, Mission Control keeps the panel on the active Space.
  L.main.setVisibleOnAllWorkspaces(!isMac || L.mode === 'onboarding', { visibleOnFullScreen: true, skipTransformProcessType: isMac });
}

export function createLauncherWindow(): BrowserWindow {
  const { width: screenWidth, height: screenHeight } = screen.getPrimaryDisplay().workAreaSize;
  const win = new BrowserWindow({
    width: 760, height: 480, x: Math.floor((screenWidth - 760) / 2), y: Math.floor(screenHeight * 0.2),
    frame: false, hasShadow: false, resizable: false, minimizable: false, maximizable: false, closable: false,
    skipTaskbar: true, alwaysOnTop: true, show: false, transparent: true, backgroundColor: '#00000000',
    // Otherwise macOS eats the first click to activate the window.
    acceptFirstMouse: true,
    ...(isMac ? { type: 'panel' as const, hiddenInMissionControl: true, fullscreenable: false } : {}),
    webPreferences: {
      // Node integration without isolation is a leftover from the removed
      // extension runtime; the preload still relies on it. Other windows are isolated.
      nodeIntegration: true,
      contextIsolation: false,
      sandbox: false,
      // A throttled hidden launcher makes the first frame after show() sluggish
      // and stalls no-view hotkey dispatch.
      backgroundThrottling: false,
      preload: preloadPath(),
    },
  });
  L.main = win;
  disableWindowAnimation(win);
  if (isMac) win.setWindowButtonVisibility(false);

  // Attach glass only after React mounted: attaching it to an empty WebContents
  // on macOS Tahoe (signed builds) suppresses mouse events for the window's life.
  let glassAttached = false;
  const attachGlass = () => {
    if (glassAttached || !alive(L.main)) return;
    glassAttached = true;
    applyLiquidGlass(L.main, { cornerRadius: 16 });
  };
  const onRendererReady = (event: Electron.IpcMainEvent) => {
    if (!alive(L.main)) return;
    if (event.sender !== L.main.webContents) return void ipcMain.once('renderer-ready', onRendererReady);
    attachGlass();
  };
  ipcMain.once('renderer-ready', onRendererReady);
  setTimeout(attachGlass, 5000);

  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(true));
  win.webContents.on('before-input-event', (event, input) => {
    const keydown = input.type.toLowerCase() === 'keydown';
    const altKey = input.alt || (keydown && /^(alt|altleft|altright|option)$/i.test(input.key || input.code || ''));
    win.webContents.send('modifier-state-changed', { altKey });
    if (keydown && shouldSuppressOpeningShortcutInput(input)) event.preventDefault();
  });

  win.webContents.setWindowOpenHandler((details) => {
    if (!isWindowManagerPopup(details)) return { action: 'allow' };
    const features = Object.fromEntries(String(details.features || '').split(',').map((entry) => entry.split('=').map((s) => s.trim())));
    const width = Number(features.width) > 0 ? Math.max(80, Math.round(Number(features.width))) : 320;
    const height = Number(features.height) > 0 ? Math.max(36, Math.round(Number(features.height))) : 276;
    const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const nativeVibrancy = isGlassyUiStyleEnabled() && !hasLiquidGlassApi();
    return {
      action: 'allow',
      outlivesOpener: true,
      overrideBrowserWindowOptions: {
        width, height, x: area.x + area.width - width - 20, y: area.y + area.height - height - 20,
        title: 'Griff Window Manager', frame: false, titleBarStyle: 'hidden', transparent: true, backgroundColor: '#00000000',
        vibrancy: nativeVibrancy ? 'under-window' : undefined, visualEffectState: nativeVibrancy ? 'active' : undefined,
        hasShadow: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
        skipTaskbar: true, alwaysOnTop: true, show: true, acceptFirstMouse: true,
        webPreferences: { nodeIntegration: false, contextIsolation: true, preload: preloadPath() },
      },
    };
  });

  win.webContents.on('did-create-window', (child, details) => {
    if (!isWindowManagerPopup(details as any)) return;
    disableWindowAnimation(child);
    const hideButtons = () => { if (isMac && !child.isDestroyed()) child.setWindowButtonVisibility(false); };
    hideButtons();
    child.once('ready-to-show', hideButtons);
    child.on('focus', hideButtons);
    child.setMenuBarVisibility(false);
    child.setSkipTaskbar(true);
    child.setAlwaysOnTop(true);
    child.setHasShadow(false);
    if (isGlassyUiStyleEnabled()) applyLiquidGlass(child, { cornerRadius: 20, darkTint: '#16181fd0', lightTint: '#f4f6f8b0' });
  });

  setOverlayTopmost();
  loadWindowUrl(win, '/');

  // The launcher lives for the whole session; reload a dead renderer so the
  // next show is not a blank panel. Rate-limited in renderer-recovery.ts.
  let crashState = getRendererCrashState();
  const recover = (reason: string, giveUpMessage: string, reload: () => void) => {
    const decision = evaluateRendererCrash(crashState, reason, Date.now());
    crashState = decision.nextState;
    if (decision.reload) reload();
    else if (decision.giveUp) void giveUpOnRenderer(giveUpMessage);
  };
  win.webContents.on('render-process-gone', (_event, details) => {
    if (L.quitting || !alive(L.main)) return;
    recover(details.reason, 'Launcher renderer crashed repeatedly; not reloading again.', () => {
      console.warn(`[WindowManager] Launcher renderer gone (${details.reason}); scheduling reload.`);
      // Reloading inside the crash callback can abort the app (SIGTRAP) on macOS.
      setTimeout(() => { if (!L.quitting && alive(L.main)) loadWindowUrl(L.main, '/'); }, RENDERER_RECOVERY_DELAY_MS);
    });
  });
  // A wedged renderer paints nothing either; only reload it while hidden.
  win.webContents.on('unresponsive', () => {
    if (L.quitting || !alive(L.main) || L.visible) return;
    recover('unresponsive', 'Hidden launcher renderer repeatedly unresponsive; not reloading again.', () => {
      console.warn('[WindowManager] Hidden launcher renderer unresponsive; reloading.');
      try { win.webContents.reloadIgnoringCache(); } catch (error) { console.error('[WindowManager] Reload failed:', error); }
    });
  });

  win.on('blur', () => {
    // Tiling WMs and Space transitions can blur right after show.
    if (Date.now() >= L.blurGraceUntil && L.visible && !L.suppressBlurHide && L.mode !== 'onboarding') hideWindow();
  });
  win.on('moved', () => {
    if (!alive(L.main) || L.mode !== 'default') return;
    const [x, y] = L.main.getPosition();
    saveWindowState({ x, y });
  });
  win.on('closed', () => { if (L.main === win) L.main = null; });
  return win;
}

export function applyLauncherBounds(mode: LauncherMode): void {
  if (!alive(L.main)) return;
  const compact = loadSettings().launcherViewMode === 'compact';
  const size = mode === 'onboarding' ? { width: 1120, height: 740 } : { width: 760, height: compact ? 100 : 480 };
  const cursorDisplay = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  if (mode === 'default') {
    // Restore the last position, but only on the display the cursor is on.
    const saved = loadWindowState();
    const savedDisplay = saved && screen.getDisplayNearestPoint({ x: saved.x + Math.floor(size.width / 2), y: saved.y + Math.floor(size.height / 2) });
    if (saved && savedDisplay?.id === cursorDisplay.id) {
      const wa = savedDisplay.workArea;
      L.main.setBounds({ x: clamp(saved.x, wa.x, wa.x + wa.width - size.width), y: clamp(saved.y, wa.y, wa.y + wa.height - size.height), ...size });
      return;
    }
  }
  const area = cursorDisplay.workArea;
  L.main.setBounds({ x: area.x + Math.floor((area.width - size.width) / 2), y: area.y + Math.floor(area.height * (mode === 'onboarding' ? 0.12 : 0.2)), ...size });
}

export function resetLauncherPosition(): void {
  clearWindowState();
  if (alive(L.main) && L.visible && L.mode === 'default') applyLauncherBounds('default');
}

export function setLauncherMode(mode: LauncherMode): void {
  const previous = L.mode;
  L.mode = mode;
  const win = L.main;
  if (alive(win)) {
    try {
      if (isMac) {
        win.setVibrancy('fullscreen-ui');
        win.setHasShadow(true);
        win.setFocusable(true);
        win.setBackgroundColor('#10101400');
      }
      const onboarding = mode === 'onboarding';
      // Onboarding behaves like a normal app window: in the Dock and Mission
      // Control, and not dropping behind other windows.
      if (onboarding) enterRegularPolicy();
      win.setClosable(onboarding);
      win.setMinimizable(onboarding);
      win.setMaximizable(onboarding);
      win.setAlwaysOnTop(!onboarding);
      win.setSkipTaskbar(!onboarding);
      win.setHiddenInMissionControl(!onboarding);
      if (onboarding) win.setVisibleOnAllWorkspaces(false, { visibleOnFullScreen: true, skipTransformProcessType: isMac });
      else {
        restoreOverlayPolicyIfPossible();
        setOverlayTopmost();
      }
    } catch {}
    applyLiquidGlass(win, { cornerRadius: 16, forceDarkTheme: mode === 'onboarding', forceReapply: (previous === 'onboarding') !== (mode === 'onboarding') });
    if (L.visible && previous !== mode) applyLauncherBounds(mode);
  }
}

/**
 * AeroSpace: move the launcher to the focused workspace so it opens where the
 * user is. Best effort; never delays the launcher for anyone else.
 */
let aerospaceMissing = false;
function moveToCurrentAerospaceWorkspace(): void {
  if (aerospaceMissing || !isMac || !alive(L.main)) return;
  const run = (args: string[]) => String(execFileSync('aerospace', args, { timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim();
  try {
    const focused = run(['list-workspaces', '--focused']);
    if (!focused) return;
    for (const line of run(['list-windows', '--all', '--app-bundle-id', APP_BUNDLE_ID, '--format', '%{window-id} %{workspace}']).split('\n')) {
      const [windowId, workspace] = line.trim().split(/\s+/);
      if (windowId && workspace && workspace !== focused) run(['move-node-to-workspace', focused, '--window-id', windowId]);
    }
  } catch (error: any) {
    // Not installed: stop trying. Anything else is transient.
    if (error?.code === 'ENOENT') aerospaceMissing = true;
  }
}

function focusLauncher(activate: boolean): void {
  const win = L.main!;
  if (activate) {
    win.focus();
    return;
  }
  // macOS Tahoe no longer makes a shown NSPanel key; without key status it
  // gets no mouse events. focus() on a non-activating panel makes it key
  // while the previous app stays active (for selection capture).
  try { win.focus(); } catch {}
  try { (win as any).focusOnWebView?.(); } catch {}
  try { win.webContents.focus(); } catch {}
}

export async function showWindow(options: { systemCommandId?: string } = {}): Promise<void> {
  const win = L.main;
  if (!alive(win)) return;
  L.blurGraceUntil = Date.now() + 400;
  const showCount = ++L.showCount;
  const onboarding = L.mode === 'onboarding';
  setOverlayTopmost();
  // Temporarily visible on all Spaces so it opens on the user's current Space;
  // confined again once visible.
  if (isMac && !onboarding) win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });

  // A panel cannot take key status from one of our own regular windows
  // (Settings, Notes...), so activate the app in that case.
  const siblingFocused = BrowserWindow.getAllWindows().some((other) => other !== win && !other.isDestroyed() && other.isVisible() && other.isFocused());
  const activate = !isMac || onboarding || siblingFocused;
  let selectionPromise: Promise<string> | null = null;
  L.entry = { app: null, windowId: null, workArea: null };
  if (!onboarding) {
    captureFrontmostAppContext();
    L.entry.app = cloneFrontmostApp(frontmost.last);
    // Not awaited (~50 ms); consumers fall back to the shared target it fills in.
    void captureWindowManagementTarget().then(() => {
      L.entry.windowId = wmTarget.windowId;
      L.entry.workArea = normalizeRect(wmTarget.workArea);
    });
    selectionPromise = captureSelectionBeforeShow();
  }

  moveToCurrentAerospaceWorkspace();
  applyLauncherBounds(L.mode);
  const initialSelection = recentSelection();

  // Show first, then notify: the renderer's window-shown work should not delay the window.
  if (activate) try { app.focus({ steal: true }); } catch {}
  win.show();
  focusLauncher(activate);
  win.moveTop();
  L.visible = true;
  win.webContents.send('window-shown', {
    mode: L.mode,
    systemCommandId: options.systemCommandId,
    selectedTextSnapshot: initialSelection,
    clipboardSessionKept: clipboardSessions.launcherShown(),
  });

  void selectionPromise?.then((snapshot) => {
    if (alive(L.main) && snapshot.trim() !== initialSelection.trim()) {
      L.main.webContents.send('selection-snapshot-updated', { selectedTextSnapshot: snapshot.trim() });
    }
  });

  if (isMac && !onboarding) {
    setTimeout(() => {
      if (!alive(L.main) || !L.visible) return;
      L.main.setVisibleOnAllWorkspaces(false, { visibleOnFullScreen: true, skipTransformProcessType: true });
      moveToCurrentAerospaceWorkspace();
    }, 80);
  }

  // The first show after reopening the app can race macOS activation.
  setTimeout(() => {
    if (!alive(L.main) || L.main.isVisible() || !shouldRetryShow({ visible: L.visible, show: showCount, latestShow: L.showCount })) return;
    try {
      L.main.show();
      focusLauncher(activate);
      L.main.moveTop();
    } catch {}
  }, 140);

  // Permission dialogs and the Launchpad animation can push onboarding behind other apps.
  if (onboarding) {
    for (const delay of [300, 700, 1500]) {
      setTimeout(() => {
        if (alive(L.main) && L.visible && L.mode === 'onboarding') raiseLauncher();
      }, delay);
    }
  }
}

export function raiseLauncher(): void {
  if (!alive(L.main)) return;
  try { app.focus({ steal: true }); } catch {}
  try { L.main.show(); L.main.focus(); L.main.moveTop(); } catch {}
}

function concealLauncher(): void {
  clipboardSessions.launcherHidden();
  L.main?.webContents.send('window-hidden');
  L.main?.hide();
  L.visible = false;
}

export function hideWindow(): void {
  // Hiding an already hidden window can move focus to another Griff window,
  // where a following paste would land.
  if (!alive(L.main) || !L.visible) return;
  concealLauncher();
  L.entry = { app: null, windowId: null, workArea: null };
  try { L.main.setFocusable(true); } catch {}
  setLauncherMode('default');
}

/** Hide the launcher, reactivate the previous app, and paste (⌘V). */
export async function hideAndPaste(): Promise<boolean> {
  scrubInternalClipboardProbe('before hideAndPaste');
  if (alive(L.main) && L.visible) {
    concealLauncher();
    setLauncherMode('default');
  }
  if (nativeActivateAndPaste()) return true;
  await activateLastFrontmostApp();
  for (const delay of [200, 200]) {
    await sleep(delay);
    try {
      await keystrokePaste();
      return true;
    } catch (error) {
      console.error('Failed to simulate paste keystroke:', error);
    }
  }
  return false;
}

export function toggleWindow(): void {
  if (!alive(L.main)) {
    createLauncherWindow().once('ready-to-show', () => void openLauncherFromUserEntry());
    return;
  }
  if (L.visible && L.mode === 'onboarding') {
    L.main.webContents.send('onboarding-hotkey-pressed');
    // If the renderer finishes onboarding in response, show the launcher.
    setTimeout(() => { if (L.mode === 'default' && !L.visible) void showWindow(); }, 90);
    return;
  }
  if (L.visible) hideWindow();
  else void openLauncherFromUserEntry();
}

export async function openLauncherFromUserEntry(): Promise<void> {
  if (!loadSettings().hasSeenOnboarding) {
    await openLauncherAndRunSystemCommand('system-open-onboarding', { showWindow: true, mode: 'onboarding', preserveFocusWhenHidden: false });
    return;
  }
  enterOverlayPolicy();
  setLauncherMode('default');
  await showWindow();
}

const WINDOW_SHOWN_ROUTED = new Set([
  'system-clipboard-manager', 'system-search-snippets', 'system-create-snippet', 'system-search-notes', 'system-search-canvases',
  'system-search-quicklinks', 'system-create-quicklink', 'system-search-files', 'system-search-open-tabs', 'system-search-bookmarks',
  'system-search-history', 'system-my-schedule', 'system-camera', 'system-open-onboarding',
]);

/** Restore focus to the editing app after detached overlays activated Griff. */
export function scheduleFocusRestore(): void {
  for (const delay of [50, 180, 360]) setTimeout(() => { if (!L.visible) void activateLastFrontmostApp(); }, delay);
}

async function whenLoaded(win: BrowserWindow): Promise<void> {
  if (win.webContents.isLoadingMainFrame()) await new Promise<void>((resolve) => win.webContents.once('did-finish-load', () => resolve()));
}

export async function openLauncherAndRunSystemCommand(
  commandId: string,
  options: { showWindow?: boolean; mode?: LauncherMode; preserveFocusWhenHidden?: boolean } = {},
): Promise<boolean> {
  const win = alive(L.main) ? L.main : createLauncherWindow();
  const show = options.showWindow !== false;
  const preserveFocus = options.preserveFocusWhenHidden ?? !show;
  if (isWindowManagementCommand(commandId)) {
    const windowId = L.entry.windowId || wmTarget.windowId;
    const workArea = normalizeRect(L.entry.workArea ?? wmTarget.workArea);
    if (L.visible && (windowId || workArea)) Object.assign(wmTarget, { windowId, workArea });
    else await captureWindowManagementTarget();
  }
  if (preserveFocus) captureFrontmostAppContext();
  setLauncherMode(options.mode || 'default');
  await whenLoaded(win);

  const routed = show && WINDOW_SHOWN_ROUTED.has(commandId);
  if (show) await showWindow({ systemCommandId: routed ? commandId : undefined });
  if (routed) {
    // Repeat after show in case the renderer was not listening yet (first open).
    const showCount = L.showCount;
    setTimeout(() => {
      if (alive(L.main) && shouldRepeatCommand(commandId, { visible: L.visible, show: showCount, latestShow: L.showCount })) {
        L.main.webContents.send('run-system-command', commandId);
      }
    }, 180);
  } else {
    win.webContents.send('run-system-command', commandId);
  }
  if (preserveFocus && !show) scheduleFocusRestore();
  return true;
}

export async function dispatchRendererCustomEvent(eventName: string, detail: unknown): Promise<boolean> {
  const win = alive(L.main) ? L.main : createLauncherWindow();
  await whenLoaded(win);
  await win.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent(${JSON.stringify(eventName)}, { detail: ${JSON.stringify(detail ?? {})} }));`, true);
  return true;
}

export function openPreferredDevTools(): boolean {
  for (const win of new Set([BrowserWindow.getFocusedWindow(), L.main, L.settings, L.prompt])) {
    if (!alive(win)) continue;
    try {
      if (!win.isVisible()) win.show();
      win.webContents.openDevTools({ mode: 'detach', activate: true });
      return true;
    } catch (error) {
      console.warn('[DevTools] Failed opening devtools for window:', error);
    }
  }
  return false;
}

// ─── Cursor prompt window ────────────────────────────────────────────

let promptReady = false;
let pendingPromptShown: object | null = null;

function promptBounds() {
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  return { x: area.x + Math.floor((area.width - PROMPT_SIZE.width) / 2), y: area.y + Math.floor((area.height - PROMPT_SIZE.height) / 2), ...PROMPT_SIZE };
}

function createPromptWindow(): BrowserWindow {
  promptReady = false;
  const win = new BrowserWindow({
    ...promptBounds(), frame: false, titleBarStyle: 'hidden', hasShadow: false, resizable: false, skipTaskbar: true,
    alwaysOnTop: true, show: false, transparent: true, backgroundColor: '#10101400',
    vibrancy: shouldUseNativeLiquidGlass() ? undefined : 'fullscreen-ui', visualEffectState: 'active',
    webPreferences: { nodeIntegration: false, contextIsolation: true, preload: preloadPath() },
  });
  L.prompt = win;
  disableWindowAnimation(win);
  if (isMac) win.setWindowButtonVisibility(false);
  applyLiquidGlass(win, { cornerRadius: 16 });
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  loadWindowUrl(win, '/prompt');
  win.on('closed', () => {
    if (L.prompt !== win) return;
    L.prompt = null;
    pendingPromptShown = null;
  });
  // did-finish-load fires before React mounts; wait for PromptApp's signal.
  const onReady = (event: Electron.IpcMainEvent) => {
    if (win.isDestroyed()) return;
    if (event.sender !== win.webContents) return void ipcMain.once('renderer-ready', onReady);
    promptReady = true;
    if (pendingPromptShown) win.webContents.send('window-shown', pendingPromptShown);
    pendingPromptShown = null;
  };
  ipcMain.once('renderer-ready', onReady);
  return win;
}

export function showPromptWindow(): void {
  const win = alive(L.prompt) ? L.prompt : createPromptWindow();
  win.setBounds(promptBounds());
  win.show();
  win.focus();
  win.moveTop();
  win.webContents.focus();
  const payload = { mode: 'prompt', selectedTextSnapshot: String(recentSelection() || selection.lastCursorPrompt || '').trim() };
  if (promptReady) win.webContents.send('window-shown', payload);
  else pendingPromptShown = payload;
}

export function hidePromptWindow(): void {
  if (!alive(L.prompt)) return;
  selection.lastCursorPrompt = '';
  try { L.prompt.hide(); } catch { try { L.prompt.close(); } catch {} }
}

export const isPromptVisible = () => alive(L.prompt) && L.prompt.isVisible();
