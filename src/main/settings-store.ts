/**
 * Settings persistence.
 *
 * settings.json (synced, relocatable to a cloud folder) holds everything except
 * NEVER_SYNC keys, which live in settings.local.json in userData. Keys this
 * version does not know (left by removed features) round-trip untouched.
 * AI keys live in the safe-storage vault, never in plain text on disk.
 */
import { removeRetiredCommandHotkeys } from '../shared/retired-commands';
import { DEFAULT_OPENAI_MODEL, normalizeAIModelSettings } from '../shared/ai-models';
import { app } from 'electron';
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { getNativeBinaryPath } from './native-binary';
import { getSecret, setSecret } from './safe-storage';

const SENSITIVE_AI_KEYS = [
  'openaiApiKey', 'anthropicApiKey', 'geminiApiKey', 'elevenlabsApiKey', 'mistralApiKey', 'supermemoryApiKey', 'lmStudioApiKey', 'openaiCompatibleApiKey',
] as const;
type SensitiveAIKey = (typeof SENSITIVE_AI_KEYS)[number];
const vaultKey = (field: SensitiveAIKey) => `ai.${field}`;

/** Includes retired providers' fields so their stored values stay intact. */
export interface AISettings extends Record<SensitiveAIKey, string> {
  provider: 'openai' | 'anthropic' | 'gemini' | 'ollama' | 'openai-compatible' | 'lm-studio';
  supermemoryClient: string;
  supermemoryBaseUrl: string;
  supermemoryLocalMode: boolean;
  ollamaBaseUrl: string;
  defaultModel: string;
  enabled: boolean;
  llmEnabled: boolean;
  openaiCompatibleAppendV1: boolean;
  openaiCompatibleBaseUrl: string;
  openaiCompatibleModel: string;
  lmStudioBaseUrl: string;
  lmStudioModel: string;
}

export type HyperKeySourceKey = 'caps-lock' | 'left-control' | 'left-shift' | 'left-option' | 'left-command' | 'right-control' | 'right-shift' | 'right-option' | 'right-command';
export type HyperKeyCapsLockTapBehavior = 'escape' | 'nothing' | 'toggle';
export interface HyperKeySettings { enabled: boolean; sourceKey: HyperKeySourceKey; capsLockTapBehavior: HyperKeyCapsLockTapBehavior }

export type BrowserSearchSource = 'user' | 'helium' | 'chrome' | 'arc' | 'brave' | 'edge' | 'vivaldi' | 'safari' | 'firefox';
export type BrowserSearchResultKind = 'open-tab' | 'bookmark' | 'history';
export type BrowserProfileFilterKind = BrowserSearchResultKind;
export type BrowserProfileFilters = Partial<Record<BrowserProfileFilterKind, string[]>>;
export interface BrowserProfileSetting { id: string; browserId: BrowserSearchSource; browserName: string; profileId: string; detectedName: string; displayName: string; order: number }
export interface RootSearchRankingInputHistorySetting { useCount: number; lastUsedAt: number; score: number }
export interface RootSearchRankingSetting { useCount: number; lastUsedAt: number; frecencyScore: number; inputHistory: Record<string, RootSearchRankingInputHistorySetting> }
interface BrowserSearchNicknameSetting { source: string; sourceProfileId?: string; url: string; nickname: string }
interface WebSearchBangUsageSetting { useCount: number; lastUsedAt: number; frecencyScore: number }
interface WebSearchBangCustomProviderSetting { key: string; aliases: string[]; name: string; host: string; template: string }

export interface BrowserSearchSettings {
  /** Off: ⌘Enter does not search the browser and ghost-text completion is suppressed. */
  enabled: boolean;
  /** The alpha Chromium profile/root-result integration. */
  alphaChromiumRootSearchEnabled: boolean;
  /** Prune history older than N days; null keeps everything. */
  historyRetentionDays: number | null;
  profileSourceIds: string[];
  /** Ordered Chromium profiles for search and profile-aware opens. */
  profiles: BrowserProfileSetting[];
  /** Per-category profile filters; a missing category means all profiles. */
  profileFilters: BrowserProfileFilters;
  resultLimitPerGroup: number;
  resultGroups: Array<{ kind: BrowserSearchResultKind; limit: number }>;
  nicknames: BrowserSearchNicknameSetting[];
  webSearchDefaultBangKey: string;
  webSearchBangOverrides: Array<{ key: string; aliases: string[] }>;
  webSearchBangUsage: Record<string, WebSearchBangUsageSetting>;
  webSearchDisabledBangKeys: string[];
  webSearchBangCustomProviders: WebSearchBangCustomProviderSetting[];
  webSearchShowHiddenBangs?: boolean;
  webSearchSuggestionsEnabled: boolean;
}

const LANGUAGES = ['system', 'en', 'zh-Hans', 'zh-Hant', 'ja', 'ko', 'fr', 'de', 'es', 'ru', 'it'] as const;
const FONT_SIZES = ['extra-small', 'small', 'medium', 'large', 'extra-large'] as const;

