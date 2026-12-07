/**
 * Types shared by the renderer and the preload (src/main/preload.ts builds
 * `window.electron` from the channel names; this file is its contract).
 */
import type { ClipboardActivation, ClipboardDetail, ClipboardQuery, ClipboardQueryResult } from '../../shared/clipboard-view';
import type { MemoryDiagnosticsView } from '../../shared/memory-diagnostics-views';

export interface CommandInfo {
  id: string;
  title: string;
  subtitle?: string;
  keywords?: string[];
  iconDataUrl?: string;
  iconEmoji?: string;
  iconName?: string;
  category: 'app' | 'settings' | 'system' | 'script';
  path?: string;
  mode?: string;
  interval?: string;
  disabledByDefault?: boolean;
  needsConfirmation?: boolean;
  /** Always shown at the top of the list, even during search. */
  alwaysOnTop?: boolean;
  browserMatchKind?: 'open-tab' | 'history' | 'search';
  browserResultKind?: 'open-tab' | 'bookmark' | 'history' | 'search';
  browserFaviconUrl?: string;
  browserActionInput?: string;
  browserUrl?: string;
  browserSourceProfileId?: string;
  browserTargetProfileLabel?: string;
  browserTargetProfileBrowserId?: BrowserSearchSource;
  browserTargetProfileIconDataUrl?: string;
  browserAlternateProfileLabel?: string;
  browserAlternateProfileBrowserId?: BrowserSearchSource;
  browserAlternateProfileIconDataUrl?: string;
  browserProfileCount?: number;
  browserWindowId?: string;
  browserTabId?: string;
  browserFocusAvailable?: boolean;
  rootSearchStableKey?: string;
  rootSearchSource?: 'command' | 'file' | 'browser' | 'open-url' | 'direct-search';
  rootSearchSubtype?: 'app' | 'system-command' | 'script-command' | 'quicklink' | 'file' | 'folder' | 'open-tab' | 'bookmark' | 'history' | 'nickname' | 'open-url' | 'direct-search';
  rootSearchScore?: number;
  browserNicknameMatch?: boolean;
  browserNickname?: string;
  commandArgumentDefinitions?: Array<{ name: string; required?: boolean; type?: string; placeholder?: string; title?: string; data?: Array<{ title?: string; value?: string }> }>;
  /** App deeplink (e.g. `griff://script-commands/<slug>` or `griff://commands/<id>`). */
  deeplink?: string;
}

export interface IndexedFileSearchResult {
  path: string;
  name: string;
  parentPath: string;
  displayPath: string;
  isDirectory: boolean;
  score?: number;
  matchKind?: string;
  depth?: number;
  homeRelativeDepth?: number;
  topLevelRoot?: string;
  noisyPathSegmentCount?: number;
  mtimeMs?: number;
  birthtimeMs?: number;
  atimeMs?: number;
}

export interface FileSearchIndexStatus {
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
}

export type CalendarAccessStatus = 'granted' | 'write-only' | 'denied' | 'restricted' | 'not-determined' | 'unknown';

export interface CalendarAgendaEvent {
  id: string;
  calendarId: string;
  calendarName: string;
  calendarColor: string;
  title: string;
  location: string;
  notes: string;
  url: string;
  start: string;
  end: string;
  isAllDay: boolean;
}

export interface CalendarEventsResult { granted: boolean; accessStatus: CalendarAccessStatus; events: CalendarAgendaEvent[]; error?: string }
export interface CalendarPermissionResult { granted: boolean; accessStatus: CalendarAccessStatus; requested: boolean; canPrompt: boolean; error?: string }

export interface AISettings {
  /** Only 'openai' and 'openai-compatible' (Custom) remain; others are retired. */
  provider: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'lm-studio' | 'openai-compatible';
  openaiApiKey: string;
  defaultModel: string;
  enabled: boolean;
  llmEnabled: boolean;
  openaiCompatibleAppendV1: boolean;
  openaiCompatibleBaseUrl: string;
  openaiCompatibleApiKey: string;
  openaiCompatibleModel: string;
}

