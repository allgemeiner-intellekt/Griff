/** Web Search: search the web with the default engine or a bang, and manage bangs. */
import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, Plus } from 'lucide-react';
import type { CommandInfo, WebSearchBangUsageSetting } from '../../types/electron';
import LauncherSurface from '../components/LauncherSurface';
import { FillValuesDialog } from '../components/ManagerKit';
import { Kbd } from '../components/ActionPanel';
import { renderCommandIcon } from '../utils/command-helpers';
import { useI18n } from '../i18n';
import { useSearchSuggestions, type WebSearchController } from '../hooks/useWebSearchController';
import {
  type SearchBangDefinition, type WebSearchResult, WEB_SEARCH_ACTIVE_BANG_SUGGESTION_LIMIT, WEB_SEARCH_INITIAL_VISIBLE_RESULTS, WEB_SEARCH_RECENT_BANG_LIMIT,
  WEB_SEARCH_VISIBLE_RESULTS_INCREMENT, formatWebSearchBangAliasSummary, formatWebSearchBangAliases, getBangUsageScore, getFaviconUrlForHost,
  getSearchBangByKeyFromList, getSortedSearchBangs, getWebSearchBangSection, getWebSearchBangSectionTitleKey, parseSearchBangFromList, parseSearchBangState,
} from '../utils/web-search-bangs';
import { MAX_LAUNCHER_FILE_RESULTS } from '../utils/launcher-file-results';

type T = (key: string, params?: Record<string, string | number>) => string;
const CUSTOM_BANG_FIELDS = ['key', 'aliases', 'name', 'host', 'template'];
const CHIP = 'inline-flex h-5 flex-shrink-0 items-center rounded-md border border-[var(--launcher-chip-border)] bg-[var(--launcher-chip-bg)] px-1.5 text-[0.625rem] leading-none text-[var(--text-subtle)]';

const searchIcon = (id: string, title: string, faviconUrl?: string) =>
  renderCommandIcon({ id, title, category: 'system', browserResultKind: 'search', browserFaviconUrl: faviconUrl } as CommandInfo);

/** The search rows for a query, or the bang list when the query is a bang being typed (or empty). */
function buildResults(o: {
  query: string; web: WebSearchController; suggestions: string[]; usage: Record<string, WebSearchBangUsageSetting>; t: T;
}): WebSearchResult[] {
  const { web, usage, t } = o;
  const raw = o.query.trim();
  const state = parseSearchBangState(o.query, web.enabledSearchBangs);
  if (raw && state.mode !== 'selecting') {
    const active = state.mode === 'active' ? state.bang : null;
    const subject = (active && state.mode === 'active' ? state.query : raw).trim();
    if (!subject) return [];
    const provider = active || getSearchBangByKeyFromList(web.webSearchDefaultBangKey, web.effectiveSearchBangs);
    const row = (id: string, kind: 'search' | 'suggestion', title: string, query: string): WebSearchResult => ({
      id, kind, section: 'search', title,
      subtitle: active ? t('launcher.browserSearch.bangSubtitle', { bang: active.key }) : t('launcher.browserSearch.defaultSearch'),
      query: active ? `${query} !${active.key}` : query, bangKey: active?.key, bang: active || undefined, faviconUrl: getFaviconUrlForHost(provider.host),
    });
    return [
      row('web-search-mode:direct', 'search', active
        ? t('launcher.browserSearch.searchProviderFor', { provider: provider.name, query: subject })
        : t('launcher.browserSearch.searchFor', { query: subject }), subject),
      ...o.suggestions.map((s) => String(s || '').trim()).filter((s) => s && s.toLowerCase() !== subject.toLowerCase())
        .map((s) => row(`web-search-mode:suggestion:${s}`, 'suggestion', s, s)),
    ];
  }

  const parsed = parseSearchBangFromList(raw, web.enabledSearchBangs);
  const filter = parsed.activeBangPrefix ?? raw.replace(/^!+/, '');
  const sectionFilter = parsed.bang && !parsed.query ? '' : filter;
  const hidden = web.showHiddenBangs;
  const source = hidden ? web.effectiveSearchBangs.filter((bang) => web.disabledKeys.has(bang.key)) : web.enabledSearchBangs;
  const sorted: SearchBangDefinition[] = parsed.bang && !parsed.query
    ? [parsed.bang, ...getSortedSearchBangs(source, null, usage).filter((bang) => bang.key !== parsed.bang?.key)]
    : getSortedSearchBangs(source, filter, usage);
  // Without a filter, recently used bangs lead.
  const recent = !sectionFilter && !hidden
    ? sorted.filter((bang) => getBangUsageScore(usage[bang.key]) > 0)
      .sort((a, b) => getBangUsageScore(usage[b.key]) - getBangUsageScore(usage[a.key])).slice(0, WEB_SEARCH_RECENT_BANG_LIMIT)
    : [];
  const recentKeys = new Set(recent.map((bang) => bang.key));
  return [...recent, ...sorted.filter((bang) => !recentKeys.has(bang.key))].map((bang) => {
    const defaultAliases = [bang.key, ...(bang.aliases || [])];
    const summary = formatWebSearchBangAliasSummary(defaultAliases);
    const subtitle = [bang.category, bang.subcategory, bang.host].filter(Boolean).join(' - ') || bang.host;
    const override = web.overrides.find((o) => o.key === bang.key);
    return {
      id: `web-search-result:bang:${bang.key}`,
      kind: 'bang',
      section: hidden ? 'hidden' : recentKeys.has(bang.key) ? 'recent' : getWebSearchBangSection(bang, sectionFilter, usage),
      title: `!${bang.key} ${bang.name}`,
      subtitle: summary ? `${subtitle} - ${summary}` : subtitle,
      query: `!${bang.key} `,
      bangKey: bang.key,
      defaultAliases,
      customAliases: override?.aliases,
      isCustom: Boolean(override),
      isDisabled: web.disabledKeys.has(bang.key),
      bang,
      faviconUrl: getFaviconUrlForHost(bang.host),
    } as WebSearchResult;
  });
}

