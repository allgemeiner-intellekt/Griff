/**
 * Open browser tabs, reported by the Griff browser extension to a local HTTP
 * server (127.0.0.1:17373). Each configured profile posts snapshots of its
 * tabs and long-polls for commands (focus a tab). Tab URL changes are kept as
 * recent navigations until the durable history import catches up.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'http';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { shell } from 'electron';
import { PROFILE_APPS, type BrowserSearchEntry, type BrowserSearchSource } from './browser-search-history';
import { loadSettings, type BrowserProfileSetting } from './settings-store';

const PORT = 17373;
const NAVIGATION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NAVIGATION_LIMIT = 5000;
const CONNECTED_WINDOW_MS = 45_000;
const execFileAsync = promisify(execFile);

type Identity = { browserId: string; browserName: string; profileId: string; profileSourceId: string; profileName: string };
export interface BrowserTabEntry extends Identity {
  id: string;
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
type Navigation = Identity & { id: string; title: string; url: string; host: string; lastVisitedAt: number; visitCount: number };
type Command = { id: string; type: 'focus-tab'; windowId: string; tabId: string };
type CommandResult = { id: string; ok: boolean; error?: string };
type Connection = { profileSourceId: string; lastSeenAt: number; lastSnapshotAt: number; lastError?: string; tabCount: number };

const tabsById = new Map<string, BrowserTabEntry>();
let navigations = new Map<string, Navigation>();
const pendingCommands = new Map<string, Command[]>();
const pollers = new Map<string, Array<(command: Command | null) => void>>();
const resultWaiters = new Map<string, (result: CommandResult) => void>();
const connections = new Map<string, Connection>();
let server: Server | null = null;
let commandSequence = 0;

const clean = (value: unknown, max = 160) => String(value || '').trim().slice(0, max);
const cleanName = (value: unknown) => String(value || '').replace(/\s+/g, ' ').trim().slice(0, 240);
/** A "browser:profile" id, or '' when malformed. */
const cleanSourceId = (value: unknown) => { const id = clean(value); return id.includes(':') ? id : ''; };
const hostOf = (url: string) => { try { return new URL(url).host.toLowerCase(); } catch { return ''; } };
const navigationKey = (profileSourceId: string, url: string) => `${profileSourceId}:${url.toLowerCase()}`;
const nonNegativeInt = (value: unknown, min = 0) => { const n = Number(value); return Number.isFinite(n) && n >= min ? Math.floor(n) : 0; };
const compareIds = (a: string, b: string) => { const [x, y] = [Number(a), Number(b)]; return Number.isFinite(x) && Number.isFinite(y) && x !== y ? x - y : a.localeCompare(b); };

/** Most recently focused window first, then by browser, profile, window, and tab position. */
export const listBrowserTabs = () => [...tabsById.values()].sort((a, b) =>
  b.windowLastFocusedAt - a.windowLastFocusedAt || a.browserName.localeCompare(b.browserName) || a.profileName.localeCompare(b.profileName)
  || compareIds(a.windowId, b.windowId) || a.tabIndex - b.tabIndex || compareIds(a.tabId, b.tabId));

export function listBrowserProfileConnectionStatuses() {
  const tabCounts: Record<string, number> = {};
  for (const tab of tabsById.values()) tabCounts[tab.profileSourceId] = (tabCounts[tab.profileSourceId] || 0) + 1;
  const ensure = (id: string) => { if (!connections.has(id)) connections.set(id, { profileSourceId: id, lastSeenAt: 0, lastSnapshotAt: 0, tabCount: tabCounts[id] || 0 }); };
  try { for (const profile of loadSettings().browserSearch.profiles || []) if (profile?.id) ensure(profile.id); } catch {}
  for (const [id, count] of Object.entries(tabCounts)) { ensure(id); connections.get(id)!.tabCount = count; }
  return [...connections.values()].map((status) => ({
    ...status,
    tabCount: tabCounts[status.profileSourceId] ?? status.tabCount ?? 0,
    connected: Date.now() - status.lastSeenAt < CONNECTED_WINDOW_MS,
  }));
}

