/**
 * Browser result matching and ranking over history, bookmarks, and open tabs.
 * Scores combine URL, title, and token matches with freshness, frequency,
 * window focus, and bookmark nicknames. Pure functions; the hook holds state.
 */
import type {
  BrowserSearchAutocomplete, BrowserSearchEntry, BrowserSearchNicknameSetting, BrowserProfileFilters, BrowserProfileSetting,
  BrowserSearchResultKind, BrowserSearchSource, BrowserTabEntry,
} from '../../types/electron';
import type { MatchKind } from './root-search-ranking';

export interface BrowserSearchResult {
  id: string;
  kind: 'open-tab' | 'bookmark' | 'history';
  title: string;
  subtitle: string;
  url: string;
  actionInput: string;
  focusAvailable: boolean;
  faviconUrl?: string;
  source?: BrowserSearchSource;
  sourceProfileId?: string;
  browserName?: string;
  profileName?: string;
  windowId?: string;
  windowOrdinal?: number;
  tabId?: string;
  tabIndex?: number;
  windowLastFocusedAt?: number;
  active?: boolean;
  bookmarkFolder?: string;
  bookmarkOrder?: number;
  lastUsedAt?: number;
  score: number;
  completion: string;
  nickname?: string;
  nicknameMatch?: boolean;
  profileLabel?: string;
  matchKind?: MatchKind;
  rawMatchScore?: number;
}

