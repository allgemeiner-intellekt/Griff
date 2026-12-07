/**
 * File search over the home folder: an in-memory index of names with a
 * prefix table, rebuilt periodically and patched from a recursive watcher,
 * plus Spotlight (mdfind) to fill in on macOS.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { normalizeFileSearchText, tokenizeFileSearchText } from '../shared/file-search-text';

export type IndexedFileSearchResult = {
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
};

export type FileSearchIndexStatus = {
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
};

type Entry = {
  path: string;
  name: string;
  parentPath: string;
  isDirectory: boolean;
  normalizedName: string;
  normalizedPath: string;
  compactName: string;
  tokens: string[];
  pathTokens: string[];
  deleted?: boolean;
};
type EntryInput = Pick<Entry, 'path' | 'name' | 'parentPath' | 'isDirectory'>;
type Index = { entries: Entry[]; byPrefix: Map<string, number[]>; byPath: Map<string, number>; builtAt: number };

const MAX_PREFIX_LENGTH = 12;
const MAX_INDEX_ENTRIES = 1_200_000;
const DEFAULT_MAX_RESULTS = 80;
const MAX_QUERY_RESULTS = 5_000;
/** Only the best results get timestamps (a stat each). */
const MAX_STAT_RESULTS = 240;
const MIN_REBUILD_GAP_MS = 45_000;
const WATCH_DEBOUNCE_MS = 500;
const MAX_SPOTLIGHT_CANDIDATES = 10_000;
const SPOTLIGHT_TIMEOUT_MS = 2_400;
/** The scan pauses briefly every so many folders to keep the main process responsive. */
const YIELD_EVERY_DIRECTORIES = 80;

/** Generated and dependency trees: skipped by the index, and a ranking penalty when Spotlight finds them. */
const NOISY_DIRECTORIES = new Set(['node_modules', 'dist', 'build', 'out', '.next', '.nuxt', '.turbo', '.cache', 'coverage', 'target', 'vendor',
  '__pycache__', '.venv', 'venv', 'tmp', 'temp', 'logs', 'log', 'deriveddata', '.terraform', '.pnpm-store', '.npm']);
const EXCLUDED_DIRECTORIES = ['.git', '.hg', '.svn'];
/** Home folders left out: system-heavy or media libraries. */
const EXCLUDED_TOP_LEVEL = ['.Trash', 'Library', 'Music', 'Pictures'];
/** Home folders macOS guards with a permission; indexed only once it is granted. */
const PROTECTED_TOP_LEVEL = ['Desktop', 'Documents', 'Downloads', 'Movies'];
const EXCLUDED_TOP_LEVEL_SET = new Set(EXCLUDED_TOP_LEVEL.map((n) => n.toLowerCase()));
const PROTECTED_TOP_LEVEL_SET = new Set(PROTECTED_TOP_LEVEL.map((n) => n.toLowerCase()));
const EXCLUDED_DIRECTORY_SET = new Set(EXCLUDED_DIRECTORIES);
const EXCLUDED_EXTENSIONS = new Set(['.tmp', '.temp', '.log', '.cache', '.crdownload', '.download']);

const execFileAsync = promisify(execFile);
const state = {
  index: null as Index | null,
  rebuild: null as Promise<void> | null,
  refreshTimer: null as NodeJS.Timeout | null,
  refreshIntervalMs: 8 * 60_000,
  home: '',
  roots: [] as string[],
  includeProtected: false,
  indexing: false,
  lastError: null as string | null,
  lastBuildStartedAt: 0,
  watcher: null as fs.FSWatcher | null,
  watchedHome: '',
  pendingWatch: new Set<string>(),
  watchTimer: null as NodeJS.Timeout | null,
};

