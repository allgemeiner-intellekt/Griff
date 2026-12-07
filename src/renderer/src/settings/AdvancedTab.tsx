import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, ChevronRight, Cloud, FolderOpen, FolderSearch, FolderSync, Globe, GripVertical, Info, Keyboard, Languages, PanelTop, RotateCcw, Sparkles, Timer, Undo2 } from 'lucide-react';
import type {
  BrowserProfileConnectionStatus, BrowserProfileSetting, BrowserSearchImportableProfile, BrowserSearchSettings, BrowserSearchStats,
  BrowserTabEntry, HyperKeyCapsLockTapBehavior, HyperKeySourceKey, RelocateMode,
} from '../../types/electron';
import { APP_LANGUAGE_OPTIONS, DEFAULT_APP_LANGUAGE, type AppLanguageSetting, useI18n } from '../i18n';
import RaycastImportSection from './RaycastImportSection';
import { BUTTON, BUTTON_QUIET, Checkbox, fileName, Panel, Segmented, Select, SettingsRow, SMALL_BUTTON, useFlash, useSettings } from './ui';

// The menu bar (tray) icon is a macOS-only feature.
const IS_MAC = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform || navigator.userAgent || '');
const LABEL = 'text-[0.75rem] text-[var(--text-muted)] mb-1 block';
const CHROMIUM_BROWSER_IDS = new Set(['helium', 'chrome', 'arc', 'brave', 'edge', 'vivaldi']);

const HYPER_SOURCE_KEYS: Array<[HyperKeySourceKey, string]> = [
  ['caps-lock', 'Caps Lock (⇪)'], ['left-control', 'Left Control (⌃)'], ['left-shift', 'Left Shift (⇧)'], ['left-option', 'Left Option (⌥)'],
  ['left-command', 'Left Command (⌘)'], ['right-control', 'Right Control (⌃)'], ['right-shift', 'Right Shift (⇧)'], ['right-option', 'Right Option (⌥)'],
  ['right-command', 'Right Command (⌘)'],
];
const CAPS_LOCK_TAP: Array<[HyperKeyCapsLockTapBehavior, string]> = [['nothing', 'Do Nothing'], ['escape', 'Simulate Escape'], ['toggle', 'Toggles Caps Lock']];
const RETENTION_DAYS = [7, 30, 90, 180, 365, null] as const;
const WEB_SEARCH_PROVIDERS: Array<[string, string]> = [['g', 'Google'], ['ddg', 'DuckDuckGo'], ['yt', 'YouTube'], ['gh', 'GitHub'], ['img', 'Google Images'], ['wiki', 'Wikipedia']];
const AUTO_QUIT_SECONDS = [60, 120, 180, 300, 600, 900, 1800];
const POP_TO_ROOT_SECONDS = [0, 5, 15, 30, 60, 90, 120];
const popToRoot = (value: unknown) => (POP_TO_ROOT_SECONDS.includes(Math.trunc(Number(value))) ? Math.trunc(Number(value)) : 90);

function orderedProfiles(configured: BrowserProfileSetting[] | undefined, detected: BrowserSearchImportableProfile[]): BrowserProfileSetting[] {
  const byId = new Map(detected.map((profile) => [profile.id, profile]));
  return (configured || []).filter((profile) => profile?.id).map((profile, index) => {
    const found = byId.get(profile.id);
    const detectedName = found?.profileName || profile.detectedName || profile.profileId;
    return { ...profile, browserName: found?.browserName || profile.browserName, detectedName, displayName: profile.displayName || detectedName,
      order: Number.isFinite(Number(profile.order)) ? Number(profile.order) : index };
  }).sort((a, b) => a.order - b.order).map((profile, order) => ({ ...profile, order }));
}

