// Browser search, configured browser profiles, and open tabs.
import { ipcMain } from 'electron';
import { loadSettings, saveSettings, type AppSettings, type BrowserProfileFilterKind, type BrowserProfileSetting } from './settings-store';
import * as history from './browser-search-history';
import * as tabs from './browser-tabs';
import { broadcast } from './launcher';

const historyChanged = () => broadcast('browser-search-history-changed');
const tabsChanged = () => broadcast('browser-tabs-changed');
const settingsChanged = (settings: AppSettings) => broadcast('settings-updated', settings);

/** Run an import/refresh and notify renderers when the history changed. */
async function trackingHistory<T>(run: () => Promise<T>): Promise<T> {
  const before = history.getBrowserSearchRevision();
  const result = await run();
  if (history.getBrowserSearchRevision() !== before) {
    tabs.flushRecentNavigationsForHistoryEntries(history.listEntries());
    historyChanged();
    tabsChanged();
  }
  return result;
}

let refreshInFlight = false;
let lastRefreshAt = 0;
async function refreshProfiles(reason: string, minIntervalMs = 0): Promise<void> {
  if (refreshInFlight || (minIntervalMs > 0 && Date.now() - lastRefreshAt < minIntervalMs)) return;
  refreshInFlight = true;
  lastRefreshAt = Date.now();
  try {
    await trackingHistory(() => history.refreshEnabledBrowserProfiles());
  } catch (error) {
    console.warn(`Browser profile refresh failed (${reason}):`, error);
  } finally {
    refreshInFlight = false;
  }
}

function configuredProfiles(): BrowserProfileSetting[] {
  const detected = new Map(history.listImportableBrowserProfiles().map((profile) => [profile.id, profile]));
  return (loadSettings().browserSearch.profiles || [])
    .filter((profile) => profile?.id && profile.browserId && profile.profileId)
    .map((profile) => {
      const found = detected.get(profile.id);
      const detectedName = found?.profileName || profile.detectedName || profile.profileId;
      return { ...profile, browserName: found?.browserName || profile.browserName, detectedName, displayName: profile.displayName || detectedName };
    })
    .sort((a, b) => a.order - b.order || a.browserName.localeCompare(b.browserName) || a.displayName.localeCompare(b.displayName))
    .map((profile, order) => ({ ...profile, order }));
}

function saveProfiles(profiles: BrowserProfileSetting[], profileFilters?: AppSettings['browserSearch']['profileFilters']): BrowserProfileSetting[] {
  const current = loadSettings().browserSearch;
  settingsChanged(saveSettings({
    browserSearch: {
      ...current,
      profiles: profiles.map((profile, order) => ({ ...profile, order })),
      profileSourceIds: profiles.map((profile) => profile.id),
      profileFilters: profileFilters ?? current.profileFilters ?? {},
    },
  } as Partial<AppSettings>));
  return configuredProfiles();
}

type OpenEvent = { altKey?: boolean; numberKey?: string | number | null } | null | undefined;

/**
 * Which profile opens a URL: the profile it came from (or the first), or with
 * ⌥ the next profile, and with ⌥+digit the profile at that position.
 */
function resolveOpenProfile(event: OpenEvent, sourceProfileId?: string | null): BrowserProfileSetting | null {
  const ordered = configuredProfiles();
  if (!ordered.length) return null;
  const key = String(sourceProfileId || '').trim();
  const source = key ? ordered.find((p) => p.id === key || `${p.browserId}:${p.profileId}` === key || p.profileId === key) || null : null;
  if (!event?.altKey) return source || ordered[0];
  const numberKey = event.numberKey == null ? '' : String(event.numberKey);
  if (!numberKey) return source ? (ordered[0].id !== source.id ? ordered[0] : ordered[1] ?? source) : ordered[1] ?? ordered[0];
  const index = Number(numberKey);
  if (!Number.isFinite(index)) return ordered[1] ?? ordered[0];
  return ordered[Math.trunc(index) + 1] ?? ordered[ordered.length - 1];
}

async function openWithProfile(url: string, options?: any) {
  const profile = resolveOpenProfile(options?.event, typeof options?.sourceProfileId === 'string' ? options.sourceProfileId : null);
  try {
    await tabs.openUrlInProfile(url, profile);
    return { ok: true, profile };
  } catch (error) {
    console.warn('Failed to open URL with browser profile:', error);
    return { ok: false, profile };
  }
}

