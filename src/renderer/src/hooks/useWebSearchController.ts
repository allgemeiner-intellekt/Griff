/**
 * Search bangs (!g, !yt...) and web search suggestions: the bang catalog with
 * the user's aliases, custom bangs and hidden ones, usage for ranking, the
 * bang typed in the launcher, and whether the Web Search view is open.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type {
  AppSettings, WebSearchBangCustomProviderSetting, WebSearchBangEntry, WebSearchBangOverrideSetting, WebSearchBangUsageSetting,
} from '../../types/electron';
import {
  type BangParseState, type SearchBangDefinition, WEB_SEARCH_ACTIVE_BANG_SUGGESTION_LIMIT, WEB_SEARCH_BANG_USE_COUNTS_KEY,
  WEB_SEARCH_SUGGEST_DEBOUNCE_MS, SEARCH_BANGS, createUpdatedBangUsage, formatWebSearchBangAliases, normalizeBangDefinition, parseSearchBangState,
  normalizeWebSearchBangAliasList as normalizeAliases,
} from '../utils/web-search-bangs';
import { MAX_LAUNCHER_FILE_RESULTS } from '../utils/launcher-file-results';

type BrowserSearchSettings = AppSettings['browserSearch'];
type BangSettings = {
  defaultKey: string;
  overrides: WebSearchBangOverrideSetting[];
  usage: Record<string, WebSearchBangUsageSetting>;
  disabled: string[];
  custom: WebSearchBangCustomProviderSetting[];
  showHidden: boolean;
};

const list = <T,>(value: unknown): T[] => (Array.isArray(value) ? value : []);
const fromSettings = (s?: Partial<BrowserSearchSettings>): BangSettings => ({
  defaultKey: String(s?.webSearchDefaultBangKey || 'g'),
  overrides: list(s?.webSearchBangOverrides),
  usage: s?.webSearchBangUsage && typeof s.webSearchBangUsage === 'object' ? s.webSearchBangUsage : {},
  disabled: list(s?.webSearchDisabledBangKeys),
  custom: list(s?.webSearchBangCustomProviders),
  showHidden: Boolean(s?.webSearchShowHiddenBangs),
});

/** Merges into the saved browser search settings, reading them fresh first. */
async function saveBrowserSearch(patch: Partial<BrowserSearchSettings>) {
  const current = await window.electron.getSettings();
  await window.electron.saveSettings({ browserSearch: { ...current.browserSearch, ...patch } });
}

