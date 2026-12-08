/** Anchored popover menus: a searchable, keyboard-driven option list and a dropdown built on it. */
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';
import { isImeComposing } from '../utils/keyboard';

export type MenuOption = {
  value: string;
  label: string;
  searchText?: string;
  icon?: React.ReactNode;
  /** Options with a group render under its heading, in order. */
  group?: string;
  disabled?: boolean;
};

const PAD = 10;

/** A portal positioned under (or above, when cramped) its anchor; closes on outside click. */
export const Popover: React.FC<{
  anchorRef: React.RefObject<HTMLElement>;
  onClose: () => void;
  width?: number;
  children: (maxHeight: number) => React.ReactNode;
  onKeyDown?: (event: React.KeyboardEvent) => void;
}> = ({ anchorRef, onClose, width = 280, children, onKeyDown }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top?: number; bottom?: number; left: number; width: number; maxHeight: number }>({ top: -9999, left: 0, width, maxHeight: 220 });
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const update = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (!rect) return;
      const w = Math.max(width, rect.width);
      const below = window.innerHeight - rect.bottom - PAD;
      const above = rect.top - PAD;
      const up = below < 200 && above > below;
      // The list's cap; the search row takes about 50px more.
      const maxHeight = Math.max(120, Math.floor((up ? above : below) - 60));
      setPos({
        ...(up ? { bottom: window.innerHeight - rect.top + 8 } : { top: rect.bottom + 8 }),
        left: Math.min(Math.max(PAD, rect.left), Math.max(PAD, window.innerWidth - w - PAD)),
        width: w,
        maxHeight,
      });
    };
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!ref.current?.contains(target) && !anchorRef.current?.contains(target)) close.current();
    };
    document.addEventListener('mousedown', onDown, true);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      document.removeEventListener('mousedown', onDown, true);
    };
  }, [anchorRef, width]);

  return createPortal(
    <div ref={ref} className="fixed z-[120] overflow-hidden sc-dropdown-surface" style={{ top: pos.top, bottom: pos.bottom, left: pos.left, width: pos.width }} onKeyDown={onKeyDown}>
      {children(pos.maxHeight)}
    </div>,
    document.body
  );
};

/** Filterable options with ↑↓/↩/Esc; focus starts in the search field. */
export const MenuList: React.FC<{
  options: MenuOption[];
  onPick: (option: MenuOption) => void;
  onClose: () => void;
  selectedValue?: string;
  searchPlaceholder?: string;
  noResultsText?: string;
  maxHeight: number;
  renderOption?: (option: MenuOption) => React.ReactNode;
  /** Tab picks the highlighted option, like Enter (an inline completion menu). */
  tabPicks?: boolean;
}> = ({ options, onPick, onClose, selectedValue, searchPlaceholder = 'Search...', noResultsText = 'No results found', maxHeight, renderOption, tabPicks }) => {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => `${o.label} ${o.searchText || ''}`.toLowerCase().includes(q)) : options;
  }, [options, query]);
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const selected = filtered.findIndex((o) => o.value === selectedValue && !o.disabled);
    setIndex(selected >= 0 ? selected : 0);
  }, [filtered, selectedValue]);
  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${index}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [index]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (isImeComposing(event.nativeEvent, event.keyCode)) return;
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    const pick = event.key === 'Enter' || (tabPicks && event.key === 'Tab');
    if (!step && !pick && event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === 'Escape') onClose();
    else if (step) setIndex((i) => Math.min(Math.max(i + step, 0), Math.max(filtered.length - 1, 0)));
    else if (filtered[index] && !filtered[index].disabled) onPick(filtered[index]);
  };

  return (
    <div onKeyDown={onKeyDown}>
      <div className="sc-dropdown-search border-b sc-dropdown-divider">
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder={searchPlaceholder} className="sc-dropdown-search-input" />
      </div>
      <div ref={listRef} className="sc-dropdown-list overflow-y-auto" style={{ maxHeight }}>
        {filtered.map((option, i) => (
          <React.Fragment key={option.value || `${option.label}-${i}`}>
            {option.group && option.group !== filtered[i - 1]?.group && (
              <div className="px-2.5 pt-1.5 pb-1 text-[11px] uppercase tracking-wider text-[var(--text-subtle)]">{option.group}</div>
            )}
            <button type="button" data-index={i} tabIndex={-1} disabled={option.disabled} aria-selected={i === index}
              onMouseMove={() => setIndex(i)} onClick={() => onPick(option)} className="sc-dropdown-item">
              {renderOption ? <span className="min-w-0 flex-1 flex items-center gap-2">{renderOption(option)}</span> : (
                <>
                  {option.icon && <span className="w-4 h-4 flex-shrink-0 flex items-center justify-center">{option.icon}</span>}
                  <span className="min-w-0 flex-1 truncate">{option.label}</span>
                </>
              )}
              {option.value && option.value === selectedValue && <Check className="w-3.5 h-3.5 text-[var(--accent)] flex-shrink-0" />}
            </button>
          </React.Fragment>
        ))}
        {!filtered.length && <div className="sc-dropdown-empty">{noResultsText}</div>}
      </div>
    </div>
  );
};

/** A select-like trigger with a searchable option menu. */
export const Dropdown: React.FC<{
  value: string;
  options: MenuOption[];
  onChange: (value: string) => void;
  renderTrigger?: (selected: MenuOption | undefined) => React.ReactNode;
  renderOption?: (option: MenuOption) => React.ReactNode;
  searchPlaceholder?: string;
  noResultsText?: string;
  listMaxHeight?: number;
  minMenuWidth?: number;
}> = ({ value, options, onChange, renderTrigger, renderOption, searchPlaceholder, noResultsText, listMaxHeight = 220, minMenuWidth = 300 }) => {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = options.find((o) => o.value === value);
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) requestAnimationFrame(() => triggerRef.current?.focus());
  };
  return (
    <>
      <button ref={triggerRef} type="button" aria-expanded={open} className="sc-dropdown-trigger" onClick={() => setOpen(!open)}
        onKeyDown={(e) => {
          if (['Enter', ' ', 'ArrowDown'].includes(e.key)) { e.preventDefault(); setOpen(true); }
        }}>
        <span className="min-w-0 flex-1 truncate">{renderTrigger ? renderTrigger(selected) : <span className="truncate">{selected?.label || 'Select an option'}</span>}</span>
        <ChevronDown className="sc-dropdown-trigger-caret w-3.5 h-3.5" />
      </button>
      {open && (
        <Popover anchorRef={triggerRef} width={minMenuWidth} onClose={() => close(false)}>
          {(maxHeight) => (
            <MenuList options={options} selectedValue={value} maxHeight={Math.min(maxHeight, listMaxHeight)} renderOption={renderOption}
              searchPlaceholder={searchPlaceholder} noResultsText={noResultsText} onClose={() => close()}
              onPick={(option) => { onChange(option.value); close(); }} />
          )}
        </Popover>
      )}
    </>
  );
};
