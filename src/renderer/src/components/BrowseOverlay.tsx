/** A centered, searchable list for jumping between notes, chats and the like. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatRelativeTime } from '../utils/notes';
import { isImeComposing } from '../utils/keyboard';

export type BrowseItem = {
  id: string;
  title: string;
  updatedAt: number;
  /** Text the search also looks in. */
  body?: string;
  prefix?: React.ReactNode;
  /** Shown on the selected or hovered row. */
  action?: { title: string; icon: React.ReactNode; run: () => void; danger?: boolean };
  /** Extra facts after the time, e.g. "12 chars". */
  meta: string[];
};

export const BrowseOverlay: React.FC<{
  items: BrowseItem[];
  currentId: string | null;
  label: string;
  placeholder: string;
  empty: string;
  onSelect: (id: string) => void;
  onClose: () => void;
}> = ({ items, currentId, label, placeholder, empty, onSelect, onClose }) => {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? items.filter((item) => item.title.toLowerCase().includes(q) || (item.body || '').toLowerCase().includes(q)) : items;
  }, [items, query]);
  useEffect(() => setIndex(0), [query]);
  useEffect(() => { listRef.current?.querySelectorAll('[data-browse-item]')[index]?.scrollIntoView({ block: 'nearest' }); }, [index]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e, e.keyCode)) return;
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); }
      else if (step) { e.preventDefault(); setIndex((i) => Math.min(Math.max(i + step, 0), filtered.length - 1)); }
      else if (e.key === 'Enter' && filtered[index]) { e.preventDefault(); e.stopPropagation(); onSelect(filtered[index].id); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [filtered, index, onSelect, onClose]);

  return (
    <div className="fixed inset-0 z-[9999] flex items-center justify-center">
      <div className="absolute inset-0" onClick={onClose} style={{ background: 'var(--bg-scrim)' }} />
      <div className="relative z-10 w-full max-w-[360px] mx-4 overflow-hidden rounded-lg shadow-2xl sc-dropdown-surface">
        <div className="px-3 py-2.5 border-b border-[var(--ui-divider)]">
          <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={placeholder}
            className="w-full bg-transparent text-[var(--text-primary)] text-[13px] placeholder:text-[var(--text-subtle)] outline-none" />
        </div>
        <div className="flex items-center justify-between px-3 pt-2 pb-1">
          <span className="text-[10px] font-semibold text-[var(--text-subtle)] uppercase tracking-wider">{label}</span>
          <span className="text-[10px] text-[var(--text-disabled)]">{filtered.length} {label.toLowerCase()}</span>
        </div>
        <div ref={listRef} className="max-h-[280px] overflow-y-auto custom-scrollbar">
          {filtered.map((item, i) => (
            <div key={item.id} data-browse-item onClick={() => onSelect(item.id)} onMouseEnter={() => setIndex(i)} className="group px-3 py-2 cursor-pointer transition-colors"
              style={i === index ? { background: 'rgba(255,255,255,0.08)' } : undefined}>
              <div className="flex items-center gap-2">
                {item.prefix}
                <span className="text-[12px] text-[var(--text-primary)] font-medium truncate flex-1">{item.title}</span>
                {item.action && (
                  <button title={item.action.title} onClick={(e) => { e.stopPropagation(); item.action!.run(); }}
                    className={`p-1 rounded text-[var(--text-subtle)] ${item.action.danger ? 'hover:text-red-400' : 'hover:text-[var(--text-muted)]'} hover:bg-[var(--bg-secondary)] transition-all ${i === index ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                    {item.action.icon}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-[var(--text-disabled)]">
                {item.id === currentId
                  ? <><span className="w-1.5 h-1.5 rounded-full flex-shrink-0" style={{ background: 'var(--accent)' }} /><span className="text-[var(--text-muted)]">Current</span></>
                  : <span>{formatRelativeTime(item.updatedAt)}</span>}
                {item.meta.map((fact) => <React.Fragment key={fact}><span>&middot;</span><span>{fact}</span></React.Fragment>)}
              </div>
            </div>
          ))}
          {!filtered.length && <div className="px-3 py-4 text-center text-[11px] text-[var(--text-disabled)]">{empty}</div>}
        </div>
      </div>
    </div>
  );
};
