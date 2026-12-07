import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Brain, Check, ChevronDown, ChevronRight, ClipboardList, FileInput, FileOutput, FilePlus2, FileSearch, Folder, LayoutGrid, Link2, ListFilter,
  LogOut, Plus, Search, Settings, Sparkles, TerminalSquare, Wand2, X,
} from 'lucide-react';
import { GriffMark } from '../brand/GriffMark';
import HotkeyRecorder from './HotkeyRecorder';
import type { AppSettings, CommandInfo } from '../../types/electron';
import { useI18n } from '../i18n';
import { CHIP_BUTTON, HINT, POPOVER_STYLE, SECTION_LABEL, Select, StatusText, Switch, useDismiss, useFlash } from './ui';

type Group = { id: 'builtin' | 'scripts' | 'apps' | 'settings'; category: CommandInfo['category']; title: string; description: string; iconDataUrl?: string; commands: CommandInfo[] };
type Selection = { group: Group['id']; commandId?: string };
type InstalledApp = { name: string; path: string; bundleId?: string; iconDataUrl?: string };

const GRID = 'grid grid-cols-[1fr_120px_100px_130px_82px]';
const SMALL_ICON = 'w-3.5 h-3.5 text-[var(--text-subtle)] flex-shrink-0';
const QUICK_LINK_PREFIX = 'quicklink-';

const CORE_ICONS: Array<[string, React.FC<{ className?: string }>]> = [
  ['clipboard', ClipboardList], ['open-settings', Settings], ['open-ai-settings', Brain], ['open-extensions-settings', Wand2], ['search-files', FileSearch],
  ['window-management', LayoutGrid], ['create-snippet', FilePlus2], ['import-snippets', FileInput], ['export-snippets', FileOutput], ['quicklink', Link2],
  ['quit', LogOut], ['onboarding', Sparkles],
];

function CommandIcon({ command, group }: { command: CommandInfo; group: Group['id'] }) {
  if (command.iconDataUrl) return <img src={command.iconDataUrl} alt="" className="w-3.5 h-3.5 rounded-sm object-contain flex-shrink-0" draggable={false} />;
  const Icon = group === 'builtin' ? CORE_ICONS.find(([part]) => command.id.includes(part))?.[1] || TerminalSquare
    : command.category === 'settings' ? Settings : TerminalSquare;
  return <Icon className={SMALL_ICON} />;
}

function GroupIcon({ group, size }: { group: Group; size: string }) {
  if (group.iconDataUrl) return <img src={group.iconDataUrl} alt="" className={`${size} ${size === 'w-4 h-4' ? 'rounded-sm' : 'rounded'} object-contain`} draggable={false} />;
  if (group.id === 'builtin') return <GriffMark className={`${size} object-contain`} />;
  const Icon = group.id === 'settings' ? Settings : TerminalSquare;
  return <Icon className={`${size} text-[var(--text-muted)]${size === 'w-4 h-4' ? ' flex-shrink-0' : ''}`} />;
}