function pruneNavigations(): void {
  const cutoff = Date.now() - NAVIGATION_TTL_MS;
  for (const [key, nav] of navigations) if (nav.lastVisitedAt < cutoff) navigations.delete(key);
  if (navigations.size > NAVIGATION_LIMIT) navigations = new Map([...navigations].sort((a, b) => b[1].lastVisitedAt - a[1].lastVisitedAt).slice(0, NAVIGATION_LIMIT));
}

/** Recent tab navigations as history entries, newest first. */
export function listBrowserTabRecentNavigationEntries(): BrowserSearchEntry[] {
  pruneNavigations();
  return [...navigations.values()].sort((a, b) => b.lastVisitedAt - a.lastVisitedAt).map((nav) => ({
    id: nav.id, type: 'url', query: nav.title || nav.host || nav.url, url: nav.url, host: nav.host, lastUsedAt: nav.lastVisitedAt,
    useCount: Math.max(1, nav.visitCount), source: nav.browserId as BrowserSearchSource, sourceProfileId: nav.profileId, sourceProfileName: nav.profileName,
  }));
}

export const clearBrowserTabRecentNavigations = () => navigations.clear();

export function clearBrowserTabsForProfile(profileSourceId: string): number {
  const id = cleanSourceId(profileSourceId);
  if (!id) return 0;
  let removed = 0;
  for (const [key, tab] of tabsById) if (tab.profileSourceId === id) { tabsById.delete(key); removed++; }
  for (const [key, nav] of navigations) if (nav.profileSourceId === id) { navigations.delete(key); removed++; }
  pendingCommands.delete(id);
  pollers.delete(id);
  connections.delete(id);
  return removed;
}

/** Drop recent navigations the durable history now has. */
export function flushRecentNavigationsForHistoryEntries(entries: Array<{ source?: string; sourceProfileId?: string; url?: string }>): number {
  if (!Array.isArray(entries) || !navigations.size) return 0;
  let removed = 0;
  for (const entry of entries) {
    const source = String(entry?.source || '').trim();
    const profileId = String(entry?.sourceProfileId || '').trim();
    const url = String(entry?.url || '').trim();
    if (source && profileId && url && navigations.delete(navigationKey(`${source}:${profileId}`, url))) removed++;
  }
  return removed;
}

// ─── Profiles ────────────────────────────────────────────────────────

function configuredProfiles(): BrowserProfileSetting[] {
  try {
    const { profiles, profileSourceIds } = loadSettings().browserSearch;
    if (profiles?.length) return profiles.filter((p) => p?.id && p.profileId);
    return (profileSourceIds || []).map((raw, order) => {
      const id = cleanSourceId(raw);
      const [browserId, ...rest] = id.split(':');
      const profileId = rest.join(':');
      return browserId && profileId ? { id, browserId: browserId as BrowserSearchSource, browserName: browserId, profileId, detectedName: profileId, displayName: profileId, order } : null;
    }).filter(Boolean) as BrowserProfileSetting[];
  } catch {
    return [];
  }
}

/** The configured profile an extension reports as: exact id, the only profile, or a unique profile-id match. */
function resolveProfile(profileSourceId: string): BrowserProfileSetting | null {
  const id = cleanSourceId(profileSourceId);
  if (!id) return null;
  const profiles = configuredProfiles();
  const exact = profiles.find((p) => p.id === id);
  if (exact || profiles.length === 1) return exact || profiles[0];
  const reported = id.split(':').slice(1).join(':');
  const matches = reported ? profiles.filter((p) => p.profileId === reported) : [];
  return matches.length === 1 ? matches[0] : null;
}

function markConnection(profileSourceId: string, patch: Partial<Omit<Connection, 'profileSourceId'>>): void {
  const id = cleanSourceId(profileSourceId);
  if (!id) return;
  const existing = connections.get(id);
  connections.set(id, {
    profileSourceId: id,
    lastSeenAt: patch.lastSeenAt ?? existing?.lastSeenAt ?? 0,
    lastSnapshotAt: patch.lastSnapshotAt ?? existing?.lastSnapshotAt ?? 0,
    lastError: patch.lastError ?? existing?.lastError,
    tabCount: patch.tabCount ?? existing?.tabCount ?? 0,
  });
}

