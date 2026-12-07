/**
 * The launcher window: root search over commands, files and the browser, and
 * every view that opens in its place (clipboard, snippets, notes, AI chat...).
 */
import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AppSettings, BrowserSearchSource, CommandInfo, IndexedFileSearchResult } from '../types/electron';
import ClipboardManager from './ClipboardManager';
import SnippetManager from './SnippetManager';
import NotesSearchInline from './NotesSearchInline';
import CanvasSearchInline from './CanvasSearchInline';
import QuickLinkManager from './QuickLinkManager';
import CameraExtension from './CameraExtension';
import ScheduleExtension from './ScheduleExtension';
import OnboardingExtension from './OnboardingExtension';
import FileSearchExtension from './FileSearchExtension';
import MenuItemSearch from './MenuItemSearchExtension';
import WindowManagerPanel from './WindowManagerPanel';
import { useDetachedPortalWindow } from './useDetachedPortalWindow';
import { useAppViewManager } from './hooks/useAppViewManager';
import { useClipboardSession } from './hooks/useClipboardSession';
import { useMemoryDiagnosticsViews } from './hooks/useMemoryDiagnosticsViews';
import { useAiChat } from './hooks/useAiChat';
import { useCursorPrompt } from './hooks/useCursorPrompt';
import { useBackgroundRefresh } from './hooks/useBackgroundRefresh';
import { useBrowserSearch } from './hooks/useBrowserSearch';
import { useBrowserResultsController } from './hooks/useBrowserResultsController';
import { useWebSearchController } from './hooks/useWebSearchController';
import { useLauncherCommandModel } from './hooks/useLauncherCommandModel';
import { useLauncherInlineArguments } from './hooks/useLauncherInlineArguments';
import { useLauncherRouting } from './hooks/useLauncherRouting';
import { keyCombo, opensInBrowser, useLauncherKeyboardControls } from './hooks/useLauncherKeyboardControls';
import { AI_CHAT_STORAGE_KEY, LAST_LAUNCHER_QUERY_KEY, MAX_LAUNCHER_QUERY_HISTORY, MAX_RECENT_COMMANDS } from './utils/constants';
import { applyBaseColor } from './utils/base-color';
import { getCommandDisplayTitle, getShortcutDisplayParts, renderCommandIcon } from './utils/command-helpers';
import { getMissingRequiredScriptArguments, getScriptCmdArgsKey, readJsonObject, toScriptArgumentMapFromArray, writeJsonObject } from './utils/script-command-arguments';
import { applyAppFontSize } from './utils/font-size';
import { refreshThemeFromStorage, setForcedTheme } from './utils/theme';
import { applyUiStyle } from './utils/ui-style';
import { launcherActionsFor } from './utils/launcher-actions';
import ScriptCommandSetupView from './views/ScriptCommandSetupView';
import ScriptCommandOutputView from './views/ScriptCommandOutputView';
import AiChatView from './views/AiChatView';
import CursorPromptView from './views/CursorPromptView';
import AppUninstallView from './views/AppUninstallView';
import BrowserResultsView from './views/BrowserResultsView';
import WebSearchView from './views/WebSearchView';
import LauncherSurface from './components/LauncherSurface';
import LauncherSearchHeader from './components/LauncherSearchHeader';
import LauncherCompactShowMoreRow from './components/LauncherCompactShowMoreRow';
import LauncherCommandList from './components/LauncherCommandList';
import LauncherFooter from './components/LauncherFooter';
import { isGlassyTheme, isNativeLiquidGlass, useActionPanel } from './components/ActionPanel';
import { FillValuesDialog } from './components/ManagerKit';
import { useI18n } from './i18n';
import {
  getFileBasename, getFileResultPathFromCommand, getLauncherFileSearchTerms, isPathLikeLauncherFileQuery, matchesLauncherFileNameTerms,
  matchesLauncherPathQuery, MAX_LAUNCHER_FILE_CANDIDATE_RESULTS, MAX_LAUNCHER_FILE_RESULTS, MAX_LAUNCHER_FILE_RESULT_ICONS,
  MIN_LAUNCHER_FILE_QUERY_LENGTH, normalizeLauncherFileSearchText,
} from './utils/launcher-file-results';
import { BROWSER_SEARCH_SHOW_ALL_RESULTS_ID, isBrowserSearchCommand, normalizeBrowserSearchResultGroups } from './utils/browser-search-commands';
import {
  DEFAULT_LAUNCHER_BACKGROUND_BLUR_PERCENT, DEFAULT_LAUNCHER_BACKGROUND_OPACITY_PERCENT, clampLauncherBackgroundPercent, toFileUrl,
} from './utils/launcher-background';
import { DIRECT_LAUNCH_EXPANSION_GUARD_MS, MAX_INLINE_QUICK_LINK_ARGUMENTS, getQuickLinkIdFromCommandId, isEditableElement } from './utils/launcher-misc';
import { WEB_SEARCH_ROOT_BANG_PREFIX, buildBangSearchUrl, getSearchBangByKeyFromList, parseSearchBangState } from './utils/web-search-bangs';
import { recordRootSearchLaunchInState, type RootSearchRankingState } from './utils/root-search-ranking';

const BROWSER_APP_PATHS: Partial<Record<BrowserSearchSource, string[]>> = {
  chrome: ['/Applications/Google Chrome.app', '/System/Applications/Google Chrome.app'],
  brave: ['/Applications/Brave Browser.app'],
  edge: ['/Applications/Microsoft Edge.app'],
  vivaldi: ['/Applications/Vivaldi.app'],
  helium: ['/Applications/Helium.app'],
  arc: ['/Applications/Arc.app'],
};
const DEFAULT_POP_TO_ROOT_TIMEOUT_SECONDS = 90;
/** Commands whose confirmation dialog main shows itself. */
const MAIN_CONFIRMED_COMMANDS = new Set(['system-close-all-apps', 'system-restart', 'system-logout']);

// One string per command icon, so repeated fetches do not pile up equal base64 copies.
const commandIconCache = new Map<string, string>();

const trimmedRecord = (record: Record<string, unknown> | undefined) => Object.fromEntries(Object.entries(record || {})
  .map(([key, value]) => [String(key || '').trim(), String(value || '').trim()]).filter(([key, value]) => key && value)) as Record<string, string>;

/** The launcher's view of the settings. */
function launcherPrefs(settings: Partial<AppSettings>) {
  return {
    pinnedCommands: settings.pinnedCommands || [],
    pinnedFiles: Array.isArray(settings.pinnedFiles) ? settings.pinnedFiles.map((p) => String(p || '').trim()).filter(Boolean) : [],
    recentCommands: settings.recentCommands || [],
    recentCommandLaunchCounts: Object.fromEntries(Object.entries(settings.recentCommandLaunchCounts || {})
      .map(([id, count]) => [String(id || '').trim(), Math.floor(Number(count))] as const)
      .filter(([id, count]) => id && Number.isFinite(count) && count > 0)) as Record<string, number>,
    commandAliases: trimmedRecord(settings.commandAliases),
    commandHotkeys: trimmedRecord(settings.commandHotkeys),
    launcherShortcut: settings.globalShortcut || 'Alt+Space',
    resultGroups: normalizeBrowserSearchResultGroups(settings.browserSearch?.resultGroups),
    webSearchSuggestionsEnabled: settings.browserSearch?.webSearchSuggestionsEnabled !== false,
    rootSearchAutocompleteEnabled: settings.rootSearchAutocompleteEnabled !== false,
    disableFileSearchResults: Boolean(settings.disableFileSearchResults),
    launcherViewMode: (settings.launcherViewMode || 'expanded') as 'expanded' | 'compact',
    navigationStyle: settings.navigationStyle === 'macos' ? 'macos' : 'vim',
    autoQuitAppPaths: new Set<string>((settings.autoQuitApps || []).map((app: any) => app.appPath)),
    background: {
      url: toFileUrl(String(settings.launcherBackgroundImagePath || '')),
      everywhere: Boolean(settings.launcherBackgroundImageEverywhere),
      blur: clampLauncherBackgroundPercent(settings.launcherBackgroundImageBlurPercent as number, DEFAULT_LAUNCHER_BACKGROUND_BLUR_PERCENT),
      opacity: clampLauncherBackgroundPercent(settings.launcherBackgroundImageOpacityPercent as number, DEFAULT_LAUNCHER_BACKGROUND_OPACITY_PERCENT),
    },
  };
}
type LauncherPrefs = ReturnType<typeof launcherPrefs>;
type SavedPrefs = Partial<Pick<LauncherPrefs, 'pinnedCommands' | 'pinnedFiles' | 'recentCommands' | 'recentCommandLaunchCounts'>>;

