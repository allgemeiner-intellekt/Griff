/**
 * Preload: exposes `window.electron` (typed by ElectronAPI in
 * src/renderer/types/electron.d.ts) to every window.
 */
import { contextBridge, ipcRenderer } from 'electron';
import type { ElectronAPI } from '../renderer/types/electron';

type ApiKey = keyof ElectronAPI;
const invoke = (channel: string) => (...args: unknown[]) => ipcRenderer.invoke(channel, ...args);
const subscribe = (channel: string) => (callback: (...args: any[]) => void) => {
  const listener = (_event: unknown, ...args: any[]) => callback(...args);
  ipcRenderer.on(channel, listener);
  return () => { ipcRenderer.removeListener(channel, listener); };
};

const INVOKE = {
  calculatorEvaluate: 'calculator-evaluate',
  // Launcher
  getCommands: 'get-commands', getAllCommands: 'get-all-commands', executeCommand: 'execute-command',
  executeCommandFromWidget: 'execute-command-from-widget', hideWindow: 'hide-window', resizeLauncherWindow: 'resize-launcher-window',
  reportNoViewStatus: 'no-view-status', resetLauncherPosition: 'reset-launcher-position', closePromptWindow: 'close-prompt-window',
  setLauncherMode: 'set-launcher-mode', getLastFrontmostApp: 'get-last-frontmost-app',
  // Settings
  getSettings: 'get-settings', saveSettings: 'save-settings', recordRootSearchLaunch: 'record-root-search-launch',
  getGlobalShortcutStatus: 'get-global-shortcut-status', updateGlobalShortcut: 'update-global-shortcut',
  setOpenAtLogin: 'set-open-at-login', checkOnboardingPermissions: 'check-onboarding-permissions',
  onboardingRequestPermission: 'onboarding-request-permission', updateCommandHotkey: 'update-command-hotkey',
  toggleCommandEnabled: 'toggle-command-enabled', openCustomScriptsFolder: 'open-custom-scripts-folder',
  previewRaycastConfigImport: 'rayconfig-preview', applyRaycastConfigImport: 'rayconfig-import-apply',
  getSettingsLocation: 'get-settings-location', pickSettingsFolder: 'pick-settings-folder',
  relocateSettings: 'relocate-settings', resetSettingsLocation: 'reset-settings-location',
  // AI
  getAiChatSnapshot: 'get-ai-chat-snapshot', upsertAiChatConversation: 'upsert-ai-chat-conversation',
  deleteAiChatConversation: 'delete-ai-chat-conversation', mergeAiChatSnapshot: 'merge-ai-chat-snapshot',
  aiAsk: 'ai-ask', aiChat: 'ai-chat', aiCancel: 'ai-cancel', aiIsAvailable: 'ai-is-available',
  // Apps, files, scripts
  runScriptCommand: 'run-script-command', quitApp: 'quit-app', openUrl: 'open-url', fsWriteBinaryFile: 'fs-write-binary-file',
  execCommand: 'exec-command', getApplications: 'get-applications', getDefaultApplication: 'get-default-application',
  runAppleScript: 'run-applescript', getAppMenuItems: 'get-app-menu-items', ensureCalendarAccess: 'calendar-ensure-access',
  getCalendarEvents: 'calendar-get-events', appUninstallScan: 'app-uninstall-scan', appUninstallExecute: 'app-uninstall-execute',
  autoQuitAddApp: 'auto-quit-add-app', autoQuitRemoveApp: 'auto-quit-remove-app',
  autoQuitGetDefaultTimeout: 'auto-quit-get-default-timeout', autoQuitSetDefaultTimeout: 'auto-quit-set-default-timeout',
  getFileIconDataUrl: 'get-file-icon-data-url', getAppIconDataUrl: 'get-app-icon-data-url', searchIndexedFiles: 'file-search-query',
  getFileSearchIndexStatus: 'file-search-status', refreshFileSearchIndex: 'file-search-refresh',
  pickFiles: 'pick-files', pickLauncherBackgroundImage: 'pick-launcher-background-image',
  // Clipboard
  clipboardSessionOpen: 'clipboard-session-open', clipboardSessionClose: 'clipboard-session-close',
  clipboardSessionQuery: 'clipboard-session-query', clipboardSessionItem: 'clipboard-session-item',
  clipboardClearHistory: 'clipboard-clear-history', clipboardDeleteItem: 'clipboard-delete-item', clipboardCopyItem: 'clipboard-copy-item',
  clipboardPasteItem: 'clipboard-paste-item', clipboardTogglePin: 'clipboard-toggle-pin', clipboardMovePinned: 'clipboard-move-pinned',
  clipboardSaveAsSnippet: 'clipboard-save-as-snippet', clipboardSaveAsFile: 'clipboard-save-as-file', clipboardWrite: 'clipboard-write',
  // Browser search
  browserSearchOpen: 'browser-search:open', browserSearchOpenProfile: 'browser-search:open-profile',
  browserSearchRevision: 'browser-search:revision', browserSearchStats: 'browser-search:stats',
  browserSearchListEntries: 'browser-search:list-entries', browserSearchSuggestMany: 'browser-search:suggest-many',
  webSearchListBangs: 'web-search:list-bangs', browserSearchClearHistory: 'browser-search:clear-history',
  browserSearchListProfiles: 'browser-search:list-profiles', browserSearchImportProfile: 'browser-search:import-profile',
  browserProfilesStatuses: 'browserProfiles:statuses', browserProfilesAdd: 'browserProfiles:add', browserProfilesRemove: 'browserProfiles:remove',
  browserTabsList: 'browser-tabs:list', browserTabsOpenUrlProfile: 'browser-tabs:open-url-profile',
  browserTabsFocus: 'browser-tabs:focus', browserTabsFocusTarget: 'browser-tabs:focus-target',
  // Text in other apps
  getSelectedTextStrict: 'get-selected-text-strict', typeTextLive: 'type-text-live', replaceLiveText: 'replace-live-text',
  promptApplyGeneratedText: 'prompt-apply-generated-text',
  // Snippets
  snippetGetAll: 'snippet-get-all', snippetCreate: 'snippet-create', snippetUpdate: 'snippet-update', snippetDelete: 'snippet-delete',
  snippetDeleteAll: 'snippet-delete-all', snippetDuplicate: 'snippet-duplicate', snippetTogglePin: 'snippet-toggle-pin',
  snippetCopyToClipboard: 'snippet-copy-to-clipboard', snippetCopyToClipboardResolved: 'snippet-copy-to-clipboard-resolved',
  snippetPaste: 'snippet-paste', snippetPasteResolved: 'snippet-paste-resolved', snippetImport: 'snippet-import', snippetExport: 'snippet-export',
  // Notes
  noteGetAll: 'note-get-all', noteSearch: 'note-search', noteCreate: 'note-create', noteUpdate: 'note-update', noteDelete: 'note-delete',
  noteDuplicate: 'note-duplicate', noteTogglePin: 'note-toggle-pin', noteCopyToClipboard: 'note-copy-to-clipboard',
  noteExportToFile: 'note-export-to-file', noteExport: 'note-export', noteImport: 'note-import',
  openNotesWindow: 'open-notes-window', notesGetPending: 'notes-get-pending',
  // Canvas
  canvasGetAll: 'canvas-get-all', canvasCreate: 'canvas-create', canvasUpdate: 'canvas-update', canvasDelete: 'canvas-delete',
  canvasDuplicate: 'canvas-duplicate', canvasTogglePin: 'canvas-toggle-pin', canvasGetScene: 'canvas-get-scene',
  canvasSaveScene: 'canvas-save-scene', canvasExport: 'canvas-export', canvasSaveThumbnail: 'canvas-save-thumbnail',
  canvasGetThumbnail: 'canvas-get-thumbnail', openCanvasWindow: 'open-canvas-window', canvasCheckInstalled: 'canvas-check-installed',
  canvasInstall: 'canvas-install', saveCanvasLibrary: 'canvas-save-library', loadCanvasLibrary: 'canvas-load-library',
  // Quick links
  quickLinkGetAll: 'quicklink-get-all', quickLinkGetDynamicFields: 'quicklink-get-dynamic-fields', quickLinkCreate: 'quicklink-create',
  quickLinkUpdate: 'quicklink-update', quickLinkDelete: 'quicklink-delete', quickLinkDuplicate: 'quicklink-duplicate', quickLinkOpen: 'quicklink-open',
  // Window management
  getActiveWindow: 'window-management-get-active-window', getWindowManagementTargetWindow: 'window-management-get-target-window',
  getWindowManagementContext: 'window-management-get-context', getWindowsOnActiveDesktop: 'window-management-get-windows-on-active-desktop',
  getDesktops: 'window-management-get-desktops', setWindowLayout: 'window-management-set-window-layout',
} satisfies Partial<Record<ApiKey, string>>;

