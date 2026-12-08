/**
 * The ⌘K actions panel shared by the launcher and every extension view, plus
 * the keyboard plumbing around it: ⌘K toggles, ↑↓/↩/Esc drive the open panel,
 * and any action whose shortcut has a modifier fires from the view directly.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { getLauncherFloatingPanelStyle } from './launcher-overlay-style';
import { isImeComposing } from '../utils/keyboard';
import { useI18n } from '../i18n';

export type PanelAction = {
  id?: string;
  title: string;
  execute: () => unknown;
  icon?: React.ReactNode;
  /** Display keys, e.g. ['⌘', 'E']. */
  shortcut?: string[];
  style?: 'default' | 'destructive';
  separatorBefore?: boolean;
  /** A divider is drawn where the section changes. */
  section?: string;
  disabled?: boolean;
};

export const KBD = 'inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded bg-[var(--kbd-bg)] text-[11px] font-medium text-[var(--text-muted)]';
export const Kbd: React.FC<{ keys: string[] }> = ({ keys }) => <>{keys.map((key, i) => <kbd key={i} className={KBD}>{key}</kbd>)}</>;

const hasClass = (name: string) => document.documentElement.classList.contains(name) || document.body.classList.contains(name);
export const isGlassyTheme = () => hasClass('sc-glassy');
export const isNativeLiquidGlass = () => hasClass('sc-native-liquid-glass');

const MODIFIERS: Record<string, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'> = { '⌘': 'metaKey', '⌃': 'ctrlKey', '⌥': 'altKey', '⇧': 'shiftKey' };
const KEY_NAMES: Record<string, string> = { '↩': 'enter', '⌫': 'backspace', '⌦': 'delete', '↑': 'arrowup', '↓': 'arrowdown', '←': 'arrowleft', '→': 'arrowright', esc: 'escape', space: ' ' };

type KeyLike = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;

/** Whether a key event is exactly the displayed shortcut (modifiers must match). */
export function matchesShortcut(event: KeyLike, keys: string[]): boolean {
  const main = keys.filter((key) => !MODIFIERS[key]);
  if (main.length !== 1) return false;
  for (const [symbol, flag] of Object.entries(MODIFIERS)) if (Boolean(event[flag]) !== keys.includes(symbol)) return false;
  const want = KEY_NAMES[main[0].toLowerCase()] || main[0].toLowerCase();
  const key = String(event.key || '').toLowerCase();
  if (want === 'enter') return key === 'enter' || event.code === 'Enter' || event.code === 'NumpadEnter';
  // Option and Shift change event.key; the physical code does not.
  return key === want || event.code === `Key${want.toUpperCase()}` || event.code === `Digit${want}`;
}

type ActionPanelProps = {
  actions: PanelAction[];
  selectedIndex: number;
  onHover: (index: number) => void;
  onRun: (action: PanelAction) => void;
  onClose: () => void;
  panelRef?: React.Ref<HTMLDivElement>;
  onKeyDown?: (event: React.KeyboardEvent<HTMLDivElement>) => void;
  wide?: boolean;
  /** Shows a filter field; the caller filters `actions`. */
  search?: { query: string; setQuery: (query: string) => void };
  /** Opens as a context menu at this point instead of above the footer. */
  at?: { x: number; y: number };
};

export const ActionPanel: React.FC<ActionPanelProps> = ({ actions, selectedIndex, onHover, onRun, onClose, panelRef, onKeyDown, wide, search, at }) => {
  const { t } = useI18n();
  const noContextMenu = (e: React.MouseEvent) => e.preventDefault();
  return (
    <div className="fixed inset-0 z-50" onClick={onClose} style={at ? undefined : { background: 'var(--bg-scrim)' }}
      onContextMenu={at ? (e) => { e.preventDefault(); onClose(); } : undefined}>
      <div ref={panelRef} tabIndex={0} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()} onContextMenu={at ? noContextMenu : undefined}
        className={`absolute ${at ? 'w-80 max-h-[60vh]' : `bottom-12 right-3 ${wide ? 'w-96' : 'w-80'} max-h-[65vh]`} rounded-xl overflow-hidden flex flex-col shadow-2xl outline-none focus:outline-none focus-visible:outline-none ring-0 focus:ring-0 focus-visible:ring-0`}
        style={{ ...(at && { left: Math.min(at.x, window.innerWidth - 340), top: Math.min(at.y, window.innerHeight - 320) }), ...getLauncherFloatingPanelStyle(isNativeLiquidGlass(), isGlassyTheme()) }}>
        {search && (
          <div className="px-3 py-2.5 border-b border-[var(--ui-divider)]">
            <input autoFocus value={search.query} onChange={(e) => search.setQuery(e.target.value)} placeholder={t('common.searchActions')}
              className="w-full bg-transparent text-[var(--text-primary)] text-[13px] placeholder:text-[var(--text-subtle)] outline-none" />
          </div>
        )}
        <div className="flex-1 overflow-y-auto py-1">
          {!actions.length && <div className="px-3 py-4 text-center text-[11px] text-[var(--text-disabled)]">{search ? t('common.noActionsFound') : t('common.noActions')}</div>}
          {actions.map((action, index) => {
            const danger = action.style === 'destructive';
            const selected = index === selectedIndex;
            const divider = action.separatorBefore || (index > 0 && action.section !== undefined && action.section !== actions[index - 1].section);
            return (
              <React.Fragment key={action.id || `${action.title}-${index}`}>
                {divider && <div className="mx-2.5 my-1 border-t border-[var(--ui-divider)]" />}
                <div onMouseMove={() => onHover(index)} onClick={() => onRun(action)} data-selected={selected || undefined}
                  className={`mx-1 px-2.5 py-1.5 rounded-lg border border-transparent flex items-center gap-2.5 cursor-pointer transition-colors ${
                    danger ? 'text-[var(--status-danger-faded)]' : action.disabled ? 'text-[var(--text-disabled)]' : selected ? 'text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'} ${selected ? 'bg-[var(--action-menu-selected-bg)]' : 'hover:bg-[var(--overlay-item-hover-bg)]'}`}
                  style={selected ? { background: 'var(--action-menu-selected-bg)', borderColor: 'var(--action-menu-selected-border)', boxShadow: 'var(--action-menu-selected-shadow)' } : undefined}>
                  {action.icon && <span className={`shrink-0 ${danger ? 'text-[var(--status-danger-faded)]' : 'text-[var(--text-muted)]'}`}>{action.icon}</span>}
                  <span className="flex-1 text-sm truncate">{action.title}</span>
                  {action.shortcut && <span className="flex items-center gap-0.5"><Kbd keys={action.shortcut} /></span>}
                </div>
              </React.Fragment>
            );
          })}
        </div>
      </div>
    </div>
  );
};

