/** Quick link manager: search with list/preview split, create/edit form, and actions. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar, CalendarClock, Clipboard, Clock, ExternalLink, Folder, Files, Globe, Pencil, Plus, Trash2, Variable } from 'lucide-react';
import type { QuickLink, QuickLinkIcon } from '../types/electron';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { useActionPanel, type PanelAction } from './components/ActionPanel';
import { Dropdown, MenuList, Popover, type MenuOption } from './components/Menu';
import {
  DetailRows, FIELD, FillValuesDialog, FormRow, FormView, formatDate, Hint, ListPane, ManagerHeader, MAX_INLINE_ARGS, withDefaults, type ArgField,
} from './components/ManagerKit';
import {
  getQuickLinkIconLabel, normalizeQuickLinkIconValue, QUICK_LINK_DEFAULT_ICON, QUICK_LINK_ICON_OPTIONS, renderQuickLinkIconGlyph,
} from './utils/quicklink-icons';

type App = { name: string; path: string; bundleId?: string; iconDataUrl?: string };
type QuickLinkPayload = {
  name: string; urlTemplate: string; icon: QuickLinkIcon;
  applicationName?: string; applicationPath?: string; applicationBundleId?: string; appIconDataUrl?: string;
};

const DEFAULT_BROWSER = '__default_browser__';
const BROWSER_PROTOCOLS = ['http:', 'https:', 'file:'];
const aliasOf = (aliases: Record<string, string>, id: string) => String(aliases[`quicklink-${id}`] || '').trim();
const withoutPlaceholders = (template: string) => template.trim().replace(/\{[^}]+\}/g, 'placeholder');

function parseTemplate(template: string): URL | null {
  try { return new URL(withoutPlaceholders(template)); } catch { return null; }
}

function isLikelyUrlTemplate(template: string): boolean {
  const candidate = withoutPlaceholders(template);
  return /^mailto:/i.test(candidate) || (/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) && Boolean(parseTemplate(template)));
}

const toFileUrl = (value: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `file://${encodeURI(value.startsWith('/') ? value : `/${value}`)}`;

const words = (value: string | undefined) => {
  const raw = String(value || '').toLowerCase();
  return [...raw.split(/[^a-z0-9]+/).filter((w) => w.length >= 2), raw.replace(/[^a-z0-9]/g, '')];
};

/** For a pasted app-scheme link (`slack://…`), the installed app it most likely belongs to. */
function guessApplication(template: string, apps: App[]): App | null {
  const url = parseTemplate(template);
  if (!url || BROWSER_PROTOCOLS.includes(url.protocol)) return null;
  const ignored = new Set(['www', 'com', 'net', 'org', 'io', 'co', 'app', 'dev', 'ai', 'gg']);
  const host = url.hostname.toLowerCase();
  const tokens = new Set([url.protocol.slice(0, -1), ...host.split('.').filter((p) => p.length >= 2 && !ignored.has(p))]);
  if (host.replace(/[^a-z0-9]/g, '').length >= 3) tokens.add(host.replace(/[^a-z0-9]/g, ''));
  let best: App | null = null;
  let bestScore = 0;
  for (const app of apps) {
    const appTokens = [...words(app.name), ...words(app.bundleId), ...words(app.path.split('/').pop()?.replace(/\.app$/i, ''))].filter((t) => t.length >= 2);
    let score = 0;
    for (const token of tokens) score += appTokens.includes(token) ? 4 : appTokens.some((t) => t.includes(token) || token.includes(t)) ? 2 : 0;
    if (score > bestScore) { bestScore = score; best = app; }
  }
  return bestScore >= 4 ? best : null;
}

const IconPreview: React.FC<{ icon: QuickLinkIcon; appIconDataUrl?: string }> = ({ icon, appIconDataUrl }) => {
  const value = normalizeQuickLinkIconValue(icon);
  return value === QUICK_LINK_DEFAULT_ICON && appIconDataUrl
    ? <img src={appIconDataUrl} alt="" className="w-4 h-4 object-contain" draggable={false} />
    : <>{renderQuickLinkIconGlyph(value, 'w-4 h-4 text-white/70')}</>;
};
const AppIcon: React.FC<{ src?: string }> = ({ src }) => src
  ? <img src={src} alt="" className="w-4 h-4 object-contain" draggable={false} />
  : <Globe className="w-3.5 h-3.5 text-white/65" />;
