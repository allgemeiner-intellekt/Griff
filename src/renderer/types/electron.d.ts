/**
 * Type definitions for the Electron API exposed via preload
 */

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
  rootSearchSubtype?:
    | 'app'
    | 'system-command'
    | 'script-command'
    | 'quicklink'
    | 'file'
    | 'folder'
    | 'open-tab'
    | 'bookmark'
    | 'history'
    | 'nickname'
    | 'open-url'
    | 'direct-search';
  rootSearchScore?: number;
  browserNicknameMatch?: boolean;
  browserNickname?: string;
  commandArgumentDefinitions?: Array<{
    name: string;
    required?: boolean;
    type?: string;
    placeholder?: string;
    title?: string;
    data?: Array<{ title?: string; value?: string }>;
  }>;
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

export type CalendarAccessStatus =
  | 'granted'
  | 'write-only'
  | 'denied'
  | 'restricted'
  | 'not-determined'
  | 'unknown';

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

export interface CalendarEventsResult {
  granted: boolean;
  accessStatus: CalendarAccessStatus;
  events: CalendarAgendaEvent[];
  error?: string;
}

export interface CalendarPermissionResult {
  granted: boolean;
  accessStatus: CalendarAccessStatus;
  requested: boolean;
  canPrompt: boolean;
  error?: string;
}

export interface AISettings {
  provider: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'lm-studio' | 'openai-compatible';
  openaiApiKey: string;
  anthropicApiKey: string;
  geminiApiKey: string;
  elevenlabsApiKey: string;
  mistralApiKey: string;
  supermemoryApiKey: string;
  supermemoryClient: string;
  supermemoryBaseUrl: string;
  supermemoryLocalMode: boolean;
  ollamaBaseUrl: string;
  defaultModel: string;

  enabled: boolean;
  llmEnabled: boolean;

  openaiCompatibleAppendV1: boolean;
  openaiCompatibleBaseUrl: string;
  openaiCompatibleApiKey: string;
  openaiCompatibleModel: string;
  lmStudioBaseUrl: string;
  lmStudioModel: string;
  lmStudioApiKey: string;
}

export interface AppUpdaterStatus {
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
}

export type HyperKeySourceKey =
  | 'caps-lock'
  | 'left-control'
  | 'left-shift'
  | 'left-option'
  | 'left-command'
  | 'right-control'
  | 'right-shift'
  | 'right-option'
  | 'right-command';

export type HyperKeyCapsLockTapBehavior = 'escape' | 'nothing' | 'toggle';

export interface HyperKeySettings {
  enabled: boolean;
  sourceKey: HyperKeySourceKey;
  capsLockTapBehavior: HyperKeyCapsLockTapBehavior;
}

export type AppNavigationStyle = 'vim' | 'macos';

export type BrowserSearchResultKind = 'open-tab' | 'bookmark' | 'history';

export interface BrowserSearchResultGroupSetting {
  kind: BrowserSearchResultKind;
  limit: number;
}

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

export interface BrowserProfileConnectionStatus {
  profileSourceId: string;
  connected: boolean;
  lastSeenAt: number;
  lastSnapshotAt: number;
  lastError?: string;
  tabCount: number;
}

export interface BrowserOpenProfileEvent {
  altKey?: boolean;
  numberKey?: string | number | null;
}

export interface RootSearchRankingInputHistorySetting {
  useCount: number;
  lastUsedAt: number;
  score: number;
}

export interface RootSearchRankingSetting {
  useCount: number;
  lastUsedAt: number;
  frecencyScore: number;
  inputHistory: Record<string, RootSearchRankingInputHistorySetting>;
}

export interface BrowserSearchNicknameSetting {
  source: string;
  sourceProfileId?: string;
  url: string;
  nickname: string;
}

export interface WebSearchBangOverrideSetting {
  key: string;
  aliases: string[];
}

export interface WebSearchBangUsageSetting {
  useCount: number;
  lastUsedAt: number;
  frecencyScore: number;
}

export interface WebSearchBangCustomProviderSetting {
  key: string;
  aliases: string[];
  name: string;
  host: string;
  template: string;
}

export type BrowserSearchEntryType = 'url' | 'search' | 'bookmark';