export type HyperKeySourceKey = 'caps-lock' | 'left-control' | 'left-shift' | 'left-option' | 'left-command' | 'right-control' | 'right-shift' | 'right-option' | 'right-command';
export type HyperKeyCapsLockTapBehavior = 'escape' | 'nothing' | 'toggle';
export interface HyperKeySettings { enabled: boolean; sourceKey: HyperKeySourceKey; capsLockTapBehavior: HyperKeyCapsLockTapBehavior }
export type AppNavigationStyle = 'vim' | 'macos';

export type BrowserSearchResultKind = 'open-tab' | 'bookmark' | 'history';
export interface BrowserSearchResultGroupSetting { kind: BrowserSearchResultKind; limit: number }

export interface BrowserSearchSettings {
  enabled: boolean;
  alphaChromiumRootSearchEnabled: boolean;
  historyRetentionDays: number | null;
  profileSourceIds: string[];
  profiles: BrowserProfileSetting[];
  profileFilters: BrowserProfileFilters;
  resultLimitPerGroup: number;
  resultGroups: BrowserSearchResultGroupSetting[];
  nicknames: BrowserSearchNicknameSetting[];
  webSearchDefaultBangKey: string;
  webSearchBangOverrides: WebSearchBangOverrideSetting[];
  webSearchBangUsage: Record<string, WebSearchBangUsageSetting>;
  webSearchDisabledBangKeys: string[];
  webSearchBangCustomProviders: WebSearchBangCustomProviderSetting[];
  webSearchShowHiddenBangs?: boolean;
  webSearchSuggestionsEnabled: boolean;
}

export type BrowserProfileFilterKind = 'open-tab' | 'bookmark' | 'history';
export type BrowserProfileFilters = Partial<Record<BrowserProfileFilterKind, string[]>>;

export interface BrowserProfileSetting {
  id: string;
  browserId: BrowserSearchSource;
  browserName: string;
  profileId: string;
  detectedName: string;
  displayName: string;
  order: number;
}

export interface BrowserProfileConnectionStatus { profileSourceId: string; connected: boolean; lastSeenAt: number; lastSnapshotAt: number; lastError?: string; tabCount: number }
export interface BrowserOpenProfileEvent { altKey?: boolean; numberKey?: string | number | null }
export interface RootSearchRankingInputHistorySetting { useCount: number; lastUsedAt: number; score: number }
export interface RootSearchRankingSetting { useCount: number; lastUsedAt: number; frecencyScore: number; inputHistory: Record<string, RootSearchRankingInputHistorySetting> }
export interface BrowserSearchNicknameSetting { source: string; sourceProfileId?: string; url: string; nickname: string }
export interface WebSearchBangOverrideSetting { key: string; aliases: string[] }
export interface WebSearchBangUsageSetting { useCount: number; lastUsedAt: number; frecencyScore: number }
export interface WebSearchBangCustomProviderSetting { key: string; aliases: string[]; name: string; host: string; template: string }

export type BrowserSearchEntryType = 'url' | 'search' | 'bookmark';
export type BrowserSearchSource = 'user' | 'helium' | 'chrome' | 'arc' | 'brave' | 'edge' | 'vivaldi' | 'safari' | 'firefox';

export interface BrowserSearchEntry {
  id: string;
  type: BrowserSearchEntryType;
  query: string;
  url: string;
  host: string;
  lastUsedAt: number;
  useCount: number;
  source: BrowserSearchSource;
  sourceProfileId?: string;
  sourceProfileName?: string;
  bookmarkFolder?: string;
  bookmarkOrder?: number;
}

export interface BrowserSearchAutocomplete { completion: string; suffix: string; entry: BrowserSearchEntry }

export interface BrowserSearchStats {
  revision: number;
  totalEntries: number;
  historyEntries: number;
  bookmarkEntries: number;
  profileCountsByKind: { history: Record<string, number>; bookmark: Record<string, number> };
}

export interface BrowserSearchEntryListPayload { revision: number; entries: BrowserSearchEntry[] }