export function registerBrowserIpc(): void {
  const handle = (channel: string, fn: (...args: any[]) => unknown) => ipcMain.handle(channel, (_event, ...args) => fn(...args));
  handle('browser-search:open', async (input: string) => {
    const result = await history.openInDefaultBrowser(String(input || ''));
    if (result.ok) historyChanged();
    return { ok: result.ok, type: result.resolved?.type ?? null, url: result.resolved?.url ?? null };
  });
  handle('browser-search:open-profile', async (input: string, options?: any) => {
    const resolved = history.resolveInput(String(input || ''));
    if (!resolved) return { ok: false, type: null, url: null, profile: null };
    const result = await openWithProfile(resolved.url, options);
    if (result.ok) {
      history.recordResolvedInput(String(input || '').trim(), resolved);
      historyChanged();
    }
    return { ...result, type: resolved.type, url: resolved.url };
  });
  handle('browser-search:revision', () => history.getBrowserSearchRevision());
  handle('browser-search:stats', () => history.getBrowserSearchStats());
  handle('browser-search:list-entries', () => {
    // Recent tab navigations not yet in the durable history fill the gap.
    const entries = history.listEntries();
    const key = (e: { source: string; sourceProfileId?: string; url: string }) => `${e.source}:${e.sourceProfileId}:${e.url.toLowerCase()}`;
    const durable = new Set(entries.filter((e) => e.type === 'url' && e.sourceProfileId).map(key));
    const recent = tabs.listBrowserTabRecentNavigationEntries().filter((e) => !e.sourceProfileId || !durable.has(key(e)));
    return { revision: history.getBrowserSearchRevision(), entries: [...entries, ...recent] };
  });
  handle('browser-search:suggest-many', (input: string, limit?: number, provider?: any) => history.fetchSearchSuggestions(String(input || ''), limit, provider));
  handle('web-search:list-bangs', () => require('./web-search-bangs').listWebSearchBangs());
  handle('browser-search:clear-history', () => {
    history.clearHistory();
    tabs.clearBrowserTabRecentNavigations();
    historyChanged();
    tabsChanged();
    return true;
  });
  handle('browser-search:list-profiles', () => history.listImportableBrowserProfiles().map(({ id, browserId, browserName, profileId, profileName, available }) =>
    ({ id, browserId, browserName, profileId, profileName, available })));
  handle('browser-search:import-profile', (id: string) => trackingHistory(() => history.importFromBrowserProfile(String(id || ''))));
  handle('browserProfiles:statuses', () => tabs.listBrowserProfileConnectionStatuses());
  handle('browserProfiles:add', (profileSourceId: string) => {
    const id = String(profileSourceId || '').trim();
    const current = configuredProfiles();
    const detected = history.listImportableBrowserProfiles().find((profile) => profile.id === id);
    const [browserId, ...rest] = id.split(':');
    const profileId = rest.join(':');
    if (!id || current.some((profile) => profile.id === id) || (!detected && (!browserId || !profileId))) return current;
    const name = detected?.profileName || profileId;
    return saveProfiles([...current, {
      id: detected?.id || id, browserId: (detected?.browserId || browserId) as any, browserName: detected?.browserName || browserId,
      profileId: detected?.profileId || profileId, detectedName: name, displayName: name, order: current.length,
    }]);
  });
  handle('browserProfiles:remove', (profileSourceId: string) => {
    const id = String(profileSourceId || '').trim();
    if (!id) return { ok: false, profiles: configuredProfiles(), removedEntries: 0, removedTabs: 0 };
    const filters = { ...(loadSettings().browserSearch.profileFilters || {}) };
    for (const kind of ['open-tab', 'bookmark', 'history'] as BrowserProfileFilterKind[]) {
      if (Array.isArray(filters[kind])) filters[kind] = filters[kind]!.filter((value) => value !== id);
    }
    const profiles = saveProfiles(configuredProfiles().filter((profile) => profile.id !== id), filters);
    const removedEntries = history.removeEntriesForProfile(id);
    const removedTabs = tabs.clearBrowserTabsForProfile(id);
    historyChanged();
    tabsChanged();
    return { ok: true, profiles, removedEntries, removedTabs };
  });
  handle('browser-tabs:list', () => tabs.listBrowserTabs());
  handle('browser-tabs:open-url-profile', async (url: string, options?: any) => ({ ...(await openWithProfile(String(url || ''), options)), url: String(url || '') }));
  handle('browser-tabs:focus', async (input: string) => {
    const { ok, url, tab, reason } = await tabs.focusBrowserTabForInput(String(input || ''));
    return { ok, url, tab, reason };
  });
  handle('browser-tabs:focus-target', (input: any) => tabs.focusBrowserTabTarget({
    profileSourceId: String(input?.profileSourceId || ''), windowId: input?.windowId ?? '', tabId: input?.tabId ?? '',
  }));

  // Drop out-of-retention entries now, then keep enabled profiles fresh.
  try { history.pruneByRetentionNow(); } catch {}
  try {
    tabs.startBrowserTabsDevServer({ onChanged: tabsChanged });
  } catch (error) {
    console.warn('Failed to start browser tabs ingest server:', error);
  }
  setTimeout(() => void refreshProfiles('startup'), 10_000);
  setInterval(() => void refreshProfiles('periodic', 60_000), 5 * 60 * 1000);
}