const normalizeName = (value: string) => normalizeFileSearchText(value).replace(/[^\p{L}\p{N}\p{M}]+/gu, ' ').trim();
const normalizePath = (value: string) => String(value || '').normalize('NFKD').toLowerCase().replace(/\\/g, '/').trim();
const tildePath = (value: string) => (!state.home ? value : value === state.home ? '~' : value.startsWith(`${state.home}${path.sep}`) ? `~${value.slice(state.home.length)}` : value);
const withinHome = (candidate: string) => {
  const relative = path.relative(state.home, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};
const skipFile = (name: string) => !name.trim() || name.trim() === '.DS_Store' || EXCLUDED_EXTENSIONS.has(path.extname(name.trim()).toLowerCase());

/** Whether a path under home belongs in the index: no hidden, generated or excluded folder on the way. */
function indexable(candidate: string): boolean {
  if (!withinHome(candidate)) return false;
  const segments = path.relative(state.home, candidate).split(path.sep).filter(Boolean);
  if (!segments.length) return false;
  const top = segments[0].toLowerCase();
  if (EXCLUDED_TOP_LEVEL_SET.has(top) || (PROTECTED_TOP_LEVEL_SET.has(top) && !state.includeProtected)) return false;
  return segments.every((segment) => !segment.startsWith('.') && !EXCLUDED_DIRECTORY_SET.has(segment.toLowerCase()) && !NOISY_DIRECTORIES.has(segment.toLowerCase()));
}

function makeEntry(input: EntryInput): Entry | null {
  const normalizedName = normalizeName(input.name);
  const normalizedPath = normalizePath(input.path);
  if (!normalizedName || !normalizedPath) return null;
  return {
    ...input, normalizedName, normalizedPath, compactName: normalizedName.replace(/\s+/g, ''),
    tokens: tokenizeFileSearchText(input.name), pathTokens: tokenizeFileSearchText(input.path),
  };
}

/** Adds (or revives) an entry, keyed by prefixes of its name tokens, path tokens and compact name. */
function addEntry(index: Index, input: EntryInput): void {
  const existing = index.byPath.get(input.path);
  if (existing !== undefined && index.entries[existing]) {
    Object.assign(index.entries[existing], { deleted: false, isDirectory: input.isDirectory, parentPath: input.parentPath });
    return;
  }
  if (index.entries.length >= MAX_INDEX_ENTRIES) return;
  const entry = makeEntry(input);
  if (!entry) return;
  const id = index.entries.length;
  index.entries.push(entry);
  index.byPath.set(entry.path, id);
  const keys = new Set<string>();
  const prefixes = (tokens: string[], from: number) => {
    for (const token of tokens) for (let n = from; n <= Math.min(MAX_PREFIX_LENGTH, token.length); n++) keys.add(token.slice(0, n));
  };
  prefixes(entry.tokens, 1);
  prefixes(entry.pathTokens, 2);
  keys.add(entry.compactName.slice(0, MAX_PREFIX_LENGTH));
  for (const key of keys) {
    if (!key) continue;
    const bucket = index.byPrefix.get(key);
    if (bucket) bucket.push(id); else index.byPrefix.set(key, [id]);
  }
}

const realPath = (candidate: string) => fs.promises.realpath(candidate).catch(() => null);

/** Breadth-first walk of the home folder; symlinks are followed only within home, each real folder once. */
async function buildIndex(): Promise<Index> {
  const index: Index = { entries: [], byPrefix: new Map(), byPath: new Map(), builtAt: Date.now() };
  const queue: Array<{ scanPath: string; displayPath: string; resolved?: string }> = state.roots.map((root) => ({ scanPath: root, displayPath: root }));
  const visited = new Set<string>();
  for (let i = 0, scanned = 0; i < queue.length && index.entries.length < MAX_INDEX_ENTRIES; i++) {
    const { scanPath, displayPath, resolved } = queue[i];
    const real = resolved || (await realPath(scanPath)) || scanPath;
    if (!withinHome(real) || visited.has(real)) continue;
    visited.add(real);
    let dirents: fs.Dirent[];
    try { dirents = await fs.promises.readdir(scanPath, { withFileTypes: true }); } catch { continue; }
    for (const dirent of dirents) {
      const childScan = path.join(scanPath, dirent.name);
      const childPath = path.join(displayPath, dirent.name);
      let isDirectory = dirent.isDirectory();
      let isFile = dirent.isFile();
      let childResolved: string | undefined;
      if (dirent.isSymbolicLink()) {
        const target = await realPath(childScan);
        if (!target || !withinHome(target)) continue;
        const stats = await fs.promises.stat(childScan).catch(() => null);
        if (!stats) continue;
        [isDirectory, isFile, childResolved] = [stats.isDirectory(), stats.isFile(), target];
      }
      if (isDirectory) {
        if (!dirent.name.trim() || !indexable(childPath)) continue;
        addEntry(index, { path: childPath, name: dirent.name, parentPath: displayPath, isDirectory: true });
        queue.push({ scanPath: childScan, displayPath: childPath, resolved: childResolved });
      } else if (isFile && !skipFile(dirent.name)) {
        addEntry(index, { path: childPath, name: dirent.name, parentPath: displayPath, isDirectory: false });
      }
    }
    if (++scanned % YIELD_EVERY_DIRECTORIES === 0) await new Promise((resolve) => setTimeout(resolve, 6));
  }
  index.builtAt = Date.now();
  return index;
}

function isSubsequence(needle: string, haystack: string): boolean {
  let i = 0;
  for (let j = 0; j < haystack.length && i < needle.length; j++) if (haystack[j] === needle[i]) i++;
  return i === needle.length;
}

/** Name match score: each term must match somewhere; whole-query and short-name bonuses on top. */
function scoreEntry(entry: Entry, query: string, terms: string[]): number {
  if (!terms.length) return 0;
  let score = 0;
  for (const term of terms) {
    const termScore = entry.normalizedName === term ? 140
      : entry.normalizedName.startsWith(term) ? 118
        : entry.compactName.startsWith(term) ? 106
          : entry.tokens.includes(term) ? 102
            : entry.tokens.some((token) => token.startsWith(term)) ? 88
              : entry.normalizedName.includes(term) ? 70
                : entry.pathTokens.includes(term) ? 64
                  : entry.pathTokens.some((token) => token.startsWith(term)) ? 58
                    : entry.normalizedPath.includes(term) ? 48
                      : isSubsequence(term, entry.compactName) ? 44 : 0;
    if (!termScore) return 0;
    score += termScore;
  }
  if (entry.normalizedName === query) score += 240;
  else if (entry.normalizedName.startsWith(query)) score += 180;
  else if (entry.normalizedName.includes(query)) score += 122;
  score += entry.isDirectory ? -10 : 8;
  return score + Math.max(0, 20 - Math.max(0, entry.name.length - query.length));
}

function matchKind(entry: Entry, query: string, terms: string[]): string {
  if (entry.normalizedName === query) return 'exact';
  if (entry.normalizedName.startsWith(query)) return 'prefix';
  if (entry.compactName.startsWith(query.replace(/\s+/g, ''))) return 'compact-prefix';
  if (terms.some((term) => entry.tokens.some((token) => token.startsWith(term)))) return 'token-prefix';
  if (entry.normalizedName.includes(query)) return 'contains';
  if (terms.some((term) => entry.pathTokens.some((token) => token.startsWith(term)) || entry.normalizedPath.includes(term))) return 'path';
  return 'subsequence';
}

async function toResult(entry: EntryInput, score: number, kind: string, withStat: boolean): Promise<IndexedFileSearchResult> {
  const stats = withStat ? await fs.promises.stat(entry.path).catch(() => null) : null;
  const relative = path.relative(state.home, entry.path);
  const segments = (relative && !relative.startsWith('..') && !path.isAbsolute(relative) ? relative : entry.path).split(path.sep).filter(Boolean);
  return {
    path: entry.path, name: entry.name, parentPath: entry.parentPath, displayPath: tildePath(entry.parentPath), isDirectory: entry.isDirectory,
    score, matchKind: kind, depth: segments.length, homeRelativeDepth: segments.length, topLevelRoot: segments[0] || '',
    noisyPathSegmentCount: segments.filter((segment) => NOISY_DIRECTORIES.has(segment.toLowerCase())).length,
    mtimeMs: stats?.mtimeMs, birthtimeMs: stats?.birthtimeMs, atimeMs: stats?.atimeMs,
  };
}

/** Entries matching every term by prefix, via the shortest bucket. */
function candidateIds(index: Index, terms: string[]): number[] {
  const lists: number[][] = [];
  for (const term of terms) {
    const ids = index.byPrefix.get(term.slice(0, MAX_PREFIX_LENGTH));
    if (!ids?.length) return [];
    lists.push(ids);
  }
  if (lists.length === 1) return [...lists[0]];
  const [first, ...rest] = [...lists].sort((a, b) => a.length - b.length);
  const ids = new Set(first);
  for (const list of rest) {
    if (!ids.size) break;
    const allowed = new Set(list);
    for (const id of ids) if (!allowed.has(id)) ids.delete(id);
  }
  return [...ids];
}

function configure(homeDir?: string): void {
  const home = path.resolve(String(homeDir || state.home || '').trim() || os.homedir());
  if (state.home === home && state.roots.length) return;
  state.home = home;
  state.roots = fs.existsSync(home) ? [home] : [];
}

export function getFileSearchIndexStatus(): FileSearchIndexStatus {
  return {
    indexing: state.indexing,
    ready: Boolean(state.index),
    indexedEntryCount: state.index?.entries.length || 0,
    lastIndexedAt: state.index?.builtAt || null,
    homeDirectory: state.home,
    includeRoots: [...state.roots],
    excludedDirectoryNames: [...EXCLUDED_DIRECTORIES],
    excludedTopLevelDirectories: [...EXCLUDED_TOP_LEVEL],
    protectedTopLevelDirectories: [...PROTECTED_TOP_LEVEL],
    includeProtectedHomeRoots: state.includeProtected,
    lastError: state.lastError,
  };
}

export async function rebuildFileSearchIndex(reason = 'manual'): Promise<void> {
  configure();
  if (!state.roots.length) return;
  if (state.rebuild) return state.rebuild;
  if (Date.now() - state.lastBuildStartedAt < MIN_REBUILD_GAP_MS) return;
  state.lastBuildStartedAt = Date.now();
  state.rebuild = (async () => {
    state.indexing = true;
    try {
      state.index = await buildIndex();
      state.lastError = null;
      if (reason) console.log(`[FileIndex] Rebuilt (${reason}): ${state.index.entries.length} entries under ${state.home}`);
    } catch (error) {
      state.lastError = error instanceof Error ? error.message : String(error || 'Unknown indexing error');
      console.error('[FileIndex] Rebuild failed:', error);
    } finally {
      state.indexing = false;
      state.rebuild = null;
    }
  })();
  return state.rebuild;
}

export function requestFileSearchIndexRefresh(reason = 'manual'): void {
  if (!state.rebuild) void rebuildFileSearchIndex(reason);
}

// ─── Watching for changes between rebuilds ──────────────────────────

function startWatcher(): void {
  stopWatcher();
  if (!state.home) return;
  try {
    const home = state.home;
    state.watcher = fs.watch(home, { recursive: true, persistent: false }, (_event, filename) => {
      if (!filename) return;
      const changed = path.resolve(home, filename);
      if (!indexable(changed)) return;
      state.pendingWatch.add(changed);
      state.watchTimer ??= setTimeout(flushWatch, WATCH_DEBOUNCE_MS);
    });
    state.watchedHome = home;
    state.watcher.on('error', (error) => console.warn('[FileIndex] watcher error:', error));
    console.log(`[FileIndex] watcher started on ${home}`);
  } catch (error) {
    console.warn('[FileIndex] failed to start watcher:', error);
    state.watcher = null;
    state.watchedHome = '';
  }
}

function stopWatcher(): void {
  try { state.watcher?.close(); } catch {}
  state.watcher = null;
  state.watchedHome = '';
  if (state.watchTimer) clearTimeout(state.watchTimer);
  state.watchTimer = null;
  state.pendingWatch.clear();
}

function flushWatch(): void {
  state.watchTimer = null;
  // A rebuild in progress refreshes everything anyway; try again after it.
  if (state.rebuild) return void (state.watchTimer = setTimeout(flushWatch, WATCH_DEBOUNCE_MS * 2));
  if (!state.pendingWatch.size) return;
  const batch = [...state.pendingWatch];
  state.pendingWatch.clear();
  void applyChanges(batch);
}

/** Adds what appeared (walking new folders), and marks what disappeared, with its contents, as deleted. */
async function applyChanges(paths: string[]): Promise<void> {
  const index = state.index;
  if (!index) return;
  const stated = await Promise.all(paths.map(async (p) => ({ p, stats: await fs.promises.stat(p).catch(() => null) })));
  const removed: string[] = [];
  const newDirectories: string[] = [];
  for (const { p, stats } of stated) {
    if (!stats) { removed.push(p); continue; }
    const name = path.basename(p);
    if (stats.isDirectory()) {
      const id = index.byPath.get(p);
      if (id === undefined || index.entries[id]?.deleted) newDirectories.push(p);
      addEntry(index, { path: p, name, parentPath: path.dirname(p), isDirectory: true });
    } else if (stats.isFile() && !skipFile(name)) {
      addEntry(index, { path: p, name, parentPath: path.dirname(p), isDirectory: false });
    }
  }
  if (removed.length) {
    const prefixes = removed.map((p) => p + path.sep);
    const ids = new Set(removed.map((p) => index.byPath.get(p)).filter((id): id is number => id !== undefined));
    index.entries.forEach((entry, id) => { if (ids.has(id) || prefixes.some((prefix) => entry.path.startsWith(prefix))) entry.deleted = true; });
  }
  const walk = async (dir: string): Promise<void> => {
    const dirents = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [] as fs.Dirent[]);
    for (const dirent of dirents) {
      if (index.entries.length >= MAX_INDEX_ENTRIES) return;
      const child = path.join(dir, dirent.name);
      if (!indexable(child)) continue;
      if (dirent.isDirectory()) {
        addEntry(index, { path: child, name: dirent.name, parentPath: dir, isDirectory: true });
        await walk(child);
      } else if (dirent.isFile() && !skipFile(dirent.name)) {
        addEntry(index, { path: child, name: dirent.name, parentPath: dir, isDirectory: false });
      }
    }
  };
  for (const dir of newDirectories) {
    if (index.entries.length >= MAX_INDEX_ENTRIES) break;
    await walk(dir);
  }
}