const IconSlot: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="w-4 h-4 flex items-center justify-center overflow-hidden flex-shrink-0">{children}</span>
);
const PreviewBox: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="w-8 h-8 rounded-md border border-[var(--snippet-divider)] bg-white/[0.04] flex items-center justify-center overflow-hidden">{children}</div>
);

const PICK_PATH = '__pick_path__';
const iconOf = (Icon: typeof Clock) => <Icon className="w-3.5 h-3.5 text-white/45" />;
const PLACEHOLDERS: MenuOption[] = [
  { label: 'Custom Argument', value: '{argument name="Value"}', icon: iconOf(Variable) },
  { label: 'Clipboard Text', value: '{clipboard}', icon: iconOf(Clipboard) },
  { label: 'Date', value: '{date}', icon: iconOf(Calendar) },
  { label: 'Time', value: '{time}', icon: iconOf(Clock) },
  { label: 'Date + Time', value: '{date:YYYY-MM-DD} {time:HH:mm}', icon: iconOf(CalendarClock) },
  { label: 'File / Folder', value: PICK_PATH, icon: iconOf(Folder) },
].map((option) => ({ ...option, group: 'Dynamic Values' }));

const ICON_OPTIONS: MenuOption[] = QUICK_LINK_ICON_OPTIONS.map((option) => ({ ...option }));