/** Newest first, deduplicated: Up on the empty launcher recalls these titles. */
function rememberLaunchTitle(title: string) {
  if (!title) return;
  try {
    const parsed = JSON.parse(localStorage.getItem(LAST_LAUNCHER_QUERY_KEY) || '[]');
    const previous = Array.isArray(parsed) ? parsed.filter((entry: unknown) => typeof entry === 'string' && entry && entry !== title) : [];
    localStorage.setItem(LAST_LAUNCHER_QUERY_KEY, JSON.stringify([title, ...previous].slice(0, MAX_LAUNCHER_QUERY_HISTORY)));
  } catch {
    // An older version stored a plain string here.
    try { localStorage.setItem(LAST_LAUNCHER_QUERY_KEY, JSON.stringify([title])); } catch {}
  }
}

const iconFor = (path: string) => window.electron.getFileIconDataUrl(path, 20).then((icon) => icon || '', () => '');

const App: React.FC = () => {
  const { t } = useI18n();
  const views = useAppViewManager();
  const [commands, setCommands] = useState<CommandInfo[]>([]);
  const [prefs, setPrefs] = useState<LauncherPrefs>(() => launcherPrefs({}));
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [rootSearchRanking, setRootSearchRanking] = useState<RootSearchRankingState>({});
  const rootSearchRankingRef = useRef<RootSearchRankingState>({});
  rootSearchRankingRef.current = rootSearchRanking;
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearchQuery = useDeferredValue(searchQuery);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [isLoading, setIsLoading] = useState(false);
  const [isCompactCollapsed, setIsCompactCollapsed] = useState(true);
  const [launcherFileResults, setLauncherFileResults] = useState<IndexedFileSearchResult[]>([]);
  const [fileIcons, setFileIcons] = useState<Record<string, string>>({});
  const [fileIsDirectoryMap, setFileIsDirectoryMap] = useState<Record<string, boolean>>({});
  const [defaultBrowserIconDataUrl, setDefaultBrowserIconDataUrl] = useState('');
  const [browserAppIconDataUrls, setBrowserAppIconDataUrls] = useState<Record<string, string>>({});
  const [footerStatus, setFooterStatus] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const footerStatusTimer = useRef<number>();
  const [fileSearchInitialDetailPath, setFileSearchInitialDetailPath] = useState<string | null>(null);
  const [quickLinkEditId, setQuickLinkEditId] = useState<string | null>(null);
  const [onboardingRequiresShortcutFix, setOnboardingRequiresShortcutFix] = useState(false);
  const [onboardingHotkeyPresses, setOnboardingHotkeyPresses] = useState(0);
  const [menu, setMenu] = useState<{ command: CommandInfo; at?: { x: number; y: number } } | null>(null);
  const homeDir = String((window.electron as any).homeDir || '');
  const compact = prefs.launcherViewMode === 'compact';

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const commandsRef = useRef<CommandInfo[]>([]);
  commandsRef.current = commands;
  const lastCommandsFetchAtRef = useRef(0);
  const lastWindowHiddenAtRef = useRef(0);
  const directLaunchGuardUntilRef = useRef(0);
  const popToRootTimeoutMsRef = useRef(DEFAULT_POP_TO_ROOT_TIMEOUT_SECONDS * 1000);
  const executingCommandRef = useRef(false);
  const fileSearchSeqRef = useRef(0);
  const submitBrowserSearchRef = useRef<(query: string, options?: any) => void | Promise<boolean>>(() => Promise.resolve(false));

  const focusSearch = useCallback(() => requestAnimationFrame(() => inputRef.current?.focus()), []);
  const setCompactCollapsed = useCallback((collapsed: boolean) => {
    setIsCompactCollapsed(collapsed);
    void window.electron.resizeLauncherWindow(!collapsed);
  }, []);
  const flashFooterStatus = useCallback((type: 'success' | 'error', text: string) => {
    window.clearTimeout(footerStatusTimer.current);
    setFooterStatus({ type, text });
    footerStatusTimer.current = window.setTimeout(() => setFooterStatus(null), 3000);
  }, []);
  useEffect(() => () => window.clearTimeout(footerStatusTimer.current), []);

  const expandLauncherForDirectLaunch = useCallback(() => {
    directLaunchGuardUntilRef.current = Date.now() + DIRECT_LAUNCH_EXPANSION_GUARD_MS;
    // Script direct launches can beat the window-shown reset; retry briefly so they stay expanded.
    [undefined, 0, 80, 180].forEach((delay) => {
      const expand = () => { if (Date.now() <= directLaunchGuardUntilRef.current) setCompactCollapsed(false); };
      if (delay === undefined) expand(); else window.setTimeout(expand, delay);
    });
  }, [setCompactCollapsed]);

  const browserSearch = useBrowserSearch(searchQuery);
  const browserResults = useBrowserResultsController({ browserSearch, resultGroups: prefs.resultGroups, launcherInputRef: inputRef, t });
  const onExitAiMode = useCallback(() => {
    if (compact) { setSearchQuery(''); setCompactCollapsed(true); }
    setTimeout(() => inputRef.current?.focus(), 50);
  }, [compact, setCompactCollapsed]);
  const ai = useAiChat({ setAiMode: views.setAiMode, onExitAiMode });
  const prompt = useCursorPrompt({ showCursorPrompt: views.showCursorPrompt, setShowCursorPrompt: views.setShowCursorPrompt, setAiAvailable: ai.setAiAvailable });
  const web = useWebSearchController({
    launcherInputRef: inputRef,
    expandLauncherForDirectLaunch,
    submitBrowserSearchRef,
    setLauncherSearchQuery: setSearchQuery,
    setLauncherSelectedIndex: setSelectedIndex,
    rootSearchQuery: deferredSearchQuery,
    aiMode: views.aiMode,
    t,
    browserSearchEnabled: browserSearch.enabled,
  });

  const closeClipboardView = useCallback(() => views.close('showClipboardManager', 'clipboardManagerOpenedViaShortcut'), [views.close]);
  const { clipboardViewKey, handleClipboardSessionEnded } = useClipboardSession(closeClipboardView);
  const cursorPromptPortal = useDetachedPortalWindow(views.showCursorPrompt, {
    name: 'supercmd-prompt-window', title: 'Griff Prompt', width: 500, height: 132, anchor: 'caret', onClosed: () => views.setShowCursorPrompt(false),
  });
  const windowManagerPortal = useDetachedPortalWindow(views.showWindowManager, {
    name: 'supercmd-window-manager-window', title: 'Griff Window Manager', width: 380, height: 276, anchor: 'bottom-right', onClosed: () => views.setShowWindowManager(false),
  });

  // ─── Settings ────────────────────────────────────────────────────

  const applySettings = useCallback((settings: Partial<AppSettings>) => {
    setPrefs(launcherPrefs(settings));
    setRootSearchRanking(settings.rootSearchRanking || {});
    web.hydrateWebSearchSettings(settings as AppSettings);
    applyAppFontSize(settings.fontSize);
    applyUiStyle(settings.uiStyle || 'default');
    applyBaseColor(settings.baseColor || '#101113');
    const seconds = Number(settings.popToRootSearchTimeoutSeconds);
    popToRootTimeoutMsRef.current = (Number.isFinite(seconds) ? Math.max(0, seconds) : DEFAULT_POP_TO_ROOT_TIMEOUT_SECONDS) * 1000;
  }, [web.hydrateWebSearchSettings]);

  const loadLauncherPreferences = useCallback(async () => {
    try {
      const settings = (await window.electron.getSettings()) as AppSettings;
      const shortcutStatus = await window.electron.getGlobalShortcutStatus();
      applySettings(settings);
      views.setShowOnboarding(!settings.hasSeenOnboarding);
      setOnboardingRequiresShortcutFix(!settings.hasSeenOnboarding && !shortcutStatus.ok);
    } catch (error) {
      console.error('Failed to load launcher preferences:', error);
      applySettings({});
      views.setShowOnboarding(false);
      setOnboardingRequiresShortcutFix(false);
    }
  }, [applySettings]);
  useEffect(() => window.electron.onSettingsUpdated?.((settings: AppSettings) => applySettings(settings)), [applySettings]);

  const savePrefs = useCallback(async (patch: SavedPrefs) => {
    setPrefs((current) => ({ ...current, ...patch }));
    await window.electron.saveSettings(patch);
  }, []);

  const fetchCommands = useCallback(async (options?: { showLoading?: boolean }) => {
    const showLoading = options?.showLoading ?? commandsRef.current.length === 0;
    if (showLoading) setIsLoading(true);
    try {
      const fetched = await window.electron.getCommands();
      for (const command of fetched) {
        if (!command.iconDataUrl) continue;
        const cached = commandIconCache.get(command.id);
        if (cached !== undefined) command.iconDataUrl = cached;
        else commandIconCache.set(command.id, command.iconDataUrl);
      }
      setCommands(fetched);
      lastCommandsFetchAtRef.current = Date.now();
    } catch (error) {
      console.error('Failed to fetch commands:', error);
    } finally {
      if (showLoading) setIsLoading(false);
    }
  }, []);

  // Mount only: re-running on callback changes would flash the loading state.
  useEffect(() => {
    void fetchCommands({ showLoading: false });
    void loadLauncherPreferences();
    inputRef.current?.focus();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => window.electron.onWindowHidden(() => {
    lastWindowHiddenAtRef.current = Date.now();
    setSearchQuery('');
    setSelectedIndex(0);
  }), []);
  useEffect(() => window.electron.onCommandsUpdated?.(() => void fetchCommands({ showLoading: false })), [fetchCommands]);
  useEffect(() => window.electron.onOnboardingHotkeyPressed(() => setOnboardingHotkeyPresses((n) => n + 1)), []);
  useBackgroundRefresh({ commands, fetchCommands });
  // Onboarding is always dark for contrast, whatever the regular theme.
  useEffect(() => {
    setForcedTheme(views.showOnboarding ? 'dark' : null, false);
    if (!views.showOnboarding) refreshThemeFromStorage(false);
  }, [views.showOnboarding]);
  // Chats saved by older versions in localStorage move into the chat store.
  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(AI_CHAT_STORAGE_KEY) || 'null');
      if (!Array.isArray(parsed) || !parsed.length) return;
      void window.electron.mergeAiChatSnapshot({
        version: 1,
        conversations: parsed.map((conversation: any) => ({ ...conversation, source: conversation?.source === 'raycast' ? 'raycast' : 'local' })),
      });
    } catch {}
  }, []);
  // Main waits for this before sending the first window-shown and run-system-command messages.
  useEffect(() => { window.electron.rendererReady(); }, []);

  // ─── Pins, recents, ranking ──────────────────────────────────────

  const updateRecentCommands = useCallback(async (commandId: string) => {
    const { recentCommands, recentCommandLaunchCounts } = prefsRef.current;
    await savePrefs({
      recentCommands: [commandId, ...recentCommands.filter((id) => id !== commandId)].slice(0, MAX_RECENT_COMMANDS),
      recentCommandLaunchCounts: { ...recentCommandLaunchCounts, [commandId]: (recentCommandLaunchCounts[commandId] || 0) + 1 },
    });
  }, [savePrefs]);

  const togglePinCommand = useCallback(async (command: CommandInfo) => {
    const pinned = prefsRef.current.pinnedCommands;
    await savePrefs({ pinnedCommands: pinned.includes(command.id) ? pinned.filter((id) => id !== command.id) : [command.id, ...pinned] });
  }, [savePrefs]);

  const movePinnedCommand = useCallback(async (command: CommandInfo, direction: 'up' | 'down') => {
    const pinned = [...prefsRef.current.pinnedCommands];
    const from = pinned.indexOf(command.id);
    const to = from + (direction === 'up' ? -1 : 1);
    if (from < 0 || to < 0 || to >= pinned.length) return;
    pinned.splice(to, 0, ...pinned.splice(from, 1));
    await savePrefs({ pinnedCommands: pinned });
  }, [savePrefs]);

  const disableCommand = useCallback(async (command: CommandInfo) => {
    await window.electron.toggleCommandEnabled(command.id, false);
    const { pinnedCommands, recentCommands, recentCommandLaunchCounts } = prefsRef.current;
    const { [command.id]: _removed, ...counts } = recentCommandLaunchCounts;
    await savePrefs({
      pinnedCommands: pinnedCommands.filter((id) => id !== command.id),
      recentCommands: recentCommands.filter((id) => id !== command.id),
      recentCommandLaunchCounts: counts,
    });
    await fetchCommands();
  }, [savePrefs, fetchCommands]);

  const togglePinFile = useCallback(async (filePath: string) => {
    const path = String(filePath || '').trim();
    if (!path) return;
    let isDirectory = fileIsDirectoryMap[path];
    if (isDirectory === undefined) {
      try { const stat = window.electron.statSync(path); isDirectory = Boolean(stat?.exists && stat.isDirectory); } catch {}
    }
    const pinned = prefsRef.current.pinnedFiles;
    const unpin = pinned.includes(path);
    await savePrefs({ pinnedFiles: unpin ? pinned.filter((p) => p !== path) : [path, ...pinned] });
    flashFooterStatus('success', `${unpin ? 'Unpinned' : 'Pinned'} ${isDirectory ? 'folder' : 'file'} "${getFileBasename(path) || path}"`);
  }, [fileIsDirectoryMap, savePrefs, flashFooterStatus]);

  const toggleAutoQuit = useCallback(async (appPath: string, appName: string) => {
    const paths = new Set(prefsRef.current.autoQuitAppPaths);
    if (paths.delete(appPath)) {
      await window.electron.autoQuitRemoveApp(appPath);
    } else {
      await window.electron.autoQuitAddApp({ appPath, appName, timeoutSeconds: await window.electron.autoQuitGetDefaultTimeout() });
      paths.add(appPath);
    }
    setPrefs((current) => ({ ...current, autoQuitAppPaths: paths }));
    flashFooterStatus('success', `Auto Quit ${paths.has(appPath) ? 'enabled' : 'disabled'} for ${appName}`);
  }, [flashFooterStatus]);

  const recordRootSearchLaunch = useCallback(async (command: CommandInfo, query: string) => {
    const key = String(command.rootSearchStableKey || '').trim();
    const q = String(query || '').trim();
    if (!key || !q || command.id === BROWSER_SEARCH_SHOW_ALL_RESULTS_ID) return;
    const apply = (ranking: RootSearchRankingState) => { rootSearchRankingRef.current = ranking; setRootSearchRanking(ranking); };
    apply(recordRootSearchLaunchInState(rootSearchRankingRef.current, key, q));
    try {
      apply((await window.electron.recordRootSearchLaunch(key, q)) as RootSearchRankingState);
    } catch (error) {
      console.warn('Failed to record root search launch:', error);
    }
  }, []);

  // ─── Launcher state ──────────────────────────────────────────────

  const anyViewOpen = Boolean(views.scriptCommandSetup || views.scriptCommandOutput || views.showClipboardManager || views.showSnippetManager
    || views.showNotesSearch || views.showCanvasSearch || views.showQuickLinkManager || views.showFileSearch || views.showCursorPrompt
    || views.showCamera || views.showSchedule || views.showWindowManager || views.showMenuItemSearch || views.showAppUninstall
    || views.showOnboarding || views.aiMode || browserResults.browserResultsViewQuery !== null || web.webSearchQuery !== null);
  const hasPersistableView = Boolean(views.showClipboardManager || views.showSnippetManager || views.showQuickLinkManager || views.showFileSearch
    || views.showNotesSearch || views.showCanvasSearch || browserResults.isBrowserResultsViewOpen || web.webSearchQuery !== null
    || views.showCamera || views.showSchedule || views.showAppUninstall);

  // Indexed file results for the root search, debounced.
  const keepRootResults = !anyViewOpen;
  useEffect(() => {
    const seq = ++fileSearchSeqRef.current;
    const query = searchQuery.trim();
    const pathLike = isPathLikeLauncherFileQuery(query);
    const terms = pathLike ? [] : getLauncherFileSearchTerms(query);
    if (prefs.disableFileSearchResults || !keepRootResults || query.length < (pathLike ? 1 : MIN_LAUNCHER_FILE_QUERY_LENGTH)) {
      setLauncherFileResults([]);
      return;
    }
    const stale = () => fileSearchSeqRef.current !== seq;
    const timer = window.setTimeout(async () => {
      try {
        const search = () => window.electron.searchIndexedFiles(query, { limit: MAX_LAUNCHER_FILE_CANDIDATE_RESULTS });
        let candidates = await search();
        if (stale()) return;
        if (!candidates.length) {
          // The index may still be building: start it if idle, then ask once more.
          const status = await window.electron.getFileSearchIndexStatus().catch(() => null);
          if (stale()) return;
          if (status && !status.ready && !status.indexing) await window.electron.refreshFileSearchIndex('launcher-query').catch(() => null);
          if (status && (!status.ready || status.indexing)) {
            await new Promise((resolve) => window.setTimeout(resolve, 220));
            if (stale()) return;
            candidates = await search();
          }
        }
        const seen = new Set<string>();
        const results = candidates.filter((candidate) => {
          const path = String(candidate?.path || '').trim();
          if (!path || seen.has(path) || seen.size >= MAX_LAUNCHER_FILE_RESULTS) return false;
          const matches = pathLike
            ? matchesLauncherPathQuery(path, query, homeDir)
            : matchesLauncherFileNameTerms(String(candidate?.name || ''), terms) || terms.every((term) => normalizeLauncherFileSearchText(
              [candidate?.name, path, candidate?.parentPath, candidate?.displayPath].map((v) => String(v || '')).join(' ')).includes(term));
          if (matches) seen.add(path);
          return matches;
        });
        if (stale()) return;
        setLauncherFileResults(results);
        const icons = await Promise.all(results.slice(0, MAX_LAUNCHER_FILE_RESULT_ICONS).map(async (r) => [r.path, await iconFor(r.path)] as const));
        if (!stale()) setFileIcons((prev) => ({ ...prev, ...Object.fromEntries(icons.filter(([, icon]) => icon)) }));
      } catch (error) {
        console.error('Failed to search indexed files for launcher:', error);
        if (!stale()) setLauncherFileResults([]);
      }
    }, 110);
    return () => window.clearTimeout(timer);
  }, [searchQuery, keepRootResults, homeDir, prefs.disableFileSearchResults]);

  // Icons for pinned files, and which files are folders.
  useEffect(() => {
    const missing = prefs.pinnedFiles.filter((p) => !fileIcons[p]);
    if (!missing.length) return;
    let cancelled = false;
    void Promise.all(missing.map(async (p) => [p, await iconFor(p)] as const)).then((entries) => {
      const found = entries.filter(([, icon]) => icon);
      if (!cancelled && found.length) setFileIcons((prev) => ({ ...Object.fromEntries(found), ...prev }));
    });
    return () => { cancelled = true; };
  }, [prefs.pinnedFiles, fileIcons]);
  useEffect(() => {
    const pending: Array<[string, boolean]> = [];
    for (const result of launcherFileResults) {
      const path = String(result?.path || '').trim();
      if (path && fileIsDirectoryMap[path] === undefined) pending.push([path, Boolean(result?.isDirectory)]);
    }
    for (const path of prefs.pinnedFiles) {
      if (!path || fileIsDirectoryMap[path] !== undefined) continue;
      try { const stat = window.electron.statSync(path); if (stat?.exists) pending.push([path, Boolean(stat.isDirectory)]); } catch {}
    }
    if (pending.some(([path, isDirectory]) => fileIsDirectoryMap[path] !== isDirectory)) setFileIsDirectoryMap((prev) => ({ ...prev, ...Object.fromEntries(pending) }));
  }, [launcherFileResults, prefs.pinnedFiles, fileIsDirectoryMap]);

  // Browser icons for browser rows.
  useEffect(() => {
    let disposed = false;
    window.electron.getDefaultApplication('https://example.com')
      .then((defaultApp) => defaultApp?.path ? window.electron.getAppIconDataUrl(defaultApp.path, 20).then((icon) => icon || window.electron.getFileIconDataUrl(defaultApp.path, 20)) : null)
      .then((icon) => { if (!disposed && icon) setDefaultBrowserIconDataUrl(icon); }, () => { if (!disposed) setDefaultBrowserIconDataUrl(''); });
    return () => { disposed = true; };
  }, []);
  useEffect(() => {
    const browserIds = [...new Set((browserSearch.profiles || []).map((p) => p.browserId).filter(Boolean) as BrowserSearchSource[])].filter((id) => !browserAppIconDataUrls[id]);
    if (!browserIds.length) return;
    let disposed = false;
    const timer = window.setTimeout(async () => {
      const entries = await Promise.all(browserIds.map(async (browserId) => {
        for (const appPath of BROWSER_APP_PATHS[browserId] || []) {
          const icon = await window.electron.getAppIconDataUrl(appPath, 20).catch(() => null) || await window.electron.getFileIconDataUrl(appPath, 20).catch(() => null);
          if (icon) return [browserId, icon] as const;
        }
        return null;
      }));
      const found = entries.filter((entry): entry is readonly [BrowserSearchSource, string] => Boolean(entry));
      if (!disposed && found.length) setBrowserAppIconDataUrls((prev) => ({ ...prev, ...Object.fromEntries(found) }));
    }, 450);
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [browserSearch.profiles, browserAppIconDataUrls]);

  const model = useLauncherCommandModel({
    commands,
    searchQuery: deferredSearchQuery,
    commandAliases: prefs.commandAliases,
    homeDir,
    launcherFileResults,
    launcherFileIcons: fileIcons,
    pinnedFiles: prefs.pinnedFiles,
    pinnedCommands: prefs.pinnedCommands,
    recentCommands: prefs.recentCommands,
    recentCommandLaunchCounts: prefs.recentCommandLaunchCounts,
    browserSearch,
    browserSearchResultGroups: prefs.resultGroups,
    aiMode: views.aiMode,
    rootSearchRanking,
    webSearchSuggestionsEnabled: prefs.webSearchSuggestionsEnabled,
    rootSearchAutocompleteEnabled: prefs.rootSearchAutocompleteEnabled,
    rootBangState: web.rootBangState,
    enabledSearchBangs: web.enabledSearchBangs,
    effectiveSearchBangs: web.effectiveSearchBangs,
    webSearchDefaultBangKey: web.webSearchDefaultBangKey,
    webSearchBangUsage: web.webSearchBangUsage,
    rootWebSearchSuggestions: web.rootWebSearchSuggestions,
    selectedIndex,
    defaultBrowserIconDataUrl,
    browserAppIconDataUrls,
    t,
  });
  const { displayCommands, calcResult, calcOffset, selectedCommand, selectedFileResultPath } = model;
  const autoComplete = deferredSearchQuery === searchQuery ? model.rootSearchAutoComplete : null;
  const selectedCommandRef = useRef(selectedCommand);
  selectedCommandRef.current = selectedCommand;

  useEffect(() => { setSelectedIndex(0); }, [searchQuery]);
  useEffect(() => {
    itemRefs.current = itemRefs.current.slice(0, displayCommands.length + calcOffset);
    const max = Math.max(0, displayCommands.length + calcOffset - 1);
    setSelectedIndex((i) => Math.min(i, max));
  }, [displayCommands.length, calcOffset]);
  useEffect(() => {
    const element = itemRefs.current[selectedIndex];
    const container = listRef.current?.getBoundingClientRect();
    if (!element || !container) return;
    const rect = element.getBoundingClientRect();
    if (rect.top < container.top) element.scrollIntoView({ block: 'start', behavior: 'smooth' });
    else if (rect.bottom > container.bottom) element.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [selectedIndex]);
  useEffect(() => { if (!views.showFileSearch) setFileSearchInitialDetailPath(null); }, [views.showFileSearch]);

  // ─── Running things ──────────────────────────────────────────────

  const runScriptCommand = useCallback(async (command: CommandInfo, values: Record<string, any> = {}, options: { direct?: boolean } = {}) => {
    const result = await window.electron.runScriptCommand({ commandId: command.id, arguments: values, background: false });
    if (!result) return false;
    if (result.needsArguments || result.mode === 'fullOutput') {
      if (options.direct) expandLauncherForDirectLaunch();
      views.setShowFileSearch(false);
      if (result.needsArguments) {
        views.setScriptCommandSetup({ command, values: { ...readJsonObject(getScriptCmdArgsKey(command.id)), ...values } });
        return false;
      }
      views.setScriptCommandOutput({ command, output: String(result.output || result.stdout || result.stderr || '').trim(), exitCode: Number(result.exitCode || 0) });
    } else if (result.mode === 'inline') {
      await fetchCommands();
    } else {
      // Silent: hiding returns focus to the user's app.
      await window.electron.hideWindow();
    }
    if (!options.direct) await updateRecentCommands(command.id);
    return Boolean(result.success);
  }, [expandLauncherForDirectLaunch, fetchCommands, updateRecentCommands]);

  // Script commands run by deeplink or hotkey, with their arguments.
  useEffect(() => {
    const onRunScript = (event: Event) => {
      const detail = (event as CustomEvent<{ commandId?: string; arguments?: string[] }>).detail;
      const commandId = String(detail?.commandId || '').trim();
      if (!commandId) return;
      void (async () => {
        const isScript = (cmd: CommandInfo) => cmd.id === commandId && cmd.category === 'script';
        const command = commandsRef.current.find(isScript) || (await window.electron.getAllCommands()).find(isScript);
        if (!command) return;
        const values = toScriptArgumentMapFromArray(command, detail?.arguments || []);
        writeJsonObject(getScriptCmdArgsKey(command.id), values);
        await runScriptCommand(command, values, { direct: true });
      })();
    };
    window.addEventListener('sc-run-script-command', onRunScript);
    return () => window.removeEventListener('sc-run-script-command', onRunScript);
  }, [runScriptCommand]);

  const submitBrowserSearch = useCallback(async (input: string, options?: Parameters<typeof browserSearch.executeBrowserSearch>[1]) => {
    const query = input.trim();
    if (!query) return false;
    const bang = parseSearchBangState(query, web.enabledSearchBangs);
    const searchUrl = bang.mode === 'active' && bang.query ? buildBangSearchUrl(bang.bang, bang.query)
      : browserSearch.resolve(query)?.type === 'search' ? buildBangSearchUrl(getSearchBangByKeyFromList(web.webSearchDefaultBangKey, web.effectiveSearchBangs), query)
        : null;
    const ok = searchUrl
      ? await window.electron.browserTabsOpenUrlProfile?.(searchUrl, { event: options?.event, sourceProfileId: options?.openInSourceProfile ? options.sourceProfileId : null })
        .then((result) => result.ok).catch(() => window.electron.openUrl(searchUrl))
      : await browserSearch.executeBrowserSearch(query, options);
    if (ok) try { window.electron.hideWindow(); } catch {}
    return Boolean(ok);
  }, [browserSearch, web.webSearchDefaultBangKey, web.effectiveSearchBangs, web.enabledSearchBangs]);
  submitBrowserSearchRef.current = submitBrowserSearch;

  const browserSubject = (command: CommandInfo) => String(command.browserActionInput || searchQuery).trim();
  const openInBrowser = (command: CommandInfo, options: { focusExistingTab?: boolean; event?: { altKey?: boolean; numberKey?: string | null } }) =>
    submitBrowserSearch(browserSubject(command), {
      ...options, kind: command.browserResultKind, url: command.browserUrl, sourceProfileId: command.browserSourceProfileId,
      openInSourceProfile: command.browserNicknameMatch === true, windowId: command.browserWindowId, tabId: command.browserTabId,
    });

  const runLocalSystemCommand = useLauncherRouting({
    views,
    hasPersistableView,
    inputRef,
    directLaunchGuardUntilRef,
    popToRootTimeoutMsRef,
    lastWindowHiddenAtRef,
    commandCount: commands.length,
    lastCommandsFetchAtRef,
    expandLauncherForDirectLaunch,
    setIsCompactCollapsed,
    setSearchQuery,
    setSelectedIndex,
    closeMenus: () => panel.setOpen(false),
    exitAiMode: ai.exitAiMode,
    setAiAvailable: ai.setAiAvailable,
    resetCursorPromptState: prompt.resetCursorPromptState,
    fetchCommands,
    loadLauncherPreferences,
    openWebSearchMode: web.openWebSearchMode,
    setWebSearchQuery: web.setWebSearchQuery,
    setBrowserResultsViewQuery: browserResults.setBrowserResultsViewQuery,
    setBrowserResultsViewScope: browserResults.setBrowserResultsViewScope,
    setBrowserHistoryProfileMenuOpen: browserResults.setBrowserHistoryProfileMenuOpen,
    refreshBrowserOpenTabs: browserSearch.refreshOpenTabs,
    refreshBrowserEntriesIfStale: browserSearch.refreshBrowserEntriesIfStale,
  });

  const handleCommandExecute = async (command: CommandInfo) => {
    // A second Enter while the first command resolves would run it (or another) again.
    if (executingCommandRef.current) return;
    executingCommandRef.current = true;
    const launchQuery = searchQuery;
    const launched = async (recent = true) => {
      if (recent) await updateRecentCommands(command.id);
      await recordRootSearchLaunch(command, launchQuery);
    };
    try {
      rememberLaunchTitle(String(getCommandDisplayTitle(command, t) || command.title || '').trim());
      // A bang row puts its bang into the search field.
      if (command.id.startsWith(WEB_SEARCH_ROOT_BANG_PREFIX)) {
        const bangKey = String(command.browserActionInput || command.id.slice(WEB_SEARCH_ROOT_BANG_PREFIX.length)).trim();
        if (!bangKey) return;
        setSearchQuery((current) => {
          const state = parseSearchBangState(current, web.enabledSearchBangs);
          if (state.mode !== 'selecting') return `!${bangKey} `;
          const parts = current.trim().split(/\s+/).filter(Boolean);
          parts[state.tokenIndex] = `!${bangKey}`;
          return `${parts.join(' ')} `;
        });
        setSelectedIndex(0);
        window.setTimeout(() => inputRef.current?.focus(), 0);
        return;
      }
      if (isBrowserSearchCommand(command)) {
        // The browser history module records these itself.
        if (command.id === BROWSER_SEARCH_SHOW_ALL_RESULTS_ID) {
          browserResults.setBrowserResultsViewScope('all');
          browserResults.setBrowserResultsViewQuery(browserSubject(command));
          panel.setOpen(false);
        } else if (browserSubject(command)) {
          try { window.electron.hideWindow(); } catch {}
          if (await openInBrowser(command, { focusExistingTab: false })) await launched(false);
        }
        return;
      }
      const filePath = getFileResultPathFromCommand(command);
      if (filePath) {
        await openFile(filePath);
        return void await launched(false);
      }
      if (await runLocalSystemCommand(command.id)) return void await launched();
      if (getQuickLinkIdFromCommandId(command.id)) {
        await ql.executeQuickLink(command);
        return void await launched(false);
      }
      if (command.category === 'script') {
        if (command.needsConfirmation && !window.confirm(`Run "${command.title}"?`)) return;
        const storedArgs = readJsonObject(getScriptCmdArgsKey(command.id));
        if (getMissingRequiredScriptArguments(command, storedArgs).length > 0) {
          views.setShowFileSearch(false);
          views.setScriptCommandSetup({ command, values: { ...storedArgs } });
          return;
        }
        await runScriptCommand(command, storedArgs);
        return void await launched(false);
      }
      if (command.needsConfirmation) {
        if (MAIN_CONFIRMED_COMMANDS.has(command.id)) {
          if (!(await window.electron.executeCommand(command.id))) return;
          await launched();
          try { window.electron.hideWindow(); } catch {}
          return;
        }
        if (!window.confirm(`Run "${command.title}"?`)) return;
      }
      await window.electron.executeCommand(command.id);
      await launched();
      try { window.electron.hideWindow(); } catch {}
    } catch (error) {
      console.error('Failed to execute command:', error);
    } finally {
      executingCommandRef.current = false;
    }
  };

  const openFile = async (path: string) => {
    try {
      await window.electron.execCommand('open', [path]);
      await window.electron.hideWindow();
    } catch (error) {
      console.error('Failed to open file result:', error);
    }
  };
  const revealFile = (path: string) => window.electron.execCommand('open', ['-R', path]).catch((error) => console.error('Failed to reveal file result:', error));
  const copyText = (text: string) => window.electron.clipboardWrite({ text }).catch((error) => console.error('Failed to copy:', error));
  const showFileDetails = (path: string) => { setFileSearchInitialDetailPath(path); views.openFileSearch(); };
  const appPathOf = (file: string | null, command: CommandInfo | null) =>
    file?.endsWith('.app') ? file : command?.category === 'app' && command.path?.endsWith('.app') ? command.path : null;

  const actionsFor = (command: CommandInfo | null) => launcherActionsFor(command, {
    t,
    pinnedCommands: prefs.pinnedCommands,
    pinnedFiles: prefs.pinnedFiles,
    fileIsDirectoryMap,
    autoQuitAppPaths: prefs.autoQuitAppPaths,
    execute: handleCommandExecute,
    focusExistingTab: (cmd) => openInBrowser(cmd, { focusExistingTab: true }),
    openFile,
    showFileDetails,
    revealFile,
    copyText,
    togglePinFile,
    togglePinCommand,
    disableCommand,
    movePinnedCommand,
    toggleAutoQuit,
    openAppUninstall: views.openAppUninstall,
    openQuickLinkManager: (mode, editId) => { if (editId) setQuickLinkEditId(editId); views.openQuickLinkManager(mode); },
    refreshCommands: () => fetchCommands({ showLoading: false }),
    clearSearch: () => { setSearchQuery(''); setSelectedIndex(0); },
  });
  const menuActions = actionsFor(menu?.command ?? null);
  const panel = useActionPanel(menuActions.map((action) => ({ ...action, shortcut: action.shortcut ? getShortcutDisplayParts(action.shortcut) : undefined })),
    { wide: true, at: menu?.at, shortcutsWhenClosed: false });
  const ql = useLauncherInlineArguments({
    selectedCommand,
    searchQuery,
    isLauncherModeActive: !anyViewOpen && !panel.open && !browserResults.bookmarkNicknamePrompt,
    inputRef,
    onOpened: (command) => updateRecentCommands(command.id),
    closeMenus: () => panel.setOpen(false),
  });
  const openMenu = (command: CommandInfo | null, at?: { x: number; y: number }) => {
    if (!command) return;
    setMenu({ command, at });
    panel.setOpen(true);
  };
  // The panel takes its keys at the window while it is open.
  useEffect(() => {
    if (!panel.open) return;
    const onKey = (event: KeyboardEvent) => { panel.handleKey(event); };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const isLauncherModeActive = !anyViewOpen && !panel.open && !ql.prompt && !browserResults.bookmarkNicknamePrompt;
  const isLauncherModeActiveRef = useRef(isLauncherModeActive);
  isLauncherModeActiveRef.current = isLauncherModeActive;
  useEffect(() => { if (isLauncherModeActive) focusSearch(); }, [isLauncherModeActive, focusSearch]);
  useEffect(() => {
    if (compact && !isLauncherModeActive) setCompactCollapsed(false);
  }, [isLauncherModeActive, compact, setCompactCollapsed]);
  // ⌘K also opens actions when focus has left the search field.
  useEffect(() => {
    if (!isLauncherModeActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !e.metaKey || e.key.toLowerCase() !== 'k' || e.repeat) return;
      if (e.target === inputRef.current || document.activeElement === inputRef.current || isEditableElement(e.target as Element)) return;
      e.preventDefault();
      e.stopPropagation();
      openMenu(selectedCommandRef.current);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isLauncherModeActive]);

  // Ctrl+J/K/H/L (vim) or Ctrl+N/P/B/F (macOS) act as arrow keys everywhere in the window.
  useEffect(() => {
    const map: Record<string, string> = prefs.navigationStyle === 'vim'
      ? { j: 'ArrowDown', k: 'ArrowUp', h: 'ArrowLeft', l: 'ArrowRight' }
      : { n: 'ArrowDown', p: 'ArrowUp', b: 'ArrowLeft', f: 'ArrowRight' };
    const onKey = (event: KeyboardEvent) => {
      const key = map[event.key.toLowerCase()];
      if (!event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !key) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const target = (event.target as HTMLElement | null) || (document.activeElement as HTMLElement | null);
      target?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [prefs.navigationStyle]);

  const shortcuts = (file: string | null, command: CommandInfo | null): Record<string, () => unknown> => {
    const map: Record<string, () => unknown> = file ? {
      'cmd+d': () => showFileDetails(file),
      'cmd+Enter': () => revealFile(file),
      'cmd+shift+c': () => copyText(file),
      'cmd+shift+p': () => togglePinFile(file),
    } : command ? {
      'cmd+shift+p': () => togglePinCommand(command),
      'cmd+shift+d': () => disableCommand(command),
      'cmd+alt+ArrowUp': () => movePinnedCommand(command, 'up'),
      'cmd+alt+ArrowDown': () => movePinnedCommand(command, 'down'),
      ...(command.deeplink && { 'cmd+shift+l': () => copyText(String(command.deeplink).trim()) }),
    } : {};
    const appPath = appPathOf(file, command);
    if (appPath) map['ctrl+x'] = () => views.openAppUninstall(appPath);
    return map;
  };

  const canAskAi = ai.aiAvailable && !ql.quickLinkId && !ql.fields.length;
  const copyCalculatorResult = () => {
    if (!calcResult) return;
    navigator.clipboard.writeText(calcResult.result);
    window.electron.hideWindow();
  };
  const keys = useLauncherKeyboardControls({
    inputRef,
    inlineInputRefs: ql.inputRefs,
    displayCommands,
    selectedCommand,
    selectedIndex,
    selectedFileResultPath,
    calcOffset,
    calcResult,
    searchQuery,
    autoCompletion: autoComplete?.completion || null,
    canAskAi,
    inlineFields: ql.fields,
    blocked: Boolean(views.showAppUninstall || ql.prompt || browserResults.bookmarkNicknamePrompt),
    compact,
    compactCollapsed: isCompactCollapsed,
    setSearchQuery,
    setSelectedIndex,
    setCompactCollapsed,
    toggleActions: () => (panel.open ? panel.setOpen(false) : openMenu(selectedCommand)),
    startAiChat: ai.startAiChat,
    execute: handleCommandExecute,
    openInBrowser,
    copyCalculatorResult,
    shortcuts,
  });
  // Focus that leaves for something other than a text field comes back to the search field.
  const handleSearchBlur = () => {
    if (!isLauncherModeActiveRef.current) return;
    requestAnimationFrame(() => {
      if (isLauncherModeActiveRef.current && document.activeElement !== inputRef.current && !isEditableElement(document.activeElement)) inputRef.current?.focus();
    });
  };

  const handleRowClick = async (command: CommandInfo, index: number, event?: React.MouseEvent<HTMLDivElement>) => {
    // The first click on a quick link with inline arguments selects it for typing them.
    const quickLinkId = getQuickLinkIdFromCommandId(command.id);
    if (index !== selectedIndex && quickLinkId) {
      const fields = ql.fieldsById[quickLinkId] ?? await ql.getFields(quickLinkId);
      if (fields.length > 0 && fields.length <= MAX_INLINE_QUICK_LINK_ARGUMENTS) return setSelectedIndex(index);
    }
    // ⌥-click opens a browser row in the next profile; ⌘-click focuses an open tab.
    if (opensInBrowser(command) && (event?.altKey || (event?.metaKey && command.browserResultKind === 'open-tab'))) {
      if (!browserSubject(command)) return;
      try { window.electron.hideWindow(); } catch {}
      void openInBrowser(command, event.altKey ? { focusExistingTab: false, event: { altKey: true, numberKey: null } } : { focusExistingTab: true });
      return;
    }
    void handleCommandExecute(command);
  };

  // Same order as the views below.
  useMemoryDiagnosticsViews([
    { view: 'script-setup', mounted: Boolean(views.scriptCommandSetup) },
    { view: 'script-output', mounted: Boolean(views.scriptCommandOutput) },
    { view: 'clipboard', mounted: views.showClipboardManager },
    { view: 'camera', mounted: views.showCamera },
    { view: 'schedule', mounted: views.showSchedule },
    { view: 'cursor-prompt', mounted: views.showCursorPrompt && !cursorPromptPortal },
    { view: 'web-search', mounted: web.webSearchQuery !== null },
    { view: 'browser-results', mounted: browserResults.browserResultsViewQuery !== null },
    { view: 'notes-search', mounted: views.showNotesSearch },
    { view: 'canvas-search', mounted: views.showCanvasSearch },
    { view: 'snippets', mounted: Boolean(views.showSnippetManager) },
    { view: 'quick-links', mounted: Boolean(views.showQuickLinkManager) },
    { view: 'file-search', mounted: views.showFileSearch },
    { view: 'menu-item-search', mounted: views.showMenuItemSearch },
    { view: 'ai-chat', mounted: views.aiMode },
    { view: 'app-uninstall', mounted: Boolean(views.showAppUninstall) },
    { view: 'onboarding', mounted: views.showOnboarding },
  ], [
    { view: 'detached-cursor-prompt', mounted: Boolean(views.showCursorPrompt && cursorPromptPortal) },
    { view: 'detached-window-manager', mounted: Boolean(views.showWindowManager && windowManagerPortal) },
  ]);

  // ─── Rendering ───────────────────────────────────────────────────

  const backToRoot = (close: () => void) => () => {
    close();
    setSearchQuery('');
    setSelectedIndex(0);
    setTimeout(() => inputRef.current?.focus(), 50);
  };
  const { background } = prefs;
  const backgroundProps = {
    backgroundImageUrl: background.url,
    showBackground: Boolean(background.url) && background.everywhere,
    backgroundBlurPercent: background.blur,
    backgroundOpacityPercent: background.opacity,
  };
  const surface = (children: React.ReactNode) => <LauncherSurface {...backgroundProps}>{children}</LauncherSurface>;
  const plain = (children: React.ReactNode, glass = false) => (
    <div className="w-full h-full"><div className={glass ? 'glass-effect overflow-hidden h-full flex flex-col relative' : 'overflow-hidden h-full flex flex-col'}>{children}</div></div>
  );
  const promptProps = { ...prompt, acceptCursorPrompt: prompt.applyCursorPromptResultToEditor, aiAvailable: ai.aiAvailable };
  const finishOnboarding = async () => {
    await window.electron.setLauncherMode('default');
    await window.electron.saveSettings({ hasSeenOnboarding: true });
    views.setShowOnboarding(false);
    setOnboardingRequiresShortcutFix(false);
    await window.electron.hideWindow();
  };
  const glass = { isNativeLiquidGlass: isNativeLiquidGlass(), isGlassyTheme: isGlassyTheme(), t };

  const runners = (
    <>
      {views.showWindowManager && windowManagerPortal
        ? <WindowManagerPanel show portalTarget={windowManagerPortal} onClose={() => views.setShowWindowManager(false)} /> : null}
      {views.showCursorPrompt && cursorPromptPortal ? createPortal(<CursorPromptView variant="portal" {...promptProps} />, cursorPromptPortal) : null}
    </>
  );

  const renderView = (): React.ReactNode => {
    if (views.scriptCommandSetup) {
      return (
        <ScriptCommandSetupView setup={views.scriptCommandSetup} alwaysMountedRunners={null} setScriptCommandSetup={views.setScriptCommandSetup}
          onBack={backToRoot(() => views.setScriptCommandSetup(null))}
          onContinue={(command, values) => { views.setScriptCommandSetup(null); void runScriptCommand(command, values); }} />
      );
    }
    if (views.scriptCommandOutput) {
      return <ScriptCommandOutputView output={views.scriptCommandOutput} alwaysMountedRunners={null} onBack={backToRoot(() => views.setScriptCommandOutput(null))} />;
    }
    if (views.showClipboardManager) {
      return surface(
        <ClipboardManager key={clipboardViewKey} onSessionEnded={handleClipboardSessionEnded}
          onClose={() => {
            const viaShortcut = views.clipboardManagerOpenedViaShortcut;
            backToRoot(closeClipboardView)();
            // Opened by its own hotkey there is no launcher to go back to: one Escape hides (#407).
            if (viaShortcut) window.electron.hideWindow();
          }} />,
      );
    }
    if (views.showCamera) return plain(<CameraExtension onClose={backToRoot(() => views.setShowCamera(false))} />);
    if (views.showSchedule) return surface(<ScheduleExtension onClose={backToRoot(() => views.setShowSchedule(false))} />);
    if (views.showCursorPrompt && !cursorPromptPortal) return <CursorPromptView variant="inline" {...promptProps} />;
    if (web.webSearchQuery !== null) {
      return (
        <WebSearchView alwaysMountedRunners={null} {...backgroundProps} {...glass}
          query={web.webSearchQuery} setQuery={web.setWebSearchQuery} inputRef={web.webSearchInputRef} onClose={web.closeWebSearch}
          results={web.webSearchResults} visibleSections={web.visibleWebSearchSections} selectedIndex={web.webSearchSelectedIndex}
          setSelectedIndex={web.setWebSearchSelectedIndex} selectedResult={web.selectedWebSearchResult} activateResult={web.activateWebSearchResult}
          submitSearch={(query) => { void submitBrowserSearch(query); }} loadMoreResults={web.loadMoreWebSearchResults}
          effectiveSearchBangs={web.effectiveSearchBangs} activeBang={web.activeWebSearchBang} isBangManager={web.isWebSearchBangManager}
          showHiddenBangs={web.webSearchShowHiddenBangs} toggleShowHidden={web.toggleWebSearchShowHidden} bangPrompt={web.webSearchBangPrompt}
          bangInputRef={web.webSearchBangInputRef} setBangPrompt={web.setWebSearchBangPrompt} openBangPrompt={web.openWebSearchBangPrompt}
          saveBangAliases={web.saveWebSearchBangAliases} customBangPrompt={web.webSearchCustomBangPrompt} setCustomBangPrompt={web.setWebSearchCustomBangPrompt}
          openCustomBangPrompt={web.openWebSearchCustomBangPrompt} closeCustomBangPrompt={web.closeWebSearchCustomBangPrompt}
          saveCustomBang={web.saveWebSearchCustomBang} toggleBangDisabled={web.toggleWebSearchBangDisabled} />
      );
    }
    if (browserResults.browserResultsViewQuery !== null) {
      const b = browserResults;
      return (
        <BrowserResultsView alwaysMountedRunners={null} {...backgroundProps} {...glass}
          query={b.browserResultsViewQuery!} setQuery={b.setBrowserResultsViewQuery} inputRef={b.browserResultsViewInputRef} placeholder={b.browserResultsPlaceholder}
          onClose={b.closeBrowserResults} scope={b.browserResultsViewScope} results={b.browserResultsViewResults} sections={b.browserResultsViewSections}
          selectedIndex={b.browserResultsViewSelectedIndex} setSelectedIndex={b.setBrowserResultsViewSelectedIndex} selectedResult={b.selectedBrowserResult}
          activateResult={b.activateBrowserResult} loadMoreResults={b.loadMoreBrowserResults} showHistoryProfilePicker={b.showHistoryProfilePicker}
          historyProfileOptions={b.browserHistoryProfileOptions} effectiveHistoryProfileIds={b.effectiveBrowserHistoryProfileIds}
          historyProfileFilterLabel={b.historyProfileFilterLabel} browserAlternateProfileLabel={b.browserAlternateProfileLabel}
          browserAlternateProfileBrowserId={b.browserAlternateProfileBrowserId} browserProfiles={browserSearch.profiles} browserAppIconDataUrls={browserAppIconDataUrls}
          historyProfileMenuOpen={b.browserHistoryProfileMenuOpen} setHistoryProfileMenuOpen={b.setBrowserHistoryProfileMenuOpen}
          setHistorySelectedProfileIds={b.setBrowserHistorySelectedProfileIds} bookmarkNicknamePrompt={b.bookmarkNicknamePrompt}
          bookmarkNicknameSuggestion={b.bookmarkNicknameSuggestion} bookmarkNicknameInputRef={b.bookmarkNicknameInputRef}
          setBookmarkNicknamePrompt={b.setBookmarkNicknamePrompt} openBookmarkNicknamePrompt={b.openBookmarkNicknamePrompt}
          closeBookmarkNicknamePrompt={b.closeBookmarkNicknamePrompt} />
      );
    }
    if (views.showNotesSearch) return surface(<NotesSearchInline onClose={backToRoot(() => views.setShowNotesSearch(false))} />);
    if (views.showCanvasSearch) return surface(<CanvasSearchInline onClose={backToRoot(() => views.setShowCanvasSearch(false))} />);
    if (views.showSnippetManager) {
      return surface(<SnippetManager initialView={views.showSnippetManager} onClose={backToRoot(() => views.setShowSnippetManager(null))} />);
    }
    if (views.showQuickLinkManager) {
      return surface(
        <QuickLinkManager initialView={views.showQuickLinkManager} commandAliases={prefs.commandAliases} initialEditId={quickLinkEditId ?? undefined}
          onClose={backToRoot(() => { views.setShowQuickLinkManager(null); setQuickLinkEditId(null); })} />,
      );
    }
    if (views.showFileSearch) {
      return surface(
        <FileSearchExtension initialDetailPath={fileSearchInitialDetailPath} pinnedFiles={prefs.pinnedFiles} onTogglePinFile={togglePinFile}
          onClose={backToRoot(() => { views.setShowFileSearch(false); setFileSearchInitialDetailPath(null); })} />,
      );
    }
    if (views.showMenuItemSearch) return surface(<MenuItemSearch onClose={backToRoot(() => views.setShowMenuItemSearch(false))} />);
    if (views.aiMode) {
      return <AiChatView alwaysMountedRunners={null} {...ai} aiInputRef={ai.aiInputRef as React.RefObject<HTMLInputElement>} aiResponseRef={ai.aiResponseRef as React.RefObject<HTMLDivElement>} />;
    }
    if (views.showAppUninstall) {
      return plain(<AppUninstallView appPath={views.showAppUninstall} onClose={backToRoot(() => { views.setShowAppUninstall(null); panel.setOpen(false); })} />, true);
    }
    if (views.showOnboarding) {
      return (
        <OnboardingExtension initialShortcut={prefs.launcherShortcut} requireWorkingShortcut={onboardingRequiresShortcutFix}
          onboardingHotkeyPresses={onboardingHotkeyPresses} onClose={finishOnboarding} onComplete={finishOnboarding} />
      );
    }

    const collapsed = compact && isCompactCollapsed;
    const selectedAction = actionsFor(selectedCommand)[0];
    return (
      <>
        <LauncherSurface {...backgroundProps} showBackground={Boolean(background.url)} className="launcher-main-surface">
          <LauncherSearchHeader
            inputRef={inputRef}
            placeholder={t('launcher.searchPlaceholder')}
            value={searchQuery}
            autocompleteSuffix={autoComplete?.suffix || ''}
            onInputChange={keys.handleInputChange}
            onBlur={handleSearchBlur}
            onKeyDown={keys.handleKeyDown}
            inline={ql}
            leadingIcon={ql.fields.length && selectedCommand ? renderCommandIcon(selectedCommand) : null}
            showAskAi={Boolean(searchQuery) && canAskAi}
            onAskAi={() => ai.startAiChat(searchQuery)}
            onClearSearch={() => setSearchQuery('')}
          />
          {collapsed && <LauncherCompactShowMoreRow onShowMore={() => setCompactCollapsed(false)} t={t} />}
          <LauncherCommandList
            listRef={listRef}
            itemRefs={itemRefs}
            isLoading={isLoading}
            isHidden={collapsed}
            displayCommands={displayCommands}
            sections={model.launcherCommandSections}
            calcResult={calcResult}
            calcOffset={calcOffset}
            selectedIndex={selectedIndex}
            commandAliases={prefs.commandAliases}
            commandHotkeys={prefs.commandHotkeys}
            onCalculatorCopy={copyCalculatorResult}
            onCommandClick={handleRowClick}
            onCommandContextMenu={(event, command, index) => {
              event.preventDefault();
              setSelectedIndex(index);
              openMenu(command, { x: event.clientX, y: event.clientY });
            }}
            t={t}
          />
          {!isLoading && !collapsed && (
            <LauncherFooter status={footerStatus} selectedCommand={selectedCommand} selectedAction={selectedAction} browserProfiles={browserSearch.profiles}
              resultCount={displayCommands.length} onOpenActions={() => openMenu(selectedCommand)} t={t} />
          )}
        </LauncherSurface>
        {ql.prompt && (
          <FillValuesDialog title="Fill Quick Link Arguments" subtitle={getCommandDisplayTitle(ql.prompt.command, t)} fields={ql.prompt.fields}
            values={ql.prompt.values} onChange={(values) => ql.setPrompt((current) => current && { ...current, values })} submitLabel="Open Link"
            onCancel={() => { ql.setPrompt(null); focusSearch(); }}
            onSubmit={() => {
              const current = ql.prompt;
              if (current) ql.executeQuickLink(current.command, { skipPrompt: true, dynamicValues: current.values }).catch((error) => console.error('Failed to run quick link with dynamic values:', error));
            }} />
        )}
        {panel.panel}
      </>
    );
  };

  return <>{runners}{renderView()}</>;
};

export default App;
