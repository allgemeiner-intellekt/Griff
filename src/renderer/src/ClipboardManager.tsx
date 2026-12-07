/** Clipboard history: filterable list, preview, and actions. Keys resolve in clipboard-keys. */
import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowLeft, ArrowUp, Clipboard, Copy, FileDown, FileText, Image as ImageIcon, Link, Pin, Save, Trash2, X } from 'lucide-react';
import type { ClipboardActivation, ClipboardFilter, ClipboardSummary } from '../../shared/clipboard-view';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { ActionPanel, type PanelAction } from './components/ActionPanel';
import { useI18n } from './i18n';
import { ClipboardListController, type ClipboardListApi } from './utils/clipboard-list-controller';
import { resolveClipboardKey } from './utils/clipboard-keys';
import { isImeComposing } from './utils/keyboard';

/** sc-clipboard:// is a privileged protocol, so images load from any origin (dev is http://localhost). */
const imageUrl = (filePath: string) => `sc-clipboard://image${encodeURI(filePath).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
const FILTERS: ClipboardFilter[] = ['all', 'text', 'image', 'url', 'file'];
const TYPE_ICON: Record<string, typeof FileText> = { image: ImageIcon, url: Link };
const formatDate = (ts: number) => new Date(ts).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

const listApi: ClipboardListApi = {
  open: (sessionId) => window.electron.clipboardSessionOpen(sessionId),
  close: (sessionId) => window.electron.clipboardSessionClose(sessionId),
  query: (sessionId, query) => window.electron.clipboardSessionQuery(sessionId, query),
  item: (sessionId, id) => window.electron.clipboardSessionItem(sessionId, id),
  onChanged: (listener) => window.electron.onClipboardSessionChanged(listener),
  onEnded: (listener) => window.electron.onClipboardSessionEnded(listener),
  paste: (sessionId, id, version) => window.electron.clipboardPasteItem(sessionId, id, version),
  copy: (sessionId, id, version) => window.electron.clipboardCopyItem(sessionId, id, version),
  remove: (id) => window.electron.clipboardDeleteItem(id),
  clear: () => window.electron.clipboardClearHistory(),
  togglePin: (id) => window.electron.clipboardTogglePin(id),
  movePinned: (id, direction) => window.electron.clipboardMovePinned(id, direction),
};

/** Small image for a row; the original loads only in the preview. */
const Thumbnail: React.FC<{ id: string }> = ({ id }) => {
  const [failed, setFailed] = useState(false);
  return failed
    ? <div className="w-7 h-7 rounded flex-shrink-0 flex items-center justify-center text-[var(--text-muted)]"><ImageIcon className="w-4 h-4" /></div>
    : <img src={`sc-clipboard://thumbnail/${encodeURIComponent(id)}`} alt="Clipboard" loading="lazy" className="w-7 h-7 object-cover rounded flex-shrink-0" onError={() => setFailed(true)} />;
};

const Meta: React.FC<{ label: string; value: string; className?: string }> = ({ label, value, className = '' }) => (
  <div className={`grid grid-cols-[90px_minmax(0,1fr)] items-center gap-3 text-xs ${className}`}>
    <span className="text-[var(--text-subtle)]">{label}</span>
    <span className="text-[var(--text-muted)] text-right truncate min-w-0" title={value}>{value}</span>
  </div>
);