const BrowserSearchSection: React.FC<{ settings: BrowserSearchSettings; onChange: (next: BrowserSearchSettings) => unknown }> = ({ settings, onChange }) => {
  const { t } = useI18n();
  const [data, setData] = useState({ profiles: [] as BrowserSearchImportableProfile[], statuses: [] as BrowserProfileConnectionStatus[], stats: null as BrowserSearchStats | null, tabs: [] as BrowserTabEntry[] });
  const [dragProfileId, setDragProfileId] = useState('');
  const [busyProfileId, setBusyProfileId] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [availableExpanded, setAvailableExpanded] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const [profiles, statuses, stats, tabs] = await Promise.all([
        window.electron.browserSearchListProfiles(), window.electron.browserProfilesStatuses(), window.electron.browserSearchStats(), window.electron.browserTabsList(),
      ]);
      setData({ profiles, statuses: statuses || [], stats, tabs: tabs || [] });
    } catch {
      setData({ profiles: [], statuses: [], stats: null, tabs: [] });
    }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (!settings.enabled) return;
    const id = window.setInterval(() => void refresh(), 10_000);
    return () => window.clearInterval(id);
  }, [refresh, settings.enabled]);
  useEffect(() => {
    const offHistory = window.electron.onBrowserSearchHistoryChanged(() => void refresh());
    const offTabs = window.electron.onBrowserTabsChanged(() => void refresh());
    return () => { offHistory(); offTabs(); };
  }, [refresh]);
  useEffect(() => {
    if (!statusMessage) return;
    const id = window.setTimeout(() => setStatusMessage(''), 4000);
    return () => window.clearTimeout(id);
  }, [statusMessage]);

  const failed = (error?: any) => setStatusMessage(error?.message || t('settings.advanced.browserSearch.status.failed'));
  const saveProfiles = (profiles: BrowserProfileSetting[], extra: Partial<BrowserSearchSettings> = {}) =>
    onChange({ ...settings, ...extra, profiles, profileSourceIds: profiles.map((profile) => profile.id) });
  const added = orderedProfiles(settings.profiles, data.profiles);

  const importProfile = async (profileId: string) => {
    setBusyProfileId(profileId);
    setStatusMessage('');
    try {
      const result = await window.electron.browserSearchImportProfile(profileId);
      setStatusMessage(result.reason || t('settings.advanced.browserSearch.status.imported', { count: String(result.imported), total: String(result.total) }));
      await refresh();
    } catch (error) {
      failed(error);
    } finally {
      setBusyProfileId('');
    }
  };
  const addProfile = async (profileId: string) => {
    setBusyProfileId(profileId);
    setStatusMessage('');
    try {
      await saveProfiles(orderedProfiles(await window.electron.browserProfilesAdd(profileId), data.profiles));
      setBusyProfileId('');
      await importProfile(profileId);
    } catch (error) {
      failed(error);
      setBusyProfileId('');
    }
  };
  const removeProfile = async (profileId: string) => {
    setBusyProfileId(profileId);
    try {
      const result = await window.electron.browserProfilesRemove(profileId);
      const filters = { ...(settings.profileFilters || {}) };
      for (const kind of ['open-tab', 'bookmark', 'history'] as const) {
        if (Array.isArray(filters[kind])) filters[kind] = filters[kind]!.filter((id) => id !== profileId);
      }
      await saveProfiles(result?.profiles || added.filter((profile) => profile.id !== profileId), { profileFilters: filters });
      await refresh();
      setStatusMessage(t('settings.advanced.browserSearch.status.removedProfile', { count: String((result?.removedEntries || 0) + (result?.removedTabs || 0)) }));
    } catch (error) {
      failed(error);
    } finally {
      setBusyProfileId('');
    }
  };
  const moveProfile = (from: number, to: number) => {
    if (from < 0 || to < 0 || from >= added.length || to >= added.length) return;
    const next = added.slice();
    next.splice(to, 0, next.splice(from, 1)[0]);
    void saveProfiles(next.map((profile, order) => ({ ...profile, order })));
  };

  const enabled = settings.enabled;
  const addedIds = new Set(added.map((profile) => profile.id));
  const available = data.profiles.filter((profile) => profile.available && CHROMIUM_BROWSER_IDS.has(profile.browserId) && !addedIds.has(profile.id));
  const statusById = new Map(data.statuses.map((status) => [status.profileSourceId, status]));
  const historyCounts = data.stats?.profileCountsByKind?.history || {};
  const bookmarkCounts = data.stats?.profileCountsByKind?.bookmark || {};
  const tabCounts = new Map<string, number>();
  for (const tab of data.tabs) if (tab.profileSourceId) tabCounts.set(tab.profileSourceId, (tabCounts.get(tab.profileSourceId) || 0) + 1);
  const busy = Boolean(busyProfileId);
  const profileButton = (label: string, onClick: () => void, disabled = busy) => (
    <button type="button" onClick={onClick} disabled={disabled} className={SMALL_BUTTON}>{label}</button>
  );
  const listBox = 'overflow-hidden rounded-md border border-[var(--ui-divider)] bg-white/[0.03]';
  const emptyRow = (text: string) => <div className="px-3 py-2.5 text-[12px] text-[var(--text-muted)]">{text}</div>;

  return (
    <SettingsRow plain icon={<Globe className="w-4 h-4" />} title={t('settings.advanced.browserSearch.title')} description={t('settings.advanced.browserSearch.description')}>
      <div className="flex flex-col gap-2">
        <Checkbox checked={enabled} onChange={(on) => onChange({ ...settings, enabled: on })}>{t('settings.advanced.browserSearch.enableLabel')}</Checkbox>
        <label className="inline-flex items-start gap-2.5 text-[13px] text-white/85 cursor-pointer">
          <input type="checkbox" checked={Boolean(settings.alphaChromiumRootSearchEnabled)} disabled={!enabled}
            onChange={(e) => onChange({ ...settings, alphaChromiumRootSearchEnabled: e.target.checked })} className="settings-checkbox mt-0.5" />
          <span>
            <span className="flex items-center gap-1.5">
              <span>{t('settings.advanced.browserSearch.alphaToggle.label')}</span>
              <span className="relative inline-flex group" onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
                <Info className="h-3.5 w-3.5 text-white/40 hover:text-white/70 cursor-help" tabIndex={0} />
                <span className="pointer-events-none absolute left-1/2 top-5 z-50 hidden w-[360px] -translate-x-3 rounded-md border border-yellow-500/35 bg-[var(--bg-overlay)] px-3 py-2.5 text-yellow-100 shadow-xl group-hover:block group-focus-within:block">
                  <span className="flex items-start gap-2">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-yellow-300" />
                    <span className="min-w-0">
                      <span className="block text-[12px] font-semibold text-yellow-100">{t('settings.advanced.browserSearch.alphaWarning.title')}</span>
                      {(['description', 'devMode', 'temporary'] as const).map((key, i) => (
                        <span key={key} className={`mt-1 block text-[11px] leading-snug ${['text-yellow-100/80', 'text-yellow-100/75', 'text-yellow-100/65'][i]}`}>
                          {t(`settings.advanced.browserSearch.alphaWarning.${key}`)}
                        </span>
                      ))}
                    </span>
                  </span>
                </span>
              </span>
            </span>
            <span className="mt-0.5 block text-[11px] leading-snug text-[var(--text-muted)]">{t('settings.advanced.browserSearch.alphaToggle.description')}</span>
          </span>
        </label>

        {enabled && (
          <>
            <div>
              <label className={LABEL}>{t('settings.advanced.browserSearch.retention.label')}</label>
              <div className="flex items-center gap-2">
                <Select value={settings.historyRetentionDays === null ? 'forever' : String(settings.historyRetentionDays)}
                  onChange={(raw) => onChange({ ...settings, historyRetentionDays: raw === 'forever' ? null : Number(raw) })}
                  options={RETENTION_DAYS.map((days) => [days === null ? 'forever' : String(days), t(`settings.advanced.browserSearch.retention.option.${days === null ? 'forever' : `${days}d`}`)])} />
                <button type="button" className={SMALL_BUTTON} onClick={async () => {
                  try {
                    await window.electron.browserSearchClearHistory();
                    await refresh();
                    setStatusMessage(t('settings.advanced.browserSearch.status.cleared'));
                  } catch {
                    failed();
                  }
                }}>{t('settings.advanced.browserSearch.clearButton')}</button>
              </div>
            </div>

            <div>
              <label className={LABEL}>{t('settings.advanced.browserSearch.webSearch.label')}</label>
              <div className="w-full max-w-[320px]">
                <div className="mb-1 text-[11px] text-[var(--text-muted)]">{t('settings.advanced.browserSearch.webSearch.defaultProvider')}</div>
                <select value={settings.webSearchDefaultBangKey || 'g'} onChange={(e) => onChange({ ...settings, webSearchDefaultBangKey: e.target.value })} className="sc-select">
                  {WEB_SEARCH_PROVIDERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </div>
              <label className="mt-2 inline-flex items-start gap-2.5 text-[13px] text-white/85 cursor-pointer">
                <input type="checkbox" checked={settings.webSearchSuggestionsEnabled !== false} className="settings-checkbox mt-0.5"
                  onChange={(e) => onChange({ ...settings, webSearchSuggestionsEnabled: e.target.checked })} />
                <span className="min-w-0">
                  <span className="block text-[13px] text-[var(--text-primary)]">{t('settings.advanced.browserSearch.webSearch.suggestionsEnabled.label')}</span>
                  <span className="block text-[11px] leading-snug text-[var(--text-muted)]">{t('settings.advanced.browserSearch.webSearch.suggestionsEnabled.description')}</span>
                </span>
              </label>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between gap-3">
                <label className="text-[0.75rem] text-[var(--text-muted)] block">{t('settings.advanced.browserSearch.import.addedHeading')}</label>
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums">{added.length}</span>
              </div>
              <p className="mb-2 text-[11px] text-[var(--text-muted)] leading-snug">{t('settings.advanced.browserSearch.import.enabledProfiles', { count: String(addedIds.size) })}</p>
              <div className={listBox}>
                {!added.length ? emptyRow(t('settings.advanced.browserSearch.import.noneAdded')) : (
                  <div className="divide-y divide-[var(--ui-divider)]">
                    {added.map((profile, index) => (
                      <div key={profile.id} draggable onDragStart={() => setDragProfileId(profile.id)} onDragOver={(e) => e.preventDefault()}
                        onDrop={() => { moveProfile(added.findIndex((item) => item.id === dragProfileId), index); setDragProfileId(''); }}
                        className="grid gap-2 px-3 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
                        <div className="hidden sm:flex items-center gap-2 text-[var(--text-muted)]">
                          <GripVertical className="h-4 w-4" />
                          <span className={`h-2 w-2 rounded-full ${statusById.get(profile.id)?.connected ? 'bg-emerald-400' : 'bg-rose-400'}`} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <input value={profile.displayName} onChange={(e) => void saveProfiles(added.map((p) => (p.id === profile.id ? { ...p, displayName: e.target.value } : p)))}
                              className="min-w-0 flex-1 rounded border border-[var(--ui-divider)] bg-white/[0.04] px-2 py-1 text-[13px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--ui-segment-border)]" />
                            {index === 0 && (
                              <span className="shrink-0 rounded border border-emerald-400/30 bg-emerald-400/10 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-200">
                                {t('settings.advanced.browserSearch.import.defaultProfile')}
                              </span>
                            )}
                          </div>
                          <div className="mt-1 truncate text-[11px] text-[var(--text-muted)]">{profile.browserName} - {profile.detectedName}</div>
                          <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                            {t('settings.advanced.browserSearch.import.profileRowDetail', {
                              historyCount: String(historyCounts[profile.id] || 0), bookmarkCount: String(bookmarkCounts[profile.id] || 0), tabCount: String(tabCounts.get(profile.id) || 0),
                            })}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {profileButton(t(`settings.advanced.browserSearch.import.${busyProfileId === profile.id ? 'running' : 'refresh'}`), () => void importProfile(profile.id))}
                          {profileButton('Up', () => moveProfile(index, Math.max(0, index - 1)), busy || index === 0)}
                          {profileButton('Down', () => moveProfile(index, Math.min(added.length - 1, index + 1)), busy || index === added.length - 1)}
                          {profileButton(t('settings.advanced.browserSearch.import.remove'), () => void removeProfile(profile.id))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div>
              <button type="button" onClick={() => setAvailableExpanded((v) => !v)} className="mb-1 flex w-full items-center justify-between gap-3 text-left">
                <span className="flex items-center gap-1.5 text-[0.75rem] text-[var(--text-muted)]">
                  <ChevronRight className={`h-3.5 w-3.5 transition-transform ${availableExpanded ? 'rotate-90' : ''}`} />
                  {t('settings.advanced.browserSearch.import.availableHeading')}
                </span>
                <span className="text-[11px] text-[var(--text-muted)] tabular-nums">{available.length}</span>
              </button>
              {availableExpanded && (
                <>
                  <p className="mb-2 text-[11px] text-[var(--text-muted)] leading-snug">{t('settings.advanced.browserSearch.import.profileSupportNote')}</p>
                  <div className={listBox}>
                    {!available.length ? emptyRow(t('settings.advanced.browserSearch.import.noneFound')) : (
                      <div className="divide-y divide-[var(--ui-divider)]">
                        {available.map((profile) => (
                          <div key={profile.id} className="grid gap-2 px-3 py-2.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                            <div className="min-w-0">
                              <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">{profile.browserName} - {profile.profileName}</div>
                              <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">{profile.id}</div>
                            </div>
                            {profileButton(t(`settings.advanced.browserSearch.import.${busyProfileId === profile.id ? 'running' : 'add'}`), () => void addProfile(profile.id))}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
            {statusMessage && <p className="text-[11px] text-[var(--text-muted)] leading-snug">{statusMessage}</p>}
          </>
        )}
      </div>
    </SettingsRow>
  );
};

const Modal: React.FC<{ icon: React.ReactNode; title: string; body: string; busy: boolean; onClose: () => void; children: React.ReactNode }> = ({ icon, title, body, busy, onClose, children }) => (
  <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/12" onClick={() => { if (!busy) onClose(); }}>
    <div className="glass-effect w-[340px] max-w-[86vw] rounded-xl border border-[var(--ui-panel-border)] p-3.5 shadow-2xl" onClick={(e) => e.stopPropagation()}>
      <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-md bg-[var(--ui-segment-bg)] border border-[var(--ui-divider)]">{icon}</div>
      <div className="text-center text-[18px] font-semibold leading-tight text-[var(--text-primary)]">{title}</div>
      <p className="mt-1 text-center text-[11px] leading-snug text-[var(--text-subtle)]">{body}</p>
      {children}
    </div>
  </div>
);

const ACCENT_BUTTON = 'rounded-md border border-[var(--accent-color)]/30 bg-[var(--accent-color)]/15 text-[12px] font-semibold text-[var(--text-primary)] hover:bg-[var(--accent-color)]/25 disabled:opacity-50 disabled:cursor-not-allowed transition-colors';
const PLAIN_BUTTON = 'rounded-md border border-[var(--ui-segment-border)] bg-[var(--ui-segment-bg)] text-[12px] text-[var(--text-secondary)] hover:bg-[var(--ui-segment-hover-bg)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors';

const AdvancedTab: React.FC = () => {
  const { t } = useI18n();
  const [settings, patch] = useSettings();
  const [location, setLocation] = useState<{ path: string | null; defaultPath: string } | null>(null);
  const [folderBusy, setFolderBusy] = useState(false);
  const [folderStatus, showFolderStatus] = useFlash();
  const [modal, setModal] = useState<{ kind: 'conflict'; targetDir: string } | { kind: 'reset' } | null>(null);

  // Relocating broadcasts settings-updated; follow it so the location stays current.
  useEffect(() => {
    let disposed = false;
    const refresh = () => window.electron.getSettingsLocation().then((next) => { if (!disposed) setLocation(next); }).catch(() => {});
    refresh();
    const off = window.electron.onSettingsUpdated(refresh);
    return () => { disposed = true; off(); };
  }, []);

  const runFolderAction = async (run: () => Promise<{ ok: boolean; error?: string }>, successKey: string) => {
    setFolderBusy(true);
    try {
      const result = await run();
      if (result?.ok) showFolderStatus('success', t(successKey));
      else showFolderStatus('error', result?.error || t('settings.advanced.settingsFolder.status.failed'));
    } catch (error: any) {
      showFolderStatus('error', String(error?.message || error || t('settings.advanced.settingsFolder.status.failed')));
    } finally {
      setFolderBusy(false);
      setModal(null);
    }
  };
  const relocate = (targetDir: string, mode: RelocateMode) => runFolderAction(() => window.electron.relocateSettings({ targetDir, mode }),
    `settings.advanced.settingsFolder.status.${mode === 'adopt' ? 'adopted' : 'moved'}`);
  const pickFolder = async () => {
    if (folderBusy) return;
    const picked = await window.electron.pickSettingsFolder().catch((error) => {
      showFolderStatus('error', String(error?.message || error || t('settings.advanced.settingsFolder.status.failed')));
      return null;
    });
    if (!picked?.path) return;
    if (picked.hasExisting) setModal({ kind: 'conflict', targetDir: picked.path });
    else await relocate(picked.path, 'move');
  };

  if (!settings) return <div className="p-6 text-[var(--text-muted)] text-[12px]">{t('settings.advanced.loading')}</div>;

  const customLocation = location?.path || '';
  const hyperKey = settings.hyperKey ?? { enabled: false, sourceKey: 'caps-lock' as const, capsLockTapBehavior: 'escape' as const };
  const checkboxRow = (icon: React.ReactNode, key: string, checked: boolean, onChange: (checked: boolean) => void) => (
    <SettingsRow icon={icon} title={t(`settings.advanced.${key}.title`)} description={t(`settings.advanced.${key}.description`)}>
      <Checkbox checked={checked} onChange={onChange}>{t(`settings.advanced.${key}.label`)}</Checkbox>
    </SettingsRow>
  );

  return (
    <div className="space-y-3">
      <Panel title={t('settings.advanced.title')}>
        <SettingsRow icon={<Cloud className="w-4 h-4" />} title="Cloud Sync" description={t('settings.advanced.settingsFolder.description')}>
          <div className="w-full space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" onClick={() => void pickFolder()} disabled={folderBusy} className={BUTTON}>
                <FolderOpen className="w-3.5 h-3.5" />
                {t(`settings.advanced.settingsFolder.${customLocation ? 'changeButton' : 'chooseButton'}`)}
              </button>
              {customLocation && (
                <button type="button" onClick={() => setModal({ kind: 'reset' })} disabled={folderBusy} className={BUTTON_QUIET}>
                  <RotateCcw className="w-3.5 h-3.5" />
                  {t('settings.advanced.settingsFolder.resetButton')}
                </button>
              )}
            </div>
            <p className="max-w-full truncate text-[12px] font-medium text-[var(--text-muted)]" title={customLocation || location?.defaultPath || ''}>
              {customLocation || t('settings.advanced.settingsFolder.defaultLabel')}
            </p>
            {folderStatus && <p className={`text-[12px] ${folderStatus.type === 'error' ? 'text-red-400' : 'text-emerald-300/90'}`}>{folderStatus.text}</p>}
          </div>
        </SettingsRow>

        <SettingsRow plain icon={<Sparkles className="w-4 h-4" />} title="Hyper Key" description="Choose which key should act as Hyper in your remapper setup.">
          <div className={`flex flex-col gap-3 ${!hyperKey.enabled ? 'justify-center min-h-[48px]' : ''}`}>
            <Checkbox checked={hyperKey.enabled} onChange={(enabled) => void patch({ hyperKey: { ...hyperKey, enabled } })}>Enable Hyper Key</Checkbox>
            {hyperKey.enabled && (
              <>
                <Select value={hyperKey.sourceKey} options={HYPER_SOURCE_KEYS}
                  onChange={(sourceKey) => void patch({ hyperKey: { ...hyperKey, sourceKey: sourceKey as HyperKeySourceKey } })} />
                {hyperKey.sourceKey === 'caps-lock' && (
                  <Select label="Quick Press" value={hyperKey.capsLockTapBehavior} options={CAPS_LOCK_TAP}
                    onChange={(tap) => void patch({ hyperKey: { ...hyperKey, capsLockTapBehavior: tap as HyperKeyCapsLockTapBehavior } })} />
                )}
                <p className="text-[11px] text-[var(--text-muted)] leading-snug">Hyper Key shortcuts will be shown in Griff with ✦</p>
              </>
            )}
          </div>
        </SettingsRow>

        <SettingsRow icon={<Languages className="w-4 h-4" />} title={t('settings.general.language.title')} description={t('settings.general.language.description')}>
          <Select value={settings.appLanguage || DEFAULT_APP_LANGUAGE} onChange={(appLanguage) => void patch({ appLanguage: appLanguage as AppLanguageSetting })}
            options={APP_LANGUAGE_OPTIONS.map((option) => [option, t(`settings.general.language.${option}`)])} />
        </SettingsRow>

        {settings.browserSearch && <BrowserSearchSection settings={settings.browserSearch} onChange={(browserSearch) => patch({ browserSearch })} />}
        {checkboxRow(<FolderSearch className="w-4 h-4" />, 'disableFileSearch', settings.disableFileSearchResults ?? false, (disableFileSearchResults) => void patch({ disableFileSearchResults }))}
        {IS_MAC && checkboxRow(<PanelTop className="w-4 h-4" />, 'menuBarIcon', settings.showMenuBarIcon !== false, (showMenuBarIcon) => void patch({ showMenuBarIcon }))}
        {checkboxRow(<Sparkles className="w-4 h-4" />, 'inlineAutocomplete', settings.rootSearchAutocompleteEnabled !== false, (rootSearchAutocompleteEnabled) => void patch({ rootSearchAutocompleteEnabled }))}

        <SettingsRow icon={<Keyboard className="w-4 h-4" />} title={t('settings.advanced.navigationStyle.title')} description={t('settings.advanced.navigationStyle.description')}>
          <Select value={settings.navigationStyle || 'vim'} onChange={(style) => void patch({ navigationStyle: style as 'vim' | 'macos' })}
            options={(['vim', 'macos'] as const).map((style) => [style, t(`settings.advanced.navigationStyle.option.${style}`)])} />
        </SettingsRow>

        <SettingsRow icon={<Undo2 className="w-4 h-4" />} title={t('settings.advanced.popToRootSearch.title')} description={t('settings.advanced.popToRootSearch.description')}>
          <Select value={popToRoot(settings.popToRootSearchTimeoutSeconds)} onChange={(value) => void patch({ popToRootSearchTimeoutSeconds: popToRoot(value) })}
            options={POP_TO_ROOT_SECONDS.map((seconds) => [seconds, t(`settings.advanced.popToRootSearch.option.${seconds ? `${seconds}s` : 'immediately'}`)])} />
        </SettingsRow>

        <SettingsRow icon={<Timer className="w-4 h-4" />} title={t('settings.general.autoQuit.title')} description={t('settings.general.autoQuit.description')}>
          <Segmented wrap value={settings.autoQuitDefaultTimeoutSeconds ?? 180} onChange={(seconds) => void patch({ autoQuitDefaultTimeoutSeconds: seconds })}
            options={AUTO_QUIT_SECONDS.map((seconds) => ({ id: seconds, label: `${seconds / 60}m` }))} />
        </SettingsRow>
        <RaycastImportSection />
      </Panel>

      {modal?.kind === 'conflict' && (
        <Modal icon={<FolderSync className="h-4.5 w-4.5 text-[var(--text-muted)]" />} busy={folderBusy} onClose={() => setModal(null)}
          title={t('settings.advanced.settingsFolder.conflict.title')}
          body={t('settings.advanced.settingsFolder.conflict.body', { folder: fileName(modal.targetDir) || modal.targetDir })}>
          <div className="mt-3 space-y-2">
            {(['adopt', 'replace'] as const).map((mode) => (
              <button key={mode} type="button" disabled={folderBusy} onClick={() => void relocate(modal.targetDir, mode)}
                className={`w-full px-3 py-2 text-left ${mode === 'adopt' ? ACCENT_BUTTON : `${PLAIN_BUTTON} !font-semibold !text-[var(--text-primary)]`}`}>
                <div>{t(`settings.advanced.settingsFolder.conflict.${mode === 'adopt' ? 'useExisting' : 'replace'}`)}</div>
                <div className="mt-0.5 text-[11px] font-normal text-[var(--text-subtle)]">{t(`settings.advanced.settingsFolder.conflict.${mode === 'adopt' ? 'useExistingHint' : 'replaceHint'}`)}</div>
              </button>
            ))}
            <button type="button" disabled={folderBusy} onClick={() => setModal(null)}
              className="w-full rounded-md px-3 py-1.5 text-[12px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">
              {t('settings.advanced.settingsFolder.conflict.cancel')}
            </button>
          </div>
        </Modal>
      )}
      {modal?.kind === 'reset' && (
        <Modal icon={<RotateCcw className="h-4.5 w-4.5 text-[var(--text-muted)]" />} busy={folderBusy} onClose={() => setModal(null)}
          title={t('settings.advanced.settingsFolder.resetConfirm.title')} body={t('settings.advanced.settingsFolder.resetConfirm.body')}>
          <div className="mt-3 flex items-center gap-2">
            <button type="button" disabled={folderBusy} onClick={() => setModal(null)} className={`flex-1 px-2.5 py-1.5 font-medium ${PLAIN_BUTTON}`}>
              {t('settings.advanced.settingsFolder.resetConfirm.cancel')}
            </button>
            <button type="button" disabled={folderBusy} className={`flex-1 px-2.5 py-1.5 ${ACCENT_BUTTON}`}
              onClick={() => void runFolderAction(() => window.electron.resetSettingsLocation(), 'settings.advanced.settingsFolder.status.reset')}>
              {t('settings.advanced.settingsFolder.resetConfirm.confirm')}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
};

export default AdvancedTab;
