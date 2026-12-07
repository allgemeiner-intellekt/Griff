/**
 * The detached window management panel: a searchable preset list. Arrowing
 * onto a layout previews it on the target window; Enter or a click applies.
 * Every preset runs in the main process (as from a hotkey or widget).
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { onThemeChange } from './utils/theme';
import { formatShortcutLabel } from './utils/command-helpers';
import { WindowLayoutIcon } from './components/WindowLayoutIcon';
import { FINE_TUNE, WINDOW_COMMAND_PREFIX, WINDOW_PRESETS, windowPresetLabel } from '../../shared/window-layouts';

const PRESETS = WINDOW_PRESETS.map((id) => ({ id, label: windowPresetLabel(id) }));
const IDLE_STATUS = 'Select a preset to arrange windows.';

function isDarkTheme(): boolean {
  const preference = String(window.localStorage.getItem('sc-theme-preference') || '').trim().toLowerCase();
  if (preference === 'dark' || preference === 'light') return preference === 'dark';
  if (document.documentElement.classList.contains('dark') || document.body.classList.contains('dark')) return true;
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? true;
}

const palette = (dark: boolean) => {
  const ink = dark ? '255,255,255' : '10,14,22';
  const a = (alpha: number, rgb = ink) => `rgba(${rgb},${alpha})`;
  return {
    root: a(0.96),
    panelBg: dark ? 'rgba(34,34,38,0.34)' : 'rgba(245,247,251,0.55)',
    panelBorder: `1px solid ${a(dark ? 0.2 : 0.18)}`,
    panelShadow: dark
      ? '0 22px 44px -14px rgba(0,0,0,0.34), inset 0 3px 20px rgba(255,255,255,0.17), inset 0 -3px 18px rgba(0,0,0,0.20)'
      : '0 22px 44px -14px rgba(0,0,0,0.20), inset 0 2px 14px rgba(255,255,255,0.45), inset 0 -2px 12px rgba(0,0,0,0.08)',
    innerGlow: dark ? 'rgba(255,255,255,0.01)' : 'rgba(255,255,255,0.20)',
    innerLines: dark ? 'inset 0 1px 0 rgba(255,255,255,0.12), inset 0 0 0 1px rgba(255,255,255,0.03)' : 'inset 0 1px 0 rgba(255,255,255,0.55), inset 0 0 0 1px rgba(8,12,18,0.06)',
    title: a(0.92),
    text: a(0.95),
    muted: a(0.66),
    badge: a(0.56),
    controlBg: dark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.30)',
    controlBorder: `1px solid ${a(dark ? 0.16 : 0.2)}`,
    controlShadow: dark ? 'inset 0 1px 0 rgba(255,255,255,0.10)' : 'inset 0 1px 0 rgba(255,255,255,0.60)',
    iconSelected: a(0.96),
    icon: a(0.72),
    rowSelectedBg: dark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.48)',
    rowSelectedEdge: `2px solid ${a(dark ? 0.82 : 0.45)}`,
    rowDivider: `1px solid ${a(dark ? 0.055 : 0.08)}`,
    divider: `1px solid ${a(0.12)}`,
    headerBg: dark ? 'rgba(255,255,255,0.03)' : 'rgba(255,255,255,0.12)',
    footerBg: dark ? 'rgba(255,255,255,0.025)' : 'rgba(255,255,255,0.08)',
  };
};

const WindowManagerPanel: React.FC<{ show: boolean; portalTarget?: HTMLElement | null; onClose: () => void }> = ({ show, portalTarget, onClose }) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [status, setStatus] = useState(IDLE_STATUS);
  const [dark, setDark] = useState(isDarkTheme);
  const [hotkeys, setHotkeys] = useState<Record<string, string>>({});
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const suppressBlurUntil = useRef(0);
  const pending = useRef<string | null>(null);
  const running = useRef(false);
  const hostWindow = portalTarget?.ownerDocument?.defaultView || null;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? PRESETS.filter((p) => `${p.label} ${p.id.replace(/-/g, ' ')}`.toLowerCase().includes(q)) : PRESETS;
  }, [query]);

  useEffect(() => {
    const onFocus = () => setDark(isDarkTheme());
    window.addEventListener('focus', onFocus);
    const off = onThemeChange(({ theme }) => setDark(theme === 'dark'));
    return () => { off(); window.removeEventListener('focus', onFocus); };
  }, []);

  useEffect(() => {
    if (!show) return;
    window.electron.getSettings().then((settings) => {
      setHotkeys(Object.fromEntries(Object.entries(settings?.commandHotkeys || {}).filter(([, v]) => String(v || '').trim()).map(([id, v]) => [id, formatShortcutLabel(String(v))])));
    }, () => setHotkeys({}));
  }, [show]);

  // Reset on open. Focus in a freshly opened popup can race, so retry a few times.
  useEffect(() => {
    if (!show || !portalTarget) return;
    setQuery('');
    setSelectedIndex(-1);
    setStatus(IDLE_STATUS);
    const focus = () => {
      try { searchRef.current?.ownerDocument?.defaultView?.focus(); searchRef.current?.focus(); } catch {}
    };
    const timers = [0, 40, 100, 180].map((delay) => window.setTimeout(focus, delay));
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [show, portalTarget]);

  useEffect(() => setSelectedIndex((i) => (i < 0 || !filtered.length ? -1 : Math.min(i, filtered.length - 1))), [filtered.length]);
  useEffect(() => {
    if (selectedIndex >= 0) listRef.current?.querySelector(`[data-index="${selectedIndex}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selectedIndex]);

  const apply = async (id: string) => {
    suppressBlurUntil.current = Date.now() + 800;
    try {
      const ok = await window.electron.executeCommandFromWidget(`${WINDOW_COMMAND_PREFIX}${id}`);
      setStatus(ok === false ? 'Window action failed. Try again.' : `Applied ${windowPresetLabel(id)}.`);
    } catch (error) {
      console.error('Window preset command failed:', error);
      setStatus('Failed to move windows. Check Accessibility permission.');
    }
  };

  /** Previews run one at a time; only the latest pending one runs next. */
  const preview = async (id: string) => {
    pending.current = id;
    if (running.current) return;
    running.current = true;
    try {
      while (pending.current) {
        const next = pending.current;
        pending.current = null;
        await apply(next);
      }
    } finally {
      running.current = false;
    }
  };

  useEffect(() => {
    if (!show || !portalTarget) return;
    const doc = portalTarget.ownerDocument;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' || (event.key === 'Backspace' && !query)) {
        event.preventDefault();
        if (event.key === 'Escape' && query.trim()) { setQuery(''); setSelectedIndex(-1); } else onClose();
      } else if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && filtered.length) {
        event.preventDefault();
        const n = filtered.length;
        const next = event.key === 'ArrowDown' ? (selectedIndex < 0 ? 0 : (selectedIndex + 1) % n) : (selectedIndex < 0 ? n - 1 : (selectedIndex - 1 + n) % n);
        setSelectedIndex(next);
        // Nudges only run on Enter; holding an arrow would repeat them.
        if (!FINE_TUNE.includes(filtered[next].id)) void preview(filtered[next].id);
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (filtered[selectedIndex]) void apply(filtered[selectedIndex].id);
      }
    };
    doc.addEventListener('keydown', onKeyDown, true);
    return () => doc.removeEventListener('keydown', onKeyDown, true);
  });

  useEffect(() => {
    if (!show || !hostWindow) return;
    const onBlur = () => { if (Date.now() >= suppressBlurUntil.current) onClose(); };
    hostWindow.addEventListener('blur', onBlur);
    return () => hostWindow.removeEventListener('blur', onBlur);
  }, [show, hostWindow, onClose]);

  if (!show || !portalTarget) return null;
  const c = palette(dark);
  const badge: React.CSSProperties = { fontSize: 9.5, color: c.badge, letterSpacing: 0.2, padding: '2px 6px', borderRadius: 999, border: c.controlBorder, background: c.controlBg, boxShadow: c.controlShadow, whiteSpace: 'nowrap' };

  return createPortal(
    <div onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      style={{ width: '100%', height: '100%', fontFamily: 'ui-sans-serif, -apple-system, BlinkMacSystemFont, sans-serif', color: c.root }}>
      <div onMouseDown={(e) => e.stopPropagation()}
        onMouseMove={(e) => {
          const el = highlightRef.current;
          if (!el) return;
          const rect = e.currentTarget.getBoundingClientRect();
          el.style.opacity = '0.58';
          el.style.transform = `translate3d(${Math.round(e.clientX - rect.left - 130)}px, ${Math.round(e.clientY - rect.top - 130)}px, 0)`;
        }}
        onMouseLeave={() => { if (highlightRef.current) highlightRef.current.style.opacity = '0'; }}
        style={{
          width: '100%', height: '100%', borderRadius: 20, border: c.panelBorder, background: c.panelBg, boxShadow: c.panelShadow,
          backdropFilter: 'blur(34px) saturate(185%)', WebkitBackdropFilter: 'blur(34px) saturate(185%)', position: 'relative', overflow: 'hidden', isolation: 'isolate',
        }}>
        <div aria-hidden style={{ position: 'absolute', inset: 1, borderRadius: 19, background: c.innerGlow, boxShadow: c.innerLines, pointerEvents: 'none', zIndex: 1 }} />
        <div ref={highlightRef} aria-hidden style={{
          position: 'absolute', left: 0, top: 0, width: 260, height: 260, borderRadius: '50%', zIndex: 1, pointerEvents: 'none',
          background: 'radial-gradient(circle, rgba(255,255,255,0.34) 8%, rgba(255,255,255,0.16) 30%, transparent 70%)',
          filter: 'blur(34px)', opacity: 0, transform: 'translate3d(-400px, -400px, 0)', transition: 'opacity 140ms ease-out', mixBlendMode: 'screen',
        }} />
        <div style={{ position: 'relative', zIndex: 2, height: '100%', display: 'flex', flexDirection: 'column' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, padding: '8px 12px', borderBottom: c.divider, background: c.headerBg }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <div style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.3, textTransform: 'uppercase', color: c.title }}>Window Management</div>
              <div onMouseDown={(e) => e.preventDefault()} onClick={onClose} aria-label="Close" title="Close" style={{
                width: 22, height: 22, display: 'grid', placeItems: 'center', fontSize: 14, lineHeight: 1, borderRadius: 10, color: c.text,
                background: c.controlBg, border: c.controlBorder, boxShadow: c.controlShadow, cursor: 'pointer', userSelect: 'none',
              }}>×</div>
            </div>
            <input ref={searchRef} type="text" value={query} placeholder="Search presets..." onChange={(e) => { setQuery(e.target.value); setSelectedIndex(-1); }}
              style={{ width: '100%', height: 22, border: 'none', background: 'transparent', color: c.text, outline: 'none', fontSize: 12, fontWeight: 500, padding: 0 }} />
          </div>
          <div ref={listRef} role="listbox" tabIndex={0} aria-label="Window management presets" style={{ flex: 1, overflowY: 'auto', outline: 'none', padding: '4px 0' }}>
            {!filtered.length && <div style={{ padding: 12, fontSize: 11, color: c.muted }}>No presets found.</div>}
            {filtered.map((preset, index) => {
              const selected = index === selectedIndex;
              const hotkey = hotkeys[`${WINDOW_COMMAND_PREFIX}${preset.id}`];
              return (
                <div key={preset.id} data-index={index} role="option" aria-selected={selected} title={preset.label}
                  onMouseMove={() => selectedIndex !== index && setSelectedIndex(index)} onMouseDown={(e) => e.preventDefault()}
                  onClick={() => { setSelectedIndex(index); void apply(preset.id); }}
                  style={{
                    display: 'grid', gridTemplateColumns: '28px 1fr auto', alignItems: 'center', gap: 8, padding: '9px 12px', minHeight: 38, userSelect: 'none',
                    background: selected ? c.rowSelectedBg : 'transparent', borderLeft: selected ? c.rowSelectedEdge : '2px solid transparent', borderBottom: c.rowDivider,
                  }}>
                  <div style={{ width: 22, display: 'flex', alignItems: 'center', justifyContent: 'center', color: selected ? c.iconSelected : c.icon }}>
                    <WindowLayoutIcon id={preset.id} width={20} height={14} frameOpacity={0.5} fillOpacity={0.6} />
                  </div>
                  <div style={{ fontSize: 12, fontWeight: 600, color: c.text, minWidth: 0 }}>{preset.label}</div>
                  {hotkey ? <span title="Assigned shortcut" style={badge}>{hotkey}</span> : <span />}
                </div>
              );
            })}
          </div>
          <div style={{ minHeight: 42, padding: '8px 12px 10px', borderTop: c.divider, background: c.footerBg, color: c.text, fontSize: 10.5, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{status}</span>
            <span style={{ color: c.muted, flexShrink: 0 }}>Scroll · ↑↓ · Enter</span>
          </div>
        </div>
      </div>
    </div>,
    portalTarget
  );
};

export default WindowManagerPanel;
