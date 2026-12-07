/** Browser history, bookmarks, and open tabs for launcher search; ranking lives in browser-search-engine. */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppSettings, BrowserOpenProfileEvent, BrowserProfileFilters, BrowserProfileSetting, BrowserSearchAutocomplete, BrowserSearchEntry,
  BrowserSearchNicknameSetting, BrowserSearchResultKind, BrowserTabEntry,
} from '../../types/electron';
import { resolveBrowserInput } from '../utils/browser-input-resolver';
import {
  buildEntryIndex, decorateAndFilter, entryResults, findOpenTabMatch, legacyCompletion, openTabResults, profileLabel, rankBrowserResults,
  type BrowserHistoryProfileOption, type BrowserSearchResult,
} from '../utils/browser-search-engine';

export type { BrowserHistoryProfileOption, BrowserSearchResult } from '../utils/browser-search-engine';

export type BrowserSearchExecuteOptions = {
  focusExistingTab?: boolean;
  event?: BrowserOpenProfileEvent;
  kind?: BrowserSearchResultKind | 'search' | 'url';
  url?: string;
  sourceProfileId?: string;
  openInSourceProfile?: boolean;
  windowId?: string | number;
  tabId?: string | number;
};

const SCOPED_LIMIT = 160;
const ALL_LIMIT = 60;

