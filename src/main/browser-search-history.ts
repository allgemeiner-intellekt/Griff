/**
 * Browser search history: URLs and searches opened from the launcher, plus
 * history and bookmarks imported from configured Chromium-family browser
 * profiles (read with the system `sqlite3`, no native dependency). Stored as
 * JSON in userData and pruned by the retention setting.
 */
import { app, shell } from 'electron';
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as https from 'https';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { resolveBrowserInput } from './browser-input-resolver';
import { loadSettings } from './settings-store';

const execFileAsync = promisify(execFile);

export type BrowserSearchEntryType = 'url' | 'search' | 'bookmark';
export type BrowserSearchSource = 'user' | 'helium' | 'chrome' | 'arc' | 'brave' | 'edge' | 'vivaldi' | 'safari' | 'firefox';
export interface BrowserSearchEntry {
  id: string;
  type: BrowserSearchEntryType;
  /** What the user typed, or the page or bookmark title. */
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
export type ResolvedInput = { type: BrowserSearchEntryType; url: string; host: string };
export interface ImportableBrowserProfile {
  id: string;
  browserId: BrowserSearchSource;
  browserName: string;
  profileId: string;
  profileName: string;
  dbPath: string;
  bookmarksPath?: string;
  available: boolean;
}
type ImportResult = { imported: number; skipped: number; total: number; reason?: string };

const SOURCES = new Set(['user', 'helium', 'chrome', 'arc', 'brave', 'edge', 'vivaldi', 'safari', 'firefox']);
/** Browsers whose profiles can be targeted with `open -a … --profile-directory`. */
export const PROFILE_APPS: Partial<Record<BrowserSearchSource, string>> = { helium: 'Helium', chrome: 'Google Chrome', brave: 'Brave Browser', edge: 'Microsoft Edge', vivaldi: 'Vivaldi' };
const DAY = 24 * 60 * 60 * 1000;
const CHROME_EPOCH_OFFSET_MS = 11_644_473_600_000;

let cache: BrowserSearchEntry[] | null = null;
let revision = 1;

const makeId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const hostOf = (url: string) => { try { return new URL(url).host.toLowerCase(); } catch { return ''; } };
const stripWww = (host: string) => String(host || '').toLowerCase().replace(/^www\./, '');
const isFile = (p: string) => { try { return fs.statSync(p).isFile(); } catch { return false; } };
/** Identity of an entry for dedupe: type, source, profile, and the URL (or query for searches). */
const entryKey = (e: Pick<BrowserSearchEntry, 'type' | 'url' | 'query' | 'source'> & { sourceProfileId?: string }) =>
  `${e.type}:${e.source || 'user'}:${e.sourceProfileId || ''}:${(e.type === 'search' ? e.query : e.url).toLowerCase()}`;
/** A year-old visit is worth about 30% of a fresh one. */
const frecency = (e: BrowserSearchEntry) => e.useCount / (1 + Math.log10(1 + Math.max(0, (Date.now() - e.lastUsedAt) / DAY)));
const best = (entries: BrowserSearchEntry[]) => entries.slice().sort((a, b) => frecency(b) - frecency(a))[0];

// ─── Storage ─────────────────────────────────────────────────────────

function historyPath(): string {
  const dir = path.join(app.getPath('userData'), 'browser-search');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'history.json');
}

function sanitize(raw: any): BrowserSearchEntry | null {
  if (!raw || typeof raw !== 'object') return null;
  const query = String(raw.query || '').trim();
  const url = String(raw.url || '').trim();
  if (!query || !url) return null;
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const order = Number(raw.bookmarkOrder);
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : makeId(),
    type: raw.type === 'search' || raw.type === 'bookmark' ? raw.type : 'url',
    query,
    url,
    host: String(raw.host || '').trim() || hostOf(url),
    lastUsedAt: Number.isFinite(Number(raw.lastUsedAt)) ? Number(raw.lastUsedAt) : 0,
    useCount: Number.isFinite(Number(raw.useCount)) ? Math.max(1, Math.floor(Number(raw.useCount))) : 1,
    source: SOURCES.has(raw.source) ? raw.source : 'user',
    sourceProfileId: text(raw.sourceProfileId),
    sourceProfileName: text(raw.sourceProfileName),
    bookmarkFolder: text(raw.bookmarkFolder),
    bookmarkOrder: Number.isFinite(order) && order >= 0 ? Math.floor(order) : undefined,
  };
}

