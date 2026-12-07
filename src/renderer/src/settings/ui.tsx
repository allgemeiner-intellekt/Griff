/** Building blocks shared by the settings tabs. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AppSettings } from '../../types/electron';

export const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(' ');

/** Load settings, follow broadcasts, and apply patches optimistically (re-read on failure). */
export function useSettings(onLoad?: (settings: AppSettings) => void) {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const onLoadRef = useRef(onLoad);
  useEffect(() => {
    window.electron.getSettings().then((next) => {
      onLoadRef.current?.(next);
      setSettings(next);
    });
    return window.electron.onSettingsUpdated?.(setSettings);
  }, []);
  const patch = useCallback(async (changes: Partial<AppSettings>) => {
    setSettings((prev) => (prev ? { ...prev, ...changes } : prev));
    try {
      return await window.electron.saveSettings(changes);
    } catch {
      setSettings(await window.electron.getSettings().catch(() => null));
      return null;
    }
  }, []);
  return [settings, patch, setSettings] as const;
}

/** A status message that clears itself. */
export function useFlash<T extends string = 'success' | 'error'>() {
  const [flash, setFlash] = useState<{ type: T; text: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(timer.current), []);
  const show = useCallback((type: T, text: string, ms = 2200) => {
    setFlash({ type, text });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFlash(null), ms);
  }, []);
  return [flash, show] as const;
}

/** A titled settings row; `plain` places the children straight into the grid cell. */
export const SettingsRow: React.FC<{ icon: React.ReactNode; title: string; description: string; withBorder?: boolean; plain?: boolean; children: React.ReactNode }> = ({
  icon, title, description, withBorder = true, plain, children,
}) => (
  <div className={`grid gap-3 px-4 py-3.5 md:px-5 md:grid-cols-[220px_minmax(0,1fr)] ${withBorder ? 'border-b border-[var(--ui-divider)]' : ''}`}>
    <div className="flex items-start gap-2.5">
      <div className="mt-0.5 text-[var(--text-muted)] shrink-0">{icon}</div>
      <div className="min-w-0">
        <h3 className="text-[0.8125rem] font-semibold text-[var(--text-primary)]">{title}</h3>
        <p className="mt-0.5 text-[0.75rem] text-[var(--text-muted)] leading-snug">{description}</p>
      </div>
    </div>
    {plain ? children : <div className="flex items-center min-h-[32px]">{children}</div>}
  </div>
);

export const Panel: React.FC<{ title?: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="w-full max-w-[980px] mx-auto space-y-3">
    {title ? <h2 className="text-[0.9375rem] font-semibold text-[var(--text-primary)]">{title}</h2> : null}
    <div className="overflow-hidden rounded-xl border border-[var(--ui-panel-border)] bg-[var(--settings-panel-bg)]">{children}</div>
  </div>
);

export const Checkbox: React.FC<{ checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean; children?: React.ReactNode; className?: string }> = ({
  checked, onChange, disabled, children, className = 'inline-flex items-center gap-2.5 text-[13px] text-white/85 cursor-pointer',
}) => (
  <label className={className}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} className="settings-checkbox" />
    {children}
  </label>
);

export function Select<T extends string | number>({ value, options, onChange, label }: {
  value: T;
  options: Array<[T, string]>;
  onChange: (value: string) => void;
  label?: string;
}) {
  return (
    <div className="w-full max-w-[320px]">
      {label ? <label className="text-[0.75rem] text-[var(--text-muted)] mb-1 block">{label}</label> : null}
      <select value={value} onChange={(e) => onChange(e.target.value)} className="sc-select">
        {options.map(([optionValue, text]) => <option key={String(optionValue)} value={optionValue}>{text}</option>)}
      </select>
    </div>
  );
}

const SEGMENT = 'px-3 py-1.5 rounded-md text-[0.75rem] font-semibold transition-colors';
const SEGMENT_ACTIVE = 'bg-[var(--ui-segment-active-bg)] text-[var(--text-primary)]';
const SEGMENT_IDLE = 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--ui-segment-hover-bg)]';