const QuickLinkForm: React.FC<{ quickLink?: QuickLink; onSave: (payload: QuickLinkPayload) => Promise<void>; onCancel: () => void }> = ({ quickLink, onSave, onCancel }) => {
  const [name, setName] = useState(quickLink?.name || '');
  const [urlTemplate, setUrlTemplate] = useState(quickLink?.urlTemplate || '');
  const [icon, setIcon] = useState<QuickLinkIcon>(normalizeQuickLinkIconValue(quickLink?.icon || QUICK_LINK_DEFAULT_ICON));
  const [apps, setApps] = useState<App[]>([]);
  const [appPath, setAppPath] = useState(quickLink?.applicationPath || '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pasted, setPasted] = useState(false);
  const urlRef = useRef<HTMLInputElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const list = (await window.electron.getApplications() || [])
          .map((a) => ({ name: String(a?.name || '').trim(), path: String(a?.path || '').trim(), bundleId: a?.bundleId || undefined, iconDataUrl: a?.iconDataUrl || undefined }))
          .filter((a) => a.name && a.path)
          .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
        if (alive) setApps(list);
        // Fill in icons discovery did not provide.
        const missing = list.filter((a) => !a.iconDataUrl);
        const icons = await Promise.all(missing.map((a) => window.electron.getFileIconDataUrl(a.path, 32).catch(() => null)));
        if (alive && icons.some(Boolean)) {
          const byPath = new Map(missing.map((a, i) => [a.path, icons[i] || undefined]));
          setApps((prev) => prev.map((a) => (a.iconDataUrl ? a : { ...a, iconDataUrl: byPath.get(a.path) })));
        }
      } catch (error) {
        console.error('Failed to load quick link setup data:', error);
      }
    })();
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (!pasted || !apps.length) return;
    setPasted(false);
    const url = parseTemplate(urlTemplate);
    if (url && BROWSER_PROTOCOLS.includes(url.protocol)) setAppPath('');
    else { const match = guessApplication(urlTemplate, apps); if (match) setAppPath(match.path); }
  }, [apps, pasted, urlTemplate]);

  const app = apps.find((a) => a.path === appPath);
  const appIconDataUrl = appPath ? app?.iconDataUrl || quickLink?.appIconDataUrl : undefined;
  const appOptions = useMemo<MenuOption[]>(() => [
    { value: DEFAULT_BROWSER, label: 'Default Browser', searchText: 'default browser browser', icon: <AppIcon /> },
    ...apps.map((a) => ({ value: a.path, label: a.name, searchText: `${a.name} ${a.bundleId || ''} ${a.path}`, icon: <AppIcon src={a.iconDataUrl} /> })),
  ], [apps]);

  const moveCaret = (pos: number) => requestAnimationFrame(() => { urlRef.current?.focus(); urlRef.current?.setSelectionRange(pos, pos); });

  const insertPlaceholder = (placeholder: string) => {
    const input = urlRef.current;
    const start = input?.selectionStart ?? urlTemplate.length;
    const end = input?.selectionEnd ?? urlTemplate.length;
    // Typing "{" opens the menu; do not double the brace.
    const insertion = start > 0 && urlTemplate[start - 1] === '{' ? placeholder.slice(1) : placeholder;
    setUrlTemplate(urlTemplate.slice(0, start) + insertion + urlTemplate.slice(end));
    moveCaret(start + insertion.length);
  };

  /** File / Folder: the link becomes a file URL opened in Finder or the file's default app. */
  const pickPath = async () => {
    try {
      const picked = String((await window.electron.pickFiles({ allowMultipleSelection: false, canChooseFiles: true, canChooseDirectories: true }))?.[0] || '').trim();
      if (!picked) return;
      const fileUrl = toFileUrl(picked);
      setUrlTemplate(fileUrl);
      moveCaret(fileUrl.length);
      const stat = window.electron.statSync(picked);
      if (stat?.isDirectory) {
        const finder = apps.find((a) => a.bundleId?.toLowerCase() === 'com.apple.finder' || a.name.toLowerCase() === 'finder' || a.path.toLowerCase().endsWith('/finder.app'));
        if (finder) setAppPath(finder.path);
      } else if (stat?.isFile) {
        const def = await window.electron.getDefaultApplication(picked);
        const match = apps.find((a) => a.path === def?.path) || apps.find((a) => a.bundleId && a.bundleId === def?.bundleId) || apps.find((a) => a.name === def?.name);
        if (match?.path || def?.path) setAppPath(match?.path || def!.path);
      }
    } catch (error) {
      console.error('Failed to pick file/folder:', error);
    }
  };

  const submit = async () => {
    if (saving) return;
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = 'Name is required.';
    if (!urlTemplate.trim()) next.urlTemplate = 'URL is required.';
    else if (!isLikelyUrlTemplate(urlTemplate)) next.urlTemplate = 'Use a valid URL template (for example: https://example.com?q={clipboard}).';
    if (Object.keys(next).length) return setErrors(next);
    setSaving(true);
    try {
      await onSave({
        name: name.trim(), urlTemplate: urlTemplate.trim(), icon,
        applicationName: app?.name, applicationPath: app?.path, applicationBundleId: app?.bundleId, appIconDataUrl,
      });
    } catch (error: any) {
      setErrors({ form: String(error?.message || '').trim() || 'Failed to save quick link.' });
    } finally {
      setSaving(false);
    }
  };

  const title = quickLink ? 'Edit Quick Link' : 'Create Quick Link';
  return (
    <FormView title={title} status={errors.form} saveLabel="Save Quick Link" saving={saving} onSave={() => void submit()} onCancel={onCancel}>
      <FormRow label="Name" error={errors.name}>
        <input autoFocus type="text" value={name} placeholder="Quick link name" className={FIELD}
          onChange={(e) => { setName(e.target.value); setErrors((p) => ({ ...p, name: '' })); }} />
      </FormRow>
      <FormRow label="Link" error={errors.urlTemplate}>
        <div className="relative">
          <input ref={urlRef} type="text" value={urlTemplate} placeholder="https://example.com/search?q={clipboard}" className={`${FIELD} pr-10`}
            onChange={(e) => { setUrlTemplate(e.target.value); setErrors((p) => ({ ...p, urlTemplate: '' })); }}
            onPaste={() => setPasted(true)}
            onKeyDown={(e) => { if (e.key === '{' && !e.metaKey && !e.ctrlKey && !e.altKey) requestAnimationFrame(() => setMenuOpen(true)); }} />
          <button ref={menuButtonRef} type="button" title="Add dynamic placeholder" onClick={() => setMenuOpen(!menuOpen)}
            className="absolute right-1 top-1/2 -translate-y-1/2 h-7 px-2 rounded-md border border-[rgba(124,136,154,0.24)] bg-white/[0.04] text-white/60 hover:text-white/80 hover:bg-white/[0.08] transition-colors">
            <Variable className="w-3.5 h-3.5" />
          </button>
        </div>
        <Hint>You can add <strong className="text-white/45">{'{Custom Arguments}'}</strong> to add dynamic values like custom arguments, clipboard text, and time.</Hint>
      </FormRow>
      <FormRow label="Open With">
        <div className="flex items-center gap-2">
          <PreviewBox><IconPreview icon="default" appIconDataUrl={appIconDataUrl} /></PreviewBox>
          <div className="flex-1">
            <Dropdown value={appPath || DEFAULT_BROWSER} options={appOptions} onChange={(value) => setAppPath(value === DEFAULT_BROWSER ? '' : value)}
              searchPlaceholder="Search applications..." noResultsText="No applications found" listMaxHeight={180}
              renderTrigger={(selected) => (
                <span className="min-w-0 flex items-center gap-2">
                  <IconSlot><AppIcon src={appIconDataUrl} /></IconSlot>
                  <span className="truncate">{selected?.label || 'Default Browser'}</span>
                </span>
              )}
              renderOption={(option) => <><IconSlot>{option.icon}</IconSlot><span className="min-w-0 flex-1 truncate">{option.label}</span></>} />
          </div>
        </div>
      </FormRow>
      <FormRow label="Icon">
        <div className="flex items-center gap-2">
          <PreviewBox><IconPreview icon={icon} appIconDataUrl={appIconDataUrl} /></PreviewBox>
          <div className="flex-1">
            <Dropdown value={normalizeQuickLinkIconValue(icon)} options={ICON_OPTIONS} onChange={(value) => setIcon(value as QuickLinkIcon)}
              searchPlaceholder="Search icons..." noResultsText="No icons found" listMaxHeight={240} minMenuWidth={260}
              renderTrigger={() => (
                <span className="min-w-0 flex items-center gap-2">
                  <IconPreview icon={icon} appIconDataUrl={appIconDataUrl} />
                  <span className="truncate">{getQuickLinkIconLabel(icon)}</span>
                </span>
              )}
              renderOption={(option) => <><IconSlot><IconPreview icon={option.value} appIconDataUrl={appIconDataUrl} /></IconSlot><span className="min-w-0 flex-1 truncate">{option.label}</span></>} />
          </div>
        </div>
      </FormRow>
      {menuOpen && (
        <Popover anchorRef={menuButtonRef} width={280} onClose={() => setMenuOpen(false)}>
          {(maxHeight) => (
            <MenuList options={PLACEHOLDERS} maxHeight={Math.min(maxHeight, 220)} noResultsText="No placeholders found"
              onClose={() => { setMenuOpen(false); urlRef.current?.focus(); }}
              onPick={(option) => { setMenuOpen(false); if (option.value === PICK_PATH) void pickPath(); else insertPlaceholder(option.value); }} />
          )}
        </Popover>
      )}
    </FormView>
  );
};