export interface WebSearchBangEntry {
  key: string;
  aliases?: string[];
  name: string;
  host: string;
  category?: string;
  subcategory?: string;
  urlTemplate: string;
  rankHint?: number;
  source?: 'duckduckgo' | 'unduck' | 'seed';
}

export interface BrowserSearchImportableProfile { id: string; browserId: BrowserSearchSource; browserName: string; profileId: string; profileName: string; available: boolean }
export interface BrowserSearchImportResult { imported: number; skipped: number; total: number; reason?: string }

export interface BrowserTabEntry {
  id: string;
  browserId: string;
  browserName: string;
  profileId: string;
  profileSourceId: string;
  profileName: string;
  windowId: string;
  windowOrdinal: number;
  tabId: string;
  tabIndex: number;
  favIconUrl: string;
  title: string;
  url: string;
  host: string;
  active: boolean;
  windowLastFocusedAt: number;
  updatedAt: number;
}

/**
 * When the chosen settings folder already has a settings.json: 'move' writes
 * to an empty folder, 'replace' overwrites it with this Mac's settings, and
 * 'adopt' replaces this Mac's settings with it.
 */
export type RelocateMode = 'move' | 'adopt' | 'replace';

export interface AiChatMessage { id: string; role: 'user' | 'assistant'; content: string; createdAt: number; cancelled?: boolean }
export interface AiChatConversation {
  id: string;
  title: string;
  messages: AiChatMessage[];
  createdAt: number;
  updatedAt: number;
  source?: 'local' | 'raycast';
  sourceConversationId?: string;
  metadata?: Record<string, any>;
}
export interface AiChatSnapshot { version: 1; conversations: AiChatConversation[] }

export interface RaycastImportBucketResult { found: number; imported: number; skipped: number; failed: number }
export interface RaycastImportSelections {
  settings: boolean;
  disabledCommands: boolean;
  scriptCommandFolders: boolean;
  commandHotkeys: boolean;
  commandAliases: boolean;
  pinnedCommands: boolean;
  aiChats: boolean;
  quicklinks: boolean;
  snippets: boolean;
  notes: boolean;
}

export interface RaycastImportResult {
  canceled: boolean;
  filePath?: string;
  raycastVersion?: string;
  settingsImported: boolean;
  disabledCommandsImported: number;
  scriptCommandFoldersImported: number;
  commandHotkeysImported: number;
  commandAliasesImported: number;
  pinnedCommandsImported: number;
  aiChats: RaycastImportBucketResult;
  quicklinks: RaycastImportBucketResult;
  snippets: RaycastImportBucketResult;
  notes: RaycastImportBucketResult;
  unsupported: string[];
  warnings: string[];
}

export interface RaycastImportPreview {
  canceled: boolean;
  sessionId?: string;
  filePath?: string;
  raycastVersion?: string;
  selections: RaycastImportSelections;
  counts: Record<keyof RaycastImportSelections, number>;
  unsupported: string[];
  warnings: string[];
}

export interface RaycastImportProgress {
  sessionId: string;
  stage: 'starting' | 'category' | 'done';
  category?: keyof RaycastImportSelections;
  message: string;
  completedSteps: number;
  totalSteps: number;
  currentItem?: number;
  totalItems?: number;
}

export interface AutoQuitAppEntry { bundleId: string; appName: string; appPath: string; timeoutSeconds: number }