const ClipboardManager: React.FC<{ onClose: () => void; onSessionEnded: (restart: boolean) => void }> = ({ onClose, onSessionEnded }) => {
  const { t } = useI18n();
  const ended = useRef(onSessionEnded);
  ended.current = onSessionEnded;
  const [controller] = useState(() => new ClipboardListController(listApi, (restart) => ended.current(restart)));
  const view = useSyncExternalStore(controller.subscribe, controller.getState);
  const { text: searchQuery, filter, items, total, selectedId, selectedIndex, detail } = view;
  const [menu, setMenu] = useState<{ open: boolean; targetId: string | null; index: number }>({ open: false, targetId: null, index: 0 });
  const [frontmostAppName, setFrontmostAppName] = useState<string | null>(null);
  const [status, setStatus] = useState<{ kind: 'success' | 'neutral'; text: string } | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const statusTimer = useRef<number>();

  const focusSearch = useCallback(() => requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true })), []);
  const refreshFrontmost = useCallback(() => window.electron.getLastFrontmostApp().then((app) => setFrontmostAppName(app?.name || null), () => {}), []);
  const flash = (kind: 'success' | 'neutral', text: string) => {
    setStatus({ kind, text });
    window.clearTimeout(statusTimer.current);
    statusTimer.current = window.setTimeout(() => setStatus(null), 3000);
  };

  useEffect(() => { controller.open(); return () => controller.close(); }, [controller]);
  useEffect(() => {
    // Focus now and again shortly: show transitions can steal it.
    focusSearch();
    const timer = window.setTimeout(focusSearch, 40);
    void refreshFrontmost();
    const off = window.electron.onWindowShown(() => { focusSearch(); void refreshFrontmost(); });
    return () => { window.clearTimeout(timer); window.clearTimeout(statusTimer.current); off(); };
  }, [focusSearch, refreshFrontmost]);

  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    const box = listRef.current?.getBoundingClientRect();
    const rect = el?.getBoundingClientRect();
    if (!el || !box || !rect) return;
    if (rect.top < box.top) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    else if (rect.bottom > box.bottom) el.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [selectedIndex, selectedId]);

  // Without a selection the menu still offers "Delete All Entries".
  const openMenu = () => {
    setMenu({ open: true, targetId: controller.target()?.id ?? null, index: 0 });
    setTimeout(() => panelRef.current?.focus(), 0);
  };
  const closeMenu = () => { setMenu((m) => ({ ...m, open: false })); focusSearch(); };
  // The menu belongs to the item it was opened for.
  useEffect(() => { if (menu.open && (menu.targetId !== selectedId || !view.settled)) closeMenu(); }, [menu.open, menu.targetId, selectedId, view.settled]);
  // What Enter, the shortcuts, and the menu act on, fixed for the key press or click.
  const targetId = menu.open ? menu.targetId : selectedId;

  const reportActivation = (outcome: ClipboardActivation, action: 'paste' | 'copy') => {
    if (outcome === 'done' || outcome === 'ignored') return;
    const text = t(outcome === 'changed' ? 'clipboard.notices.itemChanged' : outcome === 'missing' ? 'clipboard.notices.itemGone'
      : outcome === 'keystroke' ? 'clipboard.notices.pasteFailed' : `clipboard.notices.${action}Rejected`);
    flash('neutral', text);
    // The launcher may already be hidden.
    if (action === 'paste' && outcome !== 'changed') void window.electron.reportNoViewStatus('error', text);
  };
  const reportEdit = (done: boolean | undefined) => {
    if (done !== false) return;
    const { state } = controller.getState().status;
    flash('neutral', t(state === 'unreadable' ? 'clipboard.notices.editUnreadable' : state === 'conflict' ? 'clipboard.notices.editConflict' : 'clipboard.notices.editFailed'));
  };

  const selected: ClipboardSummary | undefined = items[selectedIndex];
  const canSaveSnippet = selected?.type === 'text' || selected?.type === 'url';
  const run = {
    paste: async (id: string | null = targetId) => reportActivation(await controller.paste(id), 'paste'),
    copy: async () => reportActivation(await controller.copy(targetId), 'copy'),
    delete: async () => reportEdit(await controller.remove(targetId)),
    pin: async () => reportEdit(await controller.togglePin(targetId)),
    move: async (direction: 'up' | 'down') => reportEdit(await controller.movePinned(direction, targetId)),
    clear: async () => { if (confirm(t('clipboard.confirmDeleteAll'))) reportEdit(await controller.clear()); },
    snippet: async () => {
      const item = controller.target(targetId);
      if (!item || (item.type !== 'text' && item.type !== 'url')) return;
      try {
        const ok = await window.electron.clipboardSaveAsSnippet(item.id, item.version);
        flash(ok ? 'success' : 'neutral', ok ? 'Snippet saved successfully.' : 'Failed to save snippet.');
      } catch (error) {
        console.error('Failed to save clipboard item as snippet:', error);
        flash('neutral', 'Failed to save snippet.');
      }
    },
    file: async () => {
      const item = controller.target(targetId);
      if (item) await window.electron.clipboardSaveAsFile(item.id, item.version).catch((error) => console.error('Failed to save clipboard item as file:', error));
    },
  };

  const icon = (Icon: typeof Copy) => <Icon className="w-4 h-4" />;
  const actions: PanelAction[] = [
    { title: frontmostAppName ? `Paste in ${frontmostAppName}` : 'Paste', icon: icon(Clipboard), shortcut: ['↩'], execute: () => run.paste() },
    { title: 'Copy to Clipboard', icon: icon(Copy), shortcut: ['⌘', '↩'], execute: run.copy },
    { title: selected?.pinned ? 'Unpin Clipboard Entry' : 'Pin Clipboard Entry', icon: icon(Pin), shortcut: ['⌃', 'P'], execute: run.pin },
    ...(controller.canMovePinned(selectedId, 'up') ? [{ title: 'Move Pin Up', icon: icon(ArrowUp), shortcut: ['⌘', '⌥', '↑'], execute: () => run.move('up') }] : []),
    ...(controller.canMovePinned(selectedId, 'down') ? [{ title: 'Move Pin Down', icon: icon(ArrowDown), shortcut: ['⌘', '⌥', '↓'], execute: () => run.move('down') }] : []),
    ...(canSaveSnippet ? [{ title: 'Save as Snippet', icon: icon(Save), shortcut: ['⌃', 'S'], execute: run.snippet }] : []),
    { title: 'Save as File', icon: icon(FileDown), shortcut: ['⌃', '⇧', 'S'], execute: run.file },
    { title: 'Delete', icon: icon(Trash2), shortcut: ['⌃', 'X'], style: 'destructive', execute: run.delete },
    { title: 'Delete All Entries', icon: icon(Trash2), shortcut: ['⌃', '⇧', 'X'], style: 'destructive', execute: run.clear },
  ];

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Candidate keys, and the Enter that confirms them, belong to the input method.
    if (isImeComposing(e.nativeEvent, e.keyCode)) return;
    const command = resolveClipboardKey(e, { showActions: menu.open, rowCount: items.length, searchEmpty: !searchQuery });
    if (command.kind === 'none') return;
    if (command.kind === 'menu-ignore') return void (e.key === 'Enter' && e.preventDefault());
    e.preventDefault();
    switch (command.kind) {
      case 'toggle-actions': return menu.open ? closeMenu() : openMenu();
      case 'quick-paste': return void run.paste(items[command.index].id);
      case 'move-pinned': return void run.move(command.direction);
      case 'move': return controller.move(command.delta);
      case 'menu-move': return setMenu((m) => ({ ...m, index: Math.max(0, Math.min(actions.length - 1, m.index + command.delta)) }));
      case 'menu-run': void actions[menu.index]?.execute(); break;
      case 'menu-close': return closeMenu();
      case 'snippet': if (!canSaveSnippet) return; void run.snippet(); break;
      case 'paste': return void run.paste();
      case 'close': return onClose();
      default: void run[command.kind](); break;
    }
    setMenu((m) => ({ ...m, open: false }));
  };

  const iconClass = 'text-[var(--text-subtle)] hover:text-[var(--text-muted)] transition-colors flex-shrink-0';
  const message = (text: string) => <div className="flex items-center justify-center h-full text-[var(--text-muted)]"><p className="text-sm">{text}</p></div>;
  return (
    <div className="w-full h-full flex flex-col" onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="drag-region flex items-center gap-3 px-5 py-3.5 border-b border-[var(--ui-divider)]">
        <button onClick={onClose} className={`${iconClass} focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0`} tabIndex={-1} title="Back"><ArrowLeft className="w-4 h-4" /></button>
        <input ref={inputRef} type="text" placeholder="Search clipboard history..." value={searchQuery} onChange={(e) => controller.setText(e.target.value)} autoFocus
          className="flex-1 bg-transparent border-none outline-none text-[var(--text-primary)] placeholder:text-[color:var(--text-muted)] text-[15px] font-medium tracking-[0.005em]" />
        {searchQuery && <button onClick={() => controller.setText('')} className={iconClass}><X className="w-4 h-4" /></button>}
      </div>
      <div className="flex items-center gap-1 px-5 py-2.5 border-b border-[var(--ui-divider)]">
        {FILTERS.map((type) => (
          <button key={type} onClick={() => controller.setFilter(type)}
            className={`px-2.5 py-1 text-xs rounded-md border transition-colors ${filter === type
              ? 'bg-[var(--ui-segment-active-bg)] text-[var(--text-primary)] border-[var(--ui-segment-border)]'
              : 'text-[var(--text-muted)] border-transparent hover:text-[var(--text-secondary)] hover:border-[var(--ui-segment-border)] hover:bg-[var(--ui-segment-hover-bg)]'}`}>
            {type.charAt(0).toUpperCase() + type.slice(1)}
          </button>
        ))}
      </div>
      {(view.status.state !== 'ready' || view.status.unsaved) && (
        <div role="status" className="px-5 py-2 text-xs text-[var(--text-secondary)] border-b border-[var(--ui-divider)]">
          {t(view.status.state === 'ready' ? 'clipboard.notices.unsaved' : `clipboard.notices.${view.status.state}`)}
        </div>
      )}
      <div className="flex-1 flex min-h-0">
        <div ref={listRef} className="flex-[0_0_40%] min-w-0 overflow-y-auto custom-scrollbar border-r border-[var(--ui-divider)]"
          onScroll={(e) => { const { scrollHeight, scrollTop, clientHeight } = e.currentTarget; if (scrollHeight - scrollTop - clientHeight < 800) void controller.loadMore(); }}>
          {view.loading ? message('Loading history...') : view.failed && !items.length ? message(t('clipboard.notices.loadFailed')) : !items.length ? message('No items found') : (
            <div className="p-2 space-y-1">
              {items.map((item, index) => {
                const Icon = TYPE_ICON[item.type] || FileText;
                return (
                  <div key={item.id} data-index={index} onClick={() => controller.select(item.id)} onDoubleClick={() => run.paste(item.id)}
                    className={`px-2.5 py-2 rounded-md border cursor-pointer transition-colors ${index === selectedIndex
                      ? 'bg-[var(--launcher-card-selected-bg)] border-transparent' : 'border-transparent hover:border-[var(--launcher-card-border)] hover:bg-[var(--launcher-card-hover-bg)]'}`}>
                    <div className="flex items-center gap-2">
                      {item.type === 'image' ? <Thumbnail id={item.id} /> : <div className="text-[var(--text-muted)] flex-shrink-0"><Icon className="w-4 h-4" /></div>}
                      <div className="flex-1 min-w-0">
                        <div className={`text-[var(--text-secondary)] text-[13px] truncate${item.type === 'image' ? ' leading-tight' : ''}`}>{item.preview}</div>
                        {item.type === 'image' && <div className="text-[var(--text-muted)] text-[11px] leading-tight truncate whitespace-nowrap">{item.width} × {item.height}</div>}
                      </div>
                      {item.pinned && <Pin className="w-3.5 h-3.5 text-[var(--text-muted)] flex-shrink-0" />}
                      {index < 9 && (
                        <span className="inline-flex items-center gap-0.5 flex-shrink-0">
                          {['⌘', index + 1].map((k) => <kbd key={k} className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--kbd-bg)] text-[10px] font-medium text-[var(--text-muted)]">{k}</kbd>)}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {selected ? (
            <>
              <div className="flex-1 min-h-0 overflow-auto custom-scrollbar p-3.5 flex items-center justify-center">
                {selected.type === 'image' ? detail && (
                  <img key={detail.id} src={imageUrl(detail.content)} alt="Clipboard" className="max-w-full max-h-full object-contain" onError={(e) => {
                    // The stored copy is gone: try the file it came from.
                    const img = e.currentTarget;
                    if (detail.sourcePath && img.dataset.fallback !== '1') { img.dataset.fallback = '1'; img.src = imageUrl(detail.sourcePath); }
                  }} />
                ) : (
                  <pre className="w-full self-start text-[var(--text-secondary)] text-xs whitespace-pre-wrap break-words font-mono leading-normal">{detail ? detail.content : selected.preview}</pre>
                )}
              </div>
              <div className="shrink-0 px-5 pt-3 pb-4 border-t border-[var(--ui-divider)]">
                <Meta label="Date" value={formatDate(selected.timestamp)} />
                {detail?.filename && <Meta label="Filename" value={detail.filename} className="mt-2" />}
                {detail?.sourcePath && <Meta label="Source path" value={detail.sourcePath} className="mt-2" />}
              </div>
            </>
          ) : message('Select an item to preview')}
        </div>
      </div>
      <ExtensionActionFooter
        leftContent={status ? (
          <span className="inline-flex items-center gap-2 min-w-0">
            {status.kind === 'success' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/90 shadow-[0_0_0_3px_rgba(52,211,153,0.18)] flex-shrink-0" />}
            <span className="truncate text-[var(--text-secondary)]">{status.text}</span>
          </span>
        ) : <span className="truncate">{view.failed ? t('clipboard.notices.loadFailed') : `${total} items`}</span>}
        primaryAction={selected ? { label: actions[0].title, onClick: () => run.paste(), shortcut: ['↩'] } : undefined}
        actionsButton={{ label: 'Actions', onClick: openMenu, shortcut: ['⌘', 'K'] }} />
      {menu.open && (
        <ActionPanel actions={actions} selectedIndex={menu.index} onHover={(index) => setMenu((m) => ({ ...m, index }))} panelRef={panelRef}
          onClose={() => setMenu((m) => ({ ...m, open: false }))} onRun={(action) => { void action.execute(); setMenu((m) => ({ ...m, open: false })); }} />
      )}
    </div>
  );
};

export default ClipboardManager;