const ExtensionsTab: React.FC = () => {
  const { t } = useI18n();
  const [commands, setCommands] = useState<CommandInfo[] | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'enabled' | 'disabled'>('all');
  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<Selection | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [hotkeyStatus, showHotkeyStatus] = useFlash();
  const [folderStatus, showFolderStatus] = useFlash();
  const [folderBusy, setFolderBusy] = useState(false);
  const [aliasEditing, setAliasEditing] = useState<{ id: string; draft: string } | null>(null);
  const [compactToolbar, setCompactToolbar] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  useDismiss(filterOpen, filterRef, useCallback(() => setFilterOpen(false), []));

  useEffect(() => {
    // ⌘F focuses the search unless a hotkey recorder is capturing.
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'f' || target === searchRef.current || target?.closest('[data-hotkey-recorder]')) return;
      event.preventDefault();
      searchRef.current?.focus();
      searchRef.current?.select();
    };
    const onResize = () => setCompactToolbar(window.innerWidth < 1000);
    // Disabling an app from the launcher changes settings behind this window.
    const onFocus = () => void window.electron.getSettings().then(setSettings).catch(() => {});
    onResize();
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('resize', onResize);
    window.addEventListener('focus', onFocus);
    void Promise.all([window.electron.getAllCommands(), window.electron.getSettings()]).then(([all, current]) => { setCommands(all); setSettings(current); });
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const groups = useMemo<Group[]>(() => {
    const of = (category: CommandInfo['category'], sort: boolean) => {
      const list = (commands || []).filter((cmd) => cmd.category === category);
      return sort ? list.sort((a, b) => a.title.localeCompare(b.title)) : list;
    };
    const apps = of('app', true);
    const panes = of('settings', true);
    return ([
      { id: 'builtin', category: 'system', title: t('settings.extensions.builtIn.superCmd.title'), description: t('settings.extensions.builtIn.superCmd.description'), commands: of('system', false) },
      { id: 'apps', category: 'app', title: t('settings.extensions.builtIn.applications.title'), description: t('settings.extensions.builtIn.applications.description'), commands: apps,
        iconDataUrl: apps.find((cmd) => cmd.title.toLowerCase() === 'finder')?.iconDataUrl || apps.find((cmd) => cmd.iconDataUrl)?.iconDataUrl },
      { id: 'settings', category: 'settings', title: t('settings.extensions.builtIn.systemSettings.title'), description: t('settings.extensions.builtIn.systemSettings.description'), commands: panes,
        iconDataUrl: panes.find((cmd) => cmd.iconDataUrl)?.iconDataUrl },
      { id: 'scripts', category: 'script', title: t('settings.extensions.builtIn.scriptCommands.title'), description: t('settings.extensions.builtIn.scriptCommands.description'), commands: of('script', false) },
    ] as Group[]).filter((group) => group.commands.length);
  }, [commands, t]);

  const isEnabled = (command: CommandInfo) => !settings || (!settings.disabledCommands.includes(command.id) && (!command.disabledByDefault || settings.enabledCommands.includes(command.id)));
  const alias = (id: string) => String(settings?.commandAliases?.[id] || '').trim();
  const description = (group: Group, command: CommandInfo) => (group.id === 'builtin' ? '' : command.subtitle
    || (group.id === 'apps' ? t('settings.extensions.types.application') : group.id === 'settings' ? t('settings.extensions.builtIn.systemSettings.pane') : ''));

  const visibleGroups = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q && statusFilter === 'all') return groups;
    return groups.map((group) => {
      const matches = group.commands.filter((cmd) => (!q || [cmd.title, cmd.id, description(group, cmd), alias(cmd.id)].some((text) => text.toLowerCase().includes(q)))
        && (statusFilter === 'all' || isEnabled(cmd) === (statusFilter === 'enabled')));
      return matches.length ? { ...group, commands: matches } : null;
    }).filter(Boolean) as Group[];
  }, [groups, search, statusFilter, settings]);

  // Keep a valid selection; app and settings groups start collapsed.
  useEffect(() => {
    if (!groups.length) return setSelected(null);
    setSelected((prev) => (prev && groups.some((group) => group.id === prev.group) ? prev : { group: groups[0].id }));
    setExpanded((prev) => Object.fromEntries(groups.map((group) => [group.id, prev[group.id] ?? (group.id !== 'apps' && group.id !== 'settings')])));
  }, [groups]);

  const setEnabled = async (command: CommandInfo, enabled: boolean) => {
    await window.electron.toggleCommandEnabled(command.id, enabled);
    setSettings((prev) => prev && {
      ...prev,
      disabledCommands: [...prev.disabledCommands.filter((id) => id !== command.id), ...(enabled ? [] : [command.id])],
      enabledCommands: [...(prev.enabledCommands || []).filter((id) => id !== command.id), ...(enabled ? [command.id] : [])],
    });
  };
  const setHotkey = async (command: CommandInfo, hotkey: string) => {
    const result = await window.electron.updateCommandHotkey(command.id, hotkey);
    if (!result.success) {
      const text = result.error !== 'duplicate' ? t('settings.ai.hotkeyUnavailable')
        : result.conflictCommandId ? t('settings.extensions.hotkey.duplicateWithCommand', { name: result.conflictCommandId }) : t('settings.ai.hotkeyDuplicate');
      return showHotkeyStatus('error', text, 3200);
    }
    setSettings((prev) => {
      if (!prev) return prev;
      const commandHotkeys = { ...prev.commandHotkeys };
      if (hotkey) commandHotkeys[command.id] = hotkey;
      else delete commandHotkeys[command.id];
      return { ...prev, commandHotkeys };
    });
    showHotkeyStatus('success', t(hotkey ? 'settings.ai.hotkeyUpdated' : 'settings.ai.hotkeyRemoved'), 1800);
  };
  const saveAlias = async (id: string, draft: string) => {
    setAliasEditing(null);
    const value = draft.trim();
    if (!settings || value === alias(id)) return;
    const commandAliases = { ...(settings.commandAliases || {}) };
    if (value) commandAliases[id] = value;
    else delete commandAliases[id];
    await window.electron.saveSettings({ commandAliases });
    setSettings((prev) => prev && { ...prev, commandAliases });
  };
  const savePatch = async (patch: Partial<AppSettings>) => {
    await window.electron.saveSettings(patch);
    setSettings((prev) => prev && { ...prev, ...patch });
  };
  const openScriptsFolder = async () => {
    setFolderBusy(true);
    try {
      const result = await window.electron.openCustomScriptsFolder();
      if (result?.success) showFolderStatus('success', t(`settings.extensions.scripts.${result.createdSample ? 'opened' : 'openedExisting'}`));
      else showFolderStatus('error', t('settings.extensions.scripts.failed'), 2800);
    } catch {
      showFolderStatus('error', t('settings.extensions.scripts.failed'), 2800);
    } finally {
      setFolderBusy(false);
    }
  };

  if (!commands) return <div className="text-[var(--text-muted)] text-[13px]">{t('settings.extensions.loading')}</div>;

  const selectedGroup = groups.find((group) => group.id === selected?.group) || null;
  const selectedCommand = selectedGroup?.commands.find((cmd) => cmd.id === selected?.commandId) || null;
  const typeLabel = (cmd: CommandInfo) => t(`settings.extensions.types.${cmd.id.startsWith(QUICK_LINK_PREFIX) ? 'quickLink' : cmd.category === 'app' ? 'application' : cmd.category === 'settings' ? 'settings' : 'command'}`);
  const groupType = (group: Group) => t(`settings.extensions.types.${({ builtin: 'builtIn', apps: 'apps', settings: 'settings', scripts: 'scripts' } as const)[group.id]}`);
  const hotkey = (cmd: CommandInfo) => <HotkeyRecorder value={settings?.commandHotkeys?.[cmd.id] || ''} onChange={(next) => void setHotkey(cmd, next)} compact />;
  const aliasCell = (cmd: CommandInfo) => {
    const current = alias(cmd.id);
    if (aliasEditing?.id === cmd.id) {
      return (
        <input autoFocus value={aliasEditing.draft} placeholder={t('settings.extensions.alias.placeholder')}
          onChange={(e) => setAliasEditing({ id: cmd.id, draft: e.target.value })}
          onBlur={(e) => (e.currentTarget.dataset.cancelled === '1' ? setAliasEditing(null) : void saveAlias(cmd.id, e.target.value))}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' && e.key !== 'Escape') return;
            e.preventDefault();
            if (e.key === 'Escape') e.currentTarget.dataset.cancelled = '1';
            e.currentTarget.blur();
          }}
          className="h-6 w-full min-w-0 rounded-md border border-[var(--ui-segment-border)] bg-[var(--ui-segment-bg)] px-2 font-mono text-[11px] text-[var(--text-secondary)] placeholder:text-[color:var(--text-subtle)] outline-none focus:border-[var(--ui-segment-border)]" />
      );
    }
    return current ? (
      <button type="button" onClick={() => setAliasEditing({ id: cmd.id, draft: current })} title={t('settings.extensions.alias.edit')}
        className="inline-flex h-6 max-w-full items-center rounded-md border border-[var(--ui-segment-border)] bg-[var(--ui-segment-bg)] px-2 font-mono text-[11px] text-[var(--text-secondary)] hover:border-[var(--ui-segment-border)] hover:text-[var(--text-primary)] transition-colors">
        <span className="truncate">{current}</span>
      </button>
    ) : (
      <button type="button" onClick={() => setAliasEditing({ id: cmd.id, draft: '' })} className="text-xs text-[var(--text-subtle)] hover:text-[var(--text-secondary)] transition-colors">
        {t('settings.extensions.alias.add')}
      </button>
    );
  };

  return (
    <div className="h-full min-h-0 flex flex-col">
      <div className="flex flex-1 min-h-0 bg-[var(--settings-panel-bg)]">
        <div className="flex-[0_0_66%] min-w-[600px] h-full border-r border-[var(--ui-divider)] flex flex-col">
          <div className="px-3 py-2 border-b border-[var(--ui-divider)]">
            <div className="flex items-center gap-2">
              <div className="relative w-[360px] max-w-full shrink-0">
                <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-4 h-4 text-[var(--text-subtle)]" />
                <input ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('common.search')} className="sc-input sc-input--sm !pl-9 pr-4" />
              </div>
              <button onClick={() => void openScriptsFolder()} disabled={folderBusy} title={compactToolbar ? t('settings.extensions.customScript') : undefined}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-medium bg-[var(--accent-soft)] border border-[var(--accent)] text-[var(--accent)] hover:brightness-95 disabled:opacity-50 disabled:cursor-not-allowed transition-colors whitespace-nowrap">
                <TerminalSquare className="w-3.5 h-3.5" />
                {!compactToolbar && <span>{t('settings.extensions.customScript')}</span>}
              </button>
              {hotkeyStatus && (
                <p className={`text-xs whitespace-nowrap ${hotkeyStatus.type === 'error' ? 'text-red-300/90' : 'extensions-hotkey-status-success text-emerald-300/90'}`}>{hotkeyStatus.text}</p>
              )}
            </div>
            <StatusText flash={folderStatus} className="mt-1 text-xs" />
          </div>

          <div className={`${GRID} px-4 py-2 text-[11px] uppercase tracking-wider text-[var(--text-subtle)] border-b border-[var(--ui-divider)]`}>
            {(['name', 'type', 'alias', 'hotkey'] as const).map((column, i) => (
              <div key={column} className={`${i ? 'px-2' : 'pr-2'} border-r border-[var(--ui-divider)]`}>{t(`settings.extensions.columns.${column}`)}</div>
            ))}
            <div className="pl-2 flex items-center justify-between gap-1.5" ref={filterRef}>
              <span>{t('settings.extensions.columns.enabled')}</span>
              <div className="relative">
                <button type="button" onClick={() => setFilterOpen((open) => !open)} title={t('settings.extensions.search.statusAll')} aria-label={t('settings.extensions.search.statusAll')}
                  className={`p-0.5 rounded hover:bg-[var(--ui-segment-hover-bg)] transition-colors ${statusFilter === 'all' ? 'text-[var(--text-subtle)]' : 'text-[var(--accent)]'}`}>
                  <ListFilter className="w-3.5 h-3.5" />
                </button>
                {filterOpen && (
                  <div className="absolute right-0 top-full mt-1 w-40 rounded-lg border border-[var(--ui-panel-border)] shadow-2xl overflow-hidden z-20" style={POPOVER_STYLE}>
                    {(['all', 'enabled', 'disabled'] as const).map((option) => (
                      <button key={option} type="button" onClick={() => { setStatusFilter(option); setFilterOpen(false); }}
                        className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 text-[12px] text-left text-[var(--text-secondary)] hover:bg-[var(--ui-segment-hover-bg)] normal-case tracking-normal">
                        <span>{t(`settings.extensions.search.${option === 'all' ? 'statusAll' : option}`)}</span>
                        {statusFilter === option && <Check className="w-3.5 h-3.5 text-[var(--accent)]" />}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </div>

          <div className="flex-1 min-h-0 overflow-y-scroll custom-scrollbar" style={{ scrollbarGutter: 'stable' }}>
            {!visibleGroups.length ? (
              <div className="px-4 py-8 text-center text-xs text-[var(--text-subtle)]">{t('settings.extensions.noResults')}</div>
            ) : visibleGroups.map((group) => (
              <div key={group.id} className="border-b border-[var(--ui-divider)] last:border-b-0">
                <button onClick={() => { setSelected({ group: group.id }); setExpanded((prev) => ({ ...prev, [group.id]: !prev[group.id] })); }}
                  className={`w-full ${GRID} items-center gap-2 px-4 py-1.5 text-left transition-colors ${selected?.group === group.id && !selected.commandId ? 'bg-[var(--ui-segment-active-bg)]' : 'hover:bg-[var(--ui-segment-bg)]'}`}>
                  <span className="flex items-center gap-2 min-w-0">
                    {expanded[group.id] ? <ChevronDown className={SMALL_ICON} /> : <ChevronRight className={SMALL_ICON} />}
                    <GroupIcon group={group} size="w-4 h-4" />
                    <span className="text-[13px] text-[var(--text-secondary)] truncate">{group.title}</span>
                  </span>
                  <span className="text-[13px] text-[var(--text-subtle)]">{groupType(group)}</span>
                  <span className="text-[13px] text-[var(--text-subtle)]">--</span>
                  <span className="text-[13px] text-[var(--text-subtle)]">--</span>
                  <span className="flex items-center justify-start">
                    <input type="checkbox" className="settings-checkbox" checked={group.commands.every(isEnabled)} onClick={(e) => e.stopPropagation()}
                      onChange={async (e) => { for (const cmd of group.commands) await setEnabled(cmd, e.target.checked); }} />
                  </span>
                </button>
                {expanded[group.id] && group.commands.map((cmd) => (
                  <div key={cmd.id} className={`ml-7 mr-2 mb-0.5 rounded-md px-2 py-1 ${selected?.commandId === cmd.id ? 'bg-[var(--ui-segment-active-bg)]' : 'hover:bg-[var(--ui-segment-bg)]'}`}>
                    <div className={`${GRID} items-center gap-2`}>
                      <button onClick={() => setSelected({ group: group.id, commandId: cmd.id })} className="flex items-center gap-2 text-left min-w-0">
                        <CommandIcon command={cmd} group={group.id} />
                        <span className="text-xs text-[var(--text-secondary)] truncate">{cmd.title}</span>
                      </button>
                      <span className="text-xs text-[var(--text-subtle)]">{typeLabel(cmd)}</span>
                      <div className="min-w-0">{aliasCell(cmd)}</div>
                      <div className="flex items-center">{hotkey(cmd)}</div>
                      <span className="flex items-center justify-start">
                        <input type="checkbox" checked={isEnabled(cmd)} onChange={(e) => void setEnabled(cmd, e.target.checked)} className="settings-checkbox" />
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            ))}
          </div>
        </div>

        <div className="flex-1 min-w-0 h-full min-h-0 overflow-hidden flex flex-col">
          <div className="flex-1 min-h-0 overflow-hidden">
            {!selectedGroup ? (
              <div className="h-full flex items-center justify-center text-[13px] text-[var(--text-subtle)]">{t('settings.extensions.selectExtension')}</div>
            ) : (
              <div className="h-full min-h-0 flex flex-col">
                <div className="px-4 py-3 border-b border-[var(--ui-divider)]">
                  <div className="flex items-center gap-2">
                    <GroupIcon group={selectedGroup} size="w-5 h-5" />
                    <div className="text-[13px] font-semibold text-[var(--text-secondary)]">{selectedCommand ? selectedCommand.title : selectedGroup.title}</div>
                  </div>
                  <div className="mt-1 text-xs text-[var(--text-subtle)]">{selectedCommand ? description(selectedGroup, selectedCommand) : selectedGroup.description}</div>
                </div>
                <div className="flex-1 min-h-0 overflow-y-scroll custom-scrollbar p-4 space-y-5" style={{ scrollbarGutter: 'stable' }}>
                  {selectedCommand && (
                    <div className="grid grid-cols-2 gap-3">
                      <label className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)]">
                        <input type="checkbox" checked={isEnabled(selectedCommand)} onChange={(e) => void setEnabled(selectedCommand, e.target.checked)} className="settings-checkbox" />
                        {t('settings.extensions.enabled')}
                      </label>
                      <div className="justify-self-end">{hotkey(selectedCommand)}</div>
                    </div>
                  )}
                  {selectedGroup.id === 'apps' && !selectedCommand && <AppSearchScope directories={settings?.searchApplicationsScope ?? []} onChange={(searchApplicationsScope) => savePatch({ searchApplicationsScope })} />}
                  {selectedCommand?.id === 'system-emoji-picker' && (
                    <EmojiPickerSettings enabled={settings?.emojiPickerEnabled ?? true} triggerPrefix={settings?.emojiPickerTriggerPrefix ?? ':'}
                      excludedAppBundleIds={settings?.emojiPickerExcludedAppBundleIds ?? []} onChange={savePatch} />
                  )}
                  {selectedCommand?.id === 'system-clipboard-manager' && (
                    <div className="space-y-5">
                      <div className="space-y-2">
                        <div className={SECTION_LABEL}>{t('settings.advanced.clipboardRetention.title')}</div>
                        <p className={HINT}>{t('settings.advanced.clipboardRetention.description')}</p>
                        <Select value={settings?.clipboardHistoryRetentionDays == null ? 'never' : String(settings.clipboardHistoryRetentionDays)}
                          onChange={(raw) => void savePatch({ clipboardHistoryRetentionDays: raw === 'never' ? null : Number(raw) })}
                          options={([[1, '1day'], [7, '7days'], [30, '1month'], [90, '3months'], [180, '6months'], [365, '1year'], [null, 'never']] as const)
                            .map(([days, key]) => [days == null ? 'never' : String(days), t(`settings.advanced.clipboardRetention.option.${key}`)])} />
                      </div>
                      <AppList prefix="settings.extensions.clipboardBlacklist" bundleIds={settings?.clipboardAppBlacklist ?? []} onChange={(clipboardAppBlacklist) => savePatch({ clipboardAppBlacklist })} />
                    </div>
                  )}
                  {selectedCommand?.id.startsWith(QUICK_LINK_PREFIX) && (
                    <QuickLinkEditor quickLinkId={selectedCommand.id.slice(QUICK_LINK_PREFIX.length)} onDeleted={() => setSelected({ group: selectedGroup.id })} />
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

// Links with a browser protocol always open in the default browser.
const isBrowserUrl = (template: string) => {
  try {
    return ['http:', 'https:', 'file:'].includes(new URL(String(template || '').trim().replace(/\{[^}]+\}/g, 'placeholder')).protocol.toLowerCase());
  } catch {
    return false;
  }
};
const NO_APP = { applicationPath: '', applicationName: '', applicationBundleId: '', appIconDataUrl: undefined as string | undefined };

const QuickLinkEditor: React.FC<{ quickLinkId: string; onDeleted: () => void }> = ({ quickLinkId, onDeleted }) => {
  const { t } = useI18n();
  const [form, setForm] = useState<typeof NO_APP & { name: string; urlTemplate: string } | null | 'missing'>(null);
  const [apps, setApps] = useState<InstalledApp[]>([]);
  const [saving, setSaving] = useState(false);
  const [status, showStatus] = useFlash();
  const [deleting, setDeleting] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const initial = useRef({ name: '', urlTemplate: '', applicationPath: '' });

  useEffect(() => {
    let cancelled = false;
    setForm(null);
    setConfirmingDelete(false);
    void Promise.all([window.electron.quickLinkGetAll(), window.electron.getApplications()]).then(([links, installed]) => {
      if (cancelled) return;
      const link = links.find((entry) => entry.id === quickLinkId);
      if (!link) return setForm('missing');
      const app = isBrowserUrl(link.urlTemplate) ? NO_APP : {
        applicationPath: link.applicationPath || '', applicationName: link.applicationName || '', applicationBundleId: link.applicationBundleId || '', appIconDataUrl: link.appIconDataUrl,
      };
      initial.current = { name: link.name || '', urlTemplate: link.urlTemplate || '', applicationPath: app.applicationPath };
      setForm({ name: link.name || '', urlTemplate: link.urlTemplate || '', ...app });
      setApps(installed.filter((entry) => entry.path).sort((a, b) => a.name.localeCompare(b.name)));
    }, () => { if (!cancelled) setForm('missing'); });
    return () => { cancelled = true; };
  }, [quickLinkId]);

  if (!form || form === 'missing') {
    return (
      <div className="space-y-2">
        <div className={SECTION_LABEL}>{t('quickLinks.edit')}</div>
        <div className="text-xs text-[var(--text-subtle)]">{t(form ? 'quickLinks.notFound' : 'common.loading')}</div>
      </div>
    );
  }
  const update = (changes: Partial<typeof form>) => setForm({ ...form, ...changes });
  const dirty = form.name !== initial.current.name || form.urlTemplate !== initial.current.urlTemplate || form.applicationPath !== initial.current.applicationPath;
  const save = async () => {
    const name = form.name.trim();
    const urlTemplate = form.urlTemplate.trim();
    if (!name || !urlTemplate) return showStatus('error', t(name ? 'quickLinks.urlRequired' : 'quickLinks.nameRequired'), 60_000);
    setSaving(true);
    try {
      const updated = await window.electron.quickLinkUpdate(quickLinkId, {
        name, urlTemplate, applicationName: form.applicationName || undefined, applicationPath: form.applicationPath || undefined,
        applicationBundleId: form.applicationBundleId || undefined, appIconDataUrl: form.appIconDataUrl,
      });
      if (!updated) return showStatus('error', t('quickLinks.saveFailed'), 60_000);
      initial.current = { name, urlTemplate, applicationPath: form.applicationPath };
      showStatus('success', t('quickLinks.saved'), 1800);
    } catch (error: any) {
      showStatus('error', error?.message || t('quickLinks.saveFailed'), 60_000);
    } finally {
      setSaving(false);
    }
  };
  const remove = async () => {
    if (!confirmingDelete) return setConfirmingDelete(true);
    setDeleting(true);
    try {
      await window.electron.quickLinkDelete(quickLinkId);
      onDeleted();
    } catch (error: any) {
      showStatus('error', error?.message || t('quickLinks.deleteFailed'), 60_000);
    } finally {
      setDeleting(false);
      setConfirmingDelete(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className={SECTION_LABEL}>{t('quickLinks.edit')}</div>
      <div className="space-y-1">
        <label className="text-xs text-[var(--text-secondary)] font-medium">{t('quickLinks.name')}</label>
        <input type="text" value={form.name} onChange={(e) => update({ name: e.target.value })} className="sc-input sc-input--sm" />
      </div>
      <div className="space-y-1">
        <label className="text-xs text-[var(--text-secondary)] font-medium">{t('quickLinks.url')}</label>
        <input type="text" value={form.urlTemplate} placeholder="https://example.com/search?q={clipboard}" className="sc-input sc-input--sm sc-input--mono"
          onChange={(e) => update({ urlTemplate: e.target.value, ...(isBrowserUrl(e.target.value) ? NO_APP : {}) })} />
        <p className="text-[11px] text-[var(--text-subtle)]">{t('quickLinks.urlHint')}</p>
      </div>
      <div className="space-y-1">
        <label className="text-xs text-[var(--text-secondary)] font-medium">{t('quickLinks.openWith')}</label>
        <select value={form.applicationPath} className="sc-select sc-select--sm" onChange={(e) => {
          const app = apps.find((entry) => entry.path === e.target.value);
          update(app ? { applicationPath: app.path, applicationName: app.name, applicationBundleId: app.bundleId || '', appIconDataUrl: app.iconDataUrl } : NO_APP);
        }}>
          <option value="">{t('quickLinks.defaultBrowser')}</option>
          {apps.map((app) => <option key={app.path} value={app.path}>{app.name}</option>)}
        </select>
      </div>
      <StatusText flash={status} />
      <div className="flex items-center gap-2 pt-1">
        <button type="button" onClick={() => void save()} disabled={!dirty || saving}
          className="px-3 py-1.5 text-xs font-medium rounded-md bg-[var(--ui-segment-active-bg)] text-[var(--text-primary)] hover:bg-[var(--ui-segment-hover-bg)] border border-[var(--ui-segment-border)] disabled:opacity-40 disabled:cursor-not-allowed transition-colors">
          {t(saving ? 'common.saving' : 'common.save')}
        </button>
        <button type="button" onClick={() => void remove()} disabled={deleting}
          className="px-3 py-1.5 text-xs font-medium rounded-md border border-red-400/25 bg-red-500/10 text-red-200/90 hover:bg-red-500/18 disabled:opacity-40 disabled:cursor-not-allowed transition-colors ml-auto">
          {t(deleting ? 'settings.extensions.uninstall.uninstalling' : confirmingDelete ? 'quickLinks.confirmDelete' : 'quickLinks.delete')}
        </button>
      </div>
    </div>
  );
};

const AppIcon: React.FC<{ app?: InstalledApp; className: string }> = ({ app, className }) => (app?.iconDataUrl
  ? <img src={app.iconDataUrl} alt="" className={`${className} rounded-sm object-contain`} draggable={false} />
  : <TerminalSquare className={`${className} text-[var(--text-subtle)]`} />);

/** A list of apps by bundle id, with a searchable picker. Copy comes from `${prefix}.*`. */
const AppList: React.FC<{ prefix: string; bundleIds: string[]; onChange: (next: string[]) => unknown }> = ({ prefix, bundleIds, onChange }) => {
  const { t } = useI18n();
  const [apps, setApps] = useState<InstalledApp[] | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const pickerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  useDismiss(open, pickerRef, useCallback(() => setOpen(false), []));
  useEffect(() => {
    let cancelled = false;
    void window.electron.getApplications().then((installed) => installed.filter((app) => app.bundleId).sort((a, b) => a.name.localeCompare(b.name)), () => [])
      .then((list) => { if (!cancelled) setApps(list); });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const lower = (value?: string) => String(value || '').toLowerCase();
  const byBundle = new Map((apps || []).map((app) => [lower(app.bundleId), app]));
  const taken = new Set(bundleIds.map(lower));
  const q = query.trim().toLowerCase();
  const choices = (apps || []).filter((app) => !taken.has(lower(app.bundleId)) && (!q || lower(app.name).includes(q) || lower(app.bundleId).includes(q)));
  const add = (bundleId: string) => {
    setOpen(false);
    setQuery('');
    if (!taken.has(lower(bundleId))) void onChange([...bundleIds, bundleId]);
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className={SECTION_LABEL}>{t(`${prefix}.title`)}</div>
        <div className="relative" ref={pickerRef}>
          <button type="button" onClick={() => setOpen((v) => !v)} className={CHIP_BUTTON}><Plus className="w-3 h-3" />{t(`${prefix}.add`)}</button>
          {open && (
            <div className="absolute right-0 top-full mt-1 w-72 max-h-[320px] rounded-lg border border-[var(--ui-panel-border)] shadow-2xl overflow-hidden z-20 flex flex-col" style={POPOVER_STYLE}>
              <div className="p-1.5 border-b border-[var(--ui-divider)]">
                <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t(`${prefix}.searchPlaceholder`)} className="sc-input sc-input--sm" />
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
                {!apps || !choices.length ? (
                  <div className="px-2.5 py-2 text-[11px] text-[var(--text-subtle)]">{t(`${prefix}.${apps ? 'noApps' : 'loading'}`)}</div>
                ) : choices.map((app) => (
                  <button key={app.bundleId} type="button" onClick={() => add(app.bundleId!)} className="w-full flex items-center gap-2 px-2.5 py-1.5 text-left hover:bg-[var(--ui-segment-hover-bg)] transition-colors">
                    <AppIcon app={app} className="w-4 h-4 flex-shrink-0" />
                    <span className="text-[12px] text-[var(--text-secondary)] truncate">{app.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
      <p className={HINT}>{t(`${prefix}.description`)}</p>
      {!bundleIds.length ? (
        <div className="rounded-md border border-dashed border-[var(--ui-divider)] px-3 py-3 text-[11px] text-[var(--text-subtle)]">{t(`${prefix}.empty`)}</div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {bundleIds.map((bundleId) => {
            const app = byBundle.get(lower(bundleId));
            return (
              <div key={bundleId} title={bundleId} className="inline-flex items-center gap-1.5 rounded-md border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] pl-1.5 pr-1 py-1">
                <AppIcon app={app} className="w-3.5 h-3.5" />
                <span className="text-[11px] text-[var(--text-secondary)] max-w-[180px] truncate">{app?.name || bundleId}</span>
                <button type="button" onClick={() => void onChange(bundleIds.filter((id) => id !== bundleId))} aria-label={t(`${prefix}.remove`)} title={t(`${prefix}.remove`)}
                  className="p-0.5 rounded-sm text-[var(--text-subtle)] hover:text-red-300/90 hover:bg-[var(--ui-segment-hover-bg)]">
                  <X className="w-3 h-3" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

const EmojiPickerSettings: React.FC<{ enabled: boolean; triggerPrefix: string; excludedAppBundleIds: string[]; onChange: (patch: Partial<AppSettings>) => unknown }> = ({
  enabled, triggerPrefix, excludedAppBundleIds, onChange,
}) => {
  const { t } = useI18n();
  const [prefix, setPrefix] = useState(triggerPrefix);
  useEffect(() => setPrefix(triggerPrefix), [triggerPrefix]);
  return (
    <div className="space-y-4">
      <div className={SECTION_LABEL}>{t('settings.extensions.emojiPicker.enabled')}</div>
      <div className="flex items-start justify-between gap-4">
        <p className={`${HINT} max-w-[260px]`}>{t('settings.extensions.emojiPicker.enabledDesc')}</p>
        <Switch on={enabled} onToggle={() => void onChange({ emojiPickerEnabled: !enabled })} label={t('settings.extensions.emojiPicker.enabled')} className="flex-shrink-0 " />
      </div>
      {enabled && (
        <>
          <div className="space-y-1.5">
            <label className="text-xs text-[var(--text-secondary)] font-medium">{t('settings.extensions.emojiPicker.triggerPrefix')}</label>
            <p className={HINT}>{t('settings.extensions.emojiPicker.triggerPrefixDesc')}</p>
            <input type="text" maxLength={4} value={prefix} placeholder={t('settings.extensions.emojiPicker.triggerPrefixPlaceholder')} className="sc-input sc-input--sm w-24"
              onChange={(e) => setPrefix(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              onBlur={() => {
                const next = prefix.trim();
                if (!next) setPrefix(triggerPrefix);
                else if (next !== triggerPrefix) void onChange({ emojiPickerTriggerPrefix: next });
              }} />
          </div>
          <AppList prefix="settings.extensions.emojiPicker.excludedApps" bundleIds={excludedAppBundleIds} onChange={(next) => onChange({ emojiPickerExcludedAppBundleIds: next })} />
        </>
      )}
    </div>
  );
};

const AppSearchScope: React.FC<{ directories: string[]; onChange: (next: string[]) => Promise<unknown> }> = ({ directories, onChange }) => {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const [status, showStatus] = useFlash();
  const save = async (next: string[], successKey: string) => {
    setBusy(true);
    try {
      await onChange(next);
      showStatus('success', t(`settings.extensions.appSearchScope.${successKey}`), 2800);
    } catch {
      showStatus('error', t('settings.extensions.appSearchScope.failed'), 2800);
    } finally {
      setBusy(false);
    }
  };
  const add = async () => {
    const picked = String((await window.electron.pickFiles({ allowMultipleSelection: false, canChooseDirectories: true, canChooseFiles: false }))?.[0] || '').trim();
    if (!picked) return;
    if (directories.includes(picked)) return showStatus('error', t('settings.extensions.appSearchScope.duplicate'), 2800);
    await save([...directories, picked], 'added');
  };
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div className={SECTION_LABEL}>{t('settings.extensions.appSearchScope.title')}</div>
        <button type="button" onClick={() => void add()} disabled={busy} className={CHIP_BUTTON}><Plus className="w-3 h-3" />{t('settings.extensions.appSearchScope.add')}</button>
      </div>
      <p className={HINT}>{t('settings.extensions.appSearchScope.description')}</p>
      <p className="text-[11px] text-amber-400/80 leading-snug flex items-center gap-1"><span>ⓘ</span><span>{t('settings.extensions.appSearchScope.restartHint')}</span></p>
      {!directories.length ? (
        <div className="rounded-md border border-dashed border-[var(--ui-divider)] px-3 py-3 text-[11px] text-[var(--text-subtle)]">{t('settings.extensions.appSearchScope.empty')}</div>
      ) : (
        <div className="space-y-1">
          {directories.map((dir) => (
            <div key={dir} className="flex items-center justify-between gap-2 rounded-md border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] px-3 py-2">
              <div className="flex items-center gap-2 min-w-0" title={dir}>
                <Folder className="w-4 h-4 text-[var(--text-subtle)] flex-shrink-0" />
                <span className="text-[12px] text-[var(--text-secondary)] font-mono truncate">{dir}</span>
              </div>
              <button type="button" onClick={() => void save(directories.filter((d) => d !== dir), 'removed')} disabled={busy}
                aria-label={t('settings.extensions.appSearchScope.remove')} title={t('settings.extensions.appSearchScope.remove')}
                className="flex-shrink-0 p-0.5 rounded-sm text-[var(--text-subtle)] hover:text-red-300/90 hover:bg-[var(--ui-segment-hover-bg)] disabled:opacity-50 disabled:cursor-not-allowed">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      )}
      <StatusText flash={status} />
    </div>
  );
};

export default ExtensionsTab;
