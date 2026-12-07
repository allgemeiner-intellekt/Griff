/**
 * Opens launcher views for system commands, whether run from the launcher,
 * sent by main, or attached to the window being shown, and decides what the
 * launcher looks like when it is shown again.
 */
import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';
import type { AppViewManager } from './useAppViewManager';
import { WINDOW_COMMAND_PREFIX } from '../../../shared/window-layouts';
import {
  BROWSER_SEARCH_BOOKMARKS_COMMAND_ID,
  BROWSER_SEARCH_HISTORY_COMMAND_ID,
  BROWSER_SEARCH_OPEN_TABS_COMMAND_ID,
  type BrowserResultsViewScope,
} from '../utils/browser-search-commands';
import { WEB_SEARCH_COMMAND_ID } from '../utils/web-search-bangs';
import { refreshThemeFromStorage, setForcedTheme } from '../utils/theme';

const BROWSER_SCOPES: Record<string, BrowserResultsViewScope> = {
  [BROWSER_SEARCH_OPEN_TABS_COMMAND_ID]: 'open-tabs',
  [BROWSER_SEARCH_BOOKMARKS_COMMAND_ID]: 'bookmarks',
  [BROWSER_SEARCH_HISTORY_COMMAND_ID]: 'history',
};
/** Views that open the launcher expanded when it is compact. */
const EXPANDED_VIEWS = new Set([
  'system-clipboard-manager', 'system-search-snippets', 'system-create-snippet', 'system-search-notes', 'system-search-canvases',
  'system-search-quicklinks', 'system-create-quicklink', 'system-search-files', WEB_SEARCH_COMMAND_ID, ...Object.keys(BROWSER_SCOPES),
  'system-my-schedule', 'system-camera',
]);
/** Commands main may show the launcher for. */
const ROUTED = new Set([...EXPANDED_VIEWS, 'system-create-note', 'system-create-canvas', 'system-open-onboarding']);
ROUTED.delete(WEB_SEARCH_COMMAND_ID);
const COMMANDS_REFRESH_TTL_MS = 5 * 60_000;

export type LauncherRoutingOptions = {
  views: AppViewManager;
  hasPersistableView: boolean;
  inputRef: React.RefObject<HTMLInputElement>;
  directLaunchGuardUntilRef: React.MutableRefObject<number>;
  popToRootTimeoutMsRef: React.MutableRefObject<number>;
  lastWindowHiddenAtRef: React.MutableRefObject<number>;
  commandCount: number;
  lastCommandsFetchAtRef: React.MutableRefObject<number>;
  expandLauncherForDirectLaunch: () => void;
  setIsCompactCollapsed: (collapsed: boolean) => void;
  setSearchQuery: (query: string) => void;
  setSelectedIndex: (index: number) => void;
  closeMenus: () => void;
  exitAiMode: () => void;
  setAiAvailable: (available: boolean) => void;
  resetCursorPromptState: () => void;
  fetchCommands: (options?: { showLoading?: boolean }) => unknown;
  loadLauncherPreferences: () => unknown;
  openWebSearchMode: (query?: string) => void;
  setWebSearchQuery: (query: string | null) => void;
  setBrowserResultsViewQuery: (query: string | null) => void;
  setBrowserResultsViewScope: (scope: BrowserResultsViewScope) => void;
  setBrowserHistoryProfileMenuOpen: (open: boolean) => void;
  refreshBrowserOpenTabs: () => unknown;
  refreshBrowserEntriesIfStale: () => unknown;
};