function identityOf(raw: any): Identity {
  if (!raw || typeof raw !== 'object') throw new Error('Payload must be an object');
  const browserId = clean(raw.browserId);
  const profileId = clean(raw.profileId || 'Default');
  const profileSourceId = cleanSourceId(raw.profileSourceId || `${browserId}:${profileId}`);
  if (!browserId || !profileId || !profileSourceId) throw new Error('Payload is missing browser/profile identifiers');
  return { browserId, browserName: cleanName(raw.browserName || browserId), profileId, profileSourceId, profileName: cleanName(raw.profileName || profileId) };
}

/** Replace a profile's tabs with a snapshot, recording URL and title changes as navigations. */
function applySnapshot(raw: any): void {
  const reported = identityOf(raw);
  const profile = resolveProfile(reported.profileSourceId);
  if (!profile) return void clearBrowserTabsForProfile(reported.profileSourceId);
  const identity: Identity = {
    browserId: profile.browserId, browserName: profile.browserName, profileId: profile.profileId, profileSourceId: profile.id,
    profileName: profile.displayName || profile.detectedName || profile.profileId,
  };
  const items = Array.isArray(raw.tabs) ? raw.tabs : [];
  const now = Date.now();
  markConnection(identity.profileSourceId, { lastSeenAt: now, lastSnapshotAt: now, lastError: undefined, tabCount: items.length });
  const previous = new Map<string, BrowserTabEntry>();
  for (const [key, tab] of tabsById) if (tab.profileSourceId === identity.profileSourceId) { previous.set(key, tab); tabsById.delete(key); }

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.url || '').trim();
    let protocol = '';
    try { protocol = new URL(url).protocol; } catch {}
    const windowId = clean(item.windowId);
    const tabId = clean(item.tabId);
    if ((protocol !== 'http:' && protocol !== 'https:') || !windowId || !tabId) continue;
    const host = hostOf(url);
    const favicon = String(item.favIconUrl || '').trim();
    const tab: BrowserTabEntry = {
      ...identity, id: `${identity.profileSourceId}:${windowId}:${tabId}`, windowId, windowOrdinal: nonNegativeInt(item.windowOrdinal, 1), tabId, tabIndex: nonNegativeInt(item.tabIndex),
      favIconUrl: /^(https?:|data:image\/)/i.test(favicon) ? favicon.slice(0, 2048) : '', title: cleanName(item.title || host || url), url, host,
      active: Boolean(item.active), windowLastFocusedAt: Number.isFinite(Number(item.windowLastFocusedAt)) ? Math.max(0, Number(item.windowLastFocusedAt)) : 0, updatedAt: now,
    };
    const before = previous.get(tab.id);
    const key = navigationKey(tab.profileSourceId, tab.url);
    const existing = navigations.get(key);
    const urlChanged = !before || before.url !== tab.url;
    if (urlChanged || before.title !== tab.title || !existing) {
      navigations.set(key, { ...identity, id: `tab-nav:${key}`, title: tab.title, url, host, lastVisitedAt: now, visitCount: existing ? existing.visitCount + (urlChanged ? 1 : 0) : 1 });
    }
    tabsById.set(tab.id, tab);
  }
  pruneNavigations();
}

// ─── Commands ────────────────────────────────────────────────────────

/** Queue a focus command for the profile's extension; resolves with its result or after 2 s. */
function sendFocus(profileSourceId: string, windowId: string, tabId: string): Promise<CommandResult> {
  const command: Command = { id: `focus-${Date.now()}-${++commandSequence}`, type: 'focus-tab', windowId, tabId };
  return new Promise((resolve) => {
    const timeout = setTimeout(() => {
      resultWaiters.delete(command.id);
      pendingCommands.set(profileSourceId, (pendingCommands.get(profileSourceId) || []).filter((c) => c.id !== command.id));
      resolve({ id: command.id, ok: false, error: 'Timed out waiting for browser extension' });
    }, 2000);
    resultWaiters.set(command.id, (result) => { clearTimeout(timeout); resolve(result); });
    const poller = pollers.get(profileSourceId)?.shift();
    if (poller) return poller(command);
    pendingCommands.set(profileSourceId, [...(pendingCommands.get(profileSourceId) || []), command].slice(-20));
  });
}