export type BrowserSearchSource =
  | 'user'
  | 'helium'
  | 'chrome'
  | 'arc'
  | 'brave'
  | 'edge'
  | 'vivaldi'
  | 'safari'
  | 'firefox';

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

export interface BrowserSearchAutocomplete {
  completion: string;
  suffix: string;
  entry: BrowserSearchEntry;
}

export interface BrowserSearchStats {
  revision: number;
  totalEntries: number;
  historyEntries: number;
  bookmarkEntries: number;
  profileCountsByKind: {
    history: Record<string, number>;
    bookmark: Record<string, number>;
  };
}

export interface BrowserSearchEntryListPayload {
  revision: number;
  entries: BrowserSearchEntry[];
}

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

export interface BrowserSearchImportableBrowser {
  id: BrowserSearchSource;
  name: string;
  available: boolean;
}

export interface BrowserSearchImportableProfile {
  id: string;
  browserId: BrowserSearchSource;
  browserName: string;
  profileId: string;
  profileName: string;
  available: boolean;
}

export interface BrowserSearchImportResult {
  imported: number;
  skipped: number;
  total: number;
  reason?: string;
}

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

/** How to handle the situation when the chosen settings folder already
 *  contains a settings.json. 'move' writes to an empty folder; 'replace'
 *  overwrites the existing file with this Mac's settings; 'adopt' replaces
 *  this Mac's settings with the existing file. */
export type RelocateMode = 'move' | 'adopt' | 'replace';

export interface RaycastImportBucketResult {
  found: number;
  imported: number;
  skipped: number;
  failed: number;
}

export interface AiChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: number;
  cancelled?: boolean;
}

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

