/**
 * What the launcher list shows: the calculator, then either the root sections
 * (pinned, recent, everything) or ranked results for the query across
 * commands, files, the browser and web search.
 */
import { useEffect, useMemo, useState } from 'react';
import type {
  BrowserProfileSetting, BrowserSearchResultGroupSetting, CommandInfo, IndexedFileSearchResult, WebSearchBangUsageSetting,
} from '../../types/electron';
import type { BrowserSearchResult, useBrowserSearch } from './useBrowserSearch';
import { tryCalculate, tryCalculateAsync, type CalcResult } from '../smart-calculator';
import { filterCommands, rankCommands } from '../utils/command-helpers';
import { asTildePath, buildFileResultCommandId, getFileBasename, getFileDirname, getFileResultPathFromCommand } from '../utils/launcher-file-results';
import { getQuickLinkIdFromCommandId, MAX_RECENT_SECTION_ITEMS } from '../utils/launcher-misc';
import { BROWSER_SEARCH_OPEN_URL_ID, BROWSER_SEARCH_RESULT_ID_PREFIX } from '../utils/browser-search-commands';
import {
  type BangParseState, type SearchBangDefinition, WEB_SEARCH_ACTIVE_BANG_SUGGESTION_LIMIT, WEB_SEARCH_COMMAND_ID, WEB_SEARCH_ROOT_BANG_PREFIX,
  WEB_SEARCH_ROOT_DIRECT_ID, WEB_SEARCH_ROOT_SUGGESTION_PREFIX, getFaviconUrlForHost, getSearchBangByKeyFromList, getSortedSearchBangs,
} from '../utils/web-search-bangs';
import {
  getRootSearchCompletion, getRootSearchFrecencyBoost, normalizeRootSearchStableValue, normalizeRootSearchUrl, rankRootSearchCandidates,
  scoreRootSearchCandidate, scoreRootSearchFields, type MatchKind, type RootSearchCandidate, type RootSearchRankingState, type RootSearchSubtype,
} from '../utils/root-search-ranking';
import { assembleRootSearchSections, isRootResultPromotionCandidate } from '../utils/root-search-sections';
import type { LauncherCommandSection } from '../components/LauncherCommandList';

export type UseLauncherCommandModelParams = {
  commands: CommandInfo[];
  searchQuery: string;
  commandAliases: Record<string, string>;
  homeDir: string;
  launcherFileResults: IndexedFileSearchResult[];
  launcherFileIcons: Record<string, string>;
  pinnedFiles: string[];
  pinnedCommands: string[];
  recentCommands: string[];
  recentCommandLaunchCounts: Record<string, number>;
  browserSearch: ReturnType<typeof useBrowserSearch>;
  browserSearchResultGroups: BrowserSearchResultGroupSetting[];
  aiMode: boolean;
  rootSearchRanking: RootSearchRankingState;
  webSearchSuggestionsEnabled: boolean;
  rootSearchAutocompleteEnabled: boolean;
  rootBangState: BangParseState;
  enabledSearchBangs: SearchBangDefinition[];
  effectiveSearchBangs: SearchBangDefinition[];
  webSearchDefaultBangKey: string;
  webSearchBangUsage: Record<string, WebSearchBangUsageSetting>;
  rootWebSearchSuggestions: string[];
  selectedIndex: number;
  defaultBrowserIconDataUrl: string;
  browserAppIconDataUrls: Record<string, string>;
  t: (key: string, params?: Record<string, string | number>) => string;
};

/** Only shown in the list while searching. */
const SEARCH_ONLY_COMMAND_IDS = new Set(['system-cursor-prompt', 'system-emoji-picker']);
const MATCH_KINDS = new Set<MatchKind>(['exact', 'alias-exact', 'nickname-exact', 'prefix', 'token-prefix', 'compact-prefix', 'word-boundary-fuzzy', 'contains', 'subsequence', 'description', 'path', 'url']);
const matchKind = (value: string | undefined, fallback: MatchKind): MatchKind => (MATCH_KINDS.has(value as MatchKind) ? value as MatchKind : fallback);

function commandSubtype(command: CommandInfo): RootSearchSubtype {
  if (command.category === 'app') return 'app';
  if (getQuickLinkIdFromCommandId(command.id)) return 'quicklink';
  return command.category === 'script' ? 'script-command' : 'system-command';
}