/** The best open tab for typed text: URL, host, and title matches, favoring active and fresh tabs. */
function findTab(rawInput: string): BrowserTabEntry | null {
  const input = String(rawInput || '').trim();
  if (input.length < 2) return null;
  const lower = input.toLowerCase();
  const stripped = lower.replace(/^https?:\/\//, '');
  let best: { tab: BrowserTabEntry; score: number } | null = null;
  for (const tab of tabsById.values()) {
    const url = (tab.url || tab.host).replace(/^https?:\/\//i, '').replace(/\/+$/, '').toLowerCase();
    const host = tab.host.toLowerCase();
    const title = tab.title.toLowerCase();
    const urlMatch = url.startsWith(stripped) || url.replace(/^www\./, '').startsWith(stripped) || (stripped.length >= 3 && url.includes(stripped));
    const hostMatch = host.startsWith(stripped) || host.replace(/^www\./, '').startsWith(stripped);
    const titleMatch = title.startsWith(lower) || (lower.length >= 3 && title.includes(lower));
    if (!urlMatch && !hostMatch && !titleMatch) continue;
    const score = (urlMatch ? 200 : 0) + (hostMatch ? 100 : 0) + (titleMatch ? 80 : 0) + (tab.active ? 100 : 0) + Math.max(0, 60 - (Date.now() - tab.updatedAt) / 1000);
    if (!best || score > best.score) best = { tab, score };
  }
  return best?.tab || null;
}

export async function focusBrowserTabForInput(rawInput: string): Promise<{ ok: boolean; url: string | null; tab: BrowserTabEntry | null; reason?: string }> {
  const tab = findTab(rawInput);
  if (!tab) return { ok: false, url: null, tab: null, reason: 'No open tab match' };
  try {
    const result = await sendFocus(tab.profileSourceId, tab.windowId, tab.tabId);
    return result.ok ? { ok: true, url: tab.url, tab } : { ok: false, url: tab.url, tab, reason: result.error || 'Failed to focus tab' };
  } catch (error: any) {
    return { ok: false, url: tab.url, tab, reason: error?.message || 'Failed to focus tab' };
  }
}

export async function focusBrowserTabTarget(payload: { profileSourceId: string; windowId: string | number; tabId: string | number }): Promise<{ ok: boolean; reason?: string }> {
  const profileSourceId = cleanSourceId(payload.profileSourceId);
  const windowId = clean(payload.windowId);
  const tabId = clean(payload.tabId);
  if (!profileSourceId || !windowId || !tabId) return { ok: false, reason: 'Missing tab target' };
  try {
    const result = await sendFocus(profileSourceId, windowId, tabId);
    return result.ok ? { ok: true } : { ok: false, reason: result.error || 'Failed to focus tab' };
  } catch (error: any) {
    return { ok: false, reason: error?.message || 'Failed to focus tab' };
  }
}

/** Open a URL in a Chromium profile (`open -a … --profile-directory`), else the default browser. */
export async function openUrlInProfile(url: string, profile: BrowserProfileSetting | null | undefined): Promise<void> {
  const target = String(url || '').trim();
  if (!target) return;
  const appName = profile ? PROFILE_APPS[profile.browserId] : '';
  if (!appName) return shell.openExternal(target);
  const args = ['-a', appName, target];
  if (profile?.profileId && profile.profileId !== 'Default') args.push('--args', `--profile-directory=${profile.profileId}`);
  try {
    await execFileAsync('/usr/bin/open', args, { timeout: 5000 });
  } catch {
    await shell.openExternal(target);
  }
}

// ─── Ingest server ───────────────────────────────────────────────────

const writeJson = (res: ServerResponse, status: number, payload: unknown) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
};

function readJson(req: IncomingMessage, maxBytes: number): Promise<any> {
  return new Promise((resolve, reject) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > maxBytes) { reject(new Error('Payload too large')); req.destroy(); }
    });
    req.on('end', () => { try { resolve(JSON.parse(body || '{}')); } catch { reject(new Error('Invalid JSON')); } });
    req.on('error', reject);
  });
}