export interface AppSettings {
  globalShortcut: string;
  openAtLogin: boolean;
  disabledCommands: string[];
  enabledCommands: string[];
  searchApplicationsScope: string[];
  scriptCommandFolders: string[];
  commandHotkeys: Record<string, string>;
  commandAliases: Record<string, string>;
  pinnedCommands: string[];
  pinnedFiles: string[];
  recentCommands: string[];
  recentCommandLaunchCounts: Record<string, number>;
  hasSeenOnboarding: boolean;
  fileSearchProtectedRootsEnabled: boolean;
  disableFileSearchResults: boolean;
  showMenuBarIcon: boolean;
  ai: AISettings;
  commandMetadata?: Record<string, { subtitle?: string }>;
  debugMode: boolean;
  appLanguage: 'system' | 'en' | 'zh-Hans' | 'zh-Hant' | 'ja' | 'ko' | 'fr' | 'de' | 'es' | 'ru' | 'it';
  fontSize: 'extra-small' | 'small' | 'medium' | 'large' | 'extra-large';
  uiStyle: 'default' | 'glassy';
  baseColor: string;
  launcherBackgroundImagePath: string;
  launcherBackgroundImageEverywhere: boolean;
  launcherBackgroundImageBlurPercent: number;
  launcherBackgroundImageOpacityPercent: number;
  hyperKey: HyperKeySettings;
  launcherViewMode: 'expanded' | 'compact';
  navigationStyle: AppNavigationStyle;
  clipboardHistoryRetentionDays: number | null;
  clipboardAppBlacklist: string[];
  emojiPickerEnabled: boolean;
  emojiPickerTriggerPrefix: string;
  emojiPickerExcludedAppBundleIds: string[];
  browserSearch: BrowserSearchSettings;
  rootSearchRanking: Record<string, RootSearchRankingSetting>;
  rootSearchAutocompleteEnabled: boolean;
  popToRootSearchTimeoutSeconds: number;
  autoQuitApps: AutoQuitAppEntry[];
  autoQuitDefaultTimeoutSeconds: number;
}

export interface Snippet { id: string; name: string; content: string; keyword?: string; pinned?: boolean; createdAt: number; updatedAt: number }
export interface SnippetDynamicField { key: string; name: string; defaultValue?: string }

export type NoteTheme = 'default' | 'rose' | 'orange' | 'amber' | 'emerald' | 'cyan' | 'blue' | 'violet' | 'fuchsia' | 'slate';
export type NoteExportFormat = 'markdown' | 'plaintext' | 'html';
export interface Note { id: string; title: string; icon: string; content: string; theme: NoteTheme; pinned: boolean; createdAt: number; updatedAt: number }

export interface Canvas { id: string; title: string; icon: string; pinned: boolean; createdAt: number; updatedAt: number }
export interface CanvasScene { elements: any[]; appState: Record<string, any>; files: Record<string, any> }

export type QuickLinkIcon = string;
export interface QuickLink {
  id: string;
  name: string;
  urlTemplate: string;
  applicationName?: string;
  applicationPath?: string;
  applicationBundleId?: string;
  appIconDataUrl?: string;
  icon: QuickLinkIcon;
  createdAt: number;
  updatedAt: number;
}
type QuickLinkFields = Partial<Pick<QuickLink, 'name' | 'urlTemplate' | 'applicationName' | 'applicationPath' | 'applicationBundleId' | 'appIconDataUrl' | 'icon'>>;
export type QuickLinkDynamicField = SnippetDynamicField;

export interface SoulverResponse { id: number; value: string | null; raw: number | null; type: string; iso: string | null; error: string | null }

export interface AppRemnant { path: string; label: string; location: string; sizeBytes: number; isAppBundle: boolean }
export interface AppUninstallScanResult { appName: string; bundleId: string; appPath: string; appIconDataUrl: string; remnants: AppRemnant[]; totalSizeBytes: number }

type Unsubscribe = () => void;
type On<T extends unknown[] = []> = (callback: (...args: T) => void) => Unsubscribe;
type FrontmostApp = { name: string; path: string; bundleId?: string };
type AIOptions = { model?: string; creativity?: number; systemPrompt?: string };
type ProfileOpenOptions = { event?: BrowserOpenProfileEvent; sourceProfileId?: string | null };
type SettingsTab = 'general' | 'ai' | 'extensions' | 'advanced';
export type LauncherMode = 'default' | 'onboarding';
type RelocateResult = { ok: boolean; settings?: any; path?: string; error?: string };

export interface ElectronAPI {
  homeDir: string;
  platform: string;
  rendererReady: () => void;
  setMemoryDiagnosticsViews: (views: MemoryDiagnosticsView[]) => void;
  calculatorEvaluate: (expression: string) => Promise<SoulverResponse>;