export interface AppSettings {
  globalShortcut: string;
  openAtLogin: boolean;
  disabledCommands: string[];
  enabledCommands: string[];
  searchApplicationsScope: string[];
  scriptCommandFolders: string[];
  commandHotkeys: Record<string, string>;
  commandAliases: Record<string, string>;
  pinnedCommands: string[];
  pinnedFiles: string[];
  recentCommands: string[];
  recentCommandLaunchCounts: Record<string, number>;
  hasSeenOnboarding: boolean;
  fileSearchProtectedRootsEnabled: boolean;
  disableFileSearchResults: boolean;
  showMenuBarIcon: boolean;
  ai: AISettings;
  commandMetadata?: Record<string, { subtitle?: string }>;
  appLanguage: (typeof LANGUAGES)[number];
  fontSize: (typeof FONT_SIZES)[number];
  uiStyle: 'default' | 'glassy';
  baseColor: string;
  launcherBackgroundImagePath: string;
  launcherBackgroundImageEverywhere: boolean;
  launcherBackgroundImageBlurPercent: number;
  launcherBackgroundImageOpacityPercent: number;
  hyperKey: HyperKeySettings;
  launcherViewMode: 'expanded' | 'compact';
  navigationStyle: 'vim' | 'macos';
  /** Prune clipboard items older than N days; null keeps everything. */
  clipboardHistoryRetentionDays: number | null;
  /** Copies made while one of these apps is frontmost are not recorded. */
  clipboardAppBlacklist: string[];
  emojiPickerEnabled: boolean;
  emojiPickerTriggerPrefix: string;
  /** Apps with their own emoji pickers (Slack, Telegram, …). */
  emojiPickerExcludedAppBundleIds: string[];
  browserSearch: BrowserSearchSettings;
  rootSearchRanking: Record<string, RootSearchRankingSetting>;
  rootSearchAutocompleteEnabled: boolean;
  /** Seconds after closing before reopening returns to root search; 0 always resets. */
  popToRootSearchTimeoutSeconds: number;
  autoQuitApps: { bundleId: string; appName: string; appPath: string; timeoutSeconds: number }[];
  autoQuitDefaultTimeoutSeconds: number;
}

const DEFAULT_AI: AISettings = {
  provider: 'openai', openaiApiKey: '', anthropicApiKey: '', geminiApiKey: '', elevenlabsApiKey: '', mistralApiKey: '', supermemoryApiKey: '',
  supermemoryClient: '', supermemoryBaseUrl: 'https://api.supermemory.ai', supermemoryLocalMode: false, ollamaBaseUrl: 'http://localhost:11434',
  defaultModel: DEFAULT_OPENAI_MODEL, enabled: true, llmEnabled: true, openaiCompatibleAppendV1: true, openaiCompatibleBaseUrl: '', openaiCompatibleApiKey: '',
  openaiCompatibleModel: '', lmStudioBaseUrl: 'http://127.0.0.1:1234/v1', lmStudioModel: '', lmStudioApiKey: '',
};

const DEFAULT_BROWSER_SEARCH: BrowserSearchSettings = {
  enabled: true, alphaChromiumRootSearchEnabled: false, historyRetentionDays: 90, profileSourceIds: [], profiles: [], profileFilters: {}, resultLimitPerGroup: 2,
  resultGroups: [{ kind: 'bookmark', limit: 2 }, { kind: 'open-tab', limit: 2 }, { kind: 'history', limit: 2 }], nicknames: [], webSearchDefaultBangKey: 'g',
  webSearchBangOverrides: [], webSearchBangUsage: {}, webSearchDisabledBangKeys: [], webSearchBangCustomProviders: [], webSearchShowHiddenBangs: false,
  webSearchSuggestionsEnabled: true,
};

const wm = (keys: string) => Object.fromEntries(keys.trim().split(/\s+/).map((pair) => {
  const at = pair.indexOf('=');
  return [`system-window-management-${pair.slice(0, at)}`, `Control+Alt+${pair.slice(at + 1)}`];
}));

const DEFAULT_SETTINGS: AppSettings = {
  globalShortcut: 'Alt+Space',
  openAtLogin: false,
  disabledCommands: [],
  enabledCommands: [],
  searchApplicationsScope: ['/Applications', '/Applications/Utilities', '/System/Applications', '/System/Applications/Utilities',
    '/System/Library/CoreServices/Applications', path.join(process.env.HOME || '', 'Applications')],
  scriptCommandFolders: [],
  commandHotkeys: wm(`left=Left right=Right top=Up bottom=Down top-left=U top-right=I bottom-left=J bottom-right=K first-third=D center-third=F
    last-third=G first-two-thirds=E center-two-thirds=R last-two-thirds=T center=C fill=Return increase-size-10== decrease-size-10=-`),
  commandAliases: {},
  pinnedCommands: ['system-open-settings'],
  pinnedFiles: [],
  recentCommands: [],
  recentCommandLaunchCounts: {},
  hasSeenOnboarding: false,
  fileSearchProtectedRootsEnabled: false,
  disableFileSearchResults: false,
  showMenuBarIcon: true,
  ai: DEFAULT_AI,
  appLanguage: 'system',
  fontSize: 'medium',
  uiStyle: 'glassy',
  baseColor: '#101113',
  launcherBackgroundImagePath: '',
  launcherBackgroundImageEverywhere: false,
  launcherBackgroundImageBlurPercent: 25,
  launcherBackgroundImageOpacityPercent: 45,
  hyperKey: { enabled: false, sourceKey: 'caps-lock', capsLockTapBehavior: 'nothing' },
  launcherViewMode: 'expanded',
  navigationStyle: 'vim',
  clipboardHistoryRetentionDays: null,
  clipboardAppBlacklist: [],
  emojiPickerEnabled: true,
  emojiPickerTriggerPrefix: ':',
  emojiPickerExcludedAppBundleIds: [],
  browserSearch: DEFAULT_BROWSER_SEARCH,
  rootSearchRanking: {},
  rootSearchAutocompleteEnabled: true,
  popToRootSearchTimeoutSeconds: 90,
  autoQuitApps: [],
  autoQuitDefaultTimeoutSeconds: 180,
};

// ─── Normalization ───────────────────────────────────────────────────