/** Fetches provider suggestions for a query after a short pause; empty when there is none. */
export function useSearchSuggestions(query: string, limit: number, provider?: SearchBangDefinition | null) {
  const [suggestions, setSuggestions] = useState<string[]>([]);
  const providerKey = provider ? `${provider.key}|${provider.host}|${provider.name}` : '';
  useEffect(() => {
    if (!query) return setSuggestions([]);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      window.electron.browserSearchSuggestMany(query, limit, provider ? { key: provider.key, host: provider.host, name: provider.name } : undefined)
        .then((found) => { if (!cancelled) setSuggestions(Array.isArray(found) ? found.slice(0, limit) : []); }, () => { if (!cancelled) setSuggestions([]); });
    }, WEB_SEARCH_SUGGEST_DEBOUNCE_MS);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [query, limit, providerKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return suggestions;
}

export function useWebSearchController(o: {
  launcherInputRef: React.RefObject<HTMLInputElement>;
  expandLauncherForDirectLaunch: () => void;
  rootSearchQuery: string;
  aiMode: boolean;
  browserSearchEnabled: boolean;
}) {
  const [webSearchQuery, setWebSearchQuery] = useState<string | null>(null);
  const [settings, setSettings] = useState<BangSettings>(() => fromSettings());
  const [catalog, setCatalog] = useState<SearchBangDefinition[]>([]);

  const hydrateWebSearchSettings = useCallback((s: AppSettings) => setSettings(fromSettings(s.browserSearch)), []);

  // Catalog, then the built-in bangs, then custom ones; aliases from overrides.
  const effectiveSearchBangs = useMemo(() => {
    const byKey = new Map<string, SearchBangDefinition>(catalog.map((bang) => [bang.key, bang]));
    for (const bang of SEARCH_BANGS) byKey.set(bang.key, normalizeBangDefinition(bang));
    for (const p of settings.custom) {
      const bang = normalizeBangDefinition({ key: p.key, aliases: p.aliases, name: p.name, host: p.host, template: p.template, category: 'Custom', source: 'custom' });
      byKey.set(bang.key, bang);
    }
    for (const override of settings.overrides) {
      const current = byKey.get(override.key);
      if (current) byKey.set(override.key, { ...current, aliases: override.aliases.filter((alias) => alias !== override.key) });
    }
    return [...byKey.values()];
  }, [catalog, settings.overrides, settings.custom]);
  const disabledKeys = useMemo(() => new Set(settings.disabled.map((key) => key.toLowerCase())), [settings.disabled]);
  const enabledSearchBangs = useMemo(() => effectiveSearchBangs.filter((bang) => !disabledKeys.has(bang.key)), [effectiveSearchBangs, disabledKeys]);
  const rootBangState = useMemo<BangParseState>(() => (o.aiMode ? { mode: 'none' } : parseSearchBangState(o.rootSearchQuery, enabledSearchBangs)),
    [o.aiMode, o.rootSearchQuery, enabledSearchBangs]);

  const recordBangUse = useCallback((bangKey: string) => {
    const key = String(bangKey || '').trim().toLowerCase();
    if (!key) return;
    setSettings((current) => {
      const usage = { ...current.usage, [key]: createUpdatedBangUsage(current.usage[key]) };
      try { localStorage.setItem(WEB_SEARCH_BANG_USE_COUNTS_KEY, JSON.stringify(Object.fromEntries(Object.entries(usage).map(([k, v]) => [k, v.useCount])))); } catch {}
      saveBrowserSearch({ webSearchBangUsage: usage }).catch(() => {});
      return { ...current, usage };
    });
  }, []);
  /** Counts a bang once each time it becomes the active one. */
  const useRecordActiveBang = (state: BangParseState) => {
    const last = useRef<string | null>(null);
    const key = state.mode === 'active' ? state.bang.key : null;
    useEffect(() => {
      if (key && last.current !== key) recordBangUse(key);
      last.current = key;
    }, [key]);
  };
  useRecordActiveBang(rootBangState);

  const saveAliases = async (key: string, text: string, defaults: string[]) => {
    const aliases = normalizeAliases(text);
    const overrides = settings.overrides.filter((override) => override.key !== key);
    if (aliases.join(',') !== normalizeAliases(formatWebSearchBangAliases(defaults)).join(',') && aliases.length) overrides.push({ key, aliases });
    overrides.sort((a, b) => a.key.localeCompare(b.key));
    try {
      await saveBrowserSearch({ webSearchBangOverrides: overrides });
      setSettings((current) => ({ ...current, overrides }));
    } catch (error) {
      console.error('Failed to save web search bang aliases:', error);
    }
  };
  const toggleDisabled = async (key: string) => {
    const set = new Set(settings.disabled);
    if (!set.delete(key)) set.add(key);
    const disabled = [...set].sort();
    try {
      await saveBrowserSearch({ webSearchDisabledBangKeys: disabled });
      setSettings((current) => ({ ...current, disabled }));
    } catch (error) {
      console.error('Failed to update disabled bang:', error);
    }
  };
  const toggleShowHidden = () => {
    const showHidden = !settings.showHidden;
    setSettings((current) => ({ ...current, showHidden }));
    saveBrowserSearch({ webSearchShowHiddenBangs: showHidden }).catch((error) => console.error('Failed to save hidden bang visibility:', error));
  };
  /** Saves a custom bang; false when a field is missing or the template has no {query}. */
  const saveCustomBang = async (fields: Record<string, string>): Promise<boolean> => {
    const key = normalizeAliases(fields.key || '')[0] || '';
    const name = (fields.name || '').trim();
    const host = (fields.host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
    const template = (fields.template || '').trim().replace(/\{\{\{s\}\}\}/g, '{query}');
    if (!key || !name || !host || !template.includes('{query}')) return false;
    const aliases = normalizeAliases(fields.aliases || '').filter((alias) => alias !== key);
    const custom = [...settings.custom.filter((p) => p.key !== key), { key, aliases, name, host, template }].sort((a, b) => a.key.localeCompare(b.key));
    try {
      await saveBrowserSearch({ webSearchBangCustomProviders: custom });
      setSettings((current) => ({ ...current, custom }));
      return true;
    } catch (error) {
      console.error('Failed to save custom bang:', error);
      return false;
    }
  };

  // Use counts from before they moved into settings.
  useEffect(() => {
    try {
      const parsed = JSON.parse(localStorage.getItem(WEB_SEARCH_BANG_USE_COUNTS_KEY) || '{}');
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
      setSettings((current) => (Object.keys(current.usage).length ? current : {
        ...current,
        usage: Object.fromEntries(Object.entries(parsed)
          .map(([key, value]) => [String(key || '').trim().toLowerCase(), Math.floor(Number(value))] as const)
          .filter(([key, count]) => key && Number.isFinite(count) && count > 0)
          .map(([key, count]) => [key, { useCount: count, lastUsedAt: Date.now(), frecencyScore: count }])),
      }));
    } catch {}
  }, []);

  // The full bang catalog from main, while browser search is on.
  useEffect(() => {
    setCatalog([]);
    if (!o.browserSearchEnabled) return;
    let cancelled = false;
    window.electron.webSearchListBangs?.().then((entries: WebSearchBangEntry[]) => {
      if (cancelled || !Array.isArray(entries)) return;
      setCatalog(entries.flatMap((entry) => {
        const key = String(entry?.key || '').trim().toLowerCase().replace(/^!+/, '');
        return key ? [normalizeBangDefinition({
          key, aliases: Array.isArray(entry.aliases) ? entry.aliases : [], name: String(entry.name || key), host: String(entry.host || 'duckduckgo.com'),
          category: entry.category, subcategory: entry.subcategory, template: String(entry.urlTemplate || 'https://duckduckgo.com/?q=!{bang}%20{query}'),
          source: entry.source || 'duckduckgo', rankHint: entry.rankHint,
        })] : [];
      }));
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [o.browserSearchEnabled]);

  const activeRootBang = rootBangState.mode === 'active' ? rootBangState : null;
  const rootWebSearchSuggestions = useSearchSuggestions(
    o.aiMode ? '' : (activeRootBang ? activeRootBang.query : o.rootSearchQuery).trim(),
    activeRootBang ? WEB_SEARCH_ACTIVE_BANG_SUGGESTION_LIMIT : MAX_LAUNCHER_FILE_RESULTS,
    activeRootBang?.bang,
  );

  const openWebSearchMode = useCallback((initialQuery = '') => {
    o.expandLauncherForDirectLaunch();
    setWebSearchQuery(initialQuery);
  }, [o.expandLauncherForDirectLaunch]);
  const closeWebSearch = useCallback(() => {
    setWebSearchQuery(null);
    setTimeout(() => o.launcherInputRef.current?.focus(), 50);
  }, [o.launcherInputRef]);

  return {
    webSearchQuery, setWebSearchQuery, openWebSearchMode, closeWebSearch,
    hydrateWebSearchSettings,
    webSearchDefaultBangKey: settings.defaultKey,
    webSearchBangUsage: settings.usage,
    showHiddenBangs: settings.showHidden,
    overrides: settings.overrides,
    disabledKeys,
    effectiveSearchBangs,
    enabledSearchBangs,
    rootBangState,
    rootWebSearchSuggestions,
    useRecordActiveBang,
    saveAliases, toggleDisabled, toggleShowHidden, saveCustomBang,
  };
}

export type WebSearchController = ReturnType<typeof useWebSearchController>;

