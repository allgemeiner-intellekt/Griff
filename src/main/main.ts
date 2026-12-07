/**
 * Main process — Griff. Wires app lifecycle, windows, shortcuts, and IPC;
 * feature logic lives in the modules imported below.
 */

// Ignore EPIPE when the stdout/stderr pipe closes.
process.stdout?.on?.('error', () => {});
process.stderr?.on?.('error', () => {});

import { app, BrowserWindow, globalShortcut, ipcMain } from 'electron';
import { APP_NAME, APP_URL_SCHEMES } from '../shared/app-identity';
import { getAvailableCommands, initCommandsCache, onCommandsPublished } from './commands';
import { loadSettings, setExternalSettingsChangeHandler, setSettingsBroadcaster, startSettingsWatcher } from './settings-store';
import { initSnippetStore } from './snippet-store';
import { getNoteById, initNoteStore } from './notes-store';
import { initCanvasStore } from './canvas-store';
import { initQuickLinkStore } from './quicklink-store';
import { pruneClipboardHistoryOlderThan, setClipboardAppBlacklist, startClipboardMonitor, stopClipboardMonitor } from './clipboard-manager';
import { startFileSearchIndexing, stopFileSearchIndexing } from './file-search-index';
import { startAutoQuit } from './auto-quit-manager';
import * as soulver from './soulver-calculator';
import { startElectronMemoryDiagnostics } from './memory-diagnostics-electron';
import { getNativeHelpersAddon } from './native-binary';
import { isCommandDeepLink, parseResourceDeepLink } from './app-deeplinks';
import { osascript } from './proc';
import { ensureWindowManagerWorker, registerWindowManagementIpc, setFrontmostHint, stopWindowManagerWorker } from './window-management';
import {
  configureHotkeys, getCurrentShortcut, registerCommandHotkeys, registerDevToolsShortcut, registerGlobalShortcut,
  stopAllFnCommandWatchers, stopHyperKeyMonitor,
} from './hotkeys';
import { automation, frontmost, refreshSnippetExpander, stopSnippetExpander } from './text-input';
import { refreshEmojiTriggerMonitor, stopEmojiTriggerMonitor } from './emoji-picker';
import {
  broadcast, createLauncherWindow, enterOverlayPolicy, enterRegularPolicy, L, openLauncherFromUserEntry,
  openPreferredDevTools, prepareWindowsForAppQuit, raiseLauncher, scrubInternalClipboardProbe, toggleWindow, hideWindow,
} from './launcher';
import { openCanvasWindow, openNotesWindow, pending } from './app-windows';
import { launchCommandDeepLink, runCommandById } from './system-commands';
import { broadcastSettings, registerIpc } from './ipc';
import { registerBrowserIpc } from './browser-ipc';
import { applyOpenAtLogin, destroyAppTray, handleProtocols, registerSchemes, setApplicationMenu, startInstalledAppsWatchers, stopInstalledAppsWatchers, syncAppTray } from './app-shell';

try { app.setName(APP_NAME); } catch {}

configureHotkeys({
  toggleLauncher: toggleWindow,
  runCommand: runCommandById,
  hyperComboWindows: () => [L.main, L.settings],
  openDevTools: openPreferredDevTools,
});
setFrontmostHint(() => frontmost.last);
// Discovery publishes before notifying, so renderer fetches see the new catalog.
onCommandsPublished(() => broadcast('commands-updated'));
registerSchemes();

app.on('open-url', (event, url) => {
  event.preventDefault();
  // griff://notes/<id> and griff://canvas/<id> (supercmd:// works too).
  const resource = parseResourceDeepLink(url);
  if (resource?.type === 'note') {
    const note = getNoteById(resource.noteId);
    if (note) {
      pending.noteJson = JSON.stringify(note);
      return openNotesWindow('search');
    }
  }
  if (resource?.type === 'canvas') {
    pending.canvasJson = JSON.stringify({ id: resource.canvasId });
    return openCanvasWindow('edit');
  }
  if (isCommandDeepLink(url)) void launchCommandDeepLink(url);
});