const isObject = (value: any): value is Record<string, any> => !!value && typeof value === 'object' && !Array.isArray(value);
const bool = (value: any, fallback: boolean) => (typeof value === 'boolean' ? value : value === 'true' ? true : value === 'false' ? false : fallback);
const trimmedList = (value: any, fallback: string[]) => (Array.isArray(value) ? value.map((v) => String(v || '').trim()).filter(Boolean) : fallback);
const uniqueList = (value: any) => [...new Set(trimmedList(value, []))];
const allowedInt = (value: any, allowed: number[], fallback: number) => (allowed.includes(Math.trunc(Number(value))) ? Math.trunc(Number(value)) : fallback);
const daysOrNever = (value: any, allowed: number[], fallback: number | null) => (value === null ? null : value === undefined ? fallback : allowedInt(value, allowed, fallback as number));
const percent = (value: any, fallback: number) => (Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Math.round(Number(value)))) : fallback);
const count = (value: any) => Math.max(0, Math.floor(Number(value) || 0));
const bangKey = (value: any) => String(value || '').trim().toLowerCase().replace(/^!+/, '').replace(/[^a-z0-9.+_-]/g, '').slice(0, 64);
const bangAliases = (value: any) => (Array.isArray(value) ? value.map((a: unknown) => String(a || '')) : String(value || '').split(',')).map(bangKey).filter(Boolean);
const sortedByKey = <T extends { key: string }>(map: Map<string, T>) => [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
const profileId = (id: unknown) => /^[a-z]+:.+$/.test(String(id || '').trim());

function normalizeLanguage(value: any): AppSettings['appLanguage'] {
  const v = String(value || '').trim().toLowerCase().replace(/_/g, '-');
  if (!v || v === 'system' || v === 'auto') return 'system';
  if (['zh', 'zh-cn', 'zh-sg', 'zh-hans'].includes(v) || v.startsWith('zh-hans-')) return 'zh-Hans';
  if (['zh-tw', 'zh-hk', 'zh-mo', 'zh-hant'].includes(v) || v.startsWith('zh-hant-')) return 'zh-Hant';
  if (v === 'jp') return 'ja';
  if (v === 'kr') return 'ko';
  return LANGUAGES.find((lang) => lang !== 'system' && !lang.includes('-') && (v === lang || v.startsWith(`${lang}-`))) || 'system';
}

function normalizeFontSize(value: any): AppSettings['fontSize'] {
  const v = String(value || '').trim().toLowerCase().replace(/[_\s]+/g, '-').replace(/^x-/, 'extra-');
  return (FONT_SIZES as readonly string[]).includes(v) ? (v as AppSettings['fontSize']) : 'medium';
}

function normalizeBaseColor(value: any): string {
  const raw = String(value || '').trim();
  if (/^#[0-9a-f]{6}$/i.test(raw)) return raw.toLowerCase();
  if (/^#[0-9a-f]{3}$/i.test(raw)) return `#${raw.slice(1).split('').map((c) => c + c).join('')}`.toLowerCase();
  return DEFAULT_SETTINGS.baseColor;
}

const BROWSER_NAMES: Record<BrowserSearchSource, string> = {
  user: 'Browser', helium: 'Helium', chrome: 'Google Chrome', arc: 'Arc', brave: 'Brave Browser', edge: 'Microsoft Edge', vivaldi: 'Vivaldi', safari: 'Safari', firefox: 'Firefox',
};

function normalizeProfiles(value: any, legacyIds: string[]): BrowserProfileSetting[] {
  const byId = new Map<string, BrowserProfileSetting>();
  // Older settings only listed "browser:profile" ids.
  const raw: any[] = Array.isArray(value) ? value : legacyIds.map((id) => ({ id }));
  raw.forEach((item, index) => {
    if (!isObject(item)) return;
    const rawId = String(item.id || '').trim();
    const [idBrowser, idProfile] = splitProfileId(rawId);
    const browserId = String(item.browserId || idBrowser || '').trim().toLowerCase() as BrowserSearchSource;
    const profile = String(item.profileId || idProfile || '').trim();
    const id = `${browserId}:${profile}`;
    if (!(browserId in BROWSER_NAMES) || browserId === 'user' || !profile || !profileId(id) || byId.has(id)) return;
    const fallbackName = profile.replace(/^Profile\s+(\d+)$/i, 'Profile $1');
    const detectedName = String(item.detectedName || item.profileName || fallbackName).trim() || fallbackName;
    byId.set(id, {
      id, browserId, profileId: profile, detectedName,
      browserName: String(item.browserName || BROWSER_NAMES[browserId]).trim() || BROWSER_NAMES[browserId],
      displayName: String(item.displayName || detectedName).replace(/\s+/g, ' ').trim().slice(0, 120) || detectedName,
      order: Number.isFinite(Number(item.order)) ? Math.max(0, Math.floor(Number(item.order))) : index,
    });
  });
  return [...byId.values()].sort((a, b) => a.order - b.order || a.browserName.localeCompare(b.browserName) || a.displayName.localeCompare(b.displayName))
    .map((profile, order) => ({ ...profile, order }));
}
function splitProfileId(id: string): [string, string] {
  const [browser, ...rest] = id.split(':');
  return [browser, rest.join(':')];
}

function nicknameUrlKey(value: string): string {
  try {
    const url = new URL(value);
    url.hash = '';
    url.hostname = url.hostname.toLowerCase();
    return url.toString().replace(/\/+$/, '');
  } catch {
    return String(value || '').trim().toLowerCase().replace(/\/+$/, '');
  }
}

function normalizeBrowserSearch(value: any): BrowserSearchSettings {
  const d = DEFAULT_BROWSER_SEARCH;
  if (!isObject(value)) return { ...d };
  const limit = (raw: any, fallback: number) => (Number.isFinite(Math.floor(Number(raw))) ? Math.max(0, Math.min(8, Math.floor(Number(raw)))) : fallback);
  const resultLimitPerGroup = limit(value.resultLimitPerGroup, d.resultLimitPerGroup);
  const kinds: BrowserSearchResultKind[] = ['bookmark', 'open-tab', 'history'];
  const groups = new Map<BrowserSearchResultKind, number>();
  for (const item of Array.isArray(value.resultGroups) ? value.resultGroups : []) {
    if (kinds.includes(item?.kind) && !groups.has(item.kind)) groups.set(item.kind, limit(item.limit, d.resultGroups.find((g) => g.kind === item.kind)!.limit));
  }
  // Without any configured groups, the legacy per-group limit applies to all.
  const fallbackLimit = (kind: BrowserSearchResultKind) => (groups.size ? d.resultGroups.find((g) => g.kind === kind)!.limit : resultLimitPerGroup || d.resultLimitPerGroup);
  const resultGroups = [...groups].map(([kind, groupLimit]) => ({ kind, limit: groupLimit }))
    .concat(kinds.filter((kind) => !groups.has(kind)).map((kind) => ({ kind, limit: fallbackLimit(kind) })));

  const profiles = normalizeProfiles(value.profiles, Array.isArray(value.profiles) ? [] : uniqueList(value.profileSourceIds).filter(profileId));
  const profileFilters: BrowserProfileFilters = {};
  if (isObject(value.profileFilters)) {
    for (const kind of kinds) if (Array.isArray(value.profileFilters[kind])) profileFilters[kind] = uniqueList(value.profileFilters[kind]).filter(profileId);
  }
  const nicknames = new Map<string, BrowserSearchNicknameSetting>();
  for (const item of Array.isArray(value.nicknames) ? value.nicknames : []) {
    const source = String(item?.source || '').trim();
    const url = String(item?.url || '').trim();
    const nickname = String(item?.nickname || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 64);
    const sourceProfileId = String(item?.sourceProfileId || '').trim();
    if (source && url && nickname) nicknames.set([source, sourceProfileId, nicknameUrlKey(url)].join(':'), { source, sourceProfileId: sourceProfileId || undefined, url, nickname });
  }
  const overrides = new Map<string, { key: string; aliases: string[] }>();
  for (const item of Array.isArray(value.webSearchBangOverrides) ? value.webSearchBangOverrides : []) {
    const key = bangKey(item?.key);
    const aliases = [...new Set(bangAliases(item?.aliases))];
    if (key && aliases.length) overrides.set(key, { key, aliases });
  }
  const usage: Record<string, WebSearchBangUsageSetting> = {};
  for (const [rawKey, raw] of Object.entries(isObject(value.webSearchBangUsage) ? value.webSearchBangUsage : {})) {
    const key = bangKey(rawKey);
    if (!key || !isObject(raw)) continue;
    const entry = { useCount: count(raw.useCount), lastUsedAt: count(raw.lastUsedAt), frecencyScore: Math.max(0, Number(raw.frecencyScore) || 0) };
    if (entry.useCount > 0 || entry.frecencyScore > 0) usage[key] = entry;
  }
  const providers = new Map<string, WebSearchBangCustomProviderSetting>();
  for (const item of Array.isArray(value.webSearchBangCustomProviders) ? value.webSearchBangCustomProviders : []) {
    const key = bangKey(item?.key);
    const name = String(item?.name || key).trim().slice(0, 120);
    const host = String(item?.host || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').slice(0, 200);
    const rawTemplate = String(item?.template || item?.urlTemplate || '').trim();
    const template = rawTemplate.includes('{query}') ? rawTemplate : rawTemplate.replace(/\{\{\{s\}\}\}/g, '{query}');
    if (key && name && host && template) providers.set(key, { key, aliases: [...new Set(bangAliases(item.aliases).filter((alias) => alias !== key))], name, host, template });
  }
  const defaultBang = String(value.webSearchDefaultBangKey || '').trim().toLowerCase().replace(/^!+/, '');
  return {
    enabled: typeof value.enabled === 'boolean' ? value.enabled : d.enabled,
    alphaChromiumRootSearchEnabled: typeof value.alphaChromiumRootSearchEnabled === 'boolean' ? value.alphaChromiumRootSearchEnabled : d.alphaChromiumRootSearchEnabled,
    historyRetentionDays: daysOrNever(value.historyRetentionDays, [7, 30, 90, 180, 365], d.historyRetentionDays),
    profileSourceIds: profiles.map((profile) => profile.id),
    profiles,
    profileFilters,
    resultLimitPerGroup,
    resultGroups,
    nicknames: [...nicknames.values()].sort((a, b) => a.nickname.localeCompare(b.nickname)),
    webSearchDefaultBangKey: /^[a-z0-9][a-z0-9-]{0,31}$/.test(defaultBang) ? defaultBang : d.webSearchDefaultBangKey,
    webSearchBangOverrides: sortedByKey(overrides),
    webSearchBangUsage: usage,
    webSearchDisabledBangKeys: [...new Set((Array.isArray(value.webSearchDisabledBangKeys) ? value.webSearchDisabledBangKeys : []).map(bangKey).filter(Boolean))].sort(),
    webSearchBangCustomProviders: sortedByKey(providers),
    webSearchShowHiddenBangs: Boolean(value.webSearchShowHiddenBangs),
    webSearchSuggestionsEnabled: typeof value.webSearchSuggestionsEnabled === 'boolean' ? value.webSearchSuggestionsEnabled : d.webSearchSuggestionsEnabled,
  };
}

/** Drops stale entries: unused for 120 days with a negligible score. */
function normalizeRanking(value: any): Record<string, RootSearchRankingSetting> {
  const result: Record<string, RootSearchRankingSetting> = {};
  for (const [rawKey, entry] of Object.entries(isObject(value) ? value : {})) {
    const key = rawKey.trim();
    if (!key || !isObject(entry)) continue;
    const lastUsedAt = Math.max(0, Number(entry.lastUsedAt || 0));
    const frecencyScore = Math.max(0, Number(entry.frecencyScore || 0));
    if ((!lastUsedAt || Date.now() - lastUsedAt > 120 * 86_400_000) && frecencyScore < 0.05) continue;
    const inputHistory: Record<string, RootSearchRankingInputHistorySetting> = {};
    for (const [rawInput, input] of Object.entries(isObject(entry.inputHistory) ? entry.inputHistory : {})) {
      const inputKey = rawInput.trim().slice(0, 120);
      if (inputKey && isObject(input)) inputHistory[inputKey] = { useCount: count(input.useCount), lastUsedAt: Math.max(0, Number(input.lastUsedAt || 0)), score: Math.max(0, Number(input.score || 0)) };
    }
    result[key] = { useCount: count(entry.useCount), lastUsedAt, frecencyScore, inputHistory };
  }
  return result;
}

const textMap = (value: any) => Object.fromEntries(Object.entries(isObject(value) ? value : {})
  .map(([key, text]) => [key.trim(), String(text || '').trim()]).filter(([key, text]) => key && text));

/** Normalize every known field; unknown keys pass through. */
function normalize(raw: Record<string, any>, ai: AISettings): AppSettings {
  const d = DEFAULT_SETTINGS;
  return {
    ...raw,
    globalShortcut: raw.globalShortcut ?? d.globalShortcut,
    openAtLogin: raw.openAtLogin ?? d.openAtLogin,
    disabledCommands: raw.disabledCommands ?? d.disabledCommands,
    enabledCommands: raw.enabledCommands ?? d.enabledCommands,
    searchApplicationsScope: Array.isArray(raw.searchApplicationsScope) && raw.searchApplicationsScope.length ? raw.searchApplicationsScope : d.searchApplicationsScope,
    scriptCommandFolders: trimmedList(raw.scriptCommandFolders, d.scriptCommandFolders),
    commandHotkeys: removeRetiredCommandHotkeys({ ...d.commandHotkeys, ...(raw.commandHotkeys || {}) }),
    commandAliases: textMap(raw.commandAliases),
    pinnedCommands: raw.pinnedCommands ?? d.pinnedCommands,
    pinnedFiles: trimmedList(raw.pinnedFiles, d.pinnedFiles),
    recentCommands: raw.recentCommands ?? d.recentCommands,
    recentCommandLaunchCounts: Object.fromEntries(Object.entries(isObject(raw.recentCommandLaunchCounts) ? raw.recentCommandLaunchCounts : {})
      .map(([id, n]) => [id.trim(), Math.floor(Number(n))]).filter(([id, n]) => id && Number(n) > 0)),
    // Settings written before onboarding existed belong to existing users.
    hasSeenOnboarding: raw.hasSeenOnboarding ?? true,
    fileSearchProtectedRootsEnabled: raw.fileSearchProtectedRootsEnabled ?? d.fileSearchProtectedRootsEnabled,
    disableFileSearchResults: bool(raw.disableFileSearchResults, d.disableFileSearchResults),
    showMenuBarIcon: bool(raw.showMenuBarIcon, d.showMenuBarIcon),
    ai,
    hyperKey: { ...d.hyperKey, ...raw.hyperKey },
    commandMetadata: raw.commandMetadata ?? {},
    appLanguage: normalizeLanguage(raw.appLanguage),
    fontSize: normalizeFontSize(raw.fontSize),
    uiStyle: String(raw.uiStyle || '').trim().toLowerCase() === 'glassy' ? 'glassy' : 'default',
    baseColor: normalizeBaseColor(raw.baseColor),
    launcherBackgroundImagePath: String(raw.launcherBackgroundImagePath || '').trim(),
    launcherBackgroundImageEverywhere: bool(raw.launcherBackgroundImageEverywhere, d.launcherBackgroundImageEverywhere),
    launcherBackgroundImageBlurPercent: percent(raw.launcherBackgroundImageBlurPercent, d.launcherBackgroundImageBlurPercent),
    launcherBackgroundImageOpacityPercent: percent(raw.launcherBackgroundImageOpacityPercent, d.launcherBackgroundImageOpacityPercent),
    launcherViewMode: raw.launcherViewMode === 'compact' ? 'compact' : 'expanded',
    navigationStyle: String(raw.navigationStyle || '').trim().toLowerCase() === 'macos' ? 'macos' : 'vim',
    clipboardHistoryRetentionDays: daysOrNever(raw.clipboardHistoryRetentionDays, [1, 7, 30, 90, 180, 365], d.clipboardHistoryRetentionDays),
    clipboardAppBlacklist: uniqueList(raw.clipboardAppBlacklist),
    emojiPickerEnabled: typeof raw.emojiPickerEnabled === 'boolean' ? raw.emojiPickerEnabled : d.emojiPickerEnabled,
    emojiPickerTriggerPrefix: typeof raw.emojiPickerTriggerPrefix === 'string' && raw.emojiPickerTriggerPrefix ? raw.emojiPickerTriggerPrefix : d.emojiPickerTriggerPrefix,
    emojiPickerExcludedAppBundleIds: uniqueList(raw.emojiPickerExcludedAppBundleIds),
    browserSearch: normalizeBrowserSearch(raw.browserSearch),
    rootSearchRanking: normalizeRanking(raw.rootSearchRanking),
    rootSearchAutocompleteEnabled: typeof raw.rootSearchAutocompleteEnabled === 'boolean' ? raw.rootSearchAutocompleteEnabled : d.rootSearchAutocompleteEnabled,
    popToRootSearchTimeoutSeconds: raw.popToRootSearchTimeoutSeconds == null ? d.popToRootSearchTimeoutSeconds
      : allowedInt(raw.popToRootSearchTimeoutSeconds, [0, 5, 15, 30, 60, 90, 120], d.popToRootSearchTimeoutSeconds),
    autoQuitApps: Array.isArray(raw.autoQuitApps) ? raw.autoQuitApps : d.autoQuitApps,
    autoQuitDefaultTimeoutSeconds: typeof raw.autoQuitDefaultTimeoutSeconds === 'number' ? raw.autoQuitDefaultTimeoutSeconds : d.autoQuitDefaultTimeoutSeconds,
  };
}

/**
 * The effective AI settings: settings.json merged with the vault. A non-empty
 * plaintext value that differs from the vault wins: an older version (after a
 * downgrade) wrote it later. Migration then forwards it into the vault.
 */
function hydrateAI(raw: any): AISettings {
  const merged: AISettings = { ...DEFAULT_AI, ...(raw || {}) };
  if (merged.provider === 'openai-compatible' && !raw?.defaultModel) merged.defaultModel = '';
  for (const field of SENSITIVE_AI_KEYS) {
    const disk = typeof merged[field] === 'string' ? merged[field] : '';
    merged[field] = disk || getSecret(vaultKey(field)) || '';
  }
  return normalizeAIModelSettings(merged);
}

// ─── Files ───────────────────────────────────────────────────────────

const SETTINGS_FILENAME = 'settings.json';
// Per machine: absolute paths, TCC-bound grants, per-machine timing, and
// state scripts write (commandMetadata). Each key has exactly one home on disk.
const NEVER_SYNC = new Set(['customExtensionFolders', 'pinnedFiles', 'launcherBackgroundImagePath', 'fileSearchProtectedRootsEnabled',
  'appUpdaterLastCheckedAt', 'updateBannerDismissedAt', 'updateBannerDismissedVersion', 'commandMetadata']);

let cache: AppSettings | null = null;
let didMigrateAISecrets = false;
// The last load could not read the synced file although it should exist
// (iCloud-evicted, or a sync folder not yet delivered): writing it now would
// overwrite the cloud copy with defaults.
let loadDegraded = false;
// settings.local.json exists but could not be read at the last load.
let localUnreadable = false;
let locationCache: string | null | undefined;
let lastSelfWriteMtimeMs = 0;

const userDataFile = (name: string) => path.join(app.getPath('userData'), name);
const readJson = (file: string): any => JSON.parse(fs.readFileSync(file, 'utf-8'));
function readLocal(): Record<string, any> {
  try {
    const parsed = readJson(userDataFile('settings.local.json'));
    if (!isObject(parsed)) throw new Error('not an object');
    localUnreadable = false;
    return parsed;
  } catch (error: any) {
    // A missing file is empty; one that cannot be read must not be replaced by the next save.
    localUnreadable = error?.code !== 'ENOENT';
    if (localUnreadable) console.error('[Settings] settings.local.json could not be read; it will not be saved over:', error);
    return {};
  }
}

function writeFileAtomic(target: string, contents: string): void {
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, contents);
  fs.renameSync(tmp, target);
}

function writeSynced(contents: object): void {
  const target = getSettingsPath();
  writeFileAtomic(target, JSON.stringify(contents, null, 2));
  try { lastSelfWriteMtimeMs = fs.statSync(target).mtimeMs; } catch {}
}

// ─── iCloud Drive ────────────────────────────────────────────────────
// "Optimize Mac Storage" can replace the file with a `.<name>.icloud`
// placeholder. A coordinated read (native helper around NSFileCoordinator)
// makes iCloud download it first; other sync services do not evict.

function isInICloud(target: string): boolean {
  if (process.platform !== 'darwin') return false;
  const prefix = path.join(app.getPath('home'), 'Library', 'Mobile Documents');
  let resolved = '';
  for (const candidate of [target, path.dirname(target)]) {
    try { resolved = fs.realpathSync(candidate); break; } catch {}
  }
  return resolved === prefix || resolved.startsWith(prefix + path.sep);
}

const hasICloudSentinel = (target: string) => fs.existsSync(path.join(path.dirname(target), `.${path.basename(target)}.icloud`));

export function settingsFileExistsOrICloudPlaceholder(target: string): boolean {
  try { return fs.existsSync(target) || hasICloudSentinel(target); } catch { return false; }
}

/** False only when materialization was needed and failed (5 s cap if offline). */
function materializeICloudFile(target: string): boolean {
  if (!isInICloud(target)) return true;
  const binary = getNativeBinaryPath('settings-coordinator');
  if (!fs.existsSync(binary)) {
    console.warn(`[Settings] iCloud helper binary not found at ${binary}; skipping materialization. Run \`npm run build:native\`.`);
    return true;
  }
  try {
    const result = spawnSync(binary, [target], { timeout: 5000, stdio: ['ignore', 'ignore', 'pipe'] });
    if (result.status === 0) return true;
    console.warn(`[Settings] iCloud materialization failed (${result.signal ? `signal ${result.signal}` : `exit ${result.status}`}): ${result.stderr?.toString().trim() || '(no stderr)'}`);
  } catch (error: any) {
    console.warn(`[Settings] iCloud materialization spawn failed: ${error?.message || error}`);
  }
  return false;
}

// ─── Location pointer ────────────────────────────────────────────────
// Where settings.json lives cannot be stored inside settings.json, so a small
// pointer file in userData records a custom folder.

export const getDefaultSettingsPath = () => userDataFile(SETTINGS_FILENAME);

export function loadSettingsLocation(): string | null {
  if (locationCache !== undefined) return locationCache;
  locationCache = null;
  try {
    const configured = String(readJson(userDataFile('settings-location.json'))?.path || '').trim();
    if (configured && fs.existsSync(configured)) locationCache = configured;
    else if (configured) console.warn(`settings-location: configured path missing, falling back to default: ${configured}`);
  } catch {}
  return locationCache;
}

function writeSettingsLocation(dir: string | null): void {
  const pointer = userDataFile('settings-location.json');
  if (dir) fs.writeFileSync(pointer, JSON.stringify({ path: dir }, null, 2));
  else try { if (fs.existsSync(pointer)) fs.unlinkSync(pointer); } catch (error) { console.error('Failed to clear settings-location pointer:', error); }
  locationCache = dir;
  loadDegraded = false;
}

function getSettingsPath(): string {
  const configured = loadSettingsLocation();
  return configured ? path.join(configured, SETTINGS_FILENAME) : getDefaultSettingsPath();
}

// ─── Load and save ───────────────────────────────────────────────────

export function loadSettings(): AppSettings {
  if (cache) return { ...cache };
  const settingsPath = getSettingsPath();
  materializeICloudFile(settingsPath);
  try {
    // Local overrides win, for NEVER_SYNC keys and anything added by hand.
    const raw = { ...readJson(settingsPath), ...readLocal() };
    cache = normalize(raw, hydrateAI(raw.ai));
    loadDegraded = false;
  } catch (error: any) {
    // Only a missing file at the default location is a fresh install. An evicted
    // iCloud file or a configured sync folder that lost its file is a delivery
    // gap, and a file that exists but cannot be read is a failure: block synced
    // writes rather than replace it with defaults.
    const local = readLocal();
    // AI keys live in the vault: without them, the next save would blank them there.
    cache = { ...DEFAULT_SETTINGS, ...local, ai: hydrateAI(local.ai) } as AppSettings;
    const evicted = isInICloud(settingsPath) && hasICloudSentinel(settingsPath);
    const unreadable = error?.code !== 'ENOENT';
    loadDegraded = evicted || unreadable || loadSettingsLocation() !== null;
    if (loadDegraded) {
      const reason = evicted ? 'iCloud-evicted settings could not be materialized' : unreadable ? 'settings.json could not be read' : 'Configured sync location has no readable settings.json';
      console.warn(`[Settings] ${reason} at ${settingsPath}; writes to the synced file are blocked until it can be read.`, unreadable ? error : '');
    }
  }
  migrateAISecrets();
  return { ...cache };
}

/**
 * Lift plain-text AI keys from settings.json into the vault once per load.
 * A field is blanked on disk only after its vault write succeeded, so a failed
 * write never destroys the only durable copy; it is retried next launch.
 */
function migrateAISecrets(): void {
  if (didMigrateAISecrets || !cache) return;
  didMigrateAISecrets = true;
  let disk: any;
  try { disk = readJson(getSettingsPath()); } catch { return; }
  const redactable = SENSITIVE_AI_KEYS.filter((field) => {
    const value = disk?.ai?.[field];
    if (typeof value !== 'string' || !value) return false;
    if (value === getSecret(vaultKey(field))) return true;
    if (setSecret(vaultKey(field), value)) return (cache!.ai[field] = value), true;
    console.warn(`safe-storage: vault write failed for ai.${field}; leaving plaintext on disk.`);
    return false;
  });
  if (!redactable.length) return;
  // Rewrite the file as read, not the cache, to keep unrelated concurrent edits.
  for (const field of redactable) disk.ai[field] = '';
  try { writeSynced(disk); } catch (error) { console.error('Failed to redact sensitive keys on disk:', error); }
}

function saveInternal(patch: Partial<AppSettings>, throwOnSyncedWriteFailure = false): AppSettings {
  // A local file that could not be read may have been repaired since: then start from what it holds.
  if (localUnreadable) {
    readLocal();
    if (!localUnreadable) cache = null;
  }
  const current = loadSettings();
  // Saved keys are taken as given (an emptied key must stay empty), not re-read from the vault.
  const updated = normalize({ ...current, ...patch }, patch.ai ? normalizeAIModelSettings({ ...current.ai, ...patch.ai }) : current.ai);
  // Keys whose vault write failed keep their plaintext on disk as the fallback.
  const ai: Record<string, unknown> = { ...updated.ai };
  for (const field of SENSITIVE_AI_KEYS) {
    if (setSecret(vaultKey(field), updated.ai[field] || '')) ai[field] = '';
    else console.warn(`safe-storage: vault write failed for ai.${field}; keeping plaintext on disk.`);
  }
  const synced: Record<string, unknown> = { ...updated, ai };
  const local: Record<string, unknown> = {};
  for (const key of NEVER_SYNC) {
    if (synced[key] !== undefined) local[key] = synced[key];
    // While the local file cannot be written, these stay in the synced file rather than nowhere.
    if (!localUnreadable) delete synced[key];
  }
  if (loadDegraded) {
    const message = '[Settings] Refusing to write synced settings.json — last load was degraded (sync source unreadable). Local overrides will still be saved.';
    console.warn(message);
    if (throwOnSyncedWriteFailure) throw new Error(message);
  } else {
    try {
      writeSynced(synced);
    } catch (error) {
      console.error('Failed to save settings:', error);
      if (throwOnSyncedWriteFailure) throw error;
    }
  }
  if (localUnreadable) console.warn('[Settings] Not saving settings.local.json: it could not be read.');
  else try { writeFileAtomic(userDataFile('settings.local.json'), JSON.stringify(local, null, 2)); } catch (error) { console.error('Failed to save local settings:', error); }
  cache = updated;
  return { ...updated };
}

export const saveSettings = (patch: Partial<AppSettings>) => saveInternal(patch);

// ─── Relocation ──────────────────────────────────────────────────────
// move: write current settings into an empty folder, repoint, then delete the
//   old file (a crash leaves two copies, never zero).
// adopt: repoint to the folder's existing settings.json.
// replace: like move, but overwrite the folder's file after confirmation.

export type RelocateMode = 'move' | 'adopt' | 'replace';
type RelocateResult = { ok: boolean; settings?: AppSettings; path?: string; error?: string };
const DEGRADED_ERROR = 'Settings could not be read from the current sync location — the file appears to be missing or undelivered. Make sure the sync client is online and settings.json has finished syncing, then try again.';

function reloadFrom(dir: string | null): AppSettings {
  writeSettingsLocation(dir);
  cache = null;
  didMigrateAISecrets = false;
  return loadSettings();
}

/** Write the current settings through `dir` (null = default); roll the pointer back on failure. */
function rewriteAt(dir: string | null, failure: string): RelocateResult | null {
  const current = loadSettings();
  if (loadDegraded) return { ok: false, error: DEGRADED_ERROR };
  const previous = locationCache ?? null;
  try {
    writeSettingsLocation(dir);
    saveInternal(current, true);
    return null;
  } catch (error: any) {
    try { writeSettingsLocation(previous); } catch {}
    return { ok: false, error: `${failure}: ${error?.message || error}` };
  }
}

export function relocateSettingsFile(targetDir: string, mode: RelocateMode): RelocateResult {
  const dir = String(targetDir || '').trim();
  if (!dir) return { ok: false, error: 'No folder selected.' };
  try {
    if (!fs.statSync(dir).isDirectory()) return { ok: false, error: 'Selected path is not a folder.' };
  } catch (error: any) {
    return { ok: false, error: `Folder is not accessible: ${error?.message || error}` };
  }
  try { fs.accessSync(dir, fs.constants.W_OK); } catch { return { ok: false, error: 'Folder is not writable.' }; }
  const oldPath = getSettingsPath();
  const newPath = path.join(dir, SETTINGS_FILENAME);
  if (path.resolve(oldPath) === path.resolve(newPath)) return { ok: true, settings: loadSettings(), path: newPath };

  if (mode === 'adopt') {
    if (!materializeICloudFile(newPath)) return { ok: false, error: 'Could not download settings.json from iCloud. Make sure iCloud Drive is online, then try again.' };
    let raw: string;
    try { raw = fs.readFileSync(newPath, 'utf-8'); } catch (error: any) { return { ok: false, error: `Could not read settings.json in this folder: ${error?.message || error}` }; }
    try { JSON.parse(raw); } catch (error: any) { return { ok: false, error: `settings.json in this folder is not valid JSON: ${error?.message || error}` }; }
    const adopted = reloadFrom(dir);
    rearmSettingsWatcher();
    return { ok: true, settings: adopted, path: newPath };
  }
  if (mode === 'move' && settingsFileExistsOrICloudPlaceholder(newPath)) {
    return { ok: false, error: 'This folder already contains settings.json. Choose whether to use it or replace it.' };
  }
  const failed = rewriteAt(dir, 'Failed to write settings to new folder');
  if (failed) return failed;
  // Last, and not fatal: the settings already live in the new folder.
  try { if (fs.existsSync(oldPath)) fs.unlinkSync(oldPath); } catch (error) { console.warn('Failed to delete old settings file after move:', error); }
  rearmSettingsWatcher();
  return { ok: true, settings: loadSettings(), path: newPath };
}

/** Move settings back to userData. The copy in the sync folder stays: data outside userData is never deleted automatically. */
export function resetSettingsLocation(): RelocateResult {
  if (loadSettingsLocation()) {
    const failed = rewriteAt(null, 'Failed to write settings to default location');
    if (failed) return failed;
    rearmSettingsWatcher();
  }
  return { ok: true, settings: loadSettings(), path: getSettingsPath() };
}

// ─── Watcher ─────────────────────────────────────────────────────────
// Reload and broadcast when a sync client rewrites settings.json from another
// Mac. The parent directory is watched: clients replace the file by rename,
// which detaches an inode watch.

let broadcaster: ((settings: AppSettings) => void) | null = null;
let externalChangeHandler: ((settings: AppSettings) => void) | null = null;
let watcher: fs.FSWatcher | null = null;
let watcherPath = '';
let debounceTimer: NodeJS.Timeout | null = null;
let reattachTimer: NodeJS.Timeout | null = null;
let reattachAttempts = 0;

export function setSettingsBroadcaster(fn: typeof broadcaster): void { broadcaster = fn; }
/** Runs after external changes only, to re-apply startup side effects such as hotkeys. */
export function setExternalSettingsChangeHandler(fn: typeof externalChangeHandler): void { externalChangeHandler = fn; }

function onWatcherEvent(): void {
  let mtimeMs = 0;
  try { mtimeMs = fs.statSync(watcherPath).mtimeMs; } catch {}
  // Our own write (with a little fs jitter).
  if (mtimeMs && Math.abs(mtimeMs - lastSelfWriteMtimeMs) < 2) return;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    cache = null;
    didMigrateAISecrets = false;
    const reloaded = loadSettings();
    console.log(`[Settings] External change detected, reloaded from ${watcherPath}`);
    for (const handler of [broadcaster, externalChangeHandler]) {
      try { handler?.(reloaded); } catch (error) { console.warn('settings-watcher: handler failed:', error); }
    }
  }, 400);
}

function scheduleReattach(): void {
  if (reattachTimer) return;
  if (reattachAttempts >= 10) return void console.warn('settings-watcher: gave up reattaching after 10 attempts.');
  reattachTimer = setTimeout(() => { reattachTimer = null; startSettingsWatcher(); }, 500 * ++reattachAttempts);
}

export function startSettingsWatcher(): void {
  stopSettingsWatcher();
  watcherPath = getSettingsPath();
  const dir = path.dirname(watcherPath);
  if (!fs.existsSync(dir)) return scheduleReattach();
  try {
    // A null filename means "unknown"; react conservatively.
    watcher = fs.watch(dir, { persistent: false }, (_type, filename) => { if (!filename || filename === path.basename(watcherPath)) onWatcherEvent(); });
    watcher.on('error', (error) => {
      console.warn('settings-watcher: error:', error);
      stopSettingsWatcher();
      scheduleReattach();
    });
    reattachAttempts = 0;
  } catch (error) {
    console.warn('settings-watcher: failed to start, will retry:', error);
    watcher = null;
    scheduleReattach();
  }
}

export function stopSettingsWatcher(): void {
  for (const timer of [debounceTimer, reattachTimer]) if (timer) clearTimeout(timer);
  debounceTimer = reattachTimer = null;
  try { watcher?.close(); } catch {}
  watcher = null;
}

function rearmSettingsWatcher(): void {
  if (!watcherPath && !watcher) return;
  reattachAttempts = 0;
  startSettingsWatcher();
}

export const getSearchApplicationsScope = () => [...new Set((loadSettings().searchApplicationsScope || []).filter(Boolean))];

// ─── Window positions ────────────────────────────────────────────────
// Kept out of settings: they change on every move and must not sync.

function jsonState<T>(file: string, parse: (raw: any) => T | null) {
  let cached: T | null | undefined;
  return {
    load(): T | null {
      if (cached === undefined) {
        try { cached = parse(readJson(userDataFile(file))); } catch { cached = null; }
      }
      return cached;
    },
    save(state: T): void {
      cached = state;
      try { fs.writeFileSync(userDataFile(file), JSON.stringify(state, null, 2)); } catch (error) { console.error(`Failed to save ${file}:`, error); }
    },
    clear(): void {
      cached = null;
      try { if (fs.existsSync(userDataFile(file))) fs.unlinkSync(userDataFile(file)); } catch (error) { console.error(`Failed to clear ${file}:`, error); }
    },
  };
}

const launcherState = jsonState('window-state.json', (raw) => {
  const [x, y] = [Number(raw?.x), Number(raw?.y)];
  return Number.isFinite(x) && Number.isFinite(y) ? { x: Math.round(x), y: Math.round(y) } : null;
});
const notesState = jsonState('notes-window-state.json', (raw) => {
  const [x, y, width, height] = [raw?.x, raw?.y, raw?.width, raw?.height].map(Number);
  return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0
    ? { x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) } : null;
});

export const loadWindowState = launcherState.load;
export const saveWindowState = launcherState.save;
export const clearWindowState = launcherState.clear;
export const loadNotesWindowState = notesState.load;
export const saveNotesWindowState = notesState.save;
