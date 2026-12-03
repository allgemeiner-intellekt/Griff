/**
 * Preload Script
 *
 * Exposes a secure API to the renderer process via contextBridge.
 * Used by both the launcher window and the settings window.
 */

import { contextBridge, ipcRenderer } from 'electron';
import type {
  ClipboardActivation,
  ClipboardDetail,
  ClipboardQuery,
  ClipboardQueryResult,
} from '../shared/clipboard-view';

// In sandboxed preload, require('os') is NOT available.
// Use process.env which IS available in preload.
const _homeDir = process.env.HOME || process.env.USERPROFILE || '/tmp';
const _platform = process.platform;

// The launcher window still runs with contextIsolation: false (a leftover from
// the removed Raycast extension runtime). Other windows run contextIsolated.
// Use the right exposure mechanism for each.
//
// contextBridge.exposeInMainWorld() THROWS when contextIsolation is off,
// so we must branch.
const _contextIsolated = (process as any).contextIsolated !== false;
function exposeToRenderer(name: string, value: any): void {
  if (_contextIsolated) {
    contextBridge.exposeInMainWorld(name, value);
  } else {
    (globalThis as any)[name] = value;
  }
}

// What this document has mounted, to answer main's memory samples with.
let mountedViews: string[] = [];

const electronAPI = {
  // ─── System Info ────────────────────────────────────────────────
  homeDir: _homeDir,
  platform: _platform,

  // ─── Lifecycle ──────────────────────────────────────────────────
  /** Signal main process that the renderer React app has mounted. */
  rendererReady: (): void => { ipcRenderer.send('renderer-ready'); },
  /** Kinds of view currently mounted. Kept here until main takes a memory sample. */
  setMemoryDiagnosticsViews: (views: string[]): void => {
    // Never retain anything large. Main checks the allowlist; a sandboxed
    // preload cannot import it.
    const isShort = Array.isArray(views) && views.length <= 22
      && views.every((view) => typeof view === 'string' && view.length <= 32);
    mountedViews = isShort ? Array.from(views) : [];
  },

  // ─── Calculator (SoulverCore) ───────────────────────────────────
  calculatorEvaluate: (expression: string): Promise<{
    id: number;
    value: string | null;
    raw: number | null;
    type: string;
    iso: string | null;
    error: string | null;
  }> => ipcRenderer.invoke('calculator-evaluate', expression),

  // ─── Launcher ───────────────────────────────────────────────────
  getCommands: (): Promise<any[]> => ipcRenderer.invoke('get-commands'),
  executeCommand: (commandId: string): Promise<boolean> =>
    ipcRenderer.invoke('execute-command', commandId),
  executeCommandAsHotkey: (commandId: string): Promise<boolean> =>
    ipcRenderer.invoke('execute-command-as-hotkey', commandId),
  executeCommandFromWidget: (commandId: string): Promise<boolean> =>
    ipcRenderer.invoke('execute-command-from-widget', commandId),
  hideWindow: (): Promise<void> => ipcRenderer.invoke('hide-window'),
  resizeLauncherWindow: (expanded: boolean): Promise<void> => ipcRenderer.invoke('resize-launcher-window', expanded),
  activateLastFrontmostApp: (): Promise<void> => ipcRenderer.invoke('activate-last-frontmost-app'),
  reportNoViewStatus: (variant: 'processing' | 'success' | 'error', text: string): Promise<void> =>
    ipcRenderer.invoke('no-view-status', variant, text),
  dismissUpdateBanner: (): Promise<void> => ipcRenderer.invoke('dismiss-update-banner'),
  resetLauncherPosition: (): Promise<void> => ipcRenderer.invoke('reset-launcher-position'),
  openDevTools: (): Promise<boolean> => ipcRenderer.invoke('open-devtools'),
  closePromptWindow: (): Promise<void> => ipcRenderer.invoke('close-prompt-window'),
  setLauncherMode: (mode: 'default' | 'onboarding' | 'prompt'): Promise<void> =>
    ipcRenderer.invoke('set-launcher-mode', mode),
  getLastFrontmostApp: (): Promise<{ name: string; path: string; bundleId?: string } | null> =>
    ipcRenderer.invoke('get-last-frontmost-app'),
  restoreLastFrontmostApp: (): Promise<boolean> =>
    ipcRenderer.invoke('restore-last-frontmost-app'),
  onWindowShown: (callback: (payload?: { mode?: 'default' | 'onboarding' | 'prompt'; systemCommandId?: string; selectedTextSnapshot?: string; clipboardSessionKept?: boolean }) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('window-shown', listener);
    return () => {
      ipcRenderer.removeListener('window-shown', listener);
    };
  },
  onSelectionSnapshotUpdated: (callback: (payload?: { selectedTextSnapshot?: string }) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('selection-snapshot-updated', listener);
    return () => {
      ipcRenderer.removeListener('selection-snapshot-updated', listener);
    };
  },
  onWindowHidden: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('window-hidden', listener);
    return () => {
      ipcRenderer.removeListener('window-hidden', listener);
    };
  },
  onCommandsUpdated: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('commands-updated', listener);
    return () => {
      ipcRenderer.removeListener('commands-updated', listener);
    };
  },
  onAiChatsUpdated: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('ai-chats-updated', listener);
    return () => {
      ipcRenderer.removeListener('ai-chats-updated', listener);
    };
  },
  onRunSystemCommand: (callback: (commandId: string) => void) => {
    const listener = (_event: any, commandId: string) => callback(commandId);
    ipcRenderer.on('run-system-command', listener);
    return () => {
      ipcRenderer.removeListener('run-system-command', listener);
    };
  },
  onOnboardingHotkeyPressed: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('onboarding-hotkey-pressed', listener);
    return () => {
      ipcRenderer.removeListener('onboarding-hotkey-pressed', listener);
    };
  },

  // ─── Settings ───────────────────────────────────────────────────
  getSettings: (): Promise<any> => ipcRenderer.invoke('get-settings'),
  recordRootSearchLaunch: (stableKey: string, query: string): Promise<any> =>
    ipcRenderer.invoke('record-root-search-launch', stableKey, query),
  getGlobalShortcutStatus: (): Promise<{
    requestedShortcut: string;
    activeShortcut: string;
    ok: boolean;
  }> => ipcRenderer.invoke('get-global-shortcut-status'),
  appUpdaterGetStatus: (): Promise<{
    state: 'idle' | 'unsupported' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'restarting' | 'error';
    supported: boolean;
    currentVersion: string;
    latestVersion?: string;
    releaseName?: string;
    releaseDate?: string;
    progressPercent?: number;
    transferredBytes?: number;
    totalBytes?: number;
    bytesPerSecond?: number;
    message?: string;
  }> => ipcRenderer.invoke('app-updater-get-status'),
  appUpdaterCheckForUpdates: (): Promise<{
    state: 'idle' | 'unsupported' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'restarting' | 'error';
    supported: boolean;
    currentVersion: string;
    latestVersion?: string;
    releaseName?: string;
    releaseDate?: string;
    progressPercent?: number;
    transferredBytes?: number;
    totalBytes?: number;
    bytesPerSecond?: number;
    message?: string;
  }> => ipcRenderer.invoke('app-updater-check-for-updates'),
  appUpdaterDownloadUpdate: (): Promise<{
    state: 'idle' | 'unsupported' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'restarting' | 'error';
    supported: boolean;
    currentVersion: string;
    latestVersion?: string;
    releaseName?: string;
    releaseDate?: string;
    progressPercent?: number;
    transferredBytes?: number;
    totalBytes?: number;
    bytesPerSecond?: number;
    message?: string;
  }> => ipcRenderer.invoke('app-updater-download-update'),
  appUpdaterQuitAndInstall: (): Promise<boolean> =>
    ipcRenderer.invoke('app-updater-quit-and-install'),
  appUpdaterCheckAndInstall: (): Promise<{ success: boolean; error?: string; message?: string; state?: string }> =>
    ipcRenderer.invoke('app-updater-check-and-install'),
  onAppUpdaterStatus: (callback: (payload: {
    state: 'idle' | 'unsupported' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'restarting' | 'error';
    supported: boolean;
    currentVersion: string;
    latestVersion?: string;
    releaseName?: string;
    releaseDate?: string;
    progressPercent?: number;
    transferredBytes?: number;
    totalBytes?: number;
    bytesPerSecond?: number;
    message?: string;
  }) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('app-updater-status', listener);
    return () => {
      ipcRenderer.removeListener('app-updater-status', listener);
    };
  },
  saveSettings: (patch: any): Promise<any> =>
    ipcRenderer.invoke('save-settings', patch),
  previewRaycastConfigImport: (): Promise<any> =>
    ipcRenderer.invoke('rayconfig-preview'),
  applyRaycastConfigImport: (options: any): Promise<any> =>
    ipcRenderer.invoke('rayconfig-import-apply', options),
  importRaycastConfig: (): Promise<any> =>
    ipcRenderer.invoke('rayconfig-import'),
  onRaycastImportProgress: (callback: (payload: any) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('rayconfig-import-progress', listener);
    return () => {
      ipcRenderer.removeListener('rayconfig-import-progress', listener);
    };
  },
  getAiChatSnapshot: (): Promise<any> =>
    ipcRenderer.invoke('get-ai-chat-snapshot'),
  upsertAiChatConversation: (conversation: any): Promise<any> =>
    ipcRenderer.invoke('upsert-ai-chat-conversation', conversation),
  deleteAiChatConversation: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('delete-ai-chat-conversation', id),
  mergeAiChatSnapshot: (snapshot: any): Promise<any> =>
    ipcRenderer.invoke('merge-ai-chat-snapshot', snapshot),
  getAllCommands: (): Promise<any[]> =>
    ipcRenderer.invoke('get-all-commands'),
  updateGlobalShortcut: (shortcut: string): Promise<boolean> =>
    ipcRenderer.invoke('update-global-shortcut', shortcut),
  setOpenAtLogin: (enabled: boolean): Promise<boolean> =>
    ipcRenderer.invoke('set-open-at-login', enabled),
  replaceSpotlightWithSuperCmdShortcut: (): Promise<boolean> =>
    ipcRenderer.invoke('replace-spotlight-with-supercmd'),
  checkOnboardingPermissions: (): Promise<Record<string, boolean>> =>
    ipcRenderer.invoke('check-onboarding-permissions'),

  onboardingRequestPermission: (
    target: 'accessibility' | 'input-monitoring' | 'home-folder'
  ): Promise<{
    granted: boolean;
    requested: boolean;
    mode: 'prompted' | 'already-granted' | 'manual';
    status?: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
    canPrompt?: boolean;
    error?: string;
  }> =>
    ipcRenderer.invoke('onboarding-request-permission', target),
  updateCommandHotkey: (
    commandId: string,
    hotkey: string
  ): Promise<{ success: boolean; error?: 'duplicate' | 'unavailable'; conflictCommandId?: string }> =>
    ipcRenderer.invoke('update-command-hotkey', commandId, hotkey),
  toggleCommandEnabled: (
    commandId: string,
    enabled: boolean
  ): Promise<boolean> =>
    ipcRenderer.invoke('toggle-command-enabled', commandId, enabled),
  openCustomScriptsFolder: (): Promise<{ success: boolean; folderPath: string; createdSample: boolean }> =>
    ipcRenderer.invoke('open-custom-scripts-folder'),
  onSettingsTabChanged: (callback: (payload: any) => void) => {
    ipcRenderer.on('settings-tab-changed', (_event, payload) => callback(payload));
  },
  onSettingsUpdated: (callback: (settings: any) => void) => {
    const listener = (_event: any, settings: any) => callback(settings);
    ipcRenderer.on('settings-updated', listener);
    return () => {
      ipcRenderer.removeListener('settings-updated', listener);
    };
  },

  // ─── Script Commands ─────────────────────────────────────────────
  runScriptCommand: (payload: {
    commandId: string;
    arguments?: Record<string, any>;
    background?: boolean;
  }): Promise<any> =>
    ipcRenderer.invoke('run-script-command', payload),

  // ─── App Management ────────────────────────────────────────────
  quitApp: (appPath: string, force?: boolean): Promise<boolean> =>
    ipcRenderer.invoke('quit-app', appPath, force),

  // ─── Open URL / Files / Shell ────────────────────────────────────
  openUrl: (url: string, application?: string): Promise<boolean> =>
    ipcRenderer.invoke('open-url', url, application),

  // Write raw binary data to a file (used by the camera capture flow)
  fsWriteBinaryFile: (filePath: string, data: Uint8Array): Promise<void> =>
    ipcRenderer.invoke('fs-write-binary-file', filePath, data),

  // Execute shell commands
  execCommand: (
    command: string,
    args: string[],
    options?: { shell?: boolean | string; input?: string; env?: Record<string, string>; cwd?: string }
  ): Promise<{ stdout: string; stderr: string; exitCode: number }> =>
    ipcRenderer.invoke('exec-command', command, args, options),

  // Get installed applications
  getApplications: (path?: string): Promise<Array<{ name: string; path: string; bundleId?: string; iconDataUrl?: string }>> =>
    ipcRenderer.invoke('get-applications', path),

  // Get default application for a file/URL
  getDefaultApplication: (filePath: string): Promise<{ name: string; path: string; bundleId?: string }> =>
    ipcRenderer.invoke('get-default-application', filePath),

  // Get frontmost application
  getFrontmostApplication: (): Promise<{ name: string; path: string; bundleId?: string } | null> =>
    ipcRenderer.invoke('get-frontmost-application'),

  // Run AppleScript
  runAppleScript: (script: string, options?: { language?: string; humanReadableOutput?: boolean; timeout?: number }): Promise<string> =>
    ipcRenderer.invoke('run-applescript', script, options),

  // Menu Item Search
  getAppMenuItems: (): Promise<{ ok: boolean; items?: Array<{ path: string; title: string; fullPath: string; shortcut?: string | null; enabled: boolean }>; error?: string }> =>
    ipcRenderer.invoke('get-app-menu-items'),
  pressAppMenuItem: (path: string): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('press-app-menu-item', { path }),

  // Calendar
  ensureCalendarAccess: (options?: { prompt?: boolean }): Promise<any> =>
    ipcRenderer.invoke('calendar-ensure-access', options),
  getCalendarEvents: (payload: { start: string; end: string }): Promise<any> =>
    ipcRenderer.invoke('calendar-get-events', payload),

  // App uninstall
  appUninstallScan: (appPath: string) =>
    ipcRenderer.invoke('app-uninstall-scan', appPath),
  appUninstallExecute: (paths: string[]) =>
    ipcRenderer.invoke('app-uninstall-execute', paths),

  // Auto Quit
  autoQuitGetApps: (): Promise<{ bundleId: string; appName: string; timeoutSeconds: number }[]> =>
    ipcRenderer.invoke('auto-quit-get-apps'),
  autoQuitAddApp: (entry: { appPath: string; appName: string; timeoutSeconds: number }): Promise<string | void> =>
    ipcRenderer.invoke('auto-quit-add-app', entry),
  autoQuitRemoveApp: (appPath: string): Promise<void> =>
    ipcRenderer.invoke('auto-quit-remove-app', appPath),
  autoQuitGetDefaultTimeout: (): Promise<number> =>
    ipcRenderer.invoke('auto-quit-get-default-timeout'),
  autoQuitSetDefaultTimeout: (seconds: number): Promise<void> =>
    ipcRenderer.invoke('auto-quit-set-default-timeout', seconds),

  statSync: (filePath: string): { exists: boolean; isDirectory: boolean; isFile: boolean; size: number } =>
    ipcRenderer.sendSync('stat-sync', filePath),

  getFileIconDataUrl: (filePath: string, size = 20): Promise<string | null> =>
    ipcRenderer.invoke('get-file-icon-data-url', filePath, size),
  getAppIconDataUrl: (appPath: string, size = 32): Promise<string | null> =>
    ipcRenderer.invoke('get-app-icon-data-url', appPath, size),
  searchIndexedFiles: (
    query: string,
    options?: { limit?: number }
  ): Promise<Array<{ path: string; name: string; parentPath: string; displayPath: string; isDirectory: boolean }>> =>
    ipcRenderer.invoke('file-search-query', query, options),
  getFileSearchIndexStatus: (): Promise<{
    indexing: boolean;
    ready: boolean;
    indexedEntryCount: number;
    lastIndexedAt: number | null;
    homeDirectory: string;
    includeRoots: string[];
    excludedDirectoryNames: string[];
    excludedTopLevelDirectories: string[];
    protectedTopLevelDirectories: string[];
    includeProtectedHomeRoots: boolean;
    lastError: string | null;
  }> => ipcRenderer.invoke('file-search-status'),
  refreshFileSearchIndex: (reason?: string): Promise<{
    indexing: boolean;
    ready: boolean;
    indexedEntryCount: number;
    lastIndexedAt: number | null;
    homeDirectory: string;
    includeRoots: string[];
    excludedDirectoryNames: string[];
    excludedTopLevelDirectories: string[];
    protectedTopLevelDirectories: string[];
    includeProtectedHomeRoots: boolean;
    lastError: string | null;
  }> => ipcRenderer.invoke('file-search-refresh', reason),

  // Get system appearance (dark/light)
  getAppearance: (): Promise<'dark' | 'light'> =>
    ipcRenderer.invoke('get-appearance'),

  // ─── Clipboard Manager ────────────────────────────────────────────
  clipboardSessionOpen: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke('clipboard-session-open', sessionId),
  clipboardSessionClose: (sessionId: string): Promise<void> =>
    ipcRenderer.invoke('clipboard-session-close', sessionId),
  clipboardSessionQuery: (sessionId: string, query: ClipboardQuery): Promise<ClipboardQueryResult | null> =>
    ipcRenderer.invoke('clipboard-session-query', sessionId, query),
  clipboardSessionItem: (sessionId: string, id: string): Promise<ClipboardDetail | null> =>
    ipcRenderer.invoke('clipboard-session-item', sessionId, id),
  onClipboardSessionChanged: (callback: (sessionId: string) => void) => {
    const listener = (_event: any, sessionId: string) => callback(sessionId);
    ipcRenderer.on('clipboard-session-changed', listener);
    return () => {
      ipcRenderer.removeListener('clipboard-session-changed', listener);
    };
  },
  onClipboardSessionEnded: (callback: (sessionId: string, restart: boolean) => void) => {
    const listener = (_event: any, sessionId: string, restart: boolean) => callback(sessionId, restart);
    ipcRenderer.on('clipboard-session-ended', listener);
    return () => {
      ipcRenderer.removeListener('clipboard-session-ended', listener);
    };
  },
  clipboardClearHistory: (): Promise<string[]> =>
    ipcRenderer.invoke('clipboard-clear-history'),
  clipboardDeleteItem: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('clipboard-delete-item', id),
  clipboardCopyItem: (sessionId: string, id: string, version: string): Promise<ClipboardActivation> =>
    ipcRenderer.invoke('clipboard-copy-item', sessionId, id, version),
  clipboardPasteItem: (sessionId: string, id: string, version: string): Promise<ClipboardActivation> =>
    ipcRenderer.invoke('clipboard-paste-item', sessionId, id, version),
  clipboardTogglePin: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('clipboard-toggle-pin', id),
  clipboardMovePinned: (id: string, direction: 'up' | 'down'): Promise<boolean> =>
    ipcRenderer.invoke('clipboard-move-pinned', id, direction),
  clipboardSaveAsSnippet: (id: string, version: string): Promise<any | null> =>
    ipcRenderer.invoke('clipboard-save-as-snippet', id, version),
  clipboardSaveAsFile: (id: string, version: string): Promise<boolean> =>
    ipcRenderer.invoke('clipboard-save-as-file', id, version),
  clipboardSetEnabled: (enabled: boolean): Promise<void> =>
    ipcRenderer.invoke('clipboard-set-enabled', enabled),
  clipboardWrite: (payload: { text?: string; html?: string; file?: string }): Promise<boolean> =>
    ipcRenderer.invoke('clipboard-write', payload),

  // ─── Browser Search ───────────────────────────────────────────────
  browserSearchOpen: (input: string): Promise<{ ok: boolean; type: 'url' | 'search' | 'bookmark' | null; url: string | null }> =>
    ipcRenderer.invoke('browser-search:open', input),
  browserSearchResolve: (input: string): Promise<{ type: 'url' | 'search'; url: string; host: string } | null> =>
    ipcRenderer.invoke('browser-search:resolve', input),
  browserSearchRevision: (): Promise<number> =>
    ipcRenderer.invoke('browser-search:revision'),
  browserSearchStats: (): Promise<any> =>
    ipcRenderer.invoke('browser-search:stats'),
  browserSearchListEntries: (): Promise<any> =>
    ipcRenderer.invoke('browser-search:list-entries'),
  browserSearchAutocomplete: (input: string): Promise<{ completion: string; suffix: string; entry: any } | null> =>
    ipcRenderer.invoke('browser-search:autocomplete', input),
  browserSearchSuggest: (input: string): Promise<string | null> =>
    ipcRenderer.invoke('browser-search:suggest', input),
  browserSearchSuggestMany: (input: string, limit?: number, provider?: { key?: string; host?: string; name?: string }): Promise<string[]> =>
    ipcRenderer.invoke('browser-search:suggest-many', input, limit, provider),
  webSearchListBangs: (): Promise<any[]> =>
    ipcRenderer.invoke('web-search:list-bangs'),
  browserSearchClearHistory: (): Promise<boolean> =>
    ipcRenderer.invoke('browser-search:clear-history'),
  browserSearchListBrowsers: (): Promise<{ id: string; name: string; available: boolean }[]> =>
    ipcRenderer.invoke('browser-search:list-browsers'),
  browserSearchListProfiles: (): Promise<any[]> =>
    ipcRenderer.invoke('browser-search:list-profiles'),
  browserSearchImport: (
    browserId: string
  ): Promise<{ imported: number; skipped: number; total: number; reason?: string }> =>
    ipcRenderer.invoke('browser-search:import', browserId),
  browserSearchImportProfile: (
    profileSourceId: string
  ): Promise<{ imported: number; skipped: number; total: number; reason?: string }> =>
    ipcRenderer.invoke('browser-search:import-profile', profileSourceId),
  browserProfilesList: (): Promise<any[]> =>
    ipcRenderer.invoke('browserProfiles:list'),
  browserProfilesStatuses: (): Promise<any[]> =>
    ipcRenderer.invoke('browserProfiles:statuses'),
  browserProfilesAdd: (profileId: string): Promise<any[]> =>
    ipcRenderer.invoke('browserProfiles:add', profileId),
  browserProfilesSaveOrder: (ids: string[]): Promise<any[]> =>
    ipcRenderer.invoke('browserProfiles:saveOrder', ids),
  browserProfilesRename: (profileId: string, displayName: string): Promise<any[]> =>
    ipcRenderer.invoke('browserProfiles:rename', profileId, displayName),
  browserProfilesRemove: (profileId: string): Promise<{ ok: boolean; profiles: any[]; removedEntries: number; removedTabs: number }> =>
    ipcRenderer.invoke('browserProfiles:remove', profileId),
  browserSearchOpenProfile: (
    input: string,
    options?: { event?: { altKey?: boolean; numberKey?: string | number | null }; sourceProfileId?: string | null }
  ): Promise<{ ok: boolean; type: 'url' | 'search' | 'bookmark' | null; url: string | null; profile: any | null }> =>
    ipcRenderer.invoke('browser-search:open-profile', input, options),
  onBrowserSearchHistoryChanged: (callback: () => void): (() => void) => {
    const listener = (_event: any) => callback();
    ipcRenderer.on('browser-search-history-changed', listener);
    return () => {
      ipcRenderer.removeListener('browser-search-history-changed', listener);
    };
  },
  browserTabsList: (): Promise<any[]> =>
    ipcRenderer.invoke('browser-tabs:list'),
  browserTabsOpen: (input: string): Promise<{ ok: boolean; url: string | null; tab: any | null }> =>
    ipcRenderer.invoke('browser-tabs:open', input),
  browserTabsOpenUrlProfile: (
    url: string,
    options?: { event?: { altKey?: boolean; numberKey?: string | number | null }; sourceProfileId?: string | null }
  ): Promise<{ ok: boolean; url: string | null; profile: any | null }> =>
    ipcRenderer.invoke('browser-tabs:open-url-profile', url, options),
  browserTabsFocus: (input: string): Promise<{ ok: boolean; url: string | null; tab: any | null; reason?: string }> =>
    ipcRenderer.invoke('browser-tabs:focus', input),
  browserTabsFocusTarget: (input: { profileSourceId: string; windowId: string | number; tabId: string | number }): Promise<{ ok: boolean; reason?: string }> =>
    ipcRenderer.invoke('browser-tabs:focus-target', input),
  onBrowserTabsChanged: (callback: () => void): (() => void) => {
    const listener = (_event: any) => callback();
    ipcRenderer.on('browser-tabs-changed', listener);
    return () => {
      ipcRenderer.removeListener('browser-tabs-changed', listener);
    };
  },
  onModifierStateChanged: (callback: (state: { altKey?: boolean }) => void): (() => void) => {
    const listener = (_event: any, state: any) => callback(state || {});
    ipcRenderer.on('modifier-state-changed', listener);
    return () => {
      ipcRenderer.removeListener('modifier-state-changed', listener);
    };
  },

  getSelectedText: (): Promise<string> =>
    ipcRenderer.invoke('get-selected-text'),
  getSelectedTextStrict: (): Promise<string> =>
    ipcRenderer.invoke('get-selected-text-strict'),

  // ─── Snippet Manager ────────────────────────────────────────────
  snippetGetAll: (): Promise<any[]> =>
    ipcRenderer.invoke('snippet-get-all'),
  snippetSearch: (query: string): Promise<any[]> =>
    ipcRenderer.invoke('snippet-search', query),
  snippetCreate: (data: any): Promise<any> =>
    ipcRenderer.invoke('snippet-create', data),
  snippetUpdate: (id: string, data: any): Promise<any> =>
    ipcRenderer.invoke('snippet-update', id, data),
  snippetDelete: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('snippet-delete', id),
  snippetDeleteAll: (): Promise<number> =>
    ipcRenderer.invoke('snippet-delete-all'),
  snippetDuplicate: (id: string): Promise<any> =>
    ipcRenderer.invoke('snippet-duplicate', id),
  snippetTogglePin: (id: string): Promise<any> =>
    ipcRenderer.invoke('snippet-toggle-pin', id),
  snippetGetByKeyword: (keyword: string): Promise<any | null> =>
    ipcRenderer.invoke('snippet-get-by-keyword', keyword),
  snippetGetDynamicFields: (id: string): Promise<Array<{ key: string; name: string; defaultValue?: string }>> =>
    ipcRenderer.invoke('snippet-get-dynamic-fields', id),
  snippetRender: (id: string, dynamicValues?: Record<string, string>): Promise<string | null> =>
    ipcRenderer.invoke('snippet-render', id, dynamicValues),
  snippetCopyToClipboard: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('snippet-copy-to-clipboard', id),
  snippetCopyToClipboardResolved: (id: string, dynamicValues?: Record<string, string>): Promise<boolean> =>
    ipcRenderer.invoke('snippet-copy-to-clipboard-resolved', id, dynamicValues),
  snippetPaste: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('snippet-paste', id),
  snippetPasteResolved: (id: string, dynamicValues?: Record<string, string>): Promise<boolean> =>
    ipcRenderer.invoke('snippet-paste-resolved', id, dynamicValues),
  snippetImport: (): Promise<{ imported: number; skipped: number }> =>
    ipcRenderer.invoke('snippet-import'),
  snippetExport: (): Promise<boolean> =>
    ipcRenderer.invoke('snippet-export'),

  // ─── Notes Manager ─────────────────────────────────────────────
  noteGetAll: (): Promise<any[]> =>
    ipcRenderer.invoke('note-get-all'),
  noteSearch: (query: string): Promise<any[]> =>
    ipcRenderer.invoke('note-search', query),
  noteCreate: (data: any): Promise<any> =>
    ipcRenderer.invoke('note-create', data),
  noteUpdate: (id: string, data: any): Promise<any> =>
    ipcRenderer.invoke('note-update', id, data),
  noteDelete: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('note-delete', id),
  noteDeleteAll: (): Promise<number> =>
    ipcRenderer.invoke('note-delete-all'),
  noteDuplicate: (id: string): Promise<any> =>
    ipcRenderer.invoke('note-duplicate', id),
  noteTogglePin: (id: string): Promise<any> =>
    ipcRenderer.invoke('note-toggle-pin', id),
  noteCopyToClipboard: (id: string, format: string): Promise<boolean> =>
    ipcRenderer.invoke('note-copy-to-clipboard', id, format),
  noteExportToFile: (id: string, format: string): Promise<boolean> =>
    ipcRenderer.invoke('note-export-to-file', id, format),
  noteExport: (): Promise<boolean> =>
    ipcRenderer.invoke('note-export'),
  noteImport: (): Promise<{ imported: number; skipped: number }> =>
    ipcRenderer.invoke('note-import'),
  openNotesWindow: (mode?: string, noteJson?: string): Promise<void> =>
    ipcRenderer.invoke('open-notes-window', mode, noteJson),
  notesGetPending: (): Promise<string | null> =>
    ipcRenderer.invoke('notes-get-pending'),
  onNotesMode: (callback: (payload: any) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('notes-mode-changed', listener);
    return () => {
      ipcRenderer.removeListener('notes-mode-changed', listener);
    };
  },

  // ─── Canvas Manager ────────────────────────────────────────────
  canvasGetAll: (): Promise<any[]> =>
    ipcRenderer.invoke('canvas-get-all'),
  canvasSearch: (query: string): Promise<any[]> =>
    ipcRenderer.invoke('canvas-search', query),
  canvasCreate: (data: any): Promise<any> =>
    ipcRenderer.invoke('canvas-create', data),
  canvasUpdate: (id: string, data: any): Promise<any> =>
    ipcRenderer.invoke('canvas-update', id, data),
  canvasDelete: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('canvas-delete', id),
  canvasDuplicate: (id: string): Promise<any> =>
    ipcRenderer.invoke('canvas-duplicate', id),
  canvasTogglePin: (id: string): Promise<any> =>
    ipcRenderer.invoke('canvas-toggle-pin', id),
  canvasGetScene: (id: string): Promise<any> =>
    ipcRenderer.invoke('canvas-get-scene', id),
  canvasSaveScene: (id: string, scene: any): Promise<void> =>
    ipcRenderer.invoke('canvas-save-scene', id, scene),
  canvasExport: (id: string, format: string): Promise<boolean> =>
    ipcRenderer.invoke('canvas-export', id, format),
  canvasSaveThumbnail: (id: string, svgString: string): Promise<void> =>
    ipcRenderer.invoke('canvas-save-thumbnail', id, svgString),
  canvasGetThumbnail: (id: string): Promise<string | null> =>
    ipcRenderer.invoke('canvas-get-thumbnail', id),
  openCanvasWindow: (mode?: string, canvasJson?: string): Promise<void> =>
    ipcRenderer.invoke('open-canvas-window', mode, canvasJson),
  canvasCheckInstalled: (): Promise<boolean> =>
    ipcRenderer.invoke('canvas-check-installed'),
  canvasInstall: (): Promise<void> =>
    ipcRenderer.invoke('canvas-install'),
  onCanvasMode: (callback: (payload: any) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('canvas-mode-changed', listener);
    return () => {
      ipcRenderer.removeListener('canvas-mode-changed', listener);
    };
  },
  onCanvasInstallStatus: (callback: (payload: any) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('canvas-install-status', listener);
    return () => {
      ipcRenderer.removeListener('canvas-install-status', listener);
    };
  },
  onCanvasAddLibrary: (callback: (payload: any) => void) => {
    const listener = (_event: any, payload: any) => callback(payload);
    ipcRenderer.on('canvas-add-library', listener);
    return () => {
      ipcRenderer.removeListener('canvas-add-library', listener);
    };
  },
  saveCanvasLibrary: (items: any[]): Promise<void> => ipcRenderer.invoke('canvas-save-library', items),
  loadCanvasLibrary: (): Promise<any[]> => ipcRenderer.invoke('canvas-load-library'),
  onCanvasSaveBeforeClose: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('canvas-save-before-close', listener);
    return () => { ipcRenderer.removeListener('canvas-save-before-close', listener); };
  },
  onCanvasThumbnailUpdated: (callback: (id: string) => void) => {
    const listener = (_event: any, id: string) => callback(id);
    ipcRenderer.on('canvas-thumbnail-updated', listener);
    return () => { ipcRenderer.removeListener('canvas-thumbnail-updated', listener); };
  },
  onCanvasListUpdated: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('canvas-list-updated', listener);
    return () => { ipcRenderer.removeListener('canvas-list-updated', listener); };
  },
  canvasSaveComplete: (): void => { ipcRenderer.send('canvas-save-complete'); },

  quickLinkGetAll: (): Promise<any[]> =>
    ipcRenderer.invoke('quicklink-get-all'),
  quickLinkSearch: (query: string): Promise<any[]> =>
    ipcRenderer.invoke('quicklink-search', query),
  quickLinkGetDynamicFields: (id: string): Promise<Array<{ key: string; name: string; defaultValue?: string }>> =>
    ipcRenderer.invoke('quicklink-get-dynamic-fields', id),
  quickLinkCreate: (data: any): Promise<any> =>
    ipcRenderer.invoke('quicklink-create', data),
  quickLinkUpdate: (id: string, data: any): Promise<any> =>
    ipcRenderer.invoke('quicklink-update', id, data),
  quickLinkDelete: (id: string): Promise<boolean> =>
    ipcRenderer.invoke('quicklink-delete', id),
  quickLinkDuplicate: (id: string): Promise<any> =>
    ipcRenderer.invoke('quicklink-duplicate', id),
  quickLinkOpen: (id: string, dynamicValues?: Record<string, string>): Promise<boolean> =>
    ipcRenderer.invoke('quicklink-open', id, dynamicValues),
  typeTextLive: (text: string): Promise<boolean> =>
    ipcRenderer.invoke('type-text-live', text),

  replaceLiveText: (previousText: string, nextText: string): Promise<boolean> =>
    ipcRenderer.invoke('replace-live-text', previousText, nextText),
  promptApplyGeneratedText: (payload: { previousText?: string; nextText: string }): Promise<boolean> =>
    ipcRenderer.invoke('prompt-apply-generated-text', payload),

  // ─── Native Helpers ─────────────────────────────────────────────
  pickFiles: (options?: {
    allowMultipleSelection?: boolean;
    canChooseDirectories?: boolean;
    canChooseFiles?: boolean;
    showHiddenFiles?: boolean;
  }): Promise<string[]> =>
    ipcRenderer.invoke('pick-files', options),
  pickLauncherBackgroundImage: (): Promise<string | null> =>
    ipcRenderer.invoke('pick-launcher-background-image'),

  // ─── Settings Folder Location ──────────────────────────────────
  getSettingsLocation: (): Promise<{ path: string | null; defaultPath: string }> =>
    ipcRenderer.invoke('get-settings-location'),
  pickSettingsFolder: (): Promise<{ path: string; hasExisting: boolean } | null> =>
    ipcRenderer.invoke('pick-settings-folder'),
  relocateSettings: (
    args: { targetDir: string; mode: 'move' | 'adopt' | 'replace' }
  ): Promise<{ ok: boolean; settings?: any; path?: string; error?: string }> =>
    ipcRenderer.invoke('relocate-settings', args),
  resetSettingsLocation: (): Promise<{ ok: boolean; settings?: any; path?: string; error?: string }> =>
    ipcRenderer.invoke('reset-settings-location'),

  // ─── AI ────────────────────────────────────────────────────────
  aiAsk: (requestId: string, prompt: string, options?: { model?: string; creativity?: number; systemPrompt?: string }): Promise<void> =>
    ipcRenderer.invoke('ai-ask', requestId, prompt, options),
  aiChat: (requestId: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>, options?: { model?: string; creativity?: number; systemPrompt?: string }): Promise<void> =>
    ipcRenderer.invoke('ai-chat', requestId, messages, options),
  aiCancel: (requestId: string): Promise<void> =>
    ipcRenderer.invoke('ai-cancel', requestId),
  aiIsAvailable: (): Promise<boolean> =>
    ipcRenderer.invoke('ai-is-available'),

  onAIStreamChunk: (callback: (data: { requestId: string; chunk: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data);
    ipcRenderer.on('ai-stream-chunk', listener);
    return () => { ipcRenderer.removeListener('ai-stream-chunk', listener); };
  },
  onAIStreamDone: (callback: (data: { requestId: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data);
    ipcRenderer.on('ai-stream-done', listener);
    return () => { ipcRenderer.removeListener('ai-stream-done', listener); };
  },
  onAIStreamError: (callback: (data: { requestId: string; error: string }) => void) => {
    const listener = (_event: any, data: any) => callback(data);
    ipcRenderer.on('ai-stream-error', listener);
    return () => { ipcRenderer.removeListener('ai-stream-error', listener); };
  },
  onPromptInsertText: (callback: (text: string) => void) => {
    const listener = (_event: any, text: string) => callback(text);
    ipcRenderer.on('prompt-insert-text', listener);
    return () => { ipcRenderer.removeListener('prompt-insert-text', listener); };
  },

  // ─── Ollama Model Management ────────────────────────────────────
  ollamaStatus: (): Promise<{ running: boolean; models: any[] }> =>
    ipcRenderer.invoke('ollama-status'),
  ollamaPull: (requestId: string, modelName: string): Promise<void> =>
    ipcRenderer.invoke('ollama-pull', requestId, modelName),
  ollamaDelete: (modelName: string): Promise<{ success: boolean; error: string | null }> =>
    ipcRenderer.invoke('ollama-delete', modelName),
  ollamaOpenDownload: (): Promise<boolean> =>
    ipcRenderer.invoke('ollama-open-download'),
  onOllamaPullProgress: (callback: (data: { requestId: string; status: string; digest: string; total: number; completed: number }) => void) => {
    ipcRenderer.on('ollama-pull-progress', (_event: any, data: any) => callback(data));
  },
  onOllamaPullDone: (callback: (data: { requestId: string }) => void) => {
    ipcRenderer.on('ollama-pull-done', (_event: any, data: any) => callback(data));
  },
  onOllamaPullError: (callback: (data: { requestId: string; error: string }) => void) => {
    ipcRenderer.on('ollama-pull-error', (_event: any, data: any) => callback(data));
  },

  // ─── Hyper Key ──────────────────────────────────────────────────
  onHyperKeyCombo: (callback: (key: string) => void) => {
    const listener = (_event: any, key: string) => callback(key);
    ipcRenderer.on('hyper-key-combo', listener);
    return () => {
      ipcRenderer.removeListener('hyper-key-combo', listener);
    };
  },

  // ─── WindowManagement ────────────────────────────────────────────
  getActiveWindow: (): Promise<any> =>
    ipcRenderer.invoke('window-management-get-active-window'),
  getWindowManagementTargetWindow: (): Promise<any> =>
    ipcRenderer.invoke('window-management-get-target-window'),
  getWindowManagementContext: (): Promise<any> =>
    ipcRenderer.invoke('window-management-get-context'),
  getWindowsOnActiveDesktop: (): Promise<any[]> =>
    ipcRenderer.invoke('window-management-get-windows-on-active-desktop'),
  getDesktops: (): Promise<any[]> =>
    ipcRenderer.invoke('window-management-get-desktops'),
  setWindowLayout: (items: any[]): Promise<boolean> =>
    ipcRenderer.invoke('window-management-set-window-layout', items),
  getWindowManagementSnapshot: (): Promise<any> =>
    ipcRenderer.invoke('window-management-snapshot'),
};

exposeToRenderer('electron', electronAPI);

// ─── Local memory record ────────────────────────────────────────
// Only the launcher runs without context isolation. It answers main's requests;
// there is no timer here. Numbers only. Captured at load, before other code in
// this world can replace these globals.
if (!_contextIsolated) {
  const proc = process as any;
  let v8: any = null;
  try { v8 = require('v8'); } catch {}
  ipcRenderer.on('memory-diagnostics-request', (_event, id: number) => {
    const figures: Record<string, number> = {};
    try {
      const heap = v8.getHeapStatistics();
      figures.usedHeapBytes = heap.used_heap_size;
      figures.totalHeapBytes = heap.total_heap_size;
      figures.heapLimitBytes = heap.heap_size_limit;
      figures.mallocedBytes = heap.malloced_memory;
      figures.externalBytes = heap.external_memory;
      figures.nativeContexts = heap.number_of_native_contexts;
      figures.detachedContexts = heap.number_of_detached_contexts;
    } catch {}
    try {
      // Electron reports KiB here.
      const blink = proc.getBlinkMemoryInfo();
      figures.blinkAllocatedBytes = blink.allocated * 1024;
      figures.blinkTotalBytes = blink.total * 1024;
    } catch {}
    ipcRenderer.send('memory-diagnostics-answer', id, figures, mountedViews);
  });
}
