/**
 * Menu item search: lists and presses the menu items of the app that was
 * frontmost before the launcher opened. An item's own shortcut also runs it.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronRight, Menu as MenuIcon, X } from 'lucide-react';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { useActionPanel } from './components/ActionPanel';

type MenuItemInfo = { path: string; title: string; fullPath: string; shortcut?: string | null; enabled: boolean };

const KEY_GLYPHS: Record<string, string> = {
  Backspace: '⌫', Tab: '⇥', Enter: '↩', Return: '↩', Escape: '⎋', Delete: '⌦', ' ': '␣', Spacebar: '␣',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→', Home: '↖', End: '↘', PageUp: '⇞', PageDown: '⇟',
};
const MODIFIERS = ['⌘', '⌥', '⇧', '⌃'];

/** A key event as the helper's shortcut glyphs (⌃⌥⇧⌘ then the key); null without a command modifier. */
function eventShortcut(e: React.KeyboardEvent): string | null {
  if (!e.metaKey && !e.ctrlKey && !e.altKey) return null;
  const key = KEY_GLYPHS[e.key] || (e.key.length === 1 ? e.key.toUpperCase() : '');
  return key ? `${e.ctrlKey ? '⌃' : ''}${e.altKey ? '⌥' : ''}${e.shiftKey ? '⇧' : ''}${e.metaKey ? '⌘' : ''}${key}` : null;
}

/** "⇧⌘X" → chips: each modifier, then the key. */
const ShortcutChips: React.FC<{ shortcut: string }> = ({ shortcut }) => {
  const chars = [...shortcut];
  const mods = chars.findIndex((c) => !MODIFIERS.includes(c));
  const tokens = mods < 0 ? chars : [...chars.slice(0, mods), chars.slice(mods).join('')];
  return (
    <span className="flex items-center gap-1 flex-shrink-0 ml-2">
      {tokens.map((t, i) => <kbd key={i} className="inline-flex items-center justify-center min-w-[20px] h-[20px] px-1.5 rounded-[5px] bg-[var(--kbd-bg)] text-[12px] text-[var(--text-secondary)] font-medium">{t}</kbd>)}
    </span>
  );
};

