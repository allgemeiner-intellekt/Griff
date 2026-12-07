/** Open tabs, bookmarks, history, or every browser result, with profile filters and bookmark nicknames. */
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Check } from 'lucide-react';
import type { BrowserSearchResult } from '../hooks/useBrowserSearch';
import type { useBrowserSearch } from '../hooks/useBrowserSearch';
import type { BrowserProfileFilterKind, BrowserSearchNicknameSetting, BrowserSearchResultGroupSetting, CommandInfo } from '../../types/electron';
import {
  type BrowserResultsViewScope, canEditBrowserResultNickname, formatBrowserHistoryDateSection, getBrowserResultNicknameKey,
  getSuggestedBookmarkNickname, normalizeBookmarkNickname, normalizeBookmarkNicknameUrl,
} from '../utils/browser-search-commands';
import { getQuickLinkPromptPanelStyle } from '../components/launcher-overlay-style';
import { isGlassyTheme, isNativeLiquidGlass, Kbd } from '../components/ActionPanel';
import { FillValuesDialog } from '../components/ManagerKit';
import LauncherSurface from '../components/LauncherSurface';
import { BrowserAppIcon, BrowserProfileMenu, useOptionHeld } from '../components/LauncherFooter';
import { renderCommandIcon } from '../utils/command-helpers';
import { useI18n } from '../i18n';

export type BrowserResultsState = { scope: BrowserResultsViewScope; query: string };
type T = (key: string, params?: Record<string, string | number>) => string;

const PAGE_SIZE = 160;
const FILTER_KIND: Partial<Record<BrowserResultsViewScope, BrowserProfileFilterKind>> = { 'open-tabs': 'open-tab', bookmarks: 'bookmark', history: 'history' };
const PLACEHOLDER: Record<BrowserResultsViewScope, string> = {
  'open-tabs': 'openTabsPlaceholder', bookmarks: 'bookmarksPlaceholder', history: 'historyPlaceholder', all: 'showAllPlaceholder',
};
const profileName = (p?: { displayName?: string; detectedName?: string; profileId?: string }) => (p ? p.displayName || p.detectedName || p.profileId || '' : '');
const resultIcon = (result: BrowserSearchResult, kind: string = result.kind) =>
  renderCommandIcon({ id: result.id, title: result.title, subtitle: result.subtitle, category: 'system', browserResultKind: kind, browserFaviconUrl: result.faviconUrl } as CommandInfo);

/** Groups results: tabs by window, bookmarks by folder, history by day. */
function groupResults(scope: BrowserResultsViewScope, results: BrowserSearchResult[], t: T) {
  if (scope === 'all') return [{ key: 'browser-section-ranked', title: t('launcher.browserSearch.showAll'), items: results }];
  const sections = new Map<string, { key: string; index: number; title: (count: number, index: number) => string; items: BrowserSearchResult[] }>();
  for (const result of results) {
    let key: string;
    let title: (count: number, index: number) => string;
    if (scope === 'open-tabs') {
      const profile = result.profileLabel || result.profileName || result.browserName || t('launcher.badges.openTab');
      key = `open-tab-window-${result.sourceProfileId || profile}:${result.windowId || (result.windowOrdinal ? `ordinal-${result.windowOrdinal}` : `tab-${result.tabId || result.id}`)}`;
      title = (count, index) => `${profile} - Window ${result.windowOrdinal && result.windowOrdinal > 0 ? result.windowOrdinal : index + 1} - ${count} ${count === 1 ? 'Tab' : 'Tabs'}`;
    } else if (scope === 'bookmarks') {
      const profile = result.profileLabel || result.profileName || t('launcher.badges.bookmark');
      const folder = result.bookmarkFolder || t('launcher.badges.bookmark');
      key = `bookmark-folder-${result.sourceProfileId || profile}:${folder}`;
      title = () => `${profile} - ${folder}`;
    } else {
      const day = formatBrowserHistoryDateSection(result.lastUsedAt) || t('launcher.badges.history');
      key = `history-date-${day}`;
      title = () => day;
    }
    if (!sections.has(key)) sections.set(key, { key, index: sections.size, title, items: [] });
    sections.get(key)!.items.push(result);
  }
  return [...sections.values()].map((s) => ({ key: s.key, title: s.title(s.items.length, s.index), items: s.items }));
}