export function useLauncherRouting(options: LauncherRoutingOptions) {
  const latest = useRef(options);
  latest.current = options;

  /** Handles commands the launcher itself shows or runs; false for anything else. */
  const runLocalSystemCommand = useCallback(async (commandId: string, fromMainEvent = false): Promise<boolean> => {
    const o = latest.current;
    const v = o.views;
    if (EXPANDED_VIEWS.has(commandId)) o.expandLauncherForDirectLaunch();
    o.setBrowserResultsViewQuery(null);
    o.setWebSearchQuery(null);
    const scope = BROWSER_SCOPES[commandId];
    if (scope) {
      v.resetAllViews();
      if (scope === 'history') o.setBrowserHistoryProfileMenuOpen(false);
      if (scope === 'open-tabs') o.refreshBrowserOpenTabs(); else o.refreshBrowserEntriesIfStale();
      o.setBrowserResultsViewScope(scope);
      o.setBrowserResultsViewQuery('');
      return true;
    }
    if (commandId.startsWith(WINDOW_COMMAND_PREFIX) || commandId === 'system-cursor-prompt') {
      // Window presets run in main, which knows the real target window.
      await window.electron.executeCommand(commandId);
      return true;
    }
    const toRoot = () => { o.setSearchQuery(''); o.setSelectedIndex(0); };
    const handlers: Record<string, () => unknown> = {
      'system-open-onboarding': async () => { await window.electron.setLauncherMode('onboarding'); v.openOnboarding(); },
      'system-clipboard-manager': () => v.openClipboardManager(fromMainEvent),
      'system-search-snippets': () => v.openSnippetManager('search'),
      'system-create-snippet': () => v.openSnippetManager('create'),
      'system-search-notes': v.openNotesSearch,
      'system-create-note': () => window.electron.openNotesWindow('create'),
      'system-search-canvases': v.openCanvasSearch,
      'system-create-canvas': () => window.electron.openCanvasWindow('create'),
      'system-search-quicklinks': () => v.openQuickLinkManager('search'),
      'system-create-quicklink': () => v.openQuickLinkManager('create'),
      'system-search-files': v.openFileSearch,
      [WEB_SEARCH_COMMAND_ID]: () => o.openWebSearchMode(''),
      'system-my-schedule': v.openSchedule,
      'system-camera': v.openCamera,
      'system-menu-item-search': () => { v.openMenuItemSearch(); toRoot(); },
      'system-window-management': async () => {
        if (v.showWindowManager) return v.setShowWindowManager(false);
        v.openWindowManager();
        toRoot();
        // Hide only when the launcher has focus (launched from it); hiding after a
        // global hotkey would blur and close the detached window manager panel.
        if (document.hasFocus()) await window.electron.hideWindow().catch(() => {});
      },
      'system-import-snippets': () => window.electron.snippetImport(),
      'system-export-snippets': () => window.electron.snippetExport(),
      'system-empty-trash': async () => {
        if (window.confirm('Are you sure you want to permanently delete the items in the Trash?')) await window.electron.executeCommand('system-empty-trash');
      },
      'system-reset-launcher-position': async () => { await window.electron.resetLauncherPosition(); await window.electron.hideWindow(); },
    };
    const handler = handlers[commandId];
    if (!handler) return false;
    await handler();
    return true;
  }, []);

  useEffect(() => window.electron.onRunSystemCommand(async (commandId: string) => {
    try {
      await runLocalSystemCommand(commandId, true);
    } catch (error) {
      console.error('Failed to run system command from main process:', error);
    }
  }), [runLocalSystemCommand]);

  useEffect(() => window.electron.onWindowShown((payload) => {
    const o = latest.current;
    const v = o.views;
    const routed = String(payload?.systemCommandId || '');
    const onboarding = payload?.mode === 'onboarding' || routed === 'system-open-onboarding';
    setForcedTheme(onboarding ? 'dark' : null, false);
    if (!onboarding) refreshThemeFromStorage(false);

    if (payload?.mode === 'prompt') {
      v.openCursorPrompt();
      o.resetCursorPromptState();
      return;
    }
    v.close('showCursorPrompt');
    if (routed) {
      v.close('showCamera', 'showWindowManager', 'showQuickLinkManager', 'scriptCommandSetup', 'scriptCommandOutput');
      o.setBrowserResultsViewQuery(null);
      o.exitAiMode();
      if (!onboarding) o.expandLauncherForDirectLaunch();
      if (routed === 'system-open-onboarding') return v.openOnboarding();
      if (ROUTED.has(routed)) return void runLocalSystemCommand(routed, true);
    }

    // A direct launch is already on its way; keep the launcher expanded for it.
    if (Date.now() <= o.directLaunchGuardUntilRef.current) {
      o.exitAiMode();
      o.expandLauncherForDirectLaunch();
      return;
    }

    v.close('showWindowManager', 'scriptCommandSetup', 'scriptCommandOutput');
    const timeout = o.popToRootTimeoutMsRef.current;
    const hiddenAt = o.lastWindowHiddenAtRef.current;
    // Main owns how long a clipboard session lasts; it knows about failed pastes.
    const popToRoot = !payload?.clipboardSessionKept && (timeout === 0 || (hiddenAt > 0 && Date.now() - hiddenAt > timeout));
    if (popToRoot) {
      o.closeMenus();
      v.close('showClipboardManager', 'showSnippetManager', 'showNotesSearch', 'showCanvasSearch', 'showQuickLinkManager', 'showFileSearch', 'showCamera', 'showSchedule');
    } else if (o.hasPersistableView) {
      // An internal view (Clipboard, Snippets, File Search...) stays as it was.
      o.setIsCompactCollapsed(false);
      void window.electron.resizeLauncherWindow(true);
      return;
    }
    o.setIsCompactCollapsed(true);
    o.exitAiMode();
    // Focus before any IO: a keystroke right behind the show event must land in the input.
    o.inputRef.current?.focus();

    // Housekeeping waits past first paint so it does not compete with typing.
    const deferred = () => {
      const current = latest.current;
      if (current.commandCount === 0 || Date.now() - current.lastCommandsFetchAtRef.current > COMMANDS_REFRESH_TTL_MS) current.fetchCommands({ showLoading: false });
      current.loadLauncherPreferences();
      window.electron.aiIsAvailable().then(current.setAiAvailable);
    };
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(deferred, { timeout: 200 });
    else setTimeout(deferred, 0);
  }), [runLocalSystemCommand]);

  return runLocalSystemCommand;
}