/**
 * State and keys for an ActionPanel. Call `handleKey` first from the view's
 * keydown handler; when it returns true the view must leave the key alone (the
 * panel used it, the panel is open, or an IME composition owns it).
 */
/** The event with Control read as Command, for views where Control+key works like Command+key. */
export function controlAsCommand<E extends KeyboardEvent>(event: E): E {
  return new Proxy(event, {
    get: (target, prop) => (prop === 'metaKey' ? true : prop === 'ctrlKey' ? false
      : typeof (target as any)[prop] === 'function' ? (target as any)[prop].bind(target) : (target as any)[prop]),
  });
}

export function useActionPanel(allActions: PanelAction[], options: { wide?: boolean; searchable?: boolean; at?: { x: number; y: number }; shortcutsWhenClosed?: boolean } = {}) {
  const [open, setOpenState] = useState(false);
  const [index, setIndex] = useState(0);
  // Recorded when opening, before the panel's own filter can take focus.
  const returnFocus = useRef<HTMLElement | null>(null);
  const setOpen = useCallback((next: boolean) => {
    setOpenState((was) => {
      if (next && !was) returnFocus.current = document.activeElement as HTMLElement | null;
      return next;
    });
  }, []);
  const [query, setQuery] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const actions = q ? allActions.filter((a) => a.title.toLowerCase().includes(q)) : allActions;

  useEffect(() => setIndex(0), [q]);
  useEffect(() => {
    panelRef.current?.querySelector('[data-selected]')?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  // Focus moves to the panel (or its filter) and returns where it was on close.
  useEffect(() => {
    if (!open) return;
    setIndex(0);
    setQuery('');
    const previous = returnFocus.current;
    const timer = options.searchable ? 0 : window.setTimeout(() => {
      if (previous?.matches('input, textarea, select')) previous.blur();
      panelRef.current?.focus();
    }, 0);
    return () => {
      window.clearTimeout(timer);
      // Unless whatever the action opened has taken focus.
      requestAnimationFrame(() => {
        const active = document.activeElement;
        if (previous?.isConnected && (!active || active === document.body)) previous.focus({ preventScroll: true });
      });
    };
  }, [open]);

  const run = useCallback((action: PanelAction) => {
    if (action.disabled) return;
    setOpen(false);
    void Promise.resolve(action.execute());
  }, []);

  const handleKey = (event: React.KeyboardEvent | KeyboardEvent): boolean => {
    // Keys that pick or confirm an IME candidate belong to the input method: the view must not act on them either.
    const native = ('nativeEvent' in event ? event.nativeEvent : event) as KeyboardEvent;
    if (isImeComposing(native, native.keyCode)) return true;
    const consume = () => { event.preventDefault(); event.stopPropagation(); return true; };
    if (event.key.toLowerCase() === 'k' && event.metaKey && !event.ctrlKey && !event.altKey) {
      if (!event.repeat) setOpen(!open);
      return consume();
    }
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (open && plain) {
      if (event.key === 'ArrowDown') { setIndex((i) => Math.min(i + 1, actions.length - 1)); return consume(); }
      if (event.key === 'ArrowUp') { setIndex((i) => Math.max(i - 1, 0)); return consume(); }
      if (event.key === 'Escape') { setOpen(false); return consume(); }
      if (event.key === 'Enter') { const action = actions[index]; if (action) run(action); else setOpen(false); return consume(); }
    }
    if (!open && options.shortcutsWhenClosed === false) return false;
    const action = allActions.find((a) => a.shortcut?.some((key) => MODIFIERS[key]) && matchesShortcut(event, a.shortcut));
    if (action) { run(action); return consume(); }
    // An open panel owns every key; ones it does not handle keep their default (typing in its filter).
    return open;
  };

  const panel = open ? (
    <ActionPanel actions={actions} selectedIndex={index} onHover={setIndex} onRun={run} onClose={() => setOpen(false)} panelRef={panelRef} wide={options.wide} at={options.at}
      search={options.searchable ? { query, setQuery } : undefined} />
  ) : null;

  return { open, setOpen, handleKey, panel, run };
}
