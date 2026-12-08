/** The launcher's canvas search: canvases with thumbnails; opening one hands off to the canvas window. */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Download, Files, Palette, Pencil, Pin, PinOff, Plus, Trash2 } from 'lucide-react';
import type { Canvas } from '../types/electron';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import ConfirmDeleteDialog from './components/ConfirmDeleteDialog';
import { useActionPanel, type PanelAction } from './components/ActionPanel';
import { FillValuesDialog, ListPane, ManagerHeader } from './components/ManagerKit';
import IconCodeEditor from './icons/Snippet';
import { useI18n } from './i18n';
import { buildAppDeepLink } from '../../shared/app-identity';

const ICON_STYLE = {
  '--nc-gradient-1-color-1': '#fcd34d', '--nc-gradient-1-color-2': '#d97706', '--nc-gradient-2-color-1': '#fef3c7b8', '--nc-gradient-2-color-2': '#fcd34d90',
} as React.CSSProperties;

const CanvasSearchInline: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { t, locale } = useI18n();
  const [canvases, setCanvases] = useState<Canvas[]>([]);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [rename, setRename] = useState<{ canvas: Canvas; title: string } | null>(null);
  const [thumbnails, setThumbnails] = useState<Record<string, string>>({});
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => setCanvases(await window.electron.canvasGetAll()), []);
  useEffect(() => {
    void load();
    const offList = window.electron.onCanvasListUpdated(() => void load());
    // The editor saves a thumbnail when a canvas closes.
    const offThumb = window.electron.onCanvasThumbnailUpdated(async (id: string) => {
      const thumb = await window.electron.canvasGetThumbnail(id);
      if (thumb) setThumbnails((prev) => ({ ...prev, [id]: thumb }));
    });
    return () => { offList(); offThumb(); };
  }, [load]);
  useEffect(() => {
    let alive = true;
    void Promise.all(canvases.map(async (c) => [c.id, await window.electron.canvasGetThumbnail(c.id)] as const)).then((pairs) => {
      if (alive) setThumbnails(Object.fromEntries(pairs.filter(([, thumb]) => thumb)) as Record<string, string>);
    });
    return () => { alive = false; };
  }, [canvases]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? canvases.filter((c) => c.title.toLowerCase().includes(q)) : canvases;
  }, [canvases, query]);
  useEffect(() => setSelectedIndex((i) => Math.min(i, Math.max(0, filtered.length - 1))), [filtered.length]);
  const selected = filtered[selectedIndex] || null;

  const relative = (ts: number) => {
    const diff = Date.now() - ts;
    if (diff < 60_000) return t('canvas.time.justNow');
    const format = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    if (diff < 3_600_000) return format.format(-Math.floor(diff / 60_000), 'minute');
    if (diff < 86_400_000) return format.format(-Math.floor(diff / 3_600_000), 'hour');
    if (diff < 604_800_000) return format.format(-Math.floor(diff / 86_400_000), 'day');
    return new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(new Date(ts));
  };
  const absolute = (ts: number) => {
    const d = new Date(ts);
    const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(d);
    return d.toDateString() === new Date().toDateString() ? time : `${new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' }).format(d)} · ${time}`;
  };

  const create = () => window.electron.openCanvasWindow('create');
  const open = (canvas: Canvas) => window.electron.openCanvasWindow('edit', JSON.stringify({ id: canvas.id }));
  const icon = (Icon: typeof Plus) => <Icon className="w-3.5 h-3.5" />;
  const actions: PanelAction[] = [
    { title: t('canvas.actions.new'), icon: icon(Plus), shortcut: ['⌘', 'N'], section: 'actions', execute: create },
    ...(selected ? [
      { title: t('canvas.actions.open'), icon: icon(Palette), shortcut: ['↩'], section: 'actions', execute: () => open(selected) },
      { title: t('canvas.actions.rename'), icon: icon(Pencil), shortcut: ['⌘', 'R'], section: 'actions', execute: () => setRename({ canvas: selected, title: selected.title }) },
      { title: t('canvas.actions.duplicate'), icon: icon(Files), shortcut: ['⌘', 'D'], section: 'actions', execute: () => window.electron.canvasDuplicate(selected.id).then(load) },
      { title: t('canvas.actions.copyDeeplink'), icon: icon(Copy), shortcut: ['⇧', '⌘', 'D'], section: 'actions', execute: () => navigator.clipboard.writeText(buildAppDeepLink('canvas', selected.id)) },
      { title: t('canvas.actions.exportJson'), icon: icon(Download), shortcut: ['⇧', '⌘', 'E'], section: 'manage', execute: () => window.electron.canvasExport(selected.id, 'json') },
      { title: selected.pinned ? t('canvas.actions.unpin') : t('canvas.actions.pin'), icon: icon(selected.pinned ? PinOff : Pin), shortcut: ['⇧', '⌘', 'P'], section: 'manage', execute: () => window.electron.canvasTogglePin(selected.id).then(load) },
      { title: t('canvas.actions.delete'), icon: icon(Trash2), shortcut: ['⌃', 'X'], style: 'destructive' as const, section: 'danger', execute: () => setConfirmDelete(true) },
    ] : []),
  ];
  const panel = useActionPanel(actions);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (confirmDelete || rename || panel.handleKey(e)) return;
    if (e.key === 'Escape' || (e.key === 'Backspace' && !query)) { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(filtered.length - 1, 0))); }
    else if (e.key === 'Enter' && selected) { e.preventDefault(); void open(selected); }
  };

  const saveRename = async () => {
    const title = rename?.title.trim();
    if (!rename || !title) return;
    await window.electron.canvasUpdate(rename.canvas.id, { title });
    void load();
    setRename(null);
  };

  const thumb = selected && thumbnails[selected.id];
  return (
    <div className="snippet-view flex flex-col h-full" onKeyDown={onKeyDown} tabIndex={-1}>
      <ManagerHeader inputRef={inputRef} query={query} setQuery={(q) => { setQuery(q); setSelectedIndex(0); }} placeholder={t('canvas.searchPlaceholder')}
        onBack={onClose} onCreate={create} createTitle={t('canvas.actions.new')} />
      {!canvases.length && !query ? (
        <div className="flex-1 flex items-center justify-center">
          <div className="text-center">
            <div className="mb-3 flex justify-center"><IconCodeEditor size="40px" style={ICON_STYLE} /></div>
            <p className="text-[14px] font-medium text-white/70 mb-1">{t('canvas.empty.title')}</p>
            <p className="text-[12px] text-white/40 mb-4">{t('canvas.empty.description')}</p>
            <button onClick={create} className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--snippet-divider-strong)] bg-white/[0.14] text-xs text-[var(--text-primary)] hover:bg-white/[0.2] transition-colors">
              {t('canvas.actions.new')}
            </button>
            <p className="text-[11px] text-white/30 mt-2">{t('canvas.empty.shortcutHint')}</p>
          </div>
        </div>
      ) : (
        <div className="flex-1 flex min-h-0">
          <ListPane items={filtered} selectedIndex={selectedIndex} setSelectedIndex={setSelectedIndex} onOpen={open} loading={false} noun="canvas" searching onCreate={create}
            empty={t('canvas.empty.noSearchResults')}
            renderItem={(canvas) => (
              <>
                <div className="flex items-center gap-2">
                  <span className="flex-shrink-0"><IconCodeEditor size="14px" style={ICON_STYLE} /></span>
                  <span className="text-white/80 text-[13px] truncate font-medium leading-tight">{canvas.title || t('canvas.untitled')}</span>
                  {canvas.pinned && <Pin className="w-3 h-3 text-amber-300/80 flex-shrink-0" />}
                </div>
                <div className="mt-0.5 text-[11px] text-[var(--text-subtle)] pl-6 flex items-center gap-1.5">
                  <span>{relative(canvas.updatedAt)}</span><span className="text-[var(--text-muted)]">·</span><span>{absolute(canvas.updatedAt)}</span>
                </div>
              </>
            )} />
          <div className="flex-1 flex flex-col min-h-0 border-l border-[var(--snippet-divider)]">
            {thumb ? (
              <>
                <div className="flex-1 flex items-center justify-center p-5 min-h-0">
                  <img src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(thumb)}`} alt={selected!.title} className="max-w-full max-h-full object-contain rounded-lg block" />
                </div>
                <div className="px-5 pb-4 flex-shrink-0">
                  <p className="text-[13px] font-medium text-[var(--text-primary)] truncate mb-2">{selected!.title}</p>
                  <div className="pt-2.5 border-t border-[var(--ui-divider)] flex items-center justify-between gap-3 text-xs">
                    <span className="text-[var(--text-subtle)]">{t('canvas.modified')}</span>
                    <span className="text-[var(--text-muted)] text-right truncate">{absolute(selected!.updatedAt)}</span>
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center gap-3 text-white/20">
                <IconCodeEditor size="36px" style={ICON_STYLE} />
                <p className="text-[12px]">{selected ? t('canvas.preview.empty') : t('canvas.preview.selectPrompt')}</p>
              </div>
            )}
          </div>
        </div>
      )}
      {rename && (
        <FillValuesDialog title={t('canvas.rename.title')} fields={[{ key: 'title', name: t('canvas.rename.placeholder') }]} values={{ title: rename.title }}
          onChange={(values) => setRename({ ...rename, title: values.title })} onCancel={() => setRename(null)} onSubmit={() => void saveRename()} submitLabel={t('common.save')} />
      )}
      {confirmDelete && selected && (
        <ConfirmDeleteDialog title={t('canvas.delete.title', { title: selected.title })} message={t('canvas.delete.description')} confirmLabel={t('common.delete')}
          onCancel={() => setConfirmDelete(false)} onConfirm={async () => { await window.electron.canvasDelete(selected.id); void load(); setConfirmDelete(false); }} />
      )}
      {panel.panel}
      <ExtensionActionFooter leftContent={<span className="text-[11px] text-white/30">{t('canvas.count', { count: filtered.length, plural: filtered.length === 1 ? '' : 'es' })}</span>}
        primaryAction={selected ? { label: t('common.open'), onClick: () => open(selected), shortcut: ['↩'] } : undefined}
        actionsButton={{ label: t('common.actions'), onClick: () => panel.setOpen(!panel.open), shortcut: ['⌘', 'K'] }} />
    </div>
  );
};

export default CanvasSearchInline;