async function saveNickname(result: BrowserSearchResult, raw: string, refresh: () => void) {
  if (!canEditBrowserResultNickname(result)) return;
  const nickname = normalizeBookmarkNickname(raw);
  const target = getBrowserResultNicknameKey(result);
  try {
    const settings = await window.electron.getSettings();
    const nicknames: BrowserSearchNicknameSetting[] = (Array.isArray(settings.browserSearch?.nicknames) ? settings.browserSearch.nicknames : [])
      .filter((item) => [item.source || '', item.sourceProfileId || '', normalizeBookmarkNicknameUrl(item.url)].join(':') !== target);
    if (nickname) nicknames.push({ source: result.source || '', sourceProfileId: result.sourceProfileId, url: result.url, nickname });
    await window.electron.saveSettings({ browserSearch: { ...settings.browserSearch, nicknames: nicknames.sort((a, b) => a.nickname.localeCompare(b.nickname)) } });
    refresh();
  } catch (error) {
    console.error('Failed to save bookmark nickname:', error);
  }
}

const BrowserResultsView: React.FC<{
  state: BrowserResultsState;
  setState: (state: BrowserResultsState | null) => void;
  onClose: () => void;
  browserSearch: ReturnType<typeof useBrowserSearch>;
  resultGroups: BrowserSearchResultGroupSetting[];
  browserAppIconDataUrls: Record<string, string>;
  background: Omit<React.ComponentProps<typeof LauncherSurface>, 'children'>;
}> = ({ state, setState, onClose, browserSearch, resultGroups, browserAppIconDataUrls, background }) => {
  const { t } = useI18n();
  const { scope, query } = state;
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [filterOverrides, setFilterOverrides] = useState<Partial<Record<BrowserProfileFilterKind, string[]>>>({});
  const [nicknamePrompt, setNicknamePrompt] = useState<{ result: BrowserSearchResult; value: string } | null>(null);
  const optionHeld = useOptionHeld();
  const icon = (browserId?: string) => (browserId ? browserAppIconDataUrls[String(browserId)] : undefined);

  const filterKind = FILTER_KIND[scope];
  const profileOptions = useMemo(() => (filterKind ? browserSearch.getProfileFilterOptions(filterKind) : browserSearch.getHistoryProfiles()), [browserSearch, filterKind]);
  // Profiles shown: this session's choice, else the saved filter, else all.
  const profileIds = useMemo(() => {
    if (!filterKind) return null;
    const all = profileOptions.map((p) => p.id);
    const chosen = filterOverrides[filterKind] ?? browserSearch.profileFilters?.[filterKind];
    return chosen === undefined ? all : chosen.filter((id) => all.includes(id));
  }, [profileOptions, filterKind, browserSearch.profileFilters, filterOverrides]);
  const results = useMemo(() => {
    const allowed = (list: BrowserSearchResult[]) => (profileIds ? list.filter((r) => !r.sourceProfileId || profileIds.includes(r.sourceProfileId)) : list);
    if (scope === 'open-tabs') return allowed(browserSearch.getOpenTabResults(query, limit));
    if (scope === 'bookmarks') return allowed(browserSearch.getBookmarkResults(query, limit));
    if (scope === 'history') return browserSearch.getHistoryResults(query, profileIds, profileOptions.length > 1, limit);
    return browserSearch.getAllResults(query, resultGroups);
  }, [browserSearch, resultGroups, limit, query, scope, profileIds, profileOptions.length]);
  const sections = useMemo(() => groupResults(scope, results, t), [scope, results, t]);
  const selected = results[selectedIndex] || null;

  const filterKey = profileIds?.join('|');
  useEffect(() => { setSelectedIndex(0); setLimit(PAGE_SIZE); }, [query, scope, filterKey]);
  // Open tabs change under us: poll while they are shown.
  // (Not keyed on browserSearch itself: it changes with every tab list, which would refresh in a loop.)
  const refreshTabs = browserSearch.refreshOpenTabs;
  useEffect(() => {
    if (scope !== 'open-tabs') return;
    refreshTabs();
    const timer = window.setInterval(refreshTabs, 2500);
    return () => window.clearInterval(timer);
  }, [scope, refreshTabs]);
  // Nicknames save as they are typed.
  useEffect(() => {
    if (!nicknamePrompt) return;
    const timer = window.setTimeout(() => void saveNickname(nicknamePrompt.result, nicknamePrompt.value, browserSearch.refreshBrowserEntries), 350);
    return () => window.clearTimeout(timer);
  }, [nicknamePrompt?.result.id, nicknamePrompt?.value]); // eslint-disable-line react-hooks/exhaustive-deps
  const suggestion = nicknamePrompt ? getSuggestedBookmarkNickname(nicknamePrompt.result) : '';
  // Tab takes the suggested nickname.
  useEffect(() => {
    if (!nicknamePrompt || !suggestion) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      event.preventDefault();
      setNicknamePrompt((prev) => prev && { ...prev, value: suggestion });
      // Saved now, not after the typing pause: Escape may follow at once.
      void saveNickname(nicknamePrompt.result, suggestion, browserSearch.refreshBrowserEntries);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [nicknamePrompt?.result.id, suggestion]); // eslint-disable-line react-hooks/exhaustive-deps

  const setProfileFilter = (ids: string[]) => {
    if (!filterKind) return;
    setFilterOverrides((prev) => ({ ...prev, [filterKind]: ids }));
    window.electron.getSettings()
      .then((s) => window.electron.saveSettings({ browserSearch: { ...s.browserSearch, profileFilters: { ...(s.browserSearch.profileFilters || {}), [filterKind]: ids } } }))
      .catch((error) => console.error('Failed to save browser profile filter:', error));
  };
  const activate = async (result: BrowserSearchResult, event: { altKey?: boolean; metaKey?: boolean; numberKey?: string | null }) => {
    setState(null);
    try { window.electron.hideWindow(); } catch {}
    const ok = await browserSearch.executeBrowserSearch(result.actionInput, {
      focusExistingTab: result.kind === 'open-tab' && event.metaKey === true && event.altKey !== true,
      event, kind: result.kind, url: result.url, sourceProfileId: result.sourceProfileId, windowId: result.windowId, tabId: result.tabId,
    });
    if (!ok) setState({ scope, query: '' });
  };
  const closePrompt = () => { setNicknamePrompt(null); setTimeout(() => inputRef.current?.focus(), 0); };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' || (event.key === 'Backspace' && !query)) {
      event.preventDefault();
      return onClose();
    }
    if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'n' && canEditBrowserResultNickname(selected)) {
      event.preventDefault();
      return setNicknamePrompt({ result: selected, value: selected.nickname || '' });
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step) {
      event.preventDefault();
      return setSelectedIndex((i) => Math.max(Math.min(i + step, results.length - 1), 0));
    }
    if (selected && (event.key === 'Enter' || (event.altKey && /^[1-9]$/.test(event.key)))) {
      event.preventDefault();
      void activate(selected, { altKey: event.altKey, metaKey: event.metaKey, numberKey: event.key === 'Enter' ? null : event.key });
    }
  };

  const defaultProfile = browserSearch.profiles[0];
  const alternateProfile = browserSearch.profiles.length > 1 ? browserSearch.profiles[1] : null;
  const hint = (label: string, keys: string[]) => (
    <><span className="ml-2 shrink-0 text-xs font-normal text-[var(--text-muted)]">{label}</span><Kbd keys={keys} /></>
  );
  let flatIndex = 0;
  return (
    <>
      <LauncherSurface {...background}>
        <div className="h-full flex flex-col">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--ui-divider)]">
            <button type="button" onClick={onClose} aria-label={t('common.back')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-white/[0.06]">
              <ArrowLeft className="h-4 w-4" />
            </button>
            <input ref={inputRef} autoFocus value={query} onChange={(event) => setState({ scope, query: event.target.value })} onKeyDown={onKeyDown}
              placeholder={t(`launcher.browserSearch.${PLACEHOLDER[scope]}`)}
              className="flex-1 bg-transparent outline-none text-[0.95rem] text-[var(--text-primary)] placeholder:text-[var(--text-subtle)]" />
            {filterKind && profileOptions.length > 1 ? (
              <div className="relative flex-shrink-0">
                <button type="button" onClick={() => setProfileMenuOpen((open) => !open)}
                  className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--ui-divider)] bg-white/[0.04] px-2.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-white/[0.07]">
                  <span>Profiles</span>
                  <span className="text-[var(--text-muted)]">{`${profileIds?.length ?? profileOptions.length}/${profileOptions.length}`}</span>
                </button>
                {profileMenuOpen ? (
                  <div className="absolute right-0 top-9 z-30 w-64 overflow-hidden rounded-lg p-1 shadow-xl" style={getQuickLinkPromptPanelStyle(isNativeLiquidGlass(), isGlassyTheme())}>
                    <div className="max-h-64 overflow-y-auto p-1">
                      {profileOptions.map((profile) => {
                        const checked = Boolean(profileIds?.includes(profile.id));
                        return (
                          <button key={profile.id} type="button"
                            onClick={() => { const current = profileIds ?? profileOptions.map((p) => p.id); setProfileFilter(checked ? current.filter((id) => id !== profile.id) : [...current, profile.id]); }}
                            className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:bg-white/[0.08]">
                            <span className={`flex h-4 w-4 items-center justify-center rounded border ${checked ? 'border-white bg-white text-black' : 'border-[var(--ui-divider)] text-transparent'}`}>
                              <Check className="h-3 w-3" />
                            </span>
                            <BrowserAppIcon iconDataUrl={icon(profile.browserId)} />
                            <span className="min-w-0 flex-1 truncate">{profile.label}</span>
                            <span className="text-[0.6875rem] text-[var(--text-muted)]">{profile.count}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          <div className="flex-1 overflow-y-auto custom-scrollbar p-1.5"
            onScroll={(event) => { const el = event.currentTarget; if (scope !== 'all' && el.scrollHeight - el.scrollTop - el.clientHeight < 220) setLimit((n) => n + PAGE_SIZE); }}>
            {results.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]">{t('launcher.status.noMatchingResults')}</div>
            ) : (
              <div className="space-y-0.5">
                {sections.map((section) => [
                  <div key={section.key} className="px-3 pt-2 pb-1 text-[0.6875rem] uppercase tracking-wider text-[var(--text-subtle)] font-medium">{section.title}</div>,
                  ...section.items.map((result) => {
                    const index = flatIndex++;
                    return (
                      <div key={result.id} className={`command-item px-3 py-2 rounded-lg cursor-pointer ${index === selectedIndex ? 'selected' : ''}`}
                        onMouseEnter={() => setSelectedIndex(index)} onClick={(event) => void activate(result, { altKey: event.altKey, metaKey: event.metaKey, numberKey: null })}>
                        <div className="flex items-center gap-2.5">
                          <div className="w-5 h-5 flex items-center justify-center flex-shrink-0 overflow-hidden">{resultIcon(result)}</div>
                          <div className="min-w-0 flex-1 flex items-center gap-2">
                            <div className="text-[var(--text-primary)] text-[0.8125rem] font-medium truncate tracking-[0.004em]">{result.title}</div>
                            <div className="text-[var(--text-muted)] text-[0.6875rem] font-medium truncate">{result.subtitle}</div>
                            {result.nickname ? (
                              <div className="inline-flex h-5 flex-shrink-0 items-center rounded-md border border-[var(--launcher-chip-border)] bg-[var(--launcher-chip-bg)] px-1.5 font-mono text-[0.625rem] leading-none text-[var(--text-subtle)]">
                                {result.nickname}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  }),
                ])}
              </div>
            )}
          </div>
          <div className="sc-glass-footer sc-launcher-footer relative flex items-center px-4 py-2.5 border-t border-[var(--ui-divider)]">
            <div className="sc-footer-primary flex min-w-0 flex-1 items-center gap-2 pr-4 text-xs font-normal text-[var(--text-subtle)]">
              {selected ? (
                <>
                  <span className="w-5 h-5 flex items-center justify-center flex-shrink-0 overflow-hidden">{resultIcon(selected)}</span>
                  <span className="min-w-0 truncate">{selected.title}</span>
                </>
              ) : t('launcher.status.results', { count: results.length })}
            </div>
            {selected ? (
              <div className="flex max-w-[72%] shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap">
                <span className="shrink-0 text-xs font-semibold text-[var(--text-primary)]">{t('launcher.actions.open')}</span>
                {profileName(defaultProfile) ? (
                  <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-[var(--text-muted)]">
                    <BrowserAppIcon iconDataUrl={icon(defaultProfile?.browserId)} />
                    <span className="max-w-[110px] truncate">{profileName(defaultProfile)}</span>
                  </span>
                ) : null}
                <Kbd keys={['↩']} />
                {alternateProfile && profileName(alternateProfile) ? (
                  <>
                    {hint(t('launcher.browserSearch.profileAction'), ['⌥'])}
                    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs text-[var(--text-muted)]">
                      <BrowserAppIcon iconDataUrl={icon(alternateProfile.browserId)} />
                      <span className="max-w-[110px] truncate">{profileName(alternateProfile)}</span>
                    </span>
                    {optionHeld ? <BrowserProfileMenu profiles={browserSearch.profiles} iconForBrowserId={icon} /> : null}
                  </>
                ) : null}
                {scope === 'open-tabs' && selected.focusAvailable ? hint(t('launcher.actions.focusExistingTab'), ['⌘', '↩']) : null}
                {canEditBrowserResultNickname(selected) ? hint(t(selected.nickname ? 'launcher.browserSearch.editNickname' : 'launcher.browserSearch.setNickname'), ['⌘', 'N']) : null}
              </div>
            ) : null}
          </div>
        </div>
      </LauncherSurface>
      {nicknamePrompt ? (
        <FillValuesDialog title={nicknamePrompt.result.title} subtitle={nicknamePrompt.result.subtitle} submitLabel={t('common.save')}
          fields={[{ key: 'nickname', name: t(nicknamePrompt.result.nickname ? 'launcher.browserSearch.editNickname' : 'launcher.browserSearch.setNickname'), defaultValue: suggestion }]}
          values={{ nickname: nicknamePrompt.value }} onChange={(values) => setNicknamePrompt({ ...nicknamePrompt, value: normalizeBookmarkNickname(values.nickname) })}
          onCancel={closePrompt}
          onSubmit={() => { void saveNickname(nicknamePrompt.result, nicknamePrompt.value, browserSearch.refreshBrowserEntries).finally(closePrompt); }}>
          {suggestion && !nicknamePrompt.value ? <p className="text-[11px] text-[var(--text-muted)]">Tab: {suggestion}</p> : null}
        </FillValuesDialog>
      ) : null}
    </>
  );
};

export default BrowserResultsView;