const EVENTS = {
  onWindowShown: 'window-shown', onWindowHidden: 'window-hidden', onSelectionSnapshotUpdated: 'selection-snapshot-updated',
  onCommandsUpdated: 'commands-updated', onAiChatsUpdated: 'ai-chats-updated', onRunSystemCommand: 'run-system-command',
  onOnboardingHotkeyPressed: 'onboarding-hotkey-pressed', onSettingsTabChanged: 'settings-tab-changed', onSettingsUpdated: 'settings-updated',
  onRaycastImportProgress: 'rayconfig-import-progress', onClipboardSessionChanged: 'clipboard-session-changed',
  onClipboardSessionEnded: 'clipboard-session-ended', onBrowserSearchHistoryChanged: 'browser-search-history-changed',
  onBrowserTabsChanged: 'browser-tabs-changed', onModifierStateChanged: 'modifier-state-changed', onNotesMode: 'notes-mode-changed',
  onCanvasMode: 'canvas-mode-changed', onCanvasInstallStatus: 'canvas-install-status', onCanvasAddLibrary: 'canvas-add-library',
  onCanvasSaveBeforeClose: 'canvas-save-before-close', onCanvasThumbnailUpdated: 'canvas-thumbnail-updated',
  onCanvasListUpdated: 'canvas-list-updated', onAIStreamChunk: 'ai-stream-chunk', onAIStreamDone: 'ai-stream-done',
  onAIStreamError: 'ai-stream-error', onPromptInsertText: 'prompt-insert-text', onHyperKeyCombo: 'hyper-key-combo',
} satisfies Partial<Record<ApiKey, string>>;