  // Launcher
  getCommands: () => Promise<CommandInfo[]>;
  getAllCommands: () => Promise<CommandInfo[]>;
  executeCommand: (commandId: string) => Promise<boolean>;
  executeCommandFromWidget: (commandId: string) => Promise<boolean>;
  hideWindow: () => Promise<void>;
  resizeLauncherWindow: (expanded: boolean) => Promise<void>;
  reportNoViewStatus: (variant: 'processing' | 'success' | 'error', text: string) => Promise<void>;
  resetLauncherPosition: () => Promise<void>;
  closePromptWindow: () => Promise<void>;
  setLauncherMode: (mode: LauncherMode) => Promise<void>;
  getLastFrontmostApp: () => Promise<FrontmostApp | null>;
  onWindowShown: On<[payload?: { mode?: LauncherMode | 'prompt'; systemCommandId?: string; selectedTextSnapshot?: string; clipboardSessionKept?: boolean }]>;
  onSelectionSnapshotUpdated: On<[payload?: { selectedTextSnapshot?: string }]>;
  onWindowHidden: On;
  onCommandsUpdated: On;
  onRunSystemCommand: On<[commandId: string]>;
  onOnboardingHotkeyPressed: On;
  onModifierStateChanged: On<[state: { altKey?: boolean }]>;
  onHyperKeyCombo: On<[key: string]>;

  // Window management
  getActiveWindow: () => Promise<any>;
  getWindowManagementTargetWindow: () => Promise<any>;
  getWindowManagementContext: () => Promise<any>;
  getWindowsOnActiveDesktop: () => Promise<any[]>;
  getDesktops: () => Promise<any[]>;
  setWindowLayout: (items: any[]) => Promise<boolean>;

  // Settings
  getSettings: () => Promise<AppSettings>;
  saveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  onSettingsUpdated: On<[settings: AppSettings]>;
  onSettingsTabChanged: On<[payload: SettingsTab | { tab: SettingsTab; target?: { extensionName?: string; commandName?: string } }]>;
  recordRootSearchLaunch: (stableKey: string, query: string) => Promise<Record<string, RootSearchRankingSetting>>;
  getGlobalShortcutStatus: () => Promise<{ requestedShortcut: string; activeShortcut: string; ok: boolean }>;
  updateGlobalShortcut: (shortcut: string) => Promise<boolean>;
  setOpenAtLogin: (enabled: boolean) => Promise<boolean>;
  checkOnboardingPermissions: () => Promise<Record<string, boolean>>;
  onboardingRequestPermission: (target: 'accessibility' | 'input-monitoring' | 'home-folder') => Promise<{
    granted: boolean;
    requested: boolean;
    mode: 'prompted' | 'already-granted' | 'manual';
    status?: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
    canPrompt?: boolean;
    error?: string;
  }>;
  updateCommandHotkey: (commandId: string, hotkey: string) => Promise<{ success: boolean; error?: 'duplicate' | 'unavailable'; conflictCommandId?: string }>;
  toggleCommandEnabled: (commandId: string, enabled: boolean) => Promise<boolean>;
  openCustomScriptsFolder: () => Promise<{ success: boolean; folderPath: string; createdSample: boolean }>;
  previewRaycastConfigImport: () => Promise<RaycastImportPreview>;
  applyRaycastConfigImport: (options: { sessionId: string; conflictMode: 'skip' | 'overwrite'; selections: RaycastImportSelections }) => Promise<RaycastImportResult>;
  onRaycastImportProgress: On<[payload: RaycastImportProgress]>;
  getSettingsLocation: () => Promise<{ path: string | null; defaultPath: string }>;
  pickSettingsFolder: () => Promise<{ path: string; hasExisting: boolean } | null>;
  relocateSettings: (args: { targetDir: string; mode: RelocateMode }) => Promise<RelocateResult>;
  resetSettingsLocation: () => Promise<RelocateResult>;