export function startFileSearchIndexing(options?: { homeDir?: string; refreshIntervalMs?: number; includeProtectedHomeRoots?: boolean }): void {
  configure(options?.homeDir);
  if (typeof options?.refreshIntervalMs === 'number' && Number.isFinite(options.refreshIntervalMs)) state.refreshIntervalMs = Math.max(30_000, Math.floor(options.refreshIntervalMs));
  if (typeof options?.includeProtectedHomeRoots === 'boolean') state.includeProtected = options.includeProtectedHomeRoots;
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(() => requestFileSearchIndexRefresh('interval'), state.refreshIntervalMs);
  requestFileSearchIndexRefresh('startup');
  if (state.watchedHome !== state.home) startWatcher();
}

export function stopFileSearchIndexing(): void {
  if (state.refreshTimer) clearInterval(state.refreshTimer);
  state.refreshTimer = null;
  stopWatcher();
}

// ─── Searching ───────────────────────────────────────────────────────

/** Where a path-like query ("~/proj/x", "src/app") occurs in a path, or -1. */
function pathMatchIndex(candidate: string, raw: string, expanded: string): number {
  const at = normalizePath(candidate).indexOf(expanded);
  return at >= 0 ? at : normalizePath(tildePath(candidate)).indexOf(raw);
}
const pathScore = (candidate: string, matchIndex: number, expanded: string, base: number, endBonus: number) =>
  base - Math.min(420, matchIndex) + (normalizePath(candidate).endsWith(expanded) ? endBonus : 0) - Math.min(120, Math.floor(candidate.length / 4));