const MenuItemSearch: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [items, setItems] = useState<MenuItemInfo[]>([]);
  const [status, setStatus] = useState<{ loading: boolean; error: string | null }>({ loading: true, error: null });
  const [app, setApp] = useState<{ name: string; icon: string | null }>({ name: '', icon: null });
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const loadSeq = useRef(0);

  // Reloads whenever the launcher shows: the frontmost app may have changed.
  const load = useCallback(() => {
    const seq = ++loadSeq.current;
    setStatus({ loading: true, error: null });
    setItems([]);
    setQuery('');
    void window.electron.getAppMenuItems().then((result) => {
      if (loadSeq.current !== seq) return;
      setApp({ name: result.appName || '', icon: result.appIconDataUrl || null });
      setItems(result.ok && result.items ? result.items : []);
      setStatus({ loading: false, error: result.ok && result.items ? null : result.error || 'Failed to load menu items' });
    });
  }, []);
  useEffect(() => { load(); return window.electron.onWindowShown(load); }, [load]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((item) => [item.title, item.fullPath, item.path].some((text) => text.toLowerCase().includes(q))) : items;
  }, [items, query]);
  useEffect(() => setSelectedIndex(0), [filtered]);
  useEffect(() => { listRef.current?.querySelector(`[data-index="${selectedIndex}"]`)?.scrollIntoView({ block: 'nearest' }); }, [selectedIndex]);
  const selected = filtered[selectedIndex] || null;

  /** Hide the launcher first so the target app is frontmost when the item is pressed. */
  const press = async (item: MenuItemInfo | null) => {
    if (!item?.enabled) return;
    try { await window.electron.hideWindow(); } catch {}
    const result = await window.electron.pressAppMenuItem(item.fullPath);
    onClose();
    if (!result.ok) console.warn('[MenuItemSearch] press failed:', result.error);
  };

  const panel = useActionPanel(selected ? [{ title: 'Open Menu Item', icon: <MenuIcon size={14} />, shortcut: ['↩'], section: 'actions', execute: () => press(selected) }] : [], { searchable: true });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (panel.handleKey(e) || panel.open) return;
    if (e.key === 'Escape' || (e.key === 'Backspace' && !query)) { e.preventDefault(); onClose(); return; }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(filtered.length - 1, 0))); return; }
    if (e.key === 'Enter' && selected) { e.preventDefault(); void press(selected); return; }
    const combo = eventShortcut(e);
    const match = combo && items.find((item) => item.enabled && item.shortcut === combo);
    if (match) { e.preventDefault(); void press(match); }
  };

  const message = status.loading ? 'Loading menu items…' : status.error || (!filtered.length ? (query ? 'No matching menu items' : 'No menu items found') : '');
  return (
    <div className="snippet-view flex flex-col h-full" onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="snippet-header drag-region flex h-16 items-center gap-2 px-4">
        <button onClick={onClose} className="text-white/40 hover:text-white/70 transition-colors flex-shrink-0" tabIndex={-1} title="Back"><ArrowLeft className="w-4 h-4" /></button>
        <input type="text" placeholder="Filter by menu item title..." value={query} onChange={(e) => setQuery(e.target.value)} autoFocus
          className="min-w-0 flex-1 bg-transparent border-none outline-none text-white/95 placeholder:text-[color:var(--text-subtle)] text-[15px] font-medium tracking-[0.005em]" />
        <div className="flex items-center gap-2 flex-shrink-0">
          {query && <button onClick={() => setQuery('')} className="text-white/30 hover:text-white/60 transition-colors flex-shrink-0"><X className="w-4 h-4" /></button>}
          {app.name && (
            <div className="flex items-center gap-1.5 text-white/55 text-[13px] font-medium">
              <span className="truncate max-w-[160px]">{app.name}</span>
              {app.icon && <img src={app.icon} alt="" className="w-4 h-4 object-contain" draggable={false} />}
            </div>
          )}
        </div>
      </div>
      <div ref={listRef} className="flex-1 min-h-0 overflow-y-auto custom-scrollbar">
        {message ? (
          <div className={`flex items-center justify-center h-full px-8 text-center ${status.error ? 'text-[#f87171] text-[13px] leading-snug' : 'text-white/30 text-sm'}`}>{message}</div>
        ) : (
          <div className="p-2 space-y-1">
            {filtered.map((item, index) => {
              const segments = item.fullPath.split('>').map((s) => s.trim()).filter(Boolean);
              return (
                <div key={`${item.fullPath}-${index}`} data-index={index} onClick={() => setSelectedIndex(index)} onMouseEnter={() => setSelectedIndex(index)} onDoubleClick={() => void press(item)}
                  className={`px-2.5 py-2 rounded-md border cursor-pointer transition-colors ${index === selectedIndex
                    ? 'bg-[var(--launcher-card-selected-bg)] border-[var(--launcher-card-border)]'
                    : 'border-transparent hover:bg-[var(--launcher-card-hover-bg)] hover:border-[var(--launcher-card-border)]'} ${item.enabled ? '' : 'opacity-40'}`}>
                  <div className="flex items-center gap-2.5 min-w-0">
                    {app.icon ? <img src={app.icon} alt="" className="w-[18px] h-[18px] object-contain flex-shrink-0" draggable={false} /> : <MenuIcon className="w-3.5 h-3.5 text-white/40 flex-shrink-0" />}
                    {/* The path from the top menu; only the item itself is bright. */}
                    <div className="min-w-0 flex-1 flex items-center gap-1.5 text-[13px] leading-tight">
                      {segments.map((segment, i) => (
                        <React.Fragment key={i}>
                          <span className={i === segments.length - 1 ? 'text-[var(--text-primary)] font-medium truncate' : 'text-[var(--text-subtle)] flex-shrink-0'}>{segment}</span>
                          {i < segments.length - 1 && <ChevronRight className="w-3 h-3 text-[var(--text-disabled)] flex-shrink-0" />}
                        </React.Fragment>
                      ))}
                    </div>
                    {item.shortcut && <ShortcutChips shortcut={item.shortcut} />}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <ExtensionActionFooter
        leftContent={<div className="flex items-center gap-2 min-w-0"><MenuIcon className="w-4 h-4 text-white/45" /><span className="truncate">{filtered.length} menu items</span></div>}
        primaryAction={selected ? { label: 'Open', onClick: () => void press(selected), disabled: !selected.enabled, shortcut: ['↩'] } : undefined}
        actionsButton={{ label: 'Actions', onClick: () => panel.setOpen(true), shortcut: ['⌘', 'K'] }} />
      {panel.panel}
    </div>
  );
};

export default MenuItemSearch;