/** Long poll: answer with a queued command, or hold up to 25 s for one. */
function pollCommands(req: IncomingMessage, res: ServerResponse, url: URL, onChanged?: () => void): void {
  const reported = cleanSourceId(url.searchParams.get('profileSourceId') || '');
  if (!reported) return writeJson(res, 400, { ok: false, error: 'missing_profile_source_id' });
  const profile = resolveProfile(reported);
  if (!profile) return writeJson(res, 200, { ok: true, command: null, disabled: true, profileSourceId: reported });
  const id = profile.id;
  const existing = connections.get(id);
  markConnection(id, { lastSeenAt: Date.now(), lastSnapshotAt: existing?.lastSnapshotAt || 0, lastError: undefined, tabCount: existing?.tabCount || 0 });
  if (!existing || Date.now() - existing.lastSeenAt >= CONNECTED_WINDOW_MS) onChanged?.();
  const queued = pendingCommands.get(id)?.shift();
  if (queued) return writeJson(res, 200, { ok: true, command: queued });

  let settled = false;
  const finish = (command: Command | null, respond: boolean) => {
    if (settled) return;
    settled = true;
    clearTimeout(timeout);
    pollers.set(id, (pollers.get(id) || []).filter((p) => p !== complete));
    if (respond) writeJson(res, 200, { ok: true, command });
  };
  const complete = (command: Command | null) => finish(command, true);
  const timeout = setTimeout(() => complete(null), 25000);
  req.on('close', () => finish(null, false));
  pollers.set(id, [...(pollers.get(id) || []), complete]);
}

export function startBrowserTabsDevServer(options: { onChanged?: () => void } = {}): Server {
  if (server) return server;
  const routes: Record<string, (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void> | void> = {
    'POST /browser-tabs/hello': async (req, res) => {
      const { profileSourceId } = identityOf(await readJson(req, 64 * 1024));
      const profile = resolveProfile(profileSourceId);
      if (!profile) {
        clearBrowserTabsForProfile(profileSourceId);
        return writeJson(res, 200, { ok: true, disabled: true, profileSourceId });
      }
      markConnection(profile.id, { lastSeenAt: Date.now(), lastSnapshotAt: connections.get(profile.id)?.lastSnapshotAt || 0, lastError: undefined, tabCount: connections.get(profile.id)?.tabCount || 0 });
      options.onChanged?.();
      writeJson(res, 200, { ok: true, profileSourceId: profile.id });
    },
    'GET /browser-tabs/commands': (req, res, url) => pollCommands(req, res, url, options.onChanged),
    'GET /browser-tabs/status': (_req, res) => writeJson(res, 200, { ok: true, profiles: listBrowserProfileConnectionStatuses() }),
    'POST /browser-tabs/command-result': async (req, res) => {
      const result = await readJson(req, 64 * 1024);
      const id = String(result?.id || '').trim();
      const waiter = id ? resultWaiters.get(id) : undefined;
      if (waiter) {
        resultWaiters.delete(id);
        waiter({ id, ok: Boolean(result.ok), error: typeof result.error === 'string' ? result.error : undefined });
      }
      writeJson(res, 200, { ok: true });
    },
    'POST /browser-tabs/snapshot': async (req, res) => {
      applySnapshot(await readJson(req, 512 * 1024));
      options.onChanged?.();
      writeJson(res, 200, { ok: true });
    },
  };
  server = createServer(async (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '86400');
    if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
    const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`);
    const route = routes[`${req.method} ${url.pathname}`];
    if (!route) return writeJson(res, 404, { ok: false, error: 'not_found' });
    try {
      await route(req, res, url);
    } catch (error: any) {
      writeJson(res, 400, { ok: false, error: error?.message || 'invalid_payload' });
    }
  });
  server.on('error', (error) => console.warn('Browser tabs dev server failed:', error));
  server.listen(PORT, '127.0.0.1', () => console.log(`[BrowserTabs] Dev ingest listening on http://127.0.0.1:${PORT}`));
  return server;
}