const WebSearchView: React.FC<{
  web: WebSearchController;
  background: Omit<React.ComponentProps<typeof LauncherSurface>, 'children'>;
  submitSearch: (query: string) => unknown;
  /** Puts a bang into the launcher search field. */
  applyBang: (query: string) => void;
}> = ({ web, background, submitSearch, applyBang }) => {
  const { t } = useI18n();
  const query = web.webSearchQuery ?? '';
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [visibleCount, setVisibleCount] = useState(WEB_SEARCH_INITIAL_VISIBLE_RESULTS);
  const [aliasPrompt, setAliasPrompt] = useState<{ result: WebSearchResult; value: string } | null>(null);
  const [customPrompt, setCustomPrompt] = useState<Record<string, string> | null>(null);

  const state = useMemo(() => parseSearchBangState(query, web.enabledSearchBangs), [query, web.enabledSearchBangs]);
  web.useRecordActiveBang(state);
  const active = state.mode === 'active' ? state : null;
  const subject = state.mode === 'selecting' ? '' : (active ? active.query : query).trim();
  const suggestions = useSearchSuggestions(subject, active ? WEB_SEARCH_ACTIVE_BANG_SUGGESTION_LIMIT : MAX_LAUNCHER_FILE_RESULTS,
    active?.bang || getSearchBangByKeyFromList(web.webSearchDefaultBangKey, web.effectiveSearchBangs));
  const results = useMemo(() => buildResults({ query, web, suggestions, usage: web.webSearchBangUsage, t }),
    [query, web.enabledSearchBangs, web.effectiveSearchBangs, web.disabledKeys, web.overrides, web.showHiddenBangs, web.webSearchBangUsage, web.webSearchDefaultBangKey, suggestions, t]); // eslint-disable-line react-hooks/exhaustive-deps
  const sections = useMemo(() => {
    const out: Array<{ key: string; titleKey: string; items: WebSearchResult[]; start: number }> = [];
    results.slice(0, visibleCount).forEach((result, index) => {
      const section = out.find((s) => s.key === result.section);
      if (section) section.items.push(result);
      else out.push({ key: result.section, titleKey: getWebSearchBangSectionTitleKey(result.section), items: [result], start: index });
    });
    return out;
  }, [results, visibleCount]);
  const selected = results[selectedIndex] || null;
  const isBangManager = !query.trim() || state.mode === 'selecting' || web.showHiddenBangs;
  const loadMore = () => setVisibleCount((count) => Math.min(results.length, count + WEB_SEARCH_VISIBLE_RESULTS_INCREMENT));

  useEffect(() => { setSelectedIndex(0); setVisibleCount(WEB_SEARCH_INITIAL_VISIBLE_RESULTS); }, [query, web.showHiddenBangs]);
  useEffect(() => setSelectedIndex((i) => Math.min(i, Math.max(0, results.length - 1))), [results.length]);
  useEffect(() => { if (selectedIndex >= visibleCount - 12) loadMore(); }, [selectedIndex, visibleCount, results.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const activate = (result: WebSearchResult | null) => {
    if (!result) return;
    if (result.kind === 'bang') applyBang(result.query);
    else void submitSearch(result.query);
  };
  const editBang = (result: WebSearchResult | null) => {
    if (result?.kind === 'bang' && result.bangKey) setAliasPrompt({ result, value: formatWebSearchBangAliases(result.customAliases || result.defaultAliases || [result.bangKey]) });
    else setCustomPrompt({ key: '', aliases: '', name: '', host: '', template: 'https://example.com/search?q={query}' });
  };
  const closePrompt = () => { setAliasPrompt(null); setCustomPrompt(null); setTimeout(() => inputRef.current?.focus(), 0); };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const command = event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey ? event.key.toLowerCase() : '';
    if (command === 'n') {
      event.preventDefault();
      return editBang(selected);
    }
    if (command === 'd' && selected?.kind === 'bang' && selected.bangKey) {
      event.preventDefault();
      return void web.toggleDisabled(selected.bangKey);
    }
    if (event.key === 'Escape' || (event.key === 'Backspace' && !query)) {
      event.preventDefault();
      return web.closeWebSearch();
    }
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step) {
      event.preventDefault();
      return setSelectedIndex((i) => Math.min(Math.max(i + step, 0), Math.max(0, results.length - 1)));
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (selected) activate(selected);
      else if (query.trim()) void submitSearch(query);
    }
  };

  const hint = (label: string, keys: string[]) => (
    <><span className="ml-2 text-xs font-normal text-[var(--text-muted)]">{label}</span><Kbd keys={keys} /></>
  );
  return (
    <>
      <LauncherSurface {...background}>
        <div className="h-full flex flex-col">
          <div className="flex items-center gap-2 px-3 py-2 border-b border-[var(--ui-divider)]">
            <button type="button" onClick={web.closeWebSearch} aria-label={t('common.back')}
              className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-white/[0.06]">
              <ArrowLeft className="h-4 w-4" />
            </button>
            <input ref={inputRef} autoFocus value={query} onChange={(event) => web.setWebSearchQuery(event.target.value)} onKeyDown={onKeyDown}
              placeholder={t('launcher.browserSearch.webSearchPlaceholder')}
              className="flex-1 bg-transparent outline-none text-[0.95rem] text-[var(--text-primary)] placeholder:text-[var(--text-subtle)]" />
            {active ? (
              <div className="inline-flex h-7 items-center gap-1.5 rounded-md border border-[var(--launcher-chip-border)] bg-[var(--launcher-chip-bg)] px-2 text-xs text-[var(--text-secondary)]">
                <span className="w-4 h-4 flex items-center justify-center overflow-hidden">
                  {searchIcon(`web-search-bang-active:${active.bang.key}`, active.bang.name, getFaviconUrlForHost(active.bang.host))}
                </span>
                <span>!{active.bang.key}</span>
              </div>
            ) : null}
            {isBangManager ? (
              <>
                <button type="button" onClick={web.toggleShowHidden}
                  className={`inline-flex h-7 items-center rounded-md border px-2 text-xs ${web.showHiddenBangs
                    ? 'border-[var(--launcher-chip-border)] bg-[var(--launcher-chip-bg)] text-[var(--text-secondary)]'
                    : 'border-transparent text-[var(--text-muted)] hover:bg-white/[0.06]'}`}>
                  {t(web.showHiddenBangs ? 'launcher.browserSearch.hideHidden' : 'launcher.browserSearch.showHidden')}
                </button>
                <button type="button" onClick={() => editBang(null)}
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-transparent px-2 text-xs text-[var(--text-muted)] hover:bg-white/[0.06]">
                  <Plus className="h-3.5 w-3.5" />
                  {t('launcher.browserSearch.newBang')}
                </button>
              </>
            ) : null}
          </div>

          <div className="flex-1 overflow-y-auto custom-scrollbar p-1.5"
            onScroll={(event) => { const el = event.currentTarget; if (el.scrollTop + el.clientHeight >= el.scrollHeight - 96) loadMore(); }}>
            {results.length === 0 ? (
              <div className="flex h-full items-center justify-center text-sm text-[var(--text-muted)]">{t('launcher.status.noMatchingResults')}</div>
            ) : (
              <div className="space-y-0.5">
                {sections.map((section) => (
                  <div key={section.key}>
                    <div className="px-3 pt-2 pb-1 text-[0.6875rem] uppercase tracking-wider text-[var(--text-subtle)] font-medium">{t(section.titleKey)}</div>
                    <div className="space-y-0.5">
                      {section.items.map((result, i) => {
                        const index = section.start + i;
                        return (
                          <div key={result.id} className={`command-item px-3 py-2 rounded-lg cursor-pointer ${index === selectedIndex ? 'selected' : ''}`}
                            onMouseEnter={() => setSelectedIndex(index)} onClick={() => activate(result)}>
                            <div className="flex items-center gap-2.5">
                              <div className="w-5 h-5 flex items-center justify-center flex-shrink-0 overflow-hidden">{searchIcon(result.id, result.title, result.faviconUrl)}</div>
                              <div className="min-w-0 flex-1 flex items-center gap-2">
                                <div className="text-[var(--text-primary)] text-[0.8125rem] font-medium truncate tracking-[0.004em]">{result.title}</div>
                                <div className="text-[var(--text-muted)] text-[0.6875rem] font-medium truncate">{result.subtitle}</div>
                                {result.isCustom ? <div className={CHIP}>{t('common.custom')}</div> : null}
                                {result.isDisabled ? <div className={CHIP}>{t('common.disabled')}</div> : null}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="sc-glass-footer sc-launcher-footer flex items-center px-4 py-2.5 border-t border-[var(--ui-divider)]">
            <div className="sc-footer-primary flex items-center gap-2 text-xs flex-1 min-w-0 font-normal truncate text-[var(--text-subtle)]">
              {selected ? (
                <>
                  <span className="w-5 h-5 flex items-center justify-center flex-shrink-0 overflow-hidden">{searchIcon(selected.id, selected.title, selected.faviconUrl)}</span>
                  <span className="truncate">{selected.title}</span>
                </>
              ) : t('launcher.status.results', { count: results.length })}
            </div>
            {selected ? (
              <div className="flex items-center gap-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {t(selected.kind === 'bang' && !parseSearchBangFromList(selected.query, web.effectiveSearchBangs).query.trim() ? 'launcher.browserSearch.useBang' : 'launcher.actions.open')}
                </span>
                <Kbd keys={['↩']} />
                {selected.kind === 'bang' ? <>{hint(t('common.edit'), ['⌘', 'N'])}{hint(t(selected.isDisabled ? 'common.enable' : 'common.disable'), ['⌘', 'D'])}</> : null}
              </div>
            ) : null}
          </div>
        </div>
      </LauncherSurface>
      {aliasPrompt ? (
        <FillValuesDialog title={aliasPrompt.result.title} subtitle={aliasPrompt.result.subtitle} submitLabel={t('common.save')}
          fields={[{ key: 'aliases', name: t('launcher.browserSearch.customBangFields.aliases') }]} values={{ aliases: aliasPrompt.value }}
          onChange={(values) => setAliasPrompt({ ...aliasPrompt, value: values.aliases.toLowerCase().replace(/[^a-z0-9.+_!,\-\s]/g, '') })}
          onCancel={closePrompt}
          onSubmit={() => { void web.saveAliases(aliasPrompt.result.bangKey!, aliasPrompt.value, aliasPrompt.result.defaultAliases || [aliasPrompt.result.bangKey!]).finally(closePrompt); }}>
          <p className="text-[11px] leading-snug text-[var(--text-muted)]">{t('launcher.browserSearch.aliasHelp')}</p>
        </FillValuesDialog>
      ) : null}
      {customPrompt ? (
        <FillValuesDialog title={t('launcher.browserSearch.newBang')} subtitle={t('launcher.browserSearch.customBangHelp')} submitLabel={t('common.save')}
          fields={CUSTOM_BANG_FIELDS.map((key) => ({ key, name: t(`launcher.browserSearch.customBangFields.${key}`) }))} values={customPrompt}
          onChange={setCustomPrompt} onCancel={closePrompt}
          onSubmit={() => { void web.saveCustomBang(customPrompt).then((saved) => { if (saved) closePrompt(); }); }} />
      ) : null}
    </>
  );
};

export default WebSearchView;