/** Set when the history file exists but could not be read: it is then never written over (changes stay in memory). */
let unreadable = false;

function load(): BrowserSearchEntry[] {
  if (cache) return cache;
  try {
    const parsed = JSON.parse(fs.readFileSync(historyPath(), 'utf-8'));
    if (!Array.isArray(parsed)) throw new Error('not a list');
    cache = parsed.map(sanitize).filter(Boolean) as BrowserSearchEntry[];
  } catch (error: any) {
    if (error?.code !== 'ENOENT') {
      console.error('Failed to read browser-search history; it will not be saved over:', error);
      unreadable = true;
    }
    cache = [];
  }
  return cache;
}

/** Prune by retention (bookmarks are kept) and store; a change bumps the revision. Lazy commits skip unchanged writes. */
function commit(entries: BrowserSearchEntry[], changed: boolean, lazy = false): void {
  const days = loadSettings().browserSearch.historyRetentionDays;
  const before = entries.length;
  if (days && days > 0) {
    const cutoff = Date.now() - days * DAY;
    for (let i = entries.length - 1; i >= 0; i--) if (entries[i].type !== 'bookmark' && entries[i].lastUsedAt < cutoff) entries.splice(i, 1);
  }
  cache = entries;
  const dirty = changed || entries.length !== before;
  if (dirty) revision++;
  if ((lazy && !dirty) || unreadable) return;
  const file = historyPath();
  const temp = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temp, JSON.stringify(entries, null, 2));
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.unlinkSync(temp); } catch {}
    console.error('Failed to save browser-search history:', error);
  }
}

// ─── Public API ──────────────────────────────────────────────────────

export const listEntries = () => load().slice();
export const getBrowserSearchRevision = () => (load(), revision);
export const pruneByRetentionNow = () => commit(load(), false, true);

export function resolveInput(rawInput: string): ResolvedInput | null {
  const resolved = resolveBrowserInput(rawInput);
  return resolved ? { type: resolved.type, url: resolved.url, host: resolved.host } : null;
}

export function getBrowserSearchStats() {
  const entries = load();
  const history: Record<string, number> = {};
  const bookmark: Record<string, number> = {};
  let historyEntries = 0;
  let bookmarkEntries = 0;
  for (const entry of entries) {
    if (entry.type === 'search') continue;
    const counts = entry.type === 'url' ? history : bookmark;
    if (entry.type === 'url') historyEntries++; else bookmarkEntries++;
    if (entry.sourceProfileId) counts[`${entry.source}:${entry.sourceProfileId}`] = (counts[`${entry.source}:${entry.sourceProfileId}`] || 0) + 1;
  }
  return { revision, totalEntries: entries.length, historyEntries, bookmarkEntries, profileCountsByKind: { history, bookmark } };
}

export function clearHistory(): void {
  load();
  // Clearing only memory would let the old history return on the next launch.
  if (unreadable) throw new Error('Browser history could not be read, so it was not cleared.');
  commit([], cache!.length > 0);
}

export function removeEntriesForProfile(profileSourceId: string): number {
  const [source, ...rest] = String(profileSourceId || '').trim().split(':');
  const profileId = rest.join(':');
  if (!source || !profileId) return 0;
  const entries = load();
  const next = entries.filter((e) => e.source !== source || (e.sourceProfileId !== profileId && e.sourceProfileId !== profileSourceId));
  if (next.length === entries.length) return 0;
  commit(next, true);
  return entries.length - next.length;
}

export function recordResolvedInput(rawInput: string, resolved: ResolvedInput): void {
  const query = String(rawInput || '').trim();
  if (!query) return;
  const entries = load();
  const key = `${resolved.type}:${(resolved.type === 'search' ? query : resolved.url).toLowerCase()}`;
  const existing = entries.find((e) => `${e.type}:${(e.type === 'search' ? e.query : e.url).toLowerCase()}` === key);
  if (existing) {
    existing.useCount++;
    existing.lastUsedAt = Date.now();
    if (resolved.type === 'url' && !existing.host) existing.host = resolved.host;
  } else {
    entries.push({ id: makeId(), type: resolved.type, query, url: resolved.url, host: resolved.host, lastUsedAt: Date.now(), useCount: 1, source: 'user' });
  }
  commit(entries, true);
}