const depthOf = (result: IndexedFileSearchResult) => Math.max(0, Number(result.homeRelativeDepth || result.depth || 0));
function fileFreshnessBoost(result: IndexedFileSearchResult): number {
  const touched = Math.max(Number(result.mtimeMs || 0), Number(result.birthtimeMs || 0));
  if (!touched) return 0;
  const hours = Math.max(0, (Date.now() - touched) / 3_600_000);
  return hours <= 24 ? 120 : hours <= 24 * 7 ? 90 : hours <= 24 * 30 ? 45 : hours <= 24 * 90 ? 15 : 0;
}
function fileLocationBoost(result: IndexedFileSearchResult): number {
  const root = String(result.topLevelRoot || '').trim();
  if (root !== 'Desktop' && root !== 'Documents' && root !== 'Downloads') return 20;
  return 120 - Math.min(90, Math.max(0, depthOf(result) - 2) * 18);
}
function fileDepthPenalty(result: IndexedFileSearchResult): number {
  const depth = depthOf(result);
  return depth <= 2 ? 0 : depth <= 4 ? (depth - 2) * 25 : Math.min(260, 50 + (depth - 4) * 35);
}

type Profile = Pick<BrowserProfileSetting, 'displayName' | 'profileId'> & { id?: string; browserId?: string; detectedName?: string };
const profileName = (profile: Profile | null | undefined) => (profile ? profile.displayName || profile.detectedName || profile.profileId : '');

/** The profile fields of a browser row: where Enter opens it, and the ⌥ alternative. */
function profileFields(target: Profile | null, alternate: Profile | null, count: number, icons: Record<string, string>, fallbackIcon?: string) {
  const icon = (profile: Profile | null) => (profile?.browserId ? icons[String(profile.browserId)] : undefined) || fallbackIcon || undefined;
  return {
    browserTargetProfileLabel: profileName(target),
    browserTargetProfileBrowserId: target?.browserId,
    browserTargetProfileIconDataUrl: icon(target),
    browserAlternateProfileLabel: profileName(alternate),
    browserAlternateProfileBrowserId: alternate?.browserId,
    browserAlternateProfileIconDataUrl: icon(alternate),
    browserProfileCount: count,
  } as Partial<CommandInfo>;
}

function fileCommand(path: string, name: string, subtitle: string, keywords: string[], icon: string | undefined, subtype: RootSearchSubtype): CommandInfo {
  return {
    id: buildFileResultCommandId(path), title: name, subtitle, keywords, iconDataUrl: icon || undefined, category: 'system', path,
    rootSearchStableKey: `file:${normalizeRootSearchStableValue(path)}`, rootSearchSource: 'file', rootSearchSubtype: subtype,
  };
}