  // AI
  getAiChatSnapshot: () => Promise<AiChatSnapshot>;
  upsertAiChatConversation: (conversation: AiChatConversation) => Promise<AiChatConversation | null>;
  deleteAiChatConversation: (id: string) => Promise<boolean>;
  mergeAiChatSnapshot: (snapshot: AiChatSnapshot) => Promise<AiChatSnapshot>;
  onAiChatsUpdated: On;
  aiAsk: (requestId: string, prompt: string, options?: AIOptions) => Promise<void>;
  aiChat: (requestId: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>, options?: AIOptions) => Promise<void>;
  aiCancel: (requestId: string) => Promise<void>;
  aiIsAvailable: () => Promise<boolean>;
  onAIStreamChunk: On<[data: { requestId: string; chunk: string }]>;
  onAIStreamDone: On<[data: { requestId: string }]>;
  onAIStreamError: On<[data: { requestId: string; error: string }]>;
  onPromptInsertText: On<[text: string]>;

  // Apps, files, and scripts
  runScriptCommand: (payload: { commandId: string; arguments?: Record<string, any>; background?: boolean }) => Promise<any>;
  openUrl: (url: string, application?: string) => Promise<boolean>;
  quitApp: (appPath: string, force?: boolean) => Promise<boolean>;
  fsWriteBinaryFile: (filePath: string, data: Uint8Array) => Promise<void>;
  execCommand: (command: string, args: string[], options?: { shell?: boolean | string; input?: string; env?: Record<string, string>; cwd?: string }) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  getApplications: () => Promise<Array<{ name: string; path: string; bundleId?: string; iconDataUrl?: string }>>;
  getDefaultApplication: (filePath: string) => Promise<FrontmostApp>;
  runAppleScript: (script: string, options?: { language?: string; humanReadableOutput?: boolean; timeout?: number }) => Promise<string>;
  getAppMenuItems: () => Promise<{ ok: boolean; items?: Array<{ path: string; title: string; fullPath: string; shortcut?: string | null; enabled: boolean }>; error?: string; appName?: string; appIconDataUrl?: string | null }>;
  pressAppMenuItem: (path: string) => Promise<{ ok: boolean; error?: string }>;
  ensureCalendarAccess: (options?: { prompt?: boolean }) => Promise<CalendarPermissionResult>;
  getCalendarEvents: (payload: { start: string; end: string }) => Promise<CalendarEventsResult>;
  appUninstallScan: (appPath: string) => Promise<AppUninstallScanResult>;
  appUninstallExecute: (paths: string[]) => Promise<{ success: boolean; errors: string[] }>;
  autoQuitAddApp: (entry: { appPath: string; appName: string; timeoutSeconds: number }) => Promise<string | void>;
  autoQuitRemoveApp: (appPath: string) => Promise<void>;
  autoQuitGetDefaultTimeout: () => Promise<number>;
  autoQuitSetDefaultTimeout: (seconds: number) => Promise<void>;
  getFileIconDataUrl: (filePath: string, size?: number) => Promise<string | null>;
  getAppIconDataUrl: (appPath: string, size?: number) => Promise<string | null>;
  searchIndexedFiles: (query: string, options?: { limit?: number }) => Promise<IndexedFileSearchResult[]>;
  getFileSearchIndexStatus: () => Promise<FileSearchIndexStatus>;
  refreshFileSearchIndex: (reason?: string) => Promise<FileSearchIndexStatus>;
  statSync: (filePath: string) => { exists: boolean; isDirectory: boolean; isFile: boolean; size: number };
  pickFiles: (options?: { allowMultipleSelection?: boolean; canChooseDirectories?: boolean; canChooseFiles?: boolean; showHiddenFiles?: boolean }) => Promise<string[]>;
  pickLauncherBackgroundImage: () => Promise<string | null>;