export interface AiChatSnapshot {
  version: 1;
  conversations: AiChatConversation[];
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

export interface RaycastImportPreview {
  canceled: boolean;
  sessionId?: string;
  filePath?: string;
  raycastVersion?: string;
  selections: RaycastImportSelections;
  counts: {
    settings: number;
    disabledCommands: number;
    scriptCommandFolders: number;
    commandHotkeys: number;
    commandAliases: number;
    pinnedCommands: number;
    aiChats: number;
    quicklinks: number;
    snippets: number;
    notes: number;
  };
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

export interface AppSettings {
  globalShortcut: string;
  openAtLogin: boolean;
  disabledCommands: string[];
  enabledCommands: string[];
  searchApplicationsScope: string[];
  customExtensionFolders: string[];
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
  appUpdaterLastCheckedAt: number;
  updateBannerDismissedAt?: number;
  updateBannerDismissedVersion?: string;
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
  installedExtensions: string[];
  extensionUninstallTombstones: Record<string, number>;
  extensionPreferences: Record<string, Record<string, unknown>>;
  extensionCommandPreferences: Record<string, Record<string, unknown>>;
  extensionCommandArguments: Record<string, Record<string, unknown>>;
  autoQuitApps: AutoQuitAppEntry[];
  autoQuitDefaultTimeoutSeconds: number;
}

export interface Snippet {
  id: string;
  name: string;
  content: string;
  keyword?: string;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SnippetDynamicField {
  key: string;
  name: string;
  defaultValue?: string;
}

export type NoteTheme =
  | 'default'
  | 'rose'
  | 'orange'
  | 'amber'
  | 'emerald'
  | 'cyan'
  | 'blue'
  | 'violet'
  | 'fuchsia'
  | 'slate';

export type NoteExportFormat = 'markdown' | 'plaintext' | 'html';

export interface Note {
  id: string;
  title: string;
  icon: string;
  content: string;
  theme: NoteTheme;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Canvas {
  id: string;
  title: string;
  icon: string;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CanvasScene {
  elements: any[];
  appState: Record<string, any>;
  files: Record<string, any>;
}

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

export interface QuickLinkDynamicField {
  key: string;
  name: string;
  defaultValue?: string;
}

export interface OllamaLocalModel {
  name: string;
  size: number;
  parameterSize: string;
  quantization: string;
  modifiedAt: string;
}

export interface SoulverResponse {
  id: number;
  value: string | null;
  raw: number | null;
  type: string;
  iso: string | null;
  error: string | null;
}

export interface AppRemnant {
  path: string;
  label: string;
  location: string;
  sizeBytes: number;
  isAppBundle: boolean;
}

export interface AppUninstallScanResult {
  appName: string;
  bundleId: string;
  appPath: string;
  appIconDataUrl: string;
  remnants: AppRemnant[];
  totalSizeBytes: number;
}

export interface AutoQuitAppEntry {
  bundleId: string;
  appName: string;
  appPath: string;
  timeoutSeconds: number;
}

export interface ElectronAPI {
  // Lifecycle
  rendererReady: () => void;
  setMemoryDiagnosticsViews: (views: import('../../shared/memory-diagnostics-views').MemoryDiagnosticsView[]) => void;
  // Calculator (SoulverCore)
  calculatorEvaluate: (expression: string) => Promise<SoulverResponse>;
  // Launcher
  getCommands: () => Promise<CommandInfo[]>;
  executeCommand: (commandId: string) => Promise<boolean>;
  executeCommandAsHotkey: (commandId: string) => Promise<boolean>;
  executeCommandFromWidget: (commandId: string) => Promise<boolean>;
  hideWindow: () => Promise<void>;
  resizeLauncherWindow: (expanded: boolean) => Promise<void>;
  activateLastFrontmostApp: () => Promise<void>;
  reportNoViewStatus: (variant: 'processing' | 'success' | 'error', text: string) => Promise<void>;
  dismissUpdateBanner: () => Promise<void>;
  resetLauncherPosition: () => Promise<void>;
  openDevTools: () => Promise<boolean>;
  closePromptWindow: () => Promise<void>;
  setLauncherMode: (mode: 'default' | 'onboarding' | 'prompt') => Promise<void>;
  getLastFrontmostApp: () => Promise<{ name: string; path: string; bundleId?: string } | null>;
  restoreLastFrontmostApp: () => Promise<boolean>;
  onWindowShown: (callback: (payload?: { mode?: 'default' | 'onboarding' | 'prompt'; systemCommandId?: string; selectedTextSnapshot?: string; clipboardSessionKept?: boolean }) => void) => (() => void);
  onSelectionSnapshotUpdated: (callback: (payload?: { selectedTextSnapshot?: string }) => void) => (() => void);
  onWindowHidden: (callback: () => void) => (() => void);
  onCommandsUpdated: (callback: () => void) => (() => void);
  onRunSystemCommand: (callback: (commandId: string) => void) => (() => void);
  onOnboardingHotkeyPressed: (callback: () => void) => (() => void);

  // Window Management
  getActiveWindow: () => Promise<any>;
  getWindowManagementTargetWindow: () => Promise<any>;
  getWindowManagementContext: () => Promise<any>;
  getWindowsOnActiveDesktop: () => Promise<any[]>;
  getDesktops: () => Promise<any[]>;
  setWindowLayout: (items: any[]) => Promise<boolean>;
  getWindowManagementSnapshot: () => Promise<any>;

  // Settings
  getSettings: () => Promise<AppSettings>;
  recordRootSearchLaunch: (
    stableKey: string,
    query: string
  ) => Promise<Record<string, RootSearchRankingSetting>>;
  getGlobalShortcutStatus: () => Promise<{
    requestedShortcut: string;
    activeShortcut: string;
    ok: boolean;
  }>;
  appUpdaterGetStatus: () => Promise<AppUpdaterStatus>;
  appUpdaterCheckForUpdates: () => Promise<AppUpdaterStatus>;
  appUpdaterDownloadUpdate: () => Promise<AppUpdaterStatus>;
  appUpdaterQuitAndInstall: () => Promise<boolean>;
  appUpdaterCheckAndInstall: () => Promise<{ success: boolean; error?: string; message?: string; state?: string }>;
  onAppUpdaterStatus: (callback: (status: AppUpdaterStatus) => void) => (() => void);
  saveSettings: (patch: Partial<AppSettings>) => Promise<AppSettings>;
  previewRaycastConfigImport: () => Promise<RaycastImportPreview>;
  applyRaycastConfigImport: (options: {
    sessionId: string;
    conflictMode: 'skip' | 'overwrite';
    selections: RaycastImportSelections;
  }) => Promise<RaycastImportResult>;
  importRaycastConfig: () => Promise<RaycastImportResult>;
  onRaycastImportProgress: (callback: (payload: RaycastImportProgress) => void) => (() => void);
  getAiChatSnapshot: () => Promise<AiChatSnapshot>;
  upsertAiChatConversation: (conversation: AiChatConversation) => Promise<AiChatConversation | null>;
  deleteAiChatConversation: (id: string) => Promise<boolean>;
  mergeAiChatSnapshot: (snapshot: AiChatSnapshot) => Promise<AiChatSnapshot>;
  getAllCommands: () => Promise<CommandInfo[]>;
  updateGlobalShortcut: (shortcut: string) => Promise<boolean>;
  setOpenAtLogin: (enabled: boolean) => Promise<boolean>;
  replaceSpotlightWithSuperCmdShortcut: () => Promise<boolean>;
  checkOnboardingPermissions: () => Promise<Record<string, boolean>>;

  onboardingRequestPermission: (
    target: 'accessibility' | 'input-monitoring' | 'home-folder'
  ) => Promise<{
    granted: boolean;
    requested: boolean;
    mode: 'prompted' | 'already-granted' | 'manual';
    status?: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
    canPrompt?: boolean;
    error?: string;
  }>;
  updateCommandHotkey: (
    commandId: string,
    hotkey: string
  ) => Promise<{ success: boolean; error?: 'duplicate' | 'unavailable'; conflictCommandId?: string }>;
  toggleCommandEnabled: (
    commandId: string,
    enabled: boolean
  ) => Promise<boolean>;
  openCustomScriptsFolder: () => Promise<{ success: boolean; folderPath: string; createdSample: boolean }>;
  onSettingsTabChanged: (
    callback: (payload:
      | 'general'
      | 'ai'
      | 'extensions'
      | 'advanced'
      | {
          tab: 'general' | 'ai' | 'extensions' | 'advanced';
          target?: { extensionName?: string; commandName?: string };
        }
    ) => void
  ) => void;
  onSettingsUpdated: (callback: (settings: AppSettings) => void) => (() => void);
  onAiChatsUpdated: (callback: () => void) => (() => void);

  runScriptCommand: (payload: {
    commandId: string;
    arguments?: Record<string, any>;
    background?: boolean;
  }) => Promise<any>;

  // Open URL
  openUrl: (url: string, application?: string) => Promise<boolean>;

  // App Management
  quitApp: (appPath: string, force?: boolean) => Promise<boolean>;

  fsWriteBinaryFile: (filePath: string, data: Uint8Array) => Promise<void>;
  execCommand: (
    command: string,
    args: string[],
    options?: { shell?: boolean | string; input?: string; env?: Record<string, string>; cwd?: string }
  ) => Promise<{ stdout: string; stderr: string; exitCode: number }>;
  getApplications: (path?: string) => Promise<Array<{ name: string; path: string; bundleId?: string; iconDataUrl?: string }>>;
  getDefaultApplication: (filePath: string) => Promise<{ name: string; path: string; bundleId?: string }>;
  getFrontmostApplication: () => Promise<{ name: string; path: string; bundleId?: string } | null>;
  runAppleScript: (script: string, options?: { language?: string; humanReadableOutput?: boolean; timeout?: number }) => Promise<string>;
  getAppMenuItems: () => Promise<{ ok: boolean; items?: Array<{ path: string; title: string; fullPath: string; shortcut?: string | null; enabled: boolean }>; error?: string; appName?: string; appIconDataUrl?: string | null }>;
  pressAppMenuItem: (path: string) => Promise<{ ok: boolean; error?: string }>;
  ensureCalendarAccess: (options?: { prompt?: boolean }) => Promise<CalendarPermissionResult>;
  getCalendarEvents: (payload: { start: string; end: string }) => Promise<CalendarEventsResult>;
  appUninstallScan: (appPath: string) => Promise<AppUninstallScanResult>;
  appUninstallExecute: (paths: string[]) => Promise<{ success: boolean; errors: string[] }>;

  // Auto Quit
  autoQuitGetApps: () => Promise<AutoQuitAppEntry[]>;
  autoQuitAddApp: (entry: { appPath: string; appName: string; timeoutSeconds: number }) => Promise<string | void>;
  autoQuitRemoveApp: (appPath: string) => Promise<void>;
  autoQuitGetDefaultTimeout: () => Promise<number>;
  autoQuitSetDefaultTimeout: (seconds: number) => Promise<void>;
  getFileIconDataUrl: (filePath: string, size?: number) => Promise<string | null>;
  getAppIconDataUrl: (appPath: string, size?: number) => Promise<string | null>;
  searchIndexedFiles: (query: string, options?: { limit?: number }) => Promise<IndexedFileSearchResult[]>;
  getFileSearchIndexStatus: () => Promise<FileSearchIndexStatus>;
  refreshFileSearchIndex: (reason?: string) => Promise<FileSearchIndexStatus>;
  getAppearance: () => Promise<'dark' | 'light'>;

  statSync: (filePath: string) => { exists: boolean; isDirectory: boolean; isFile: boolean; size: number };

  // Clipboard Manager
  clipboardSessionOpen: (sessionId: string) => Promise<void>;
  clipboardSessionClose: (sessionId: string) => Promise<void>;
  clipboardSessionQuery: (sessionId: string, query: import('../../shared/clipboard-view').ClipboardQuery) => Promise<import('../../shared/clipboard-view').ClipboardQueryResult | null>;
  clipboardSessionItem: (sessionId: string, id: string) => Promise<import('../../shared/clipboard-view').ClipboardDetail | null>;
  onClipboardSessionChanged: (callback: (sessionId: string) => void) => (() => void);
  onClipboardSessionEnded: (callback: (sessionId: string, restart: boolean) => void) => (() => void);
  clipboardClearHistory: () => Promise<string[]>;
  clipboardDeleteItem: (id: string) => Promise<boolean>;
  clipboardCopyItem: (sessionId: string, id: string, version: string) => Promise<import('../../shared/clipboard-view').ClipboardActivation>;
  clipboardPasteItem: (sessionId: string, id: string, version: string) => Promise<import('../../shared/clipboard-view').ClipboardActivation>;
  clipboardTogglePin: (id: string) => Promise<boolean>;
  clipboardMovePinned: (id: string, direction: 'up' | 'down') => Promise<boolean>;
  clipboardSaveAsSnippet: (id: string, version: string) => Promise<Snippet | null>;
  clipboardSaveAsFile: (id: string, version: string) => Promise<boolean>;
  clipboardSetEnabled: (enabled: boolean) => Promise<void>;
  clipboardWrite: (payload: { text?: string; html?: string; file?: string }) => Promise<boolean>;

  // Browser Search
  browserSearchOpen: (input: string) => Promise<{ ok: boolean; type: BrowserSearchEntryType | null; url: string | null }>;
  browserSearchResolve: (input: string) => Promise<{ type: BrowserSearchEntryType; url: string; host: string } | null>;
  browserSearchRevision: () => Promise<number>;
  browserSearchStats: () => Promise<BrowserSearchStats>;
  browserSearchListEntries: () => Promise<BrowserSearchEntry[] | BrowserSearchEntryListPayload>;
  browserSearchAutocomplete: (input: string) => Promise<BrowserSearchAutocomplete | null>;
  browserSearchSuggest: (input: string) => Promise<string | null>;
  browserSearchSuggestMany: (input: string, limit?: number, provider?: { key?: string; host?: string; name?: string }) => Promise<string[]>;
  webSearchListBangs: () => Promise<WebSearchBangEntry[]>;
  browserSearchClearHistory: () => Promise<boolean>;
  browserSearchListBrowsers: () => Promise<BrowserSearchImportableBrowser[]>;
  browserSearchListProfiles: () => Promise<BrowserSearchImportableProfile[]>;
  browserSearchImport: (browserId: string) => Promise<BrowserSearchImportResult>;
  browserSearchImportProfile: (profileSourceId: string) => Promise<BrowserSearchImportResult>;
  browserProfilesList: () => Promise<BrowserProfileSetting[]>;
  browserProfilesStatuses: () => Promise<BrowserProfileConnectionStatus[]>;
  browserProfilesAdd: (profileId: string) => Promise<BrowserProfileSetting[]>;
  browserProfilesSaveOrder: (ids: string[]) => Promise<BrowserProfileSetting[]>;
  browserProfilesRename: (profileId: string, displayName: string) => Promise<BrowserProfileSetting[]>;
  browserProfilesRemove: (profileId: string) => Promise<{ ok: boolean; profiles: BrowserProfileSetting[]; removedEntries: number; removedTabs: number }>;
  browserSearchOpenProfile: (
    input: string,
    options?: { event?: BrowserOpenProfileEvent; sourceProfileId?: string | null }
  ) => Promise<{ ok: boolean; type: BrowserSearchEntryType | null; url: string | null; profile: BrowserProfileSetting | null }>;
  onBrowserSearchHistoryChanged: (callback: () => void) => (() => void);
  browserTabsList: () => Promise<BrowserTabEntry[]>;
  browserTabsOpen: (input: string) => Promise<{ ok: boolean; url: string | null; tab: BrowserTabEntry | null }>;
  browserTabsOpenUrlProfile: (
    url: string,
    options?: { event?: BrowserOpenProfileEvent; sourceProfileId?: string | null }
  ) => Promise<{ ok: boolean; url: string | null; profile: BrowserProfileSetting | null }>;
  browserTabsFocus: (input: string) => Promise<{ ok: boolean; url: string | null; tab: BrowserTabEntry | null; reason?: string }>;
  browserTabsFocusTarget: (input: { profileSourceId: string; windowId: string | number; tabId: string | number }) => Promise<{ ok: boolean; reason?: string }>;
  onBrowserTabsChanged: (callback: () => void) => (() => void);
  onModifierStateChanged: (callback: (state: { altKey?: boolean }) => void) => (() => void);

  getSelectedText: () => Promise<string>;
  getSelectedTextStrict: () => Promise<string>;

  // Snippet Manager
  snippetGetAll: () => Promise<Snippet[]>;
  snippetSearch: (query: string) => Promise<Snippet[]>;
  snippetCreate: (data: { name: string; content: string; keyword?: string }) => Promise<Snippet>;
  snippetUpdate: (id: string, data: { name?: string; content?: string; keyword?: string; pinned?: boolean }) => Promise<Snippet | null>;
  snippetDelete: (id: string) => Promise<boolean>;
  snippetDeleteAll: () => Promise<number>;
  snippetDuplicate: (id: string) => Promise<Snippet | null>;
  snippetTogglePin: (id: string) => Promise<Snippet | null>;
  snippetGetByKeyword: (keyword: string) => Promise<Snippet | null>;
  snippetGetDynamicFields: (id: string) => Promise<SnippetDynamicField[]>;
  snippetRender: (id: string, dynamicValues?: Record<string, string>) => Promise<string | null>;
  snippetCopyToClipboard: (id: string) => Promise<boolean>;
  snippetCopyToClipboardResolved: (id: string, dynamicValues?: Record<string, string>) => Promise<boolean>;
  snippetPaste: (id: string) => Promise<boolean>;
  snippetPasteResolved: (id: string, dynamicValues?: Record<string, string>) => Promise<boolean>;
  snippetImport: () => Promise<{ imported: number; skipped: number }>;
  snippetExport: () => Promise<boolean>;

  // Notes Manager
  noteGetAll: () => Promise<Note[]>;
  noteSearch: (query: string) => Promise<Note[]>;
  noteCreate: (data: { title: string; icon?: string; content?: string; theme?: NoteTheme }) => Promise<Note>;
  noteUpdate: (id: string, data: { title?: string; icon?: string; content?: string; theme?: NoteTheme; pinned?: boolean }) => Promise<Note | null>;
  noteDelete: (id: string) => Promise<boolean>;
  noteDeleteAll: () => Promise<number>;
  noteDuplicate: (id: string) => Promise<Note | null>;
  noteTogglePin: (id: string) => Promise<Note | null>;
  noteCopyToClipboard: (id: string, format: NoteExportFormat) => Promise<boolean>;
  noteExportToFile: (id: string, format: NoteExportFormat) => Promise<boolean>;
  noteExport: () => Promise<boolean>;
  noteImport: () => Promise<{ imported: number; skipped: number }>;
  openNotesWindow: (mode?: 'search' | 'create' | 'edit', noteJson?: string) => Promise<void>;
  notesGetPending: () => Promise<string | null>;
  onNotesMode: (callback: (payload: any) => void) => (() => void);
  // Canvas Manager
  canvasGetAll: () => Promise<Canvas[]>;
  canvasSearch: (query: string) => Promise<Canvas[]>;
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
  onCanvasMode: (callback: (payload: any) => void) => (() => void);
  onCanvasInstallStatus: (callback: (payload: any) => void) => (() => void);
  onCanvasAddLibrary: (callback: (payload: { libraryItems: any[] }) => void) => (() => void);
  saveCanvasLibrary: (items: any[]) => Promise<void>;
  loadCanvasLibrary: () => Promise<any[]>;
  onCanvasSaveBeforeClose: (callback: () => void) => (() => void);
  onCanvasThumbnailUpdated: (callback: (id: string) => void) => (() => void);
  onCanvasListUpdated: (callback: () => void) => (() => void);
  canvasSaveComplete: () => void;

  quickLinkGetAll: () => Promise<QuickLink[]>;
  quickLinkSearch: (query: string) => Promise<QuickLink[]>;
  quickLinkGetDynamicFields: (id: string) => Promise<QuickLinkDynamicField[]>;
  quickLinkCreate: (data: {
    name: string;
    urlTemplate: string;
    applicationName?: string;
    applicationPath?: string;
    applicationBundleId?: string;
    appIconDataUrl?: string;
    icon?: QuickLinkIcon;
  }) => Promise<QuickLink>;
  quickLinkUpdate: (id: string, data: {
    name?: string;
    urlTemplate?: string;
    applicationName?: string;
    applicationPath?: string;
    applicationBundleId?: string;
    appIconDataUrl?: string;
    icon?: QuickLinkIcon;
  }) => Promise<QuickLink | null>;
  quickLinkDelete: (id: string) => Promise<boolean>;
  quickLinkDuplicate: (id: string) => Promise<QuickLink | null>;
  quickLinkOpen: (id: string, dynamicValues?: Record<string, string>) => Promise<boolean>;
  typeTextLive: (text: string) => Promise<boolean>;

  replaceLiveText: (previousText: string, nextText: string) => Promise<boolean>;
  promptApplyGeneratedText: (payload: { previousText?: string; nextText: string }) => Promise<boolean>;

  pickFiles: (options?: {
    allowMultipleSelection?: boolean;
    canChooseDirectories?: boolean;
    canChooseFiles?: boolean;
    showHiddenFiles?: boolean;
  }) => Promise<string[]>;
  pickLauncherBackgroundImage: () => Promise<string | null>;
  getSettingsLocation: () => Promise<{ path: string | null; defaultPath: string }>;
  pickSettingsFolder: () => Promise<{ path: string; hasExisting: boolean } | null>;
  relocateSettings: (args: { targetDir: string; mode: RelocateMode }) => Promise<{ ok: boolean; settings?: any; path?: string; error?: string }>;
  resetSettingsLocation: () => Promise<{ ok: boolean; settings?: any; path?: string; error?: string }>;

  // AI
  aiAsk: (requestId: string, prompt: string, options?: { model?: string; creativity?: number; systemPrompt?: string }) => Promise<void>;
  aiChat: (requestId: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>, options?: { model?: string; creativity?: number; systemPrompt?: string }) => Promise<void>;
  aiCancel: (requestId: string) => Promise<void>;
  aiIsAvailable: () => Promise<boolean>;
  onAIStreamChunk: (callback: (data: { requestId: string; chunk: string }) => void) => (() => void);
  onAIStreamDone: (callback: (data: { requestId: string }) => void) => (() => void);
  onAIStreamError: (callback: (data: { requestId: string; error: string }) => void) => (() => void);
  onPromptInsertText: (callback: (text: string) => void) => (() => void);

  // Ollama Model Management
  ollamaStatus: () => Promise<{ running: boolean; models: OllamaLocalModel[] }>;
  ollamaPull: (requestId: string, modelName: string) => Promise<void>;
  ollamaDelete: (modelName: string) => Promise<{ success: boolean; error: string | null }>;
  ollamaOpenDownload: () => Promise<boolean>;
  onOllamaPullProgress: (callback: (data: { requestId: string; status: string; digest: string; total: number; completed: number }) => void) => void;
  onOllamaPullDone: (callback: (data: { requestId: string }) => void) => void;
  onOllamaPullError: (callback: (data: { requestId: string; error: string }) => void) => void;

  // Hyper Key
  onHyperKeyCombo: (callback: (key: string) => void) => (() => void);
}

declare global {
  interface Window {
    electron: ElectronAPI;
  }
}