const map = (table: Record<string, string>, make: (channel: string) => unknown) =>
  Object.fromEntries(Object.entries(table).map(([key, channel]) => [key, make(channel)]));

// Kinds of view mounted in this document, reported with main's memory samples.
let mountedViews: string[] = [];

const api = {
  ...map(INVOKE, invoke),
  ...map(EVENTS, subscribe),
  // In a sandboxed preload `os` is unavailable; process.env is.
  homeDir: process.env.HOME || process.env.USERPROFILE || '/tmp',
  platform: process.platform,
  /** The renderer's React app has mounted. */
  rendererReady: () => ipcRenderer.send('renderer-ready'),
  pressAppMenuItem: (path: string) => ipcRenderer.invoke('press-app-menu-item', { path }),
  statSync: (filePath: string) => ipcRenderer.sendSync('stat-sync', filePath),
  canvasSaveComplete: () => ipcRenderer.send('canvas-save-complete'),
  setMemoryDiagnosticsViews: (views: string[]) => {
    // Never retain anything large; main checks the allowlist.
    const short = Array.isArray(views) && views.length <= 22 && views.every((view) => typeof view === 'string' && view.length <= 32);
    mountedViews = short ? [...views] : [];
  },
} as unknown as ElectronAPI;

// The launcher runs without context isolation (a leftover from the removed
// extension runtime); exposeInMainWorld throws there.
const contextIsolated = (process as any).contextIsolated !== false;
if (contextIsolated) contextBridge.exposeInMainWorld('electron', api);
else (globalThis as any).electron = api;

// Memory samples: the launcher answers main's requests with numbers only.
if (!contextIsolated) {
  let v8: any = null;
  try { v8 = require('v8'); } catch {}
  ipcRenderer.on('memory-diagnostics-request', (_event, id: number) => {
    const figures: Record<string, number> = {};
    try {
      const heap = v8.getHeapStatistics();
      Object.assign(figures, {
        usedHeapBytes: heap.used_heap_size, totalHeapBytes: heap.total_heap_size, heapLimitBytes: heap.heap_size_limit,
        mallocedBytes: heap.malloced_memory, externalBytes: heap.external_memory,
        nativeContexts: heap.number_of_native_contexts, detachedContexts: heap.number_of_detached_contexts,
      });
    } catch {}
    try {
      // Electron reports KiB here.
      const blink = (process as any).getBlinkMemoryInfo();
      figures.blinkAllocatedBytes = blink.allocated * 1024;
      figures.blinkTotalBytes = blink.total * 1024;
    } catch {}
    ipcRenderer.send('memory-diagnostics-answer', id, figures, mountedViews);
  });
}