function normalizeUrl(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    if (parsed.pathname === '/') parsed.pathname = '';
    return parsed.toString().replace(/\/$/, '').toLowerCase();
  } catch {
    return String(url || '').trim().replace(/\/$/, '').toLowerCase();
  }
}

/**
 * An imported profile entry for the input, so it reopens in that profile: a
 * bookmark titled exactly so, the same URL, or (for a bare, incomplete host) the same host.
 */
function profileEntryFor(rawInput: string): BrowserSearchEntry | null {
  const input = String(rawInput || '').trim();
  if (!input) return null;
  const profiled = load().filter((e) => e.type !== 'search' && e.sourceProfileId && PROFILE_APPS[e.source]);
  const bookmarks = profiled.filter((e) => e.type === 'bookmark' && e.query.toLowerCase() === input.toLowerCase());
  if (bookmarks.length) return best(bookmarks);
  const resolved = resolveInput(input);
  if (resolved?.type !== 'url' || !profiled.length) return null;
  const target = normalizeUrl(resolved.url);
  const exact = profiled.filter((e) => normalizeUrl(e.url) === target);
  if (exact.length) return best(exact);
  const host = stripWww(resolved.host);
  const bare = input.replace(/^https?:\/\//i, '');
  if (!host || /[/?#]/.test(bare) || stripWww(bare) === host) return null;
  const sameHost = profiled.filter((e) => stripWww(e.host) === host);
  return sameHost.length ? best(sameHost) : null;
}

async function openInProfile(entry: BrowserSearchEntry): Promise<void> {
  const appName = PROFILE_APPS[entry.source];
  try {
    const args = ['-a', appName!, entry.url];
    if (entry.sourceProfileId !== 'Default') args.push('--args', `--profile-directory=${entry.sourceProfileId}`);
    await execFileAsync('/usr/bin/open', args, { timeout: 5000 });
  } catch (error) {
    console.warn(`Failed to open ${entry.url} in ${appName} profile ${entry.sourceProfileId}; falling back to default browser.`, error);
    await shell.openExternal(entry.url);
  }
}

export async function openInDefaultBrowser(rawInput: string): Promise<{ ok: boolean; resolved: ResolvedInput | null }> {
  const entry = profileEntryFor(rawInput);
  if (entry) {
    void openInProfile(entry).catch((error) => console.error('Failed to open browser-search entry:', error));
    const entries = load();
    const existing = entries.find((e) => e.id === entry.id) || entries.find((e) => entryKey(e) === entryKey(entry));
    if (existing) { existing.useCount++; existing.lastUsedAt = Date.now(); }
    commit(entries, Boolean(existing));
    return { ok: true, resolved: { type: entry.type, url: entry.url, host: entry.host } };
  }
  const resolved = resolveInput(rawInput);
  if (!resolved) return { ok: false, resolved: null };
  // Do not await LaunchServices; the launcher would stay up for the whole dispatch.
  void shell.openExternal(resolved.url).catch((error) => console.error('Failed to open URL in default browser:', error));
  recordResolvedInput(rawInput, resolved);
  return { ok: true, resolved };
}

// ─── Browser profiles ────────────────────────────────────────────────

const CHROMIUM_ROOTS: Array<[BrowserSearchSource, string, string]> = [
  ['helium', 'Helium', 'net.imput.helium'], ['chrome', 'Google Chrome', 'Google/Chrome'], ['arc', 'Arc', 'Arc/User Data'],
  ['brave', 'Brave', 'BraveSoftware/Brave-Browser'], ['edge', 'Microsoft Edge', 'Microsoft Edge'], ['vivaldi', 'Vivaldi', 'Vivaldi'],
];

export function listImportableBrowserProfiles(): ImportableBrowserProfile[] {
  const out: ImportableBrowserProfile[] = [];
  for (const [browserId, browserName, dir] of CHROMIUM_ROOTS) {
    const root = path.join(os.homedir(), 'Library/Application Support', dir);
    let info: Record<string, any> = {};
    try { info = JSON.parse(fs.readFileSync(path.join(root, 'Local State'), 'utf-8'))?.profile?.info_cache || {}; } catch {}
    for (const profileId of new Set([...Object.keys(info), 'Default'])) {
      const dbPath = path.join(root, profileId, 'History');
      if (!isFile(dbPath)) continue;
      const bookmarksPath = path.join(root, profileId, 'Bookmarks');
      const name = typeof info[profileId]?.name === 'string' && info[profileId].name.trim() ? info[profileId].name.trim() : profileId.replace(/^Profile\s+(\d+)$/i, 'Profile $1');
      out.push({ id: `${browserId}:${profileId}`, browserId, browserName, profileId, profileName: name, dbPath, bookmarksPath: isFile(bookmarksPath) ? bookmarksPath : undefined, available: true });
    }
  }
  return out.sort((a, b) => a.browserName.localeCompare(b.browserName) || (a.profileId === 'Default' ? -1 : b.profileId === 'Default' ? 1 : a.profileName.localeCompare(b.profileName)));
}

export async function importFromBrowserProfile(profileSourceId: string): Promise<ImportResult> {
  const profile = listImportableBrowserProfiles().find((p) => p.id === profileSourceId);
  return profile ? importProfile(profile) : { imported: 0, skipped: 0, total: 0, reason: 'Browser profile history file not found' };
}

export async function refreshEnabledBrowserProfiles(): Promise<ImportResult & { refreshed: number }> {
  const settings = loadSettings().browserSearch;
  const ids = new Set(settings.enabled ? (settings.profiles?.length ? settings.profiles.map((p) => p.id) : settings.profileSourceIds) || [] : []);
  const profiles = ids.size ? listImportableBrowserProfiles().filter((p) => ids.has(p.id)) : [];
  const total = { imported: 0, skipped: 0, total: 0, refreshed: profiles.length };
  const reasons: string[] = [];
  for (const profile of profiles) {
    const result = await importProfile(profile);
    total.imported += result.imported;
    total.skipped += result.skipped;
    total.total += result.total;
    if (result.reason) reasons.push(`${profile.browserName} ${profile.profileName}: ${result.reason}`);
  }
  return { ...total, reason: !total.imported && reasons.length ? reasons.join('; ') : undefined };
}

/** Visits newer than `after` (ms), from a copy of the (likely locked) History database. */
async function readHistory(dbPath: string, after: number): Promise<Array<{ url: string; title: string; visitCount: number; lastVisit: number }>> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-bh-'));
  const copy = path.join(dir, 'History.copy');
  try {
    fs.copyFileSync(dbPath, copy);
    for (const ext of ['-wal', '-shm']) { try { if (isFile(dbPath + ext)) fs.copyFileSync(dbPath + ext, copy + ext); } catch {} }
    // last_visit_time is microseconds since 1601-01-01.
    const where = after > 0 ? `last_visit_time > ${Math.floor((after + CHROME_EPOCH_OFFSET_MS) * 1000)}` : 'last_visit_time > 0';
    const sql = `SELECT url, title, visit_count AS visitCount, last_visit_time AS lastVisitRaw\nFROM urls\nWHERE ${where}\nORDER BY last_visit_time DESC;`;
    const { stdout } = await execFileAsync('sqlite3', ['-json', copy, sql], { maxBuffer: 256 * 1024 * 1024, timeout: 60_000 });
    const rows = String(stdout || '').trim() ? JSON.parse(String(stdout)) : [];
    return (Array.isArray(rows) ? rows : []).map((raw: any) => {
      const url = String(raw?.url || '').trim();
      const lastVisit = Math.round(Number(raw?.lastVisitRaw) / 1000 - CHROME_EPOCH_OFFSET_MS);
      if (!/^https?:\/\//i.test(url) || !(Number(raw?.lastVisitRaw) > 0) || !(lastVisit > 0)) return null;
      return { url, title: typeof raw.title === 'string' ? raw.title.trim() : '', visitCount: Math.max(1, Math.floor(Number(raw.visitCount) || 1)), lastVisit };
    }).filter(Boolean) as any[];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Bookmarks in display order: bar, other, synced, then any other roots; folders joined with " - ". */
function readBookmarks(bookmarksPath?: string): Array<{ url: string; title: string; dateAdded: number; folder: string; order: number }> {
  if (!bookmarksPath || !isFile(bookmarksPath)) return [];
  const rows: ReturnType<typeof readBookmarks> = [];
  const walk = (node: any, folders: string[]): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach((child) => walk(child, folders));
    if (node.bookmark_bar || node.other || node.synced) {
      const keys = ['bookmark_bar', 'other', 'synced'].filter((k) => node[k]);
      return [...keys, ...Object.keys(node).filter((k) => !keys.includes(k))].forEach((k) => walk(node[k], []));
    }
    if (node.type === 'folder') {
      const name = String(node.name || '').replace(/\s+/g, ' ').trim().slice(0, 240);
      return walk(node.children, name ? [...folders, name] : folders);
    }
    if (node.type === 'url') {
      const url = String(node.url || '').trim();
      if (!/^https?:\/\//i.test(url)) return;
      const added = Number(node.date_added || 0);
      rows.push({ url, title: String(node.name || '').trim() || hostOf(url), dateAdded: (added > 0 && Math.round(added / 1000 - CHROME_EPOCH_OFFSET_MS)) || Date.now(), folder: folders.join(' - '), order: rows.length });
      return;
    }
    if (node.children) walk(node.children, folders);
    for (const value of Object.values(node)) if (value && typeof value === 'object' && value !== node.children) walk(value, folders);
  };
  try {
    walk(JSON.parse(fs.readFileSync(bookmarksPath, 'utf-8'))?.roots, []);
  } catch (error) {
    console.warn('Failed to read Chromium bookmarks:', error);
    return [];
  }
  return rows;
}

/**
 * Merge a profile's new visits (by URL; older profile-less entries are adopted)
 * and mirror its bookmarks exactly (removed bookmarks are dropped).
 */
async function importProfile(profile: ImportableBrowserProfile): Promise<ImportResult> {
  const { browserId: source, profileId, profileName } = profile;
  const entries = load();
  // A loop, not Math.max(...list): profiles can hold more visits than fit in an argument list.
  const newest = entries.reduce((max, e) => (e.type === 'url' && e.source === source && (e.sourceProfileId || '') === profileId ? Math.max(max, e.lastUsedAt) : max), 0);
  let rows: Awaited<ReturnType<typeof readHistory>>;
  try {
    rows = await readHistory(profile.dbPath, newest);
  } catch (error: any) {
    return { imported: 0, skipped: 0, total: 0, reason: error?.message || 'Failed to read history' };
  }
  const bookmarks = readBookmarks(profile.bookmarksPath);
  const byKey = new Map<string, BrowserSearchEntry>();
  for (const e of entries) if (!byKey.has(entryKey(e))) byKey.set(entryKey(e), e);
  let changed = false;
  let imported = 0;
  let skipped = 0;
  const update = <K extends keyof BrowserSearchEntry>(entry: BrowserSearchEntry, field: K, value: BrowserSearchEntry[K]) => {
    if (entry[field] !== value) { entry[field] = value; changed = true; }
  };

  for (const row of rows) {
    const host = hostOf(row.url);
    if (!host) { skipped++; continue; }
    const query = row.title || host;
    const existing = byKey.get(entryKey({ type: 'url', url: row.url, query, source, sourceProfileId: profileId })) || byKey.get(entryKey({ type: 'url', url: row.url, query, source }));
    if (existing) {
      update(existing, 'useCount', Math.max(existing.useCount, row.visitCount));
      if (row.lastVisit > existing.lastUsedAt) update(existing, 'lastUsedAt', row.lastVisit);
      update(existing, 'sourceProfileId', profileId);
      update(existing, 'sourceProfileName', profileName);
      byKey.set(entryKey(existing), existing);
      skipped++;
      continue;
    }
    const entry: BrowserSearchEntry = { id: makeId(), type: 'url', query, url: row.url, host, lastUsedAt: row.lastVisit, useCount: Math.max(1, row.visitCount), source, sourceProfileId: profileId, sourceProfileName: profileName };
    entries.push(entry);
    byKey.set(entryKey(entry), entry);
    imported++;
    changed = true;
  }

  const ownBookmark = (e: BrowserSearchEntry) => e.type === 'bookmark' && e.source === source && (e.sourceProfileId || '') === profileId;
  const existingBookmarks = new Map(entries.filter(ownBookmark).map((e) => [entryKey(e), e]));
  const seen = new Set<string>();
  for (const bookmark of bookmarks) {
    const host = hostOf(bookmark.url);
    if (!host) { skipped++; continue; }
    const query = bookmark.title || host;
    const key = entryKey({ type: 'bookmark', query, url: bookmark.url, source, sourceProfileId: profileId });
    seen.add(key);
    const existing = existingBookmarks.get(key);
    if (existing) {
      update(existing, 'query', query);
      update(existing, 'host', host);
      update(existing, 'lastUsedAt', bookmark.dateAdded || existing.lastUsedAt || Date.now());
      update(existing, 'useCount', 1);
      update(existing, 'sourceProfileName', profileName);
      update(existing, 'bookmarkFolder', bookmark.folder);
      update(existing, 'bookmarkOrder', bookmark.order);
      skipped++;
      continue;
    }
    entries.push({
      id: makeId(), type: 'bookmark', query, url: bookmark.url, host, lastUsedAt: bookmark.dateAdded || Date.now(), useCount: 1,
      source, sourceProfileId: profileId, sourceProfileName: profileName, bookmarkFolder: bookmark.folder, bookmarkOrder: bookmark.order,
    });
    imported++;
    changed = true;
  }
  for (let i = entries.length - 1; i >= 0; i--) {
    if (ownBookmark(entries[i]) && !seen.has(entryKey(entries[i]))) { entries.splice(i, 1); changed = true; }
  }

  commit(entries, changed, true);
  return { imported, skipped, total: rows.length + bookmarks.length };
}

// ─── Live search suggestions ─────────────────────────────────────────

const MAX_SUGGESTIONS = 30;

function fetchJson(url: string): Promise<any> {
  return new Promise((resolve) => {
    try {
      const req = https.get(url, { timeout: 1500 }, (res) => {
        if (res.statusCode !== 200) { res.resume(); return resolve(null); }
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => { try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8'))); } catch { resolve(null); } });
        res.on('error', () => resolve(null));
      });
      req.on('error', () => resolve(null));
      req.on('timeout', () => { try { req.destroy(); } catch {} resolve(null); });
    } catch {
      resolve(null);
    }
  });
}

const unique = (values: unknown[], max: number) =>
  [...new Map(values.map((v) => String(v || '').trim()).filter(Boolean).map((s) => [s.toLowerCase(), s])).values()].slice(0, max);

/** Suggestions for a query: Wikipedia or npm for those bangs, else Google (YouTube's dataset for YouTube). */
export async function fetchSearchSuggestions(rawInput: string, limit = MAX_SUGGESTIONS, provider?: { key?: string; host?: string; name?: string }): Promise<string[]> {
  const q = String(rawInput || '').trim();
  if (!q) return [];
  const max = Math.max(1, Math.min(MAX_SUGGESTIONS, Math.floor(Number(limit) || MAX_SUGGESTIONS)));
  const key = String(provider?.key || '').trim().toLowerCase().replace(/^!+/, '');
  const host = String(provider?.host || '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  const name = String(provider?.name || '').trim().toLowerCase();
  const query = encodeURIComponent(q);
  if (key === 'wiki' || key === 'w' || host.includes('wikipedia.org') || name.includes('wikipedia')) {
    const data = await fetchJson(`https://en.wikipedia.org/w/api.php?action=opensearch&format=json&limit=${max}&search=${query}`);
    const found = Array.isArray(data?.[1]) ? unique(data[1], max) : [];
    if (found.length) return found;
  }
  if (key === 'npm' || host.includes('npmjs.com') || name === 'npm') {
    const data = await fetchJson(`https://registry.npmjs.org/-/v1/search?size=${max}&text=${query}`);
    const found = unique((Array.isArray(data?.objects) ? data.objects : []).map((item: any) => item?.package?.name), max);
    if (found.length) return found;
  }
  const youtube = key === 'yt' || key === 'youtube' || host.includes('youtube.com') || name.includes('youtube');
  const data = await fetchJson(`https://suggestqueries.google.com/complete/search?client=firefox${youtube ? '&ds=yt' : ''}&q=${query}`);
  return Array.isArray(data) && Array.isArray(data[1]) ? unique(data[1], max) : [];
}