  // Clipboard
  clipboardSessionOpen: (sessionId: string) => Promise<void>;
  clipboardSessionClose: (sessionId: string) => Promise<void>;
  clipboardSessionQuery: (sessionId: string, query: ClipboardQuery) => Promise<ClipboardQueryResult | null>;
  clipboardSessionItem: (sessionId: string, id: string) => Promise<ClipboardDetail | null>;
  onClipboardSessionChanged: On<[sessionId: string]>;
  onClipboardSessionEnded: On<[sessionId: string, restart: boolean]>;
  clipboardClearHistory: () => Promise<string[]>;
  clipboardDeleteItem: (id: string) => Promise<boolean>;
  clipboardCopyItem: (sessionId: string, id: string, version: string) => Promise<ClipboardActivation>;
  clipboardPasteItem: (sessionId: string, id: string, version: string) => Promise<ClipboardActivation>;
  clipboardTogglePin: (id: string) => Promise<boolean>;
  clipboardMovePinned: (id: string, direction: 'up' | 'down') => Promise<boolean>;
  clipboardSaveAsSnippet: (id: string, version: string) => Promise<Snippet | null>;
  clipboardSaveAsFile: (id: string, version: string) => Promise<boolean>;
  clipboardWrite: (payload: { text?: string; html?: string; file?: string }) => Promise<boolean>;

  // Browser search
  browserSearchOpen: (input: string) => Promise<{ ok: boolean; type: BrowserSearchEntryType | null; url: string | null }>;
  browserSearchOpenProfile: (input: string, options?: ProfileOpenOptions) => Promise<{ ok: boolean; type: BrowserSearchEntryType | null; url: string | null; profile: BrowserProfileSetting | null }>;
  browserSearchRevision: () => Promise<number>;
  browserSearchStats: () => Promise<BrowserSearchStats>;
  browserSearchListEntries: () => Promise<BrowserSearchEntry[] | BrowserSearchEntryListPayload>;
  browserSearchSuggestMany: (input: string, limit?: number, provider?: { key?: string; host?: string; name?: string }) => Promise<string[]>;
  webSearchListBangs: () => Promise<WebSearchBangEntry[]>;
  browserSearchClearHistory: () => Promise<boolean>;
  browserSearchListProfiles: () => Promise<BrowserSearchImportableProfile[]>;
  browserSearchImportProfile: (profileSourceId: string) => Promise<BrowserSearchImportResult>;
  browserProfilesStatuses: () => Promise<BrowserProfileConnectionStatus[]>;
  browserProfilesAdd: (profileId: string) => Promise<BrowserProfileSetting[]>;
  browserProfilesRemove: (profileId: string) => Promise<{ ok: boolean; profiles: BrowserProfileSetting[]; removedEntries: number; removedTabs: number }>;
  onBrowserSearchHistoryChanged: On;
  browserTabsList: () => Promise<BrowserTabEntry[]>;
  browserTabsOpenUrlProfile: (url: string, options?: ProfileOpenOptions) => Promise<{ ok: boolean; url: string | null; profile: BrowserProfileSetting | null }>;
  browserTabsFocus: (input: string) => Promise<{ ok: boolean; url: string | null; tab: BrowserTabEntry | null; reason?: string }>;
  browserTabsFocusTarget: (input: { profileSourceId: string; windowId: string | number; tabId: string | number }) => Promise<{ ok: boolean; reason?: string }>;
  onBrowserTabsChanged: On;

  // Text in other apps
  getSelectedTextStrict: () => Promise<string>;
  typeTextLive: (text: string) => Promise<boolean>;
  replaceLiveText: (previousText: string, nextText: string) => Promise<boolean>;
  promptApplyGeneratedText: (payload: { previousText?: string; nextText: string }) => Promise<boolean>;

  // Snippets
  snippetGetAll: () => Promise<Snippet[]>;
  snippetCreate: (data: { name: string; content: string; keyword?: string }) => Promise<Snippet>;
  snippetUpdate: (id: string, data: { name?: string; content?: string; keyword?: string; pinned?: boolean }) => Promise<Snippet | null>;
  snippetDelete: (id: string) => Promise<boolean>;
  snippetDeleteAll: () => Promise<number>;
  snippetDuplicate: (id: string) => Promise<Snippet | null>;
  snippetTogglePin: (id: string) => Promise<Snippet | null>;
  snippetCopyToClipboard: (id: string) => Promise<boolean>;
  snippetCopyToClipboardResolved: (id: string, dynamicValues?: Record<string, string>) => Promise<boolean>;
  snippetPaste: (id: string) => Promise<boolean>;
  snippetPasteResolved: (id: string, dynamicValues?: Record<string, string>) => Promise<boolean>;
  snippetImport: () => Promise<{ imported: number; skipped: number }>;
  snippetExport: () => Promise<boolean>;