export function useLauncherCommandModel(p: UseLauncherCommandModelParams) {
  const { commands, searchQuery, commandAliases, browserSearch, aiMode, rootBangState, rootSearchRanking, t } = p;
  const hasSearchQuery = searchQuery.trim().length > 0;
  const rootQuery = hasSearchQuery && !aiMode && rootBangState.mode === 'none';
  const profiles = (browserSearch.profiles || []) as Profile[];
  const defaultProfile = profiles[0] || null;
  const alternateProfile = profiles.length > 1 ? profiles[1] : null;

  // ─── Calculator: synchronous first, else a debounced async attempt (units, currency...). ───
  const syncCalcResult = useMemo(() => (searchQuery ? tryCalculate(searchQuery) : null), [searchQuery]);
  const [asyncCalcResult, setAsyncCalcResult] = useState<CalcResult | null>(null);
  useEffect(() => {
    let current = true;
    if (!searchQuery || syncCalcResult) {
      setAsyncCalcResult(null);
      return;
    }
    const timer = window.setTimeout(() => {
      tryCalculateAsync(searchQuery).then((result) => { if (current) setAsyncCalcResult(result); }, () => { if (current) setAsyncCalcResult(null); });
    }, 200);
    return () => { current = false; window.clearTimeout(timer); };
  }, [searchQuery, syncCalcResult]);
  const calcResult = syncCalcResult ?? asyncCalcResult;
  const calcOffset = calcResult ? 1 : 0;

  // ─── Root list (no query) ───
  const filteredCommands = useMemo(() => filterCommands(commands, searchQuery, commandAliases), [commands, searchQuery, commandAliases]);
  // With a calculator result and no matching command, the full list shows below it.
  const sourceCommands = calcResult && !filteredCommands.some((c) => !c.alwaysOnTop) ? commands : filteredCommands;
  const visibleCommands = useMemo(() => {
    const provider = getSearchBangByKeyFromList(p.webSearchDefaultBangKey, p.effectiveSearchBangs);
    return sourceCommands.filter((cmd) => !SEARCH_ONLY_COMMAND_IDS.has(cmd.id) || hasSearchQuery).map((cmd) => (cmd.id !== WEB_SEARCH_COMMAND_ID ? cmd : {
      ...cmd, subtitle: t('launcher.categories.search'), browserResultKind: 'search', browserFaviconUrl: getFaviconUrlForHost(provider.host),
    } as CommandInfo));
  }, [sourceCommands, hasSearchQuery, t, p.webSearchDefaultBangKey, p.effectiveSearchBangs]);

  const fileResultCommands = useMemo(() => p.launcherFileResults.map((r) => fileCommand(
    r.path, r.name, r.displayPath || asTildePath(r.parentPath, p.homeDir), [r.name, r.parentPath, r.displayPath], p.launcherFileIcons[r.path], r.isDirectory ? 'folder' : 'file',
  )), [p.launcherFileResults, p.launcherFileIcons, p.homeDir]);

  const grouped = useMemo(() => {
    if (hasSearchQuery) return { pinned: [], recent: [], other: visibleCommands, files: fileResultCommands };
    const byId = new Map(visibleCommands.map((cmd) => [cmd.id, cmd]));
    const pinnedFiles = p.pinnedFiles.map((path) => {
      const name = getFileBasename(path);
      const parent = getFileDirname(path);
      return fileCommand(path, name || path, asTildePath(parent, p.homeDir), [name, parent, path], p.launcherFileIcons[path], 'file');
    });
    const pinned = [...p.pinnedCommands.map((id) => byId.get(id)).filter((c): c is CommandInfo => Boolean(c)), ...pinnedFiles];
    const pinnedIds = new Set(pinned.map((c) => c.id));
    const recency = new Map(p.recentCommands.map((id, index) => [id, index]));
    const counts = p.recentCommandLaunchCounts;
    const recent = p.recentCommands.map((id) => byId.get(id)).filter((c): c is CommandInfo => Boolean(c) && !pinnedIds.has(c!.id))
      .sort((a, b) => {
        const frecency = getRootSearchFrecencyBoost(`command:${b.id}`, rootSearchRanking) - getRootSearchFrecencyBoost(`command:${a.id}`, rootSearchRanking);
        if (Math.abs(frecency) >= 1) return frecency;
        if ((counts[b.id] || 0) !== (counts[a.id] || 0)) return (counts[b.id] || 0) - (counts[a.id] || 0);
        return (recency.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (recency.get(b.id) ?? Number.MAX_SAFE_INTEGER);
      })
      .slice(0, MAX_RECENT_SECTION_ITEMS);
    const recentIds = new Set(recent.map((c) => c.id));
    return { pinned, recent, files: fileResultCommands, other: visibleCommands.filter((c) => !pinnedIds.has(c.id) && !recentIds.has(c.id)) };
  }, [hasSearchQuery, visibleCommands, p.pinnedCommands, p.pinnedFiles, p.launcherFileIcons, p.homeDir, p.recentCommands, p.recentCommandLaunchCounts, rootSearchRanking, fileResultCommands]);

  // ─── Query candidates ───
  const resolvedInput = useMemo(() => (browserSearch.enabled && !aiMode && rootBangState.mode === 'none' && hasSearchQuery
    ? browserSearch.resolve(searchQuery.trim()) : null), [browserSearch, searchQuery, aiMode, rootBangState, hasSearchQuery]);

  // Typing a URL offers to open it, pinned above everything.
  const openUrlCommand = useMemo<CommandInfo | null>(() => {
    if (!browserSearch.enabled || aiMode || !hasSearchQuery || resolvedInput?.type !== 'url') return null;
    const typed = searchQuery.trim();
    const matchKind = browserSearch.getMatchKind(typed, null);
    return {
      id: BROWSER_SEARCH_OPEN_URL_ID,
      title: t('launcher.browserSearch.openUrl', { url: resolvedInput.display || typed }),
      subtitle: t('launcher.categories.browser'),
      category: 'system',
      keywords: [typed, resolvedInput.url, resolvedInput.host],
      iconDataUrl: p.defaultBrowserIconDataUrl || undefined,
      alwaysOnTop: true,
      browserMatchKind: matchKind,
      browserResultKind: undefined,
      browserActionInput: typed || resolvedInput.url,
      browserFocusAvailable: matchKind === 'open-tab',
      ...profileFields(defaultProfile, alternateProfile, profiles.length, p.browserAppIconDataUrls, p.defaultBrowserIconDataUrl),
      rootSearchStableKey: `open-url:${normalizeRootSearchStableValue(resolvedInput.host || resolvedInput.url)}`,
      rootSearchSource: 'open-url',
      rootSearchSubtype: 'open-url',
      rootSearchScore: 10_000,
    } as CommandInfo;
  }, [browserSearch, resolvedInput, searchQuery, p.defaultBrowserIconDataUrl, p.browserAppIconDataUrls, aiMode, t]);

  const commandCandidates = useMemo<RootSearchCandidate[]>(() => {
    if (!rootQuery) return [];
    return rankCommands(commands.filter((cmd) => cmd.id !== WEB_SEARCH_COMMAND_ID), searchQuery, commandAliases).flatMap(({ command }) => {
      const scored = scoreRootSearchFields(searchQuery, [
        { value: command.title, kind: 'label', weight: 1 },
        { value: commandAliases[command.id] || '', kind: 'alias', weight: 1.08 },
        { value: command.subtitle, kind: 'description', weight: 0.74 },
        ...(command.keywords || []).map((keyword) => ({ value: keyword, kind: 'description' as const, weight: 0.68 })),
      ]);
      if (!scored.matched) return [];
      const subtype = commandSubtype(command);
      const stableKey = `command:${command.id}`;
      return [scoreRootSearchCandidate({
        command: { ...command, rootSearchStableKey: stableKey, rootSearchSource: 'command', rootSearchSubtype: subtype },
        source: 'command', subtype, stableKey, label: command.title, description: command.subtitle, pathOrUrl: command.path,
        matchKind: scored.matchKind, matchScore: scored.matchScore, sourceQualityBoost: command.alwaysOnTop ? 80 : 0,
        freshnessBoost: 0, pathLocationBoost: 0, noisePenalty: 0, depthPenalty: 0,
      }, searchQuery, rootSearchRanking)];
    });
  }, [rootQuery, commands, searchQuery, commandAliases, rootSearchRanking]);

  const fileCandidates = useMemo<RootSearchCandidate[]>(() => {
    if (!rootQuery) return [];
    return p.launcherFileResults.flatMap((result) => {
      const command = fileResultCommands.find((item) => item.path === result.path);
      const scored = scoreRootSearchFields(searchQuery, [
        { value: result.name, kind: 'label', weight: 1 },
        { value: result.parentPath, kind: 'path', weight: 0.72 },
        { value: result.displayPath, kind: 'path', weight: 0.72 },
        { value: result.path, kind: 'path', weight: 0.68 },
      ]);
      if (!command || !scored.matched) return [];
      const subtype: RootSearchSubtype = result.isDirectory ? 'folder' : 'file';
      const kind = matchKind(result.matchKind, scored.matchKind);
      const weakFolderMatch = subtype === 'folder' && (kind === 'contains' || kind === 'subsequence' || kind === 'path');
      const stableKey = `file:${normalizeRootSearchStableValue(result.path)}`;
      return [scoreRootSearchCandidate({
        command: { ...command, rootSearchStableKey: stableKey, rootSearchSource: 'file', rootSearchSubtype: subtype },
        source: 'file', subtype, stableKey, label: result.name, description: result.displayPath, pathOrUrl: result.path,
        matchKind: kind, matchScore: scored.matchScore, sourceQualityBoost: subtype === 'file' ? 8 : weakFolderMatch ? -10 : 0,
        freshnessBoost: fileFreshnessBoost(result), pathLocationBoost: fileLocationBoost(result),
        noisePenalty: Math.max(0, Number(result.noisyPathSegmentCount || 0)) * 70, depthPenalty: fileDepthPenalty(result),
      }, searchQuery, rootSearchRanking)];
    });
  }, [rootQuery, p.launcherFileResults, fileResultCommands, searchQuery, rootSearchRanking]);

  const browserCandidates = useMemo<RootSearchCandidate[]>(() => {
    if (!browserSearch.enabled || !browserSearch.alphaChromiumRootSearchEnabled || !rootQuery) return [];
    const query = searchQuery.trim().toLowerCase();
    return browserSearch.getAllResults(searchQuery, p.browserSearchResultGroups).flatMap((result: BrowserSearchResult, index) => {
      const nickname = Boolean(result.nicknameMatch);
      const id = String(result.sourceProfileId || '').trim();
      const source = nickname && id ? profiles.find((pr) => pr.id === id || `${pr.browserId || ''}:${pr.profileId || ''}` === id || pr.profileId === id) || null : null;
      // A nickname opens in its own profile; the alternative is then the default one.
      const alternate = !nickname || !source ? alternateProfile
        : defaultProfile && defaultProfile.id !== source.id ? defaultProfile : alternateProfile && alternateProfile.id !== source.id ? alternateProfile : null;
      const url = normalizeRootSearchUrl(result.url);
      const stableKey = nickname
        ? `nickname:${result.source || 'browser'}:${result.sourceProfileId || 'default'}:${url}:${normalizeRootSearchStableValue(result.nickname || '')}`
        : `browser:${url || result.id}`;
      const subtype: RootSearchSubtype = nickname ? 'nickname' : result.kind;
      const command: CommandInfo = {
        id: `${BROWSER_SEARCH_RESULT_ID_PREFIX}${result.kind}:${index}:${result.id}`,
        title: result.title,
        subtitle: result.subtitle,
        category: 'system',
        keywords: [result.title, result.subtitle, result.url, result.nickname || ''],
        browserMatchKind: result.kind === 'open-tab' ? 'open-tab' : 'history',
        browserResultKind: result.kind,
        browserFaviconUrl: result.faviconUrl,
        browserActionInput: result.actionInput,
        browserUrl: result.url,
        browserSourceProfileId: result.sourceProfileId,
        ...profileFields(source || defaultProfile, alternate, profiles.length, p.browserAppIconDataUrls),
        browserWindowId: result.windowId,
        browserTabId: result.tabId,
        browserFocusAvailable: result.focusAvailable,
        browserNickname: result.nickname,
        browserNicknameMatch: result.nicknameMatch,
        rootSearchStableKey: stableKey,
        rootSearchSource: 'browser',
        rootSearchSubtype: subtype,
      };
      const scored = scoreRootSearchFields(searchQuery, nickname
        ? [{ value: result.nickname, kind: 'nickname' as const, weight: 1.08 }, { value: result.title, kind: 'label' as const, weight: 0.85 }, { value: result.url, kind: 'url' as const, weight: 0.72 }]
        : [{ value: result.title, kind: 'label' as const, weight: 1 }, { value: result.url, kind: 'url' as const, weight: 0.82 }, { value: result.subtitle, kind: 'description' as const, weight: 0.62 }]);
      if (!scored.matched) return [];
      let kind = matchKind(result.matchKind, scored.matchKind);
      // A query that names the site counts as a URL match.
      if (!nickname && kind === 'contains' && query.length >= 3) {
        try {
          const host = new URL(result.url).hostname.replace(/^www\./i, '').toLowerCase();
          if (host.startsWith(query)) kind = 'url';
        } catch {}
      }
      let quality = 0;
      if (result.kind === 'open-tab') {
        const ageMinutes = result.windowLastFocusedAt ? Math.max(0, (Date.now() - result.windowLastFocusedAt) / 60_000) : 240;
        quality += 90;
        quality += Math.max(0, 90 - Math.log10(1 + ageMinutes) * 35);
        if (result.active) quality += 35;
      }
      if (result.kind === 'bookmark') quality += 65;
      quality += Math.min(130, Math.log1p(Math.max(0, result.score || result.rawMatchScore || 0)) * 14);
      const loose = kind === 'contains' || kind === 'subsequence';
      const noise = (result.kind === 'history' && loose ? 120 : 0) + (result.kind === 'bookmark' && !nickname && loose ? 60 : 0);
      return [scoreRootSearchCandidate({
        command: { ...command, rootSearchScore: result.score }, source: 'browser', subtype, stableKey,
        label: nickname && result.nickname ? result.nickname : result.title, description: result.subtitle, pathOrUrl: result.url,
        matchKind: kind, matchScore: scored.matchScore, sourceQualityBoost: quality, freshnessBoost: 0, pathLocationBoost: 0, noisePenalty: noise, depthPenalty: 0,
      }, searchQuery, rootSearchRanking)];
    });
  }, [browserSearch, p.browserSearchResultGroups, rootQuery, searchQuery, rootSearchRanking, p.browserAppIconDataUrls]);

  const rankedCandidates = useMemo(() => rankRootSearchCandidates([...commandCandidates, ...fileCandidates, ...browserCandidates]),
    [commandCandidates, fileCandidates, browserCandidates]);

  const rootSearchAutoComplete = useMemo(() => {
    if (!rootQuery || !p.rootSearchAutocompleteEnabled) return null;
    if (browserSearch.enabled && !browserSearch.alphaChromiumRootSearchEnabled) {
      const legacy = browserSearch.getCompletion(searchQuery, p.browserSearchResultGroups);
      if (legacy?.completion && legacy.completion !== searchQuery) return { completion: legacy.completion, suffix: legacy.suffix };
    }
    const completion = getRootSearchCompletion(searchQuery, rankedCandidates.filter((candidate) => isRootResultPromotionCandidate(candidate, searchQuery)));
    if (!completion || completion === searchQuery || !completion.toLowerCase().startsWith(searchQuery.toLowerCase())) return null;
    const suffix = completion.slice(searchQuery.length);
    return { completion: `${searchQuery}${suffix}`, suffix };
  }, [rootQuery, searchQuery, rankedCandidates, browserSearch, p.browserSearchResultGroups, p.rootSearchAutocompleteEnabled]);

  // ─── Web search: "Search for …" and the provider's suggestions ───
  const webSearch = useMemo(() => {
    const active = rootBangState.mode === 'active' ? rootBangState : null;
    // Browser search being off hides these, unless the user typed a bang on purpose.
    if (aiMode || (!browserSearch.enabled && !active) || (!active && resolvedInput?.type === 'url')) return null;
    const subject = (active ? active.query : searchQuery).trim();
    if (!subject) return null;
    const provider = active?.bang || getSearchBangByKeyFromList(p.webSearchDefaultBangKey, p.effectiveSearchBangs);
    const row = (title: string, actionInput: string, kind: string): CommandInfo => ({
      id: '', title,
      subtitle: active ? t('launcher.browserSearch.bangSubtitle', { bang: active.bang.key }) : t('launcher.browserSearch.defaultSearch'),
      category: 'system',
      keywords: [actionInput, provider.name, provider.host, kind],
      browserMatchKind: 'search',
      browserResultKind: 'search',
      browserFaviconUrl: getFaviconUrlForHost(provider.host),
      browserActionInput: active ? `${actionInput} !${active.bang.key}` : actionInput,
      ...profileFields(defaultProfile, alternateProfile, profiles.length, p.browserAppIconDataUrls, p.defaultBrowserIconDataUrl),
    });
    const direct: CommandInfo = {
      ...row(active ? t('launcher.browserSearch.searchProviderFor', { provider: provider.name, query: subject }) : t('launcher.browserSearch.searchFor', { query: subject }), subject, 'search'),
      id: WEB_SEARCH_ROOT_DIRECT_ID,
      rootSearchStableKey: `direct-search:${provider.key}`,
      rootSearchSource: 'direct-search',
      rootSearchSubtype: 'direct-search',
    };
    const suggestions = p.rootWebSearchSuggestions.map((s) => String(s || '').trim())
      .filter((s) => s && s.toLowerCase() !== subject.toLowerCase())
      .map((s) => ({ ...row(s, s, 'suggestion'), id: `${WEB_SEARCH_ROOT_SUGGESTION_PREFIX}${s}` }));
    return { direct, suggestions };
  }, [aiMode, searchQuery, rootBangState, resolvedInput, p.rootWebSearchSuggestions, t, p.webSearchDefaultBangKey, p.effectiveSearchBangs, browserSearch, p.browserAppIconDataUrls, p.defaultBrowserIconDataUrl]);
  const directSearchCommand = webSearch?.direct ?? null;
  const suggestionCommands = useMemo(() => webSearch?.suggestions ?? [], [webSearch]);

  const bangCandidateCommands = useMemo<CommandInfo[]>(() => (rootBangState.mode !== 'selecting' ? [] : getSortedSearchBangs(
    p.enabledSearchBangs, rootBangState.token, p.webSearchBangUsage, WEB_SEARCH_ACTIVE_BANG_SUGGESTION_LIMIT,
  ).map((bang) => ({
    id: `${WEB_SEARCH_ROOT_BANG_PREFIX}${bang.key}`,
    title: `!${bang.key} ${bang.name}`,
    subtitle: [bang.category, bang.subcategory, bang.host].filter(Boolean).join(' - '),
    category: 'system',
    keywords: [bang.key, ...(bang.aliases || []), bang.name, bang.host, bang.category || '', bang.subcategory || ''],
    browserMatchKind: 'search',
    browserResultKind: 'search',
    browserFaviconUrl: getFaviconUrlForHost(bang.host),
    browserActionInput: bang.key,
  }))), [p.enabledSearchBangs, rootBangState, p.webSearchBangUsage]);

  const assembled = useMemo(() => assembleRootSearchSections({
    hasSearchQuery,
    rootBangMode: rootBangState.mode,
    browserSearchSyntheticCommand: openUrlCommand,
    rootRankedCandidates: rankedCandidates,
    browserCandidates,
    fileCandidates,
    webSearchRootDirectCommand: directSearchCommand,
    webSearchRootSuggestionCommands: suggestionCommands,
    rootBangCandidateCommands: bangCandidateCommands,
    webSearchSuggestionsEnabled: p.webSearchSuggestionsEnabled,
    searchQuery,
    t,
  }), [browserCandidates, openUrlCommand, fileCandidates, hasSearchQuery, bangCandidateCommands, rootBangState.mode, rankedCandidates, searchQuery, t,
    directSearchCommand, suggestionCommands, p.webSearchSuggestionsEnabled]);

  const { displayCommands, launcherCommandSections } = useMemo((): { displayCommands: CommandInfo[]; launcherCommandSections: LauncherCommandSection[] } => {
    if (hasSearchQuery || rootBangState.mode !== 'none') return assembled;
    const all = [...suggestionCommands, ...grouped.pinned, ...grouped.recent, ...grouped.other, ...grouped.files];
    // alwaysOnTop rows (an update banner, say) come first of all.
    const ordered = [...all.filter((c) => c.alwaysOnTop), ...all.filter((c) => !c.alwaysOnTop)];
    const display = openUrlCommand ? [openUrlCommand, ...(directSearchCommand ? [directSearchCommand] : []), ...ordered]
      : directSearchCommand ? (ordered.length ? [ordered[0], directSearchCommand, ...ordered.slice(1)] : [directSearchCommand])
        : ordered;
    const topIds = new Set(display.filter((c) => c.alwaysOnTop).map((c) => c.id));
    const directIndex = display.findIndex((c) => c.id === WEB_SEARCH_ROOT_DIRECT_ID);
    if (directIndex >= 0) {
      topIds.add(WEB_SEARCH_ROOT_DIRECT_ID);
      if (directIndex === 1 && display[0]) topIds.add(display[0].id);
    }
    const strip = (items: CommandInfo[]) => items.filter((c) => !topIds.has(c.id));
    const sections = [
      { title: '', items: display.filter((c) => topIds.has(c.id)) },
      { title: t('launcher.categories.search'), items: strip(suggestionCommands) },
      { title: t('launcher.sections.pinned'), items: strip(grouped.pinned) },
      { title: t('launcher.categories.recent'), items: strip(grouped.recent) },
      { title: t('launcher.sections.results'), items: strip(grouped.other) },
      { title: t('launcher.categories.files'), items: strip(grouped.files) },
    ].filter((section) => section.items.length > 0);
    return { displayCommands: display, launcherCommandSections: sections };
  }, [suggestionCommands, grouped, openUrlCommand, directSearchCommand, rootBangState.mode, hasSearchQuery, assembled, t]);

  const selectedCommand = p.selectedIndex >= calcOffset ? displayCommands[p.selectedIndex - calcOffset] ?? null : null;
  return {
    calcResult,
    calcOffset,
    displayCommands,
    launcherCommandSections,
    selectedCommand,
    selectedFileResultPath: getFileResultPathFromCommand(selectedCommand),
    rootSearchAutoComplete,
  };
}