type Props = {
  onClose: () => void;
  initialView: 'search' | 'create';
  commandAliases?: Record<string, string>;
  /** Open the edit form for this quick link straight away. */
  initialEditId?: string;
};

const QuickLinkManager: React.FC<Props> = ({ onClose, initialView, commandAliases = {}, initialEditId }) => {
  const [view, setView] = useState<'search' | 'create' | 'edit'>(initialView);
  const [quickLinks, setQuickLinks] = useState<QuickLink[]>([]);
  const [query, setQuery] = useState('');
  const [fieldsById, setFieldsById] = useState<Record<string, ArgField[]>>({});
  const [argValues, setArgValues] = useState<Record<string, Record<string, string>>>({});
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<QuickLink | undefined>();
  const [prompt, setPrompt] = useState<{ quickLink: QuickLink; fields: ArgField[]; values: Record<string, string> } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    setLoading(true);
    try {
      const all = await window.electron.quickLinkGetAll();
      setQuickLinks(Array.isArray(all) ? all : []);
    } catch (error) {
      console.error('Failed to load quick links:', error);
      setQuickLinks([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    if (view === 'search') inputRef.current?.focus();
  }, [view]);

  useEffect(() => {
    const target = initialEditId && quickLinks.find((ql) => ql.id === initialEditId);
    if (target) { setEditing(target); setView('edit'); }
    // Only when the list first loads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickLinks, initialEditId]);

  const q = query.trim().toLowerCase();
  const aliasMatches = (ql: QuickLink) => Boolean(q) && aliasOf(commandAliases, ql.id).toLowerCase().includes(q);
  const filtered = useMemo(() => {
    if (!q) return quickLinks;
    const hits = quickLinks.filter((ql) => aliasMatches(ql) || [ql.name, ql.urlTemplate, ql.applicationName || ''].some((text) => text.toLowerCase().includes(q)));
    return [...hits.filter(aliasMatches), ...hits.filter((ql) => !aliasMatches(ql))];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quickLinks, q, commandAliases]);
  useEffect(() => setSelectedIndex(0), [filtered]);
  const selected = filtered[selectedIndex];

  const fieldsFor = async (id: string): Promise<ArgField[]> => {
    if (fieldsById[id]) return fieldsById[id];
    try {
      const seen = new Set<string>();
      const fields = ((await window.electron.quickLinkGetDynamicFields(id)) || [])
        .map((f) => ({ key: String(f?.key || f?.name || '').trim(), name: String(f?.name || f?.key || ''), defaultValue: f?.defaultValue }))
        .filter((f) => f.key && !seen.has(f.key.toLowerCase()) && seen.add(f.key.toLowerCase()));
      setFieldsById((prev) => ({ ...prev, [id]: fields }));
      return fields;
    } catch (error) {
      console.error('Failed to load quick link dynamic fields:', error);
      return [];
    }
  };
  useEffect(() => { if (selected) void fieldsFor(selected.id); }, [selected?.id]);
  const selectedFields = selected ? fieldsById[selected.id] || [] : [];

  const openLink = async (id: string, values?: Record<string, string>) => {
    if (!(await window.electron.quickLinkOpen(id, values))) return false;
    await window.electron.hideWindow();
    return true;
  };

  const open = async (target = selected) => {
    if (!target) return;
    try {
      const fields = await fieldsFor(target.id);
      if (!fields.length) return void (await openLink(target.id));
      const values = withDefaults(fields, argValues[target.id]);
      if (fields.length > MAX_INLINE_ARGS) return setPrompt({ quickLink: target, fields, values });
      if (await openLink(target.id, values)) setArgValues(({ [target.id]: _, ...rest }) => rest);
    } catch (error) {
      console.error('Failed to open quick link:', error);
    }
  };

  const mutate = (label: string, fn: () => Promise<unknown>) => async () => {
    try { await fn(); await load(); } catch (error) { console.error(`Failed to ${label}:`, error); }
  };
  const create = () => { setEditing(undefined); setView('create'); };
  const actions: PanelAction[] = [
    { title: 'Open Quick Link', icon: <ExternalLink className="w-4 h-4" />, shortcut: ['↩'], execute: () => open() },
    { title: 'Create Quick Link', icon: <Plus className="w-4 h-4" />, shortcut: ['⌘', 'N'], execute: create },
    { title: 'Edit Quick Link', icon: <Pencil className="w-4 h-4" />, shortcut: ['⌘', 'E'], execute: () => { if (selected) { setEditing(selected); setView('edit'); } } },
    { title: 'Duplicate Quick Link', icon: <Files className="w-4 h-4" />, shortcut: ['⌘', 'D'], execute: mutate('duplicate quick link', async () => selected && window.electron.quickLinkDuplicate(selected.id)) },
    {
      title: 'Delete Quick Link', icon: <Trash2 className="w-4 h-4" />, shortcut: ['⌃', 'X'], style: 'destructive',
      execute: mutate('delete quick link', async () => { if (selected) { await window.electron.quickLinkDelete(selected.id); setQuery(''); } }),
    },
  ];
  const panel = useActionPanel(actions);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (prompt || panel.handleKey(e)) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(filtered.length - 1, 0)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat || e.metaKey) void open();
    } else if (e.key === 'Escape' || (e.key === 'Backspace' && !query)) {
      e.preventDefault();
      onClose();
    }
  };

  if (view !== 'search') {
    // Opened straight into edit: leaving the form closes the manager.
    const leave = () => {
      setEditing(undefined);
      if (view === 'edit' && initialEditId) return onClose();
      setView('search');
      setTimeout(() => inputRef.current?.focus(), 40);
    };
    return (
      <QuickLinkForm quickLink={view === 'edit' ? editing : undefined} onCancel={leave}
        onSave={async (payload) => {
          await (view === 'edit' && editing ? window.electron.quickLinkUpdate(editing.id, payload) : window.electron.quickLinkCreate(payload));
          await load();
          leave();
        }} />
    );
  }

  const placeholders = selected?.urlTemplate.match(/\{[^}]+\}/g) || [];
  return (
    <div className="snippet-view snippet-search-view w-full h-full flex flex-col" onKeyDown={onKeyDown} tabIndex={-1}>
      <ManagerHeader inputRef={inputRef} query={query} setQuery={setQuery} placeholder="Search quick links..." onBack={onClose} onCreate={create} createTitle="Create Quick Link"
        args={selected && selectedFields.length ? {
          fields: selectedFields, values: withDefaults(selectedFields, argValues[selected.id]), idKey: selected.id, onSubmit: () => void open(),
          leadingIcon: <IconPreview icon={selected.icon} appIconDataUrl={selected.appIconDataUrl} />,
          onChange: (key, value) => setArgValues((prev) => ({ ...prev, [selected.id]: { ...withDefaults(selectedFields, prev[selected.id]), [key]: value } })),
        } : undefined} />

      <div className="flex-1 flex min-h-0">
        <ListPane items={filtered} selectedIndex={selectedIndex} setSelectedIndex={setSelectedIndex} onOpen={(ql) => void open(ql)}
          loading={loading} noun="quick link" searching={Boolean(query)} onCreate={create}
          renderItem={(ql) => (
            <div className="flex items-start gap-2">
              <div className="w-4 h-4 mt-0.5 flex items-center justify-center flex-shrink-0 overflow-hidden"><IconPreview icon={ql.icon} appIconDataUrl={ql.appIconDataUrl} /></div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <div className="text-white/80 text-[13px] truncate font-medium leading-tight">{ql.name}</div>
                  {aliasMatches(ql) && (
                    <div className="inline-flex items-center h-5 rounded-md border border-[var(--launcher-chip-border)] bg-[var(--launcher-chip-bg)] px-1.5 text-[0.625rem] font-mono text-[var(--text-subtle)] leading-none flex-shrink-0">
                      {aliasOf(commandAliases, ql.id)}
                    </div>
                  )}
                </div>
                <div className="text-white/35 text-[11px] truncate mt-0.5 leading-tight">{ql.applicationName || 'Default Browser'}</div>
              </div>
            </div>
          )} />

        <div className="flex-1 overflow-y-auto custom-scrollbar">
          {selected ? (
            <div className="p-5 space-y-4">
              <div className="rounded-lg border border-[var(--snippet-divider)] bg-white/[0.03] px-3 py-2">
                <div className="text-[11px] uppercase tracking-wider text-white/35 mb-1">URL Template</div>
                <div className="text-sm text-white/85 break-all font-mono">{selected.urlTemplate}</div>
              </div>
              <div className="pt-1 space-y-1.5">
                <DetailRows rows={[['Open With', selected.applicationName || 'Default Browser'], ['Icon', getQuickLinkIconLabel(selected.icon)], ['Updated', formatDate(selected.updatedAt)]]} />
              </div>
              {placeholders.length > 0 && (
                <div className="pt-2 border-t border-[var(--snippet-divider)]">
                  <div className="text-[11px] uppercase tracking-wider text-white/35 mb-2">Placeholders</div>
                  <div className="flex flex-wrap gap-1.5">
                    {placeholders.map((token, i) => <span key={i} className="px-1.5 py-0.5 rounded bg-white/[0.07] text-white/55 text-[11px] font-mono">{token}</span>)}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center justify-center h-full text-white/50"><p className="text-sm">Select a quick link to preview</p></div>
          )}
        </div>
      </div>

      <ExtensionActionFooter leftContent={<span className="truncate">{filtered.length} quick links</span>}
        primaryAction={selected ? { label: 'Open Quick Link', onClick: () => open(), shortcut: ['↩'] } : undefined}
        actionsButton={{ label: 'Actions', onClick: () => panel.setOpen(true), shortcut: ['⌘', 'K'] }} />

      {prompt && (
        <FillValuesDialog title="Fill Dynamic Values" fields={prompt.fields} values={prompt.values} submitLabel="Open"
          onChange={(values) => setPrompt({ ...prompt, values })} onCancel={() => setPrompt(null)}
          onSubmit={() => void openLink(prompt.quickLink.id, prompt.values).then((ok) => ok && setPrompt(null), (error) => console.error('Failed to open quick link with dynamic values:', error))} />
      )}
      {panel.panel}
    </div>
  );
};

export default QuickLinkManager;