  // Notes
  noteGetAll: () => Promise<Note[]>;
  noteSearch: (query: string) => Promise<Note[]>;
  noteCreate: (data: { title: string; icon?: string; content?: string; theme?: NoteTheme }) => Promise<Note>;
  noteUpdate: (id: string, data: Partial<Pick<Note, 'title' | 'icon' | 'content' | 'theme' | 'pinned'>>) => Promise<Note | null>;
  noteDelete: (id: string) => Promise<boolean>;
  noteDuplicate: (id: string) => Promise<Note | null>;
  noteTogglePin: (id: string) => Promise<Note | null>;
  noteCopyToClipboard: (id: string, format: NoteExportFormat) => Promise<boolean>;
  noteExportToFile: (id: string, format: NoteExportFormat) => Promise<boolean>;
  noteExport: () => Promise<boolean>;
  noteImport: () => Promise<{ imported: number; skipped: number }>;
  openNotesWindow: (mode?: 'search' | 'create' | 'edit', noteJson?: string) => Promise<void>;
  notesGetPending: () => Promise<string | null>;
  onNotesMode: On<[payload: any]>;

  // Canvas
  canvasGetAll: () => Promise<Canvas[]>;
  canvasCreate: (data: { title?: string; icon?: string }) => Promise<Canvas>;
  canvasUpdate: (id: string, data: { title?: string; icon?: string; pinned?: boolean }) => Promise<Canvas | null>;
  canvasDelete: (id: string) => Promise<boolean>;
  canvasDuplicate: (id: string) => Promise<Canvas | null>;
  canvasTogglePin: (id: string) => Promise<Canvas | null>;
  canvasGetScene: (id: string) => Promise<CanvasScene>;
  canvasSaveScene: (id: string, scene: CanvasScene) => Promise<void>;
  canvasExport: (id: string, format: 'json') => Promise<boolean>;
  canvasSaveThumbnail: (id: string, svgString: string) => Promise<void>;
  canvasGetThumbnail: (id: string) => Promise<string | null>;
  openCanvasWindow: (mode?: 'create' | 'edit', canvasJson?: string) => Promise<void>;
  canvasCheckInstalled: () => Promise<boolean>;
  canvasInstall: () => Promise<void>;
  saveCanvasLibrary: (items: any[]) => Promise<void>;
  loadCanvasLibrary: () => Promise<any[]>;
  canvasSaveComplete: () => void;
  onCanvasMode: On<[payload: any]>;
  onCanvasInstallStatus: On<[payload: any]>;
  onCanvasAddLibrary: On<[payload: { libraryItems: any[] }]>;
  onCanvasSaveBeforeClose: On;
  onCanvasThumbnailUpdated: On<[id: string]>;
  onCanvasListUpdated: On;

  // Quick links
  quickLinkGetAll: () => Promise<QuickLink[]>;
  quickLinkGetDynamicFields: (id: string) => Promise<QuickLinkDynamicField[]>;
  quickLinkCreate: (data: QuickLinkFields & { name: string; urlTemplate: string }) => Promise<QuickLink>;
  quickLinkUpdate: (id: string, data: QuickLinkFields) => Promise<QuickLink | null>;
  quickLinkDelete: (id: string) => Promise<boolean>;
  quickLinkDuplicate: (id: string) => Promise<QuickLink | null>;
  quickLinkOpen: (id: string, dynamicValues?: Record<string, string>) => Promise<boolean>;
}

declare global {
  interface Window {
    electron: ElectronAPI;
  }
}