type Scored = { entry: EntryInput; score: number };
const byScore = (tieBreak: (a: Scored, b: Scored) => number) => (a: Scored, b: Scored) => (b.score - a.score) || tieBreak(a, b);
const shorterPathFirst = (a: Scored, b: Scored) => (a.entry.path.length - b.entry.path.length);

export async function searchIndexedFiles(rawQuery: string, options?: { limit?: number }): Promise<IndexedFileSearchResult[]> {
  const trimmed = String(rawQuery || '').trim();
  const pathLike = trimmed.includes('/') || trimmed.startsWith('~');
  const query = normalizeName(rawQuery);
  const terms = tokenizeFileSearchText(rawQuery);
  if (!pathLike && (!query || !terms.length)) return [];
  const limit = Math.max(1, Math.min(MAX_QUERY_RESULTS, Number(options?.limit) || DEFAULT_MAX_RESULTS));
  if (!state.index && !state.rebuild) requestFileSearchIndexRefresh('query-bootstrap');

  const raw = pathLike ? normalizePath(trimmed) : '';
  const expanded = pathLike && trimmed.startsWith('~') && state.home ? normalizePath(`${state.home}${trimmed.slice(1)}`) : raw;
  const toResults = (scored: Scored[], kind: (entry: EntryInput) => string, offset = 0) =>
    Promise.all(scored.map(({ entry, score }, i) => toResult(entry, score, kind(entry), offset + i < MAX_STAT_RESULTS)));

  let results: IndexedFileSearchResult[] = [];
  const index = state.index;
  if (index && (!pathLike || raw)) {
    const scored: Scored[] = [];
    if (pathLike) {
      for (const entry of index.entries) {
        if (entry.deleted) continue;
        const at = pathMatchIndex(entry.path, raw, expanded);
        if (at >= 0) scored.push({ entry, score: pathScore(entry.path, at, expanded, 1000, 180) + (entry.isDirectory ? -10 : 12) });
      }
      scored.sort(byScore((a, b) => shorterPathFirst(a, b) || a.entry.name.localeCompare(b.entry.name)));
      results = await toResults(scored.slice(0, limit), () => 'path');
    } else {
      for (const id of candidateIds(index, terms)) {
        const entry = index.entries[id];
        const score = entry && !entry.deleted ? scoreEntry(entry, query, terms) : 0;
        if (score > 0) scored.push({ entry, score });
      }
      scored.sort(byScore((a, b) => a.entry.name.localeCompare(b.entry.name)));
      results = await toResults(scored.slice(0, limit), (entry) => matchKind(entry as Entry, query, terms));
    }
  }
  if (process.platform !== 'darwin' || !state.home || results.length >= limit) return results;

  // Spotlight fills in what the index lacks (it may not have finished, or skipped a folder).
  const spotlightTerm = (pathLike
    ? path.posix.basename(trimmed.replace(/\\/g, '/').replace(/^~\//, '').replace(/^~$/, '').replace(/\/+$/, '') || '.')
    : trimmed).trim();
  if (!spotlightTerm || spotlightTerm === '.') return results;
  let stdout = '';
  try {
    stdout = String((await execFileAsync('/usr/bin/mdfind', ['-onlyin', state.home, '-name', spotlightTerm], { maxBuffer: 16 * 1024 * 1024, timeout: SPOTLIGHT_TIMEOUT_MS })).stdout || '');
  } catch (error: any) {
    stdout = String(error?.stdout || '');
  }
  const seen = new Set(results.map((r) => r.path));
  const found: Scored[] = [];
  const candidateLimit = Math.min(MAX_SPOTLIGHT_CANDIDATES, Math.max(320, limit * 8));
  for (const line of stdout.split(/\r?\n/)) {
    if (found.length >= candidateLimit) break;
    if (!line.trim()) continue;
    const candidate = path.resolve(line.trim());
    const name = path.basename(candidate);
    if (seen.has(candidate) || !indexable(candidate) || !name || skipFile(name)) continue;
    let score: number;
    if (pathLike) {
      const at = pathMatchIndex(candidate, raw, expanded);
      if (at < 0 || !raw) continue;
      score = pathScore(candidate, at, expanded, 960, 140);
    } else {
      const entry = makeEntry({ path: candidate, name, parentPath: path.dirname(candidate), isDirectory: false });
      const matched = entry ? scoreEntry(entry, query, terms) : 0;
      if (matched <= 0) continue;
      // Slightly behind index results that rank the same.
      score = matched - 5;
    }
    seen.add(candidate);
    found.push({ entry: { path: candidate, name, parentPath: path.dirname(candidate), isDirectory: false }, score });
  }
  found.sort(byScore((a, b) => shorterPathFirst(a, b) || a.entry.path.localeCompare(b.entry.path)));
  return [...results, ...(await toResults(found.slice(0, limit - results.length), () => (pathLike ? 'path' : 'contains'), results.length))];
}