app.whenReady().then(() => {
  for (const scheme of APP_URL_SCHEMES) app.setAsDefaultProtocolClient(scheme);
  scrubInternalClipboardProbe('app startup');
  // Warm the worker so the first window command does not wait for the spawn.
  setTimeout(ensureWindowManagerWorker, 0);
  handleProtocols();
  setApplicationMenu();
  syncAppTray();

  const settings = loadSettings();
  applyOpenAtLogin(!!settings.openAtLogin);
  startFileSearchIndexing({ homeDir: app.getPath('home'), includeProtectedHomeRoots: !!settings.fileSearchProtectedRootsEnabled });
  // Reading the clipboard can trigger an Automation dialog, which must not
  // appear during onboarding.
  if (settings.hasSeenOnboarding) {
    startClipboardMonitor();
    setClipboardAppBlacklist(settings.clipboardAppBlacklist);
    pruneClipboardHistoryOlderThan(settings.clipboardHistoryRetentionDays);
  }
  setInterval(() => {
    try { pruneClipboardHistoryOlderThan(loadSettings().clipboardHistoryRetentionDays); } catch (error) { console.error('Clipboard prune tick failed:', error); }
  }, 24 * 60 * 60 * 1000);

  initSnippetStore();
  initNoteStore();
  initCanvasStore();
  initQuickLinkStore();
  try { refreshSnippetExpander(); } catch (error) { console.warn('[SnippetExpander] Failed to start:', error); }
  try { refreshEmojiTriggerMonitor(); } catch (error) { console.warn('[EmojiTrigger] Failed to start:', error); }
  if (settings.autoQuitApps?.length) startAutoQuit(settings.autoQuitApps);

  registerIpc();
  registerBrowserIpc();
  registerWindowManagementIpc();
  setSettingsBroadcaster(broadcastSettings);
  // Settings synced from another Mac: re-register the OS-level shortcuts.
  setExternalSettingsChangeHandler((reloaded) => {
    try {
      if (reloaded.globalShortcut && reloaded.globalShortcut !== getCurrentShortcut()) registerGlobalShortcut(reloaded.globalShortcut);
      registerCommandHotkeys(reloaded.commandHotkeys || {});
    } catch (error) {
      console.warn('[settings-sync] shortcut re-register failed:', error);
    }
  });
  startSettingsWatcher();

  // The Automation prompt only ever appears once; after that this answers
  // instantly, so returning users get System Events features back.
  if (settings.hasSeenOnboarding) {
    setTimeout(() => osascript('tell application "System Events" to return 1', { timeout: 2000 }).then(() => { automation.systemEventsGranted = true; }, () => {}), 3000);
    enterOverlayPolicy();
  } else {
    enterRegularPolicy();
  }

  // Persisted commands make the first open instant; discovery refreshes them.
  initCommandsCache();
  try {
    stopMemoryDiagnostics = startElectronMemoryDiagnostics({ getLauncherWindow: () => L.main, getNativeHelpers: getNativeHelpersAddon });
  } catch {}
  createLauncherWindow();
  void getAvailableCommands().catch((error) => console.warn('[Commands] Startup discovery failed:', error));
  startInstalledAppsWatchers();
  registerGlobalShortcut(settings.globalShortcut);
  registerCommandHotkeys(settings.commandHotkeys);
  registerDevToolsShortcut();

  // Another Griff window gaining focus closes the launcher even if blur was missed.
  app.on('browser-window-focus', (_event, focused) => {
    if (L.main && L.visible && focused !== L.main && !L.suppressBlurHide && L.mode === 'default') hideWindow();
  });

  // did-finish-load comes before React registers its listeners; wait for the
  // renderer, with a fallback so first launch never hangs.
  let entered = false;
  const enter = () => { if (!entered) { entered = true; void openLauncherFromUserEntry(); } };
  ipcMain.once('renderer-ready', enter);
  setTimeout(enter, 5000);

  app.on('activate', () => {
    // A permission dialog can cover onboarding; bring it back when macOS activates us.
    if (L.visible && L.mode === 'onboarding') return raiseLauncher();
    if (L.visible) return;
    const other = BrowserWindow.getAllWindows().find((win) => !win.isDestroyed() && win.isVisible() && win !== L.main);
    if (other) return void (other.isFocused() || other.focus());
    if (!BrowserWindow.getAllWindows().length) {
      createLauncherWindow();
      ipcMain.once('renderer-ready', () => void openLauncherFromUserEntry());
      return;
    }
    void openLauncherFromUserEntry();
  });
});

let stopMemoryDiagnostics = () => {};

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
app.on('before-quit', prepareWindowsForAppQuit);
app.on('will-quit', () => {
  prepareWindowsForAppQuit();
  stopInstalledAppsWatchers();
  globalShortcut.unregisterAll();
  stopWindowManagerWorker();
  stopMemoryDiagnostics();
  stopAllFnCommandWatchers();
  stopHyperKeyMonitor();
  stopClipboardMonitor();
  stopSnippetExpander();
  stopEmojiTriggerMonitor();
  stopFileSearchIndexing();
  try { soulver.shutdown(); } catch {}
  destroyAppTray();
});