export interface BrowserHistoryProfileOption {
  id: string;
  label: string;
  browserName?: string;
  browserId?: BrowserSearchSource;
  count: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_TOKEN_LENGTH = 128;
const MAX_URL_CHARS = 4096;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const lerp = (value: number, x0: number, x1: number, y0: number, y1: number) => (x1 <= x0 ? y1 : y0 + (y1 - y0) * clamp((value - x0) / (x1 - x0), 0, 1));
const hostOf = (url: string) => { try { return new URL(url).host.toLowerCase(); } catch { return ''; } };
const stripUrl = (url: string, max = Number.MAX_SAFE_INTEGER) => String(url || '').slice(0, max).replace(/^https?:\/\//i, '').replace(/\/+$/, '');
const joinParts = (...parts: string[]) => parts.map((p) => String(p || '').trim()).filter(Boolean).join(' - ');
const finite = (value: unknown, fallback: number) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const compareIds = (a: string, b: string) => { const [x, y] = [Number(a), Number(b)]; return Number.isFinite(x) && Number.isFinite(y) && x !== y ? x - y : a.localeCompare(b); };
const byScore = (a: BrowserSearchResult, b: BrowserSearchResult) => b.score - a.score || a.title.localeCompare(b.title);
const byBookmarkOrder = (a: { bookmarkOrder?: number }, b: { bookmarkOrder?: number }) => finite(a.bookmarkOrder, Number.MAX_SAFE_INTEGER) - finite(b.bookmarkOrder, Number.MAX_SAFE_INTEGER);
const byTime = (a: { lastUsedAt?: number }, b: { lastUsedAt?: number }) => finite(b.lastUsedAt, 0) - finite(a.lastUsedAt, 0);

const SOURCE_LABELS: Record<string, string> = { helium: 'Helium', chrome: 'Google Chrome', arc: 'Arc', brave: 'Brave', edge: 'Microsoft Edge', vivaldi: 'Vivaldi', safari: 'Safari', firefox: 'Firefox' };
const sourceLabel = (source: BrowserSearchSource) => SOURCE_LABELS[source] || 'Browser';

/** "browser:profile" for an entry (entries may store a bare or full profile id). */
export function entryProfileKey(entry: BrowserSearchEntry): string {
  const profile = String(entry.sourceProfileId || entry.sourceProfileName || 'default');
  return profile.includes(':') ? profile : `${entry.source || 'user'}:${profile}`;
}

export const profileLabel = (profile: BrowserProfileSetting) => profile.displayName || profile.detectedName || profile.profileId;

/** Lowercase alphanumeric words without scheme or "www.", over-long tokens dropped. */
function normalizeTokens(value: string, max = Number.MAX_SAFE_INTEGER): string {
  return String(value || '').slice(0, max).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\bwww\./g, '')
    .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').filter((t) => t.length <= MAX_TOKEN_LENGTH).join(' ');
}

const searchTokens = (input: string) => [...new Set(normalizeTokens(input.replace(/^https?:\/\//i, '')).split(' ').filter((t) => t.length >= 2))];

// ─── Match scores ────────────────────────────────────────────────────

type Field = { value: string; weight: number };

function urlScore(stripped: string, input: string): { score: number; completion: string } | null {
  if (!stripped) return null;
  const lower = stripped.toLowerCase();
  for (const candidate of lower.startsWith('www.') ? [stripped, stripped.slice(4)] : [stripped]) {
    const c = candidate.toLowerCase();
    if (c === input) return { score: 3600, completion: candidate };
    if (candidate.length > input.length && c.startsWith(input)) {
      const slash = c.indexOf('/');
      return { score: slash < 0 || input.length <= slash ? 3400 : 3000, completion: candidate };
    }
  }
  if (input.length >= 3) {
    const index = lower.indexOf(input);
    if (index >= 0) return { score: index === 0 ? 2600 : 1700, completion: '' };
  }
  return null;
}

function titleScore(title: string, input: string): number | null {
  if (!title) return null;
  if (title === input) return 2800;
  if (title.startsWith(input)) return 2400;
  if (input.length < 3) return null;
  if (title.split(/[^a-z0-9]+/g).some((t) => t && t.startsWith(input))) return 2000;
  return title.includes(input) ? 1200 : null;
}

function singleTokenScore(token: string, field: string): number {
  if (field === token) return 1350;
  if (field.startsWith(`${token} `)) return 1200;
  if (field.startsWith(token)) return 1050;
  const at = field.indexOf(` ${token}`);
  if (at >= 0) { const next = field[at + token.length + 1]; return next === undefined || next === ' ' ? 1000 : 800; }
  return token.length >= 3 && field.includes(token) ? 620 : 0;
}

/** Every query token must match some field; null otherwise. */
function tokenScore(tokens: string[], fields: Field[]): number | null {
  if (!tokens.length) return null;
  let total = 0;
  for (const token of tokens) {
    const best = Math.max(0, ...fields.filter((f) => f.value).map((f) => singleTokenScore(token, f.value) * f.weight));
    if (best <= 0) return null;
    total += best;
  }
  return Math.min(2300, total + tokens.length * 180);
}

function matchKind(url: number, title: number, token: number): MatchKind {
  const best = Math.max(url, title, token);
  if (url > 0 && url === best) return url >= 3600 ? 'exact' : url >= 2600 ? 'url' : 'contains';
  if (title > 0 && title === best) return title >= 2800 ? 'exact' : title >= 2400 ? 'prefix' : title >= 2000 ? 'token-prefix' : 'contains';
  return token >= 1800 ? 'token-prefix' : token > 0 ? 'contains' : 'subsequence';
}

const QUALITY: Array<[number, number]> = [[3000, 1], [2400, 0.94], [2000, 0.84], [1700, 0.74], [1200, 0.62]];
const matchQuality = (...scores: number[]) => QUALITY.find(([min]) => Math.max(...scores) >= min)?.[1] ?? 0.5;

/** Weaker matches lose up to ~40% of their score as the source goes stale. */
function freshnessAdjusted(score: number, quality: number, freshness: number): number {
  if (quality >= 0.9) return score;
  const floor = 0.58 + quality * 0.24;
  return score * (floor + (1 - floor) * clamp(freshness, 0.1, 1));
}

function historyFreshness(lastUsedAt: number): number {
  if (!lastUsedAt) return 0.1;
  const days = Math.max(0, (Date.now() - lastUsedAt) / DAY_MS);
  if (days <= 4) return 1;
  if (days <= 14) return lerp(days, 4, 14, 1, 0.7);
  if (days <= 31) return lerp(days, 14, 31, 0.7, 0.5);
  if (days <= 90) return lerp(days, 31, 90, 0.5, 0.3);
  return days <= 365 ? lerp(days, 90, 365, 0.3, 0.1) : 0.1;
}

const historyFrequency = (useCount: number, freshness: number) =>
  Math.min(550, Math.log1p(Math.max(0, useCount)) * (0.45 + 0.55 * clamp(freshness, 0.1, 1)) * 150);

function windowFocusFactor(focusedAt: number): number {
  if (!focusedAt) return 0.25;
  const minutes = Math.max(0, (Date.now() - focusedAt) / 60000);
  if (minutes <= 10) return 1;
  if (minutes <= 60) return lerp(minutes, 10, 60, 1, 0.75);
  if (minutes <= 1440) return lerp(minutes, 60, 1440, 0.75, 0.35);
  return minutes <= 10080 ? lerp(minutes, 1440, 10080, 0.35, 0.15) : 0.15;
}

const windowFocusBoost = (focusedAt: number) => (focusedAt ? 900 / (1 + Math.log10(1 + Math.max(0, (Date.now() - focusedAt) / 60000))) : 0);
const tabFreshness = (tab: BrowserTabEntry) => 1 / (1 + Math.log10(1 + Math.max(0, (Date.now() - tab.updatedAt) / 1000)));
const faviconFor = (url: string) => { try { return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(new URL(url).hostname)}&sz=64`; } catch { return ''; } };

function formatDateTime(value: number): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  try { return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(date); } catch { return date.toLocaleString(); }
}

// ─── Entries (history and bookmarks) ─────────────────────────────────

type EntryIndex = { query: string; url: string; fields: Field[]; blob: string };
const entryIndexes = new WeakMap<BrowserSearchEntry, EntryIndex>();

function indexOf(entry: BrowserSearchEntry): EntryIndex {
  let index = entryIndexes.get(entry);
  if (!index) {
    const fields: Field[] = [
      { value: normalizeTokens(entry.query), weight: 1.15 },
      { value: normalizeTokens(entry.url, MAX_URL_CHARS), weight: 1 },
      { value: normalizeTokens(entry.host), weight: 1 },
      { value: normalizeTokens(entry.bookmarkFolder || ''), weight: 0.65 },
      { value: normalizeTokens(entry.sourceProfileName || entry.sourceProfileId || ''), weight: 0.35 },
      { value: normalizeTokens(sourceLabel(entry.source)), weight: 0.3 },
    ];
    index = { query: String(entry.query || '').trim().toLowerCase(), url: stripUrl(entry.url || entry.host, MAX_URL_CHARS), fields, blob: fields.map((f) => f.value).filter(Boolean).join(' ') };
    entryIndexes.set(entry, index);
  }
  return index;
}

function nicknameUrl(value: string): string {
  try {
    const parsed = new URL(value);
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase();
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return String(value || '').trim().toLowerCase().replace(/\/+$/, '');
  }
}

function nicknameOf(entry: BrowserSearchEntry, nicknames: BrowserSearchNicknameSetting[]): string {
  const url = nicknameUrl(entry.url);
  const fullProfile = entryProfileKey(entry);
  const match = nicknames.find((n) => String(n.source || '') === String(entry.source || '')
    && [String(entry.sourceProfileId || ''), fullProfile].includes(String(n.sourceProfileId || '')) && nicknameUrl(n.url) === url);
  return String(match?.nickname || '').trim();
}

export type EntryOptions = {
  preserveBookmarkOrder?: boolean;
  preserveHistoryChronology?: boolean;
  includeHistoryTimestamp?: boolean;
  showHistoryProfileContext?: boolean;
  profileIds?: string[] | null;
  limit?: number;
  nicknames?: BrowserSearchNicknameSetting[];
  /** With an empty query: entries to list, in this order. */
  preferredEntryIds?: number[] | null;
};

/** History or bookmark results for the input (or, with no input, the preferred entries in order). */
export function entryResults(kind: 'bookmark' | 'history', input: string, entries: BrowserSearchEntry[], options: EntryOptions = {}): BrowserSearchResult[] {
  const trimmed = input.trim();
  const type = kind === 'bookmark' ? 'bookmark' : 'url';
  const profiles = options.profileIds ? new Set(options.profileIds) : null;
  const nicknames = options.nicknames || [];
  const limit = options.limit && options.limit > 0 ? options.limit : 0;
  const bounded = limit && !options.preserveBookmarkOrder && !options.preserveHistoryChronology ? Math.max(limit * 3, limit + 80) : 0;
  const eligible = (entry?: BrowserSearchEntry): entry is BrowserSearchEntry =>
    Boolean(entry) && entry!.type === type && !(kind === 'history' && profiles && !profiles.has(entryProfileKey(entry!)));
  const result = (entry: BrowserSearchEntry, extra: Pick<BrowserSearchResult, 'score' | 'completion' | 'nickname' | 'nicknameMatch' | 'matchKind' | 'rawMatchScore'>): BrowserSearchResult => ({
    id: `browser-result-${kind}:${entry.id}`,
    kind,
    title: entry.query || entry.host || entry.url,
    subtitle: options.includeHistoryTimestamp && kind === 'history'
      ? [formatDateTime(entry.lastUsedAt), options.showHistoryProfileContext ? joinParts(entry.sourceProfileName || sourceLabel(entry.source), '', entry.host) : entry.host].filter(Boolean).join(' - ')
      : joinParts(entry.sourceProfileName || '', '', entry.host),
    url: entry.url,
    actionInput: entry.url,
    focusAvailable: false,
    faviconUrl: faviconFor(entry.url),
    source: entry.source,
    sourceProfileId: entry.sourceProfileId ? entryProfileKey(entry) : undefined,
    browserName: sourceLabel(entry.source),
    profileName: entry.sourceProfileName || entry.sourceProfileId,
    bookmarkFolder: entry.bookmarkFolder,
    bookmarkOrder: entry.bookmarkOrder,
    lastUsedAt: entry.lastUsedAt,
    ...extra,
  });

  if (!trimmed && limit && options.preferredEntryIds) {
    const listed: BrowserSearchResult[] = [];
    for (const id of options.preferredEntryIds) {
      const entry = entries[id];
      if (!eligible(entry)) continue;
      const freshness = kind === 'history' ? historyFreshness(entry.lastUsedAt) : 1;
      listed.push(result(entry, {
        score: kind === 'history' ? freshness * 650 + historyFrequency(entry.useCount, freshness) : 250,
        completion: '', nickname: kind === 'bookmark' ? nicknameOf(entry, nicknames) : '', nicknameMatch: false, matchKind: 'subsequence', rawMatchScore: 0,
      }));
      if (listed.length >= limit) break;
    }
    return listed;
  }

  const lower = trimmed.toLowerCase();
  const stripped = lower.replace(/^https?:\/\//, '');
  const tokens = searchTokens(trimmed);
  const results: BrowserSearchResult[] = [];
  for (const entry of entries) {
    if (!eligible(entry)) continue;
    const index = indexOf(entry);
    const saved = kind === 'bookmark' ? nicknameOf(entry, nicknames) : '';
    // A bookmark's nickname matches the first word; the rest searches as usual.
    let nick: { nickname: string; completion: string; remaining: string } | null = null;
    if (kind === 'bookmark' && trimmed && !/\s/.test(trimmed) && saved) {
      const [, first = '', rest = ''] = trimmed.match(/^(\S+)(?:\s+(.*))?$/) || [];
      if (first && saved.trim().toLowerCase().startsWith(first.trim().toLowerCase())) nick = { nickname: saved, completion: rest.trim() ? '' : saved, remaining: rest.trim() };
    }
    const query = nick ? nick.remaining : trimmed;
    const q = query.toLowerCase();
    const qTokens = nick ? searchTokens(query) : tokens;
    if (!nick && query && qTokens.length && !qTokens.every((t) => index.blob.includes(t))) continue;
    const url = query ? urlScore(index.url, nick ? q.replace(/^https?:\/\//, '') : stripped) : { score: 0, completion: '' };
    const title = query ? titleScore(index.query, q) : 0;
    const token = query ? tokenScore(qTokens, index.fields) : 0;
    const noMatch = url === null && title === null && token === null;
    if ((!nick && noMatch) || (nick?.remaining && noMatch)) continue;
    const scores = [url?.score ?? 0, title ?? 0, token ?? 0] as const;
    const best = Math.max(...scores);
    const freshness = kind === 'history' ? historyFreshness(entry.lastUsedAt) : 1;
    const nickScore = nick ? (nick.remaining ? 4200 + best * 0.2 : 7000) : 0;
    results.push(result(entry, {
      score: Math.max(freshnessAdjusted(best, matchQuality(...scores), freshness), nickScore)
        + (kind === 'history' ? freshness * 650 : 0) + (kind === 'history' ? historyFrequency(entry.useCount, freshness) : 0) + (kind === 'bookmark' ? 250 : 0),
      completion: nick?.completion || url?.completion || '',
      nickname: nick?.nickname || saved,
      nicknameMatch: Boolean(nick),
      matchKind: nick && !nick.remaining ? (nick.nickname.trim().toLowerCase() === trimmed.toLowerCase() ? 'nickname-exact' : 'prefix') : matchKind(...scores),
      rawMatchScore: best,
    }));
    // Keep the working set bounded on large histories.
    if (bounded && results.length > bounded * 2) { results.sort(byScore); results.length = bounded; }
  }
  const sorted = results.sort(options.preserveHistoryChronology ? (a, b) => byTime(a, b) || a.title.localeCompare(b.title)
    : options.preserveBookmarkOrder ? (a, b) => byBookmarkOrder(a, b) || a.title.localeCompare(b.title) : byScore);
  return limit ? sorted.slice(0, limit) : sorted;
}

/** History ids newest first, bookmark ids in browser order, and per-profile counts. */
export function buildEntryIndex(entries: BrowserSearchEntry[]) {
  const historyByTime: number[] = [];
  const bookmarksByOrder: number[] = [];
  const counts = { history: new Map<string, number>(), bookmark: new Map<string, number>() };
  entries.forEach((entry, id) => {
    if (entry.type !== 'url' && entry.type !== 'bookmark') return;
    const kind = entry.type === 'url' ? 'history' : 'bookmark';
    (kind === 'history' ? historyByTime : bookmarksByOrder).push(id);
    if (entry.sourceProfileId) counts[kind].set(entryProfileKey(entry), (counts[kind].get(entryProfileKey(entry)) || 0) + 1);
  });
  const byQuery = (a: number, b: number) => String(entries[a]?.query || '').localeCompare(String(entries[b]?.query || ''));
  historyByTime.sort((a, b) => byTime(entries[a], entries[b]) || byQuery(a, b));
  bookmarksByOrder.sort((a, b) => byBookmarkOrder(entries[a], entries[b]) || byQuery(a, b));
  return { historyByTime, bookmarksByOrder, counts };
}
export type EntryIndexes = ReturnType<typeof buildEntryIndex>;

// ─── Open tabs ───────────────────────────────────────────────────────

const tabFields = (tab: BrowserTabEntry): Field[] => [
  { value: tab.title, weight: 1.15 }, { value: tab.url, weight: 1 }, { value: tab.host, weight: 1 }, { value: tab.profileName, weight: 0.35 }, { value: tab.browserName, weight: 0.3 },
].map((f) => ({ ...f, value: normalizeTokens(f.value || '') }));

/** Most recently focused window first, then browser, profile, window, and tab position. */
const byBrowserOrder = (a: BrowserSearchResult, b: BrowserSearchResult) => (b.windowLastFocusedAt || 0) - (a.windowLastFocusedAt || 0)
  || String(a.browserName || '').localeCompare(String(b.browserName || '')) || String(a.profileName || '').localeCompare(String(b.profileName || ''))
  || compareIds(String(a.windowId || ''), String(b.windowId || '')) || finite(a.tabIndex, 0) - finite(b.tabIndex, 0) || compareIds(String(a.tabId || ''), String(b.tabId || ''));

export function openTabResults(input: string, tabs: BrowserTabEntry[], options: { preserveBrowserOrder?: boolean } = {}): BrowserSearchResult[] {
  const trimmed = input.trim();
  const lower = trimmed.toLowerCase();
  const stripped = lower.replace(/^https?:\/\//, '');
  const tokens = searchTokens(trimmed);
  const results: BrowserSearchResult[] = [];
  for (const tab of tabs) {
    const url = trimmed ? urlScore(stripUrl(tab.url || tab.host), stripped) : { score: 0, completion: '' };
    const title = trimmed ? titleScore(String(tab.title || '').trim().toLowerCase(), lower) : 0;
    const token = trimmed ? tokenScore(tokens, tabFields(tab)) : 0;
    if (url === null && title === null && token === null) continue;
    const scores = [url?.score ?? 0, title ?? 0, token ?? 0] as const;
    const best = Math.max(...scores);
    const fresh = tabFreshness(tab);
    const faviconUrl = String(tab.favIconUrl || '').trim();
    results.push({
      id: `browser-result-open-tab:${tab.id}`, kind: 'open-tab', title: tab.title || tab.host || tab.url, subtitle: joinParts(tab.browserName, tab.profileName, tab.host),
      url: tab.url, actionInput: tab.url, focusAvailable: true, faviconUrl: /^(https?:|data:image\/)/i.test(faviconUrl) ? faviconUrl : faviconFor(tab.url),
      source: tab.browserId as BrowserSearchSource, sourceProfileId: tab.profileSourceId, browserName: tab.browserName, profileName: tab.profileName,
      windowId: tab.windowId, windowOrdinal: tab.windowOrdinal, tabId: tab.tabId, tabIndex: tab.tabIndex, windowLastFocusedAt: tab.windowLastFocusedAt, active: tab.active,
      score: freshnessAdjusted(best, matchQuality(...scores), Math.max(windowFocusFactor(tab.windowLastFocusedAt), fresh)) + windowFocusBoost(tab.windowLastFocusedAt) + (tab.active ? 350 : 0) + fresh * 140,
      completion: url?.completion || '', matchKind: matchKind(...scores), rawMatchScore: best,
    });
  }
  return results.sort(options.preserveBrowserOrder ? byBrowserOrder : byScore);
}

/** The open tab the input most likely means (URL, title, or token match). */
export function findOpenTabMatch(rawInput: string, tabs: BrowserTabEntry[]): BrowserTabEntry | null {
  const input = rawInput.trim();
  if (input.length < 2) return null;
  const lower = input.toLowerCase();
  const stripped = lower.replace(/^https?:\/\//, '');
  const tokens = searchTokens(input);
  let best: { tab: BrowserTabEntry; score: number } | null = null;
  for (const tab of tabs) {
    const full = stripUrl(tab.url || tab.host);
    const urlMatch = Boolean(full) && ((full.toLowerCase().startsWith('www.') ? [full, full.slice(4)] : [full]).some((c) => c.length > stripped.length && c.toLowerCase().startsWith(stripped))
      || (stripped.length >= 3 && full.toLowerCase().includes(stripped)));
    const fresh = tabFreshness(tab);
    const title = tab.title.toLowerCase();
    const titleMatch = tab.title.length <= lower.length ? null
      : title.startsWith(lower) ? 2000 + (tab.active ? 100 : 0) + fresh
        : lower.length >= 3 && title.includes(lower) ? 1200 + (tab.active ? 100 : 0) + fresh : null;
    const token = tokenScore(tokens, tabFields(tab));
    if (!urlMatch && titleMatch === null && token === null) continue;
    const score = (urlMatch ? 2000 : 0) + (titleMatch || 0) + (token || 0) + (tab.active ? 100 : 0) + fresh;
    if (!best || score > best.score) best = { tab, score };
  }
  return best?.tab || null;
}

// ─── Ranking across kinds ────────────────────────────────────────────

function normalizedUrl(url: string): string {
  const raw = String(url || '').trim();
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    parsed.hash = '';
    parsed.hostname = parsed.hostname.toLowerCase();
    if ((parsed.protocol === 'https:' && parsed.port === '443') || (parsed.protocol === 'http:' && parsed.port === '80')) parsed.port = '';
    return parsed.toString().replace(/\/+$/, '');
  } catch {
    return raw.toLowerCase().replace(/#.*$/, '').replace(/\/+$/, '');
  }
}

/** Results for the same page (host and title, else URL) collapse into one. */
export function dedupeKey(result: BrowserSearchResult): string {
  let host = '';
  try { host = new URL(result.url).hostname.toLowerCase().replace(/^www\./, ''); } catch {}
  const title = normalizeTokens(result.title || '').replace(/\s+/g, ' ').trim();
  return host && title ? `page:${host}:${title}` : normalizedUrl(result.url);
}

const kindRank = (r: BrowserSearchResult) => (r.nicknameMatch ? 4 : r.kind === 'open-tab' ? 3 : r.kind === 'bookmark' ? 2 : r.kind === 'history' ? 1 : 0);

/** The best results across open tabs, bookmarks, and history, one per page. */
export function rankBrowserResults(rawInput: string, entries: BrowserSearchEntry[], tabs: BrowserTabEntry[], nicknames: BrowserSearchNicknameSetting[], limit: number): BrowserSearchResult[] {
  const input = rawInput.trim();
  if (input.length < 2) return [];
  // Nicknames only apply to a single word.
  const activeNicknames = /\s/.test(String(rawInput || '').trim()) || /\s$/.test(String(rawInput || '')) ? [] : nicknames;
  const perKind = Math.max(200, limit * 6);
  const candidates = [
    ...openTabResults(input, tabs),
    ...entryResults('bookmark', input, entries, { nicknames: activeNicknames, limit: perKind }),
    ...entryResults('history', input, entries, { limit: perKind }),
  ];
  const best = new Map<string, BrowserSearchResult>();
  for (const result of candidates) {
    const key = dedupeKey(result) || result.id;
    const existing = best.get(key);
    if (!existing || kindRank(result) > kindRank(existing) || (kindRank(result) === kindRank(existing) && result.score > existing.score)) best.set(key, result);
  }
  return [...best.values()].sort(byScore).slice(0, limit);
}

// ─── Profiles ────────────────────────────────────────────────────────

/** Profile label in subtitles; drops results from profiles the user filtered out for that kind. */
export function decorateAndFilter(results: BrowserSearchResult[], profiles: BrowserProfileSetting[], filters: BrowserProfileFilters, kind?: BrowserSearchResultKind): BrowserSearchResult[] {
  const enabledFor = (k: BrowserSearchResultKind) => new Set(filters?.[k] === undefined ? profiles.map((p) => p.id) : filters[k]);
  const fixed = kind ? enabledFor(kind) : null;
  return results.map((result) => {
    const profile = result.sourceProfileId ? profiles.find((p) => p.id === result.sourceProfileId) : undefined;
    const label = (profile && profileLabel(profile)) || result.profileLabel || '';
    if (!label) return result;
    const host = hostOf(result.url);
    return {
      ...result,
      profileLabel: label,
      subtitle: result.kind === 'history' && result.lastUsedAt ? [formatDateTime(result.lastUsedAt), label, host].filter(Boolean).join(' - ') : joinParts(label, '', host),
    };
  }).filter((result) => !result.sourceProfileId || (fixed || enabledFor(result.kind)).has(result.sourceProfileId));
}

// ─── Legacy completion (without Chromium root search) ────────────────

const frecency = (entry: BrowserSearchEntry) => entry.useCount / (1 + Math.log10(1 + Math.max(0, (Date.now() - entry.lastUsedAt) / DAY_MS)));

/** Ghost text from the user's own history: a URL extending the input, else a past search. */
export function legacyCompletion(input: string, entries: BrowserSearchEntry[]): BrowserSearchAutocomplete | null {
  if (!input.trim()) return null;
  const lower = input.toLowerCase();
  const stripped = lower.replace(/^https?:\/\//, '');
  let best: { entry: BrowserSearchEntry; tail: string; score: number } | null = null;
  for (const entry of entries) {
    if (entry.type !== 'url') continue;
    const full = stripUrl(entry.url || entry.host);
    const match = full && (full.toLowerCase().startsWith('www.') ? [full, full.slice(4)] : [full]).find((c) => c.length > stripped.length && c.toLowerCase().startsWith(stripped));
    if (match && (!best || frecency(entry) > best.score)) best = { entry, tail: match.slice(stripped.length), score: frecency(entry) };
  }
  if (!best) {
    for (const entry of entries) {
      if (entry.type !== 'search' || entry.query.length <= input.length || !entry.query.toLowerCase().startsWith(lower)) continue;
      if (!best || frecency(entry) > best.score) best = { entry, tail: entry.query.slice(input.length), score: frecency(entry) };
    }
  }
  return best ? { completion: input + best.tail, suffix: best.tail, entry: best.entry } : null;
}