export function Segmented<T extends string | number>({ value, options, onChange, wrap }: {
  value: T;
  options: Array<{ id: T; label: string; icon?: React.ReactNode }>;
  onChange: (value: T) => void;
  wrap?: boolean;
}) {
  return (
    <div className={`inline-flex ${wrap ? 'flex-wrap ' : ''}items-center gap-0.5 rounded-lg border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] p-0.5`}>
      {options.map((option) => (
        <button key={String(option.id)} type="button" onClick={() => onChange(option.id)}
          className={`${option.icon ? 'inline-flex items-center gap-1.5 ' : ''}${SEGMENT} ${value === option.id ? SEGMENT_ACTIVE : SEGMENT_IDLE}`}>
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}

export const Switch: React.FC<{ on: boolean; onToggle: () => void; label?: string; className?: string }> = ({ on, onToggle, label, className = '' }) => (
  <button type="button" role="switch" aria-checked={on} aria-label={label} onClick={onToggle}
    className={`relative ${className}w-10 h-6 rounded-full border transition-colors ${on ? 'bg-[var(--accent)] border-[var(--accent-hover)]' : 'bg-[var(--ui-segment-bg)] border-[var(--ui-segment-border)]'}`}>
    <span className={`absolute top-1/2 h-4 w-4 -translate-y-1/2 rounded-full border shadow-sm bg-[var(--bg-overlay-strong)] border-[var(--ui-segment-border)] transition-all ${on ? 'right-0.5 left-auto' : 'left-0.5 right-auto'}`} />
  </button>
);

const BUTTON_BASE = 'inline-flex items-center gap-1.5 px-3 py-2 rounded-md border border-[var(--ui-divider)] text-[0.75rem] font-semibold disabled:opacity-60 disabled:cursor-not-allowed transition-colors';
export const BUTTON = `${BUTTON_BASE} bg-[var(--ui-segment-bg)] text-[var(--text-primary)] hover:border-[var(--ui-segment-border)] hover:bg-[var(--ui-segment-hover-bg)]`;
export const BUTTON_QUIET = `${BUTTON_BASE} bg-transparent text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--ui-segment-hover-bg)]`;
export const SMALL_BUTTON = 'sc-button shrink-0 !py-1 !px-2.5 !text-[12px]';
export const CHIP_BUTTON = 'inline-flex items-center gap-1 rounded-md border border-[var(--ui-segment-border)] bg-[var(--ui-segment-bg)] px-2 py-1 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--ui-segment-hover-bg)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors';
export const SECTION_LABEL = 'text-[11px] uppercase tracking-wider text-[var(--text-subtle)]';
export const HINT = 'text-[11px] text-[var(--text-subtle)] leading-snug';

/** Frosted dropdown surface. */
export const POPOVER_STYLE: React.CSSProperties = {
  background: 'linear-gradient(160deg, rgba(var(--on-surface-rgb), 0.08), rgba(var(--on-surface-rgb), 0.01)), rgba(var(--surface-base-rgb), 0.42)',
  backdropFilter: 'blur(96px) saturate(190%)',
  WebkitBackdropFilter: 'blur(96px) saturate(190%)',
  borderColor: 'rgba(var(--on-surface-rgb), 0.05)',
};

/** Close a popover on an outside mouse-down or Escape. */
export function useDismiss(open: boolean, ref: React.RefObject<HTMLElement>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => { if (!ref.current?.contains(event.target as Node)) close(); };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, ref, close]);
}

export const StatusText: React.FC<{ flash: { type: string; text: string } | null; className?: string }> = ({ flash, className = 'text-[11px]' }) =>
  flash ? <p className={`${className} ${flash.type === 'error' ? 'text-red-300/90' : 'text-emerald-300/90'}`}>{flash.text}</p> : null;

export const fileName = (filePath: string) => String(filePath || '').trim().replace(/\/+$/, '').split('/').pop() || '';