export function useBrowserSearch(_currentQuery: string) {
  const [entries, setEntries] = useState<BrowserSearchEntry[]>([]);
  const [tabs, setTabs] = useState<BrowserTabEntry[]>([]);
  const [config, setConfig] = useState({
    loaded: false, enabled: true, alphaChromiumRootSearchEnabled: false,
    nicknames: [] as BrowserSearchNicknameSetting[], profiles: [] as BrowserProfileSetting[], profileFilters: {} as BrowserProfileFilters,
  });
  const { enabled, alphaChromiumRootSearchEnabled, profiles, profileFilters } = config;
  const chromium = enabled && alphaChromiumRootSearchEnabled;
  const revisionRef = useRef<number | null>(null);
  const index = useMemo(() => buildEntryIndex(enabled ? entries : []), [enabled, entries]);
  // Getters read the latest data through a ref so their identities stay stable.
  const live = useRef({ entries, tabs, config, index });
  live.current = { entries, tabs, config, index };

  const refreshEntries = useCallback(() => {
    window.electron.browserSearchListEntries().then((payload: any) => {
      const revision = Array.isArray(payload) ? null : Number(payload?.revision);
      if (Number.isFinite(revision)) {
        if (revisionRef.current === revision) return;
        revisionRef.current = revision;
      }
      setEntries(Array.isArray(payload) ? payload : Array.isArray(payload?.entries) ? payload.entries : []);
    }, () => setEntries([]));
  }, []);

  const refreshEntriesIfStale = useCallback(() => {
    window.electron.browserSearchRevision().then((revision) => { if (revisionRef.current !== revision) refreshEntries(); }, refreshEntries);
  }, [refreshEntries]);

  const refreshTabs = useCallback(() => {
    window.electron.browserTabsList().then((list) => setTabs(Array.isArray(list) ? list : []), () => setTabs([]));
  }, []);

  useEffect(() => {
    let disposed = false;
    const apply = (s?: AppSettings | null) => !disposed && setConfig({
      loaded: true,
      enabled: s?.browserSearch?.enabled ?? true,
      alphaChromiumRootSearchEnabled: Boolean(s?.browserSearch?.alphaChromiumRootSearchEnabled),
      nicknames: Array.isArray(s?.browserSearch?.nicknames) ? s!.browserSearch.nicknames : [],
      profiles: Array.isArray(s?.browserSearch?.profiles) ? s!.browserSearch.profiles.slice().sort((a, b) => a.order - b.order || a.displayName.localeCompare(b.displayName)) : [],
      profileFilters: s?.browserSearch?.profileFilters || {},
    });
    window.electron.getSettings().then(apply, () => !disposed && setConfig((c) => ({ ...c, loaded: true })));
    const off = window.electron.onSettingsUpdated(apply);
    return () => { disposed = true; off(); };
  }, []);

  useEffect(() => {
    if (!config.loaded) return;
    if (!chromium) return void setTabs([]);
    refreshTabs();
    return window.electron.onBrowserTabsChanged(refreshTabs);
  }, [config.loaded, chromium, refreshTabs]);

  useEffect(() => {
    if (!config.loaded) return;
    if (!enabled) {
      setEntries([]);
      revisionRef.current = null;
      return;
    }
    refreshEntries();
    return window.electron.onBrowserSearchHistoryChanged(refreshEntriesIfStale);
  }, [config.loaded, enabled, refreshEntries, refreshEntriesIfStale]);

  const getAllResults = useCallback((input: string, _groups?: unknown, limit = ALL_LIMIT): BrowserSearchResult[] => {
    const { entries, tabs, config } = live.current;
    if (!config.enabled || !config.alphaChromiumRootSearchEnabled) return [];
    return decorateAndFilter(rankBrowserResults(input, entries, tabs, config.nicknames, limit), config.profiles, config.profileFilters);
  }, []);

  const getCompletion = useCallback((input: string, _groups?: unknown): BrowserSearchAutocomplete | null => {
    const { entries, config } = live.current;
    if (!config.enabled || !input.trim()) return null;
    if (!config.alphaChromiumRootSearchEnabled) return legacyCompletion(input, entries);
    if (/\s$/.test(input)) return null;
    const top = getAllResults(input, undefined, 1)[0];
    if (!top?.completion || top.completion === input || !top.completion.toLowerCase().startsWith(input.toLowerCase())) return null;
    return {
      completion: top.completion,
      suffix: top.completion.slice(input.length),
      entry: { id: top.id, type: top.kind === 'bookmark' ? 'bookmark' : 'url', query: top.title, url: top.url, host: (() => { try { return new URL(top.url).host.toLowerCase(); } catch { return ''; } })(), lastUsedAt: Date.now(), useCount: 1, source: 'user' },
    };
  }, [getAllResults]);

  const executeBrowserSearch = useCallback(async (input: string, options?: BrowserSearchExecuteOptions): Promise<boolean> => {
    const trimmed = input.trim();
    if (!trimmed) return false;
    const e = window.electron;
    try {
      if (!live.current.config.alphaChromiumRootSearchEnabled) return Boolean((await e.browserSearchOpen(trimmed))?.ok);
      if (options?.focusExistingTab && options.sourceProfileId && options.windowId !== undefined && options.tabId !== undefined) {
        if ((await e.browserTabsFocusTarget({ profileSourceId: options.sourceProfileId, windowId: options.windowId, tabId: options.tabId }))?.ok) return true;
      }
      if (options?.focusExistingTab && (await e.browserTabsFocus(trimmed))?.ok) return true;
      const profile = { event: options?.event, sourceProfileId: options?.openInSourceProfile ? options.sourceProfileId : null };
      const result = options?.url ? await e.browserTabsOpenUrlProfile(options.url, profile) : await e.browserSearchOpenProfile(trimmed, profile);
      return Boolean(result?.ok);
    } catch (error) {
      console.error('Browser search open failed:', error);
      return false;
    }
  }, []);

  const getMatchKind = useCallback((input: string, completion?: BrowserSearchAutocomplete | null): 'open-tab' | 'history' | 'search' => {
    const { tabs, config } = live.current;
    if (!config.enabled) return 'search';
    if (config.alphaChromiumRootSearchEnabled && (String(completion?.entry?.id || '').startsWith('tab:') || findOpenTabMatch(input, tabs))) return 'open-tab';
    return resolveBrowserInput(input)?.type === 'url' ? 'history' : 'search';
  }, []);

  const scoped = useCallback((kind: BrowserSearchResultKind, results: BrowserSearchResult[]) =>
    decorateAndFilter(results, live.current.config.profiles, live.current.config.profileFilters, kind), []);

  const getOpenTabResults = useCallback((input: string, limit = SCOPED_LIMIT) => {
    const results = openTabResults(input, live.current.tabs, { preserveBrowserOrder: true });
    return scoped('open-tab', limit > 0 ? results.slice(0, limit) : results);
  }, [scoped]);

  const getBookmarkResults = useCallback((input: string, limit = SCOPED_LIMIT) => {
    const { entries, config, index } = live.current;
    const empty = !input.trim();
    return scoped('bookmark', entryResults('bookmark', input, entries, { preserveBookmarkOrder: empty, limit, nicknames: config.nicknames, preferredEntryIds: empty ? index.bookmarksByOrder : undefined }));
  }, [scoped]);

  const getHistoryResults = useCallback((input: string, profileIds?: string[] | null, showProfileContext = false, limit = SCOPED_LIMIT) => {
    const { entries, index } = live.current;
    return scoped('history', entryResults('history', input, entries, {
      preserveHistoryChronology: true, includeHistoryTimestamp: true, showHistoryProfileContext: showProfileContext, profileIds, limit,
      preferredEntryIds: input.trim() ? undefined : index.historyByTime,
    }));
  }, [scoped]);

  const profileOptions = useCallback((counts: Map<string, number>): BrowserHistoryProfileOption[] => live.current.config.profiles
    .map((p) => ({ id: p.id, label: profileLabel(p), browserName: p.browserName, browserId: p.browserId, count: counts.get(p.id) || 0 }))
    .sort((a, b) => a.label.localeCompare(b.label)), []);

  const getHistoryProfiles = useCallback(() => profileOptions(live.current.index.counts.history), [profileOptions]);

  const getProfileFilterOptions = useCallback((kind: BrowserSearchResultKind) => {
    if (kind !== 'open-tab') return profileOptions(live.current.index.counts[kind]);
    const counts = new Map<string, number>();
    for (const tab of live.current.tabs) if (tab.profileSourceId) counts.set(tab.profileSourceId, (counts.get(tab.profileSourceId) || 0) + 1);
    return profileOptions(counts);
  }, [profileOptions]);

  return useMemo(() => ({
    enabled, alphaChromiumRootSearchEnabled, profiles, profileFilters,
    getCompletion, getAllResults, getOpenTabResults, getBookmarkResults, getHistoryResults, getHistoryProfiles, getProfileFilterOptions,
    refreshOpenTabs: refreshTabs, refreshBrowserEntries: refreshEntries, refreshBrowserEntriesIfStale: refreshEntriesIfStale,
    getMatchKind, executeBrowserSearch, resolve: resolveBrowserInput,
    // `entries` and `tabs` change the identity so memoized browser candidates
    // downstream recompute when data arrives.
  }), [enabled, alphaChromiumRootSearchEnabled, profiles, profileFilters, getCompletion, getAllResults, getOpenTabResults, getBookmarkResults, getHistoryResults,
    getHistoryProfiles, getProfileFilterOptions, refreshTabs, refreshEntries, refreshEntriesIfStale, getMatchKind, executeBrowserSearch, entries, tabs]);
}
