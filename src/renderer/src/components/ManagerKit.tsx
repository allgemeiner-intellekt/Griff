/**
 * Building blocks of the snippet and quick link managers: a search header
 * with inline argument fields, the list/preview split, the create/edit form
 * scaffold, and the dialog that asks for argument values.
 */
import React, { useEffect, useRef } from 'react';
import { ArrowLeft, Plus, X } from 'lucide-react';
import { useInlineArgumentAnchor } from '../hooks/useInlineArgumentAnchor';
import InlineArgumentField, { InlineArgumentLeadingIcon, InlineArgumentOverflowBadge } from './InlineArgumentField';
import { getQuickLinkPromptPanelStyle } from './launcher-overlay-style';
import { isGlassyTheme, isNativeLiquidGlass, Kbd } from './ActionPanel';
import { useI18n } from '../i18n';
import { isImeComposing } from '../utils/keyboard';

export type ArgField = { key: string; name: string; defaultValue?: string };
/** Arguments beyond this many are asked for in a dialog instead of inline. */
export const MAX_INLINE_ARGS = 3;

export const FIELD = 'w-full bg-white/[0.06] border border-[var(--snippet-divider)] rounded-lg px-2.5 py-1.5 text-white/90 text-[13px] placeholder:text-[color:var(--text-subtle)] outline-none focus:border-[var(--snippet-divider-strong)] transition-colors';
const ICON_BUTTON = 'text-white/40 hover:text-white/70 transition-colors flex-shrink-0';
export const isPlainEnter = (e: React.KeyboardEvent) => (e.key === 'Enter' || e.code === 'NumpadEnter') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
export const formatDate = (ts: number) => new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });

/** Defaults for any field that has no value yet. */
export const withDefaults = (fields: ArgField[], values: Record<string, string> = {}) =>
  Object.fromEntries(fields.map((f) => [f.key, values[f.key] ?? f.defaultValue ?? '']));

type InlineArgs = {
  fields: ArgField[];
  values: Record<string, string>;
  onChange: (key: string, value: string) => void;
  onSubmit: () => void;
  leadingIcon?: React.ReactNode;
  idKey?: string;
  gap?: string;
  minStartRatio?: number;
  gapPx?: number;
};

/** Back button, search field (with inline argument inputs after the text), clear and create buttons. */
export const ManagerHeader: React.FC<{
  inputRef: React.RefObject<HTMLInputElement>;
  query: string;
  setQuery: (query: string) => void;
  placeholder: string;
  onBack: () => void;
  onCreate: () => void;
  createTitle: string;
  args?: InlineArgs;
}> = ({ inputRef, query, setQuery, placeholder, onBack, onCreate, createTitle, args }) => {
  const laneRef = useRef<HTMLDivElement>(null);
  const clusterRef = useRef<HTMLDivElement>(null);
  const argRefs = useRef<Array<HTMLInputElement | null>>([]);
  const fields = args?.fields.slice(0, MAX_INLINE_ARGS) || [];
  const startPx = useInlineArgumentAnchor({
    enabled: fields.length > 0, query, searchInputRef: inputRef, laneRef, inlineRef: clusterRef,
    minStartRatio: args?.minStartRatio ?? 0.3, gapPx: args?.gapPx ?? 12,
  });
  const focusArg = (index: number) => (index >= 0 && index < fields.length ? argRefs.current[index] : inputRef.current)?.focus();

  return (
    <div className="snippet-header drag-region flex h-16 items-center gap-2 px-4">
      <button onClick={onBack} className={ICON_BUTTON} tabIndex={-1} aria-label="Back"><ArrowLeft className="w-4 h-4" /></button>
      <div ref={laneRef} className="relative min-w-0 flex-1">
        <div className="flex h-full items-center">
          <input ref={inputRef} type="text" placeholder={placeholder} value={query} autoFocus onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Tab' && fields.length) { e.preventDefault(); focusArg(e.shiftKey ? fields.length - 1 : 0); } }}
            className="min-w-0 w-full bg-transparent border-none outline-none text-white/95 placeholder:text-[color:var(--text-subtle)] text-[15px] font-medium tracking-[0.005em]" />
        </div>
        {args && fields.length > 0 && (
          <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center overflow-x-hidden overflow-y-visible">
            <div ref={clusterRef} className={`pointer-events-auto inline-flex min-w-0 items-center ${args.gap || 'gap-1'}`}
              style={{ marginLeft: startPx != null ? `${startPx}px` : '30%', visibility: startPx != null ? 'visible' : 'hidden' }}>
              {args.leadingIcon && <InlineArgumentLeadingIcon>{args.leadingIcon}</InlineArgumentLeadingIcon>}
              {fields.map((field, index) => (
                <InlineArgumentField key={`${args.idKey}-${field.key}`} inputRef={(el) => { argRefs.current[index] = el as HTMLInputElement | null; }}
                  value={args.values[field.key] || ''} placeholder={field.defaultValue || field.name} onChange={(value) => args.onChange(field.key, value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); focusArg(e.shiftKey ? index - 1 : index + 1); }
                    else if (isPlainEnter(e)) { e.preventDefault(); e.stopPropagation(); args.onSubmit(); }
                    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); inputRef.current?.focus(); }
                    else if (!e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation();
                  }} />
              ))}
              {args.fields.length > fields.length && <InlineArgumentOverflowBadge count={args.fields.length - fields.length} />}
            </div>
          </div>
        )}
      </div>
      <div className="flex items-center gap-2.5 flex-shrink-0">
        {query && <button onClick={() => setQuery('')} className="text-white/30 hover:text-white/60 transition-colors flex-shrink-0" aria-label="Clear"><X className="w-4 h-4" /></button>}
        <button onClick={onCreate} className={ICON_BUTTON} title={createTitle}><Plus className="w-4 h-4" /></button>
      </div>
    </div>
  );
};

/** The left 40% list with loading and empty states; keeps the selection in view. */
export function ListPane<T extends { id: string }>({ items, selectedIndex, setSelectedIndex, onOpen, loading, noun, searching, onCreate, renderItem, empty }: {
  items: T[];
  selectedIndex: number;
  setSelectedIndex: (index: number) => void;
  onOpen: (item: T) => void;
  loading: boolean;
  noun: string;
  searching: boolean;
  onCreate: () => void;
  renderItem: (item: T, index: number) => React.ReactNode;
  /** Replaces the default empty-state text. */
  empty?: string;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    const box = listRef.current?.getBoundingClientRect();
    const rect = el?.getBoundingClientRect();
    if (!el || !box || !rect) return;
    if (rect.top < box.top) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    else if (rect.bottom > box.bottom) el.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [selectedIndex]);

  return (
    <div ref={listRef} className="snippet-split w-[40%] overflow-y-auto custom-scrollbar">
      {loading ? (
        <div className="flex items-center justify-center h-full text-white/50"><p className="text-sm">Loading {noun}s...</p></div>
      ) : !items.length ? (
        <div className="flex flex-col items-center justify-center h-full text-white/50 gap-3">
          <p className="text-sm">{empty ?? (searching ? `No ${noun}s found` : `No ${noun}s yet`)}</p>
          {!searching && !empty && (
            <button onClick={onCreate} className="px-3 py-1.5 text-xs rounded-lg bg-white/[0.08] text-white/60 hover:bg-white/[0.12] hover:text-white/80 transition-colors">
              Create your first {noun}
            </button>
          )}
        </div>
      ) : (
        <div className="p-2 space-y-1">
          {items.map((item, index) => (
            <div key={item.id} data-index={index} onClick={() => setSelectedIndex(index)} onDoubleClick={() => onOpen(item)}
              className={`px-2.5 py-2 rounded-md border cursor-pointer transition-colors ${index === selectedIndex
                ? 'bg-[var(--launcher-card-selected-bg)] border-[var(--launcher-card-border)]'
                : 'border-transparent hover:bg-[var(--launcher-card-hover-bg)] hover:border-[var(--launcher-card-border)]'}`}>
              {renderItem(item, index)}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Label/value rows under a preview. */
export const DetailRows: React.FC<{ rows: Array<[string, React.ReactNode]> }> = ({ rows }) => (
  <>
    {rows.map(([label, value]) => (
      <div key={label} className="flex items-center justify-between gap-3 text-xs">
        <span className="text-white/35">{label}</span>
        <span className="text-white/65 text-right truncate">{value}</span>
      </div>
    ))}
  </>
);

/** Create/edit form: header with back, a scrolling body, and a ⌘↩ save footer. Esc cancels. */
export const FormView: React.FC<{
  title: string;
  status?: string;
  saveLabel: string;
  onSave: () => void;
  onCancel: () => void;
  saving?: boolean;
  children: React.ReactNode;
}> = ({ title, status, saveLabel, onSave, onCancel, saving, children }) => (
  <div className="snippet-view w-full h-full flex flex-col" onKeyDown={(e) => {
    if (isImeComposing(e.nativeEvent, e.keyCode)) return;
    if (e.key === 'Enter' && e.metaKey) { e.preventDefault(); onSave(); }
    else if (e.key === 'Escape') { e.preventDefault(); onCancel(); }
  }}>
    <div className="snippet-header drag-region flex items-center gap-3 px-5 py-3.5">
      <button onClick={onCancel} className={ICON_BUTTON} aria-label="Back"><ArrowLeft className="w-4 h-4" /></button>
      <span className="text-white/90 text-[15px] font-light">{title}</span>
    </div>
    <div className="flex-1 overflow-y-auto custom-scrollbar p-6 space-y-5">{children}</div>
    <div className="sc-glass-footer flex items-center px-4 py-2.5">
      <div className="flex items-center gap-2 text-[var(--text-subtle)] text-xs flex-1 min-w-0 font-normal"><span className="truncate">{status || title}</span></div>
      <button onClick={onSave} disabled={saving} className="flex items-center gap-1.5 text-[var(--text-primary)] hover:text-[var(--text-secondary)] disabled:text-[var(--text-disabled)] transition-colors cursor-pointer">
        <span className="text-xs font-normal">{saving ? 'Saving...' : saveLabel}</span>
        <Kbd keys={['⌘', '↩']} />
      </button>
    </div>
  </div>
);

export const FormRow: React.FC<{ label: string; error?: string; children: React.ReactNode }> = ({ label, error, children }) => (
  <div className="flex items-start gap-4">
    <label className="w-24 text-right text-white/50 text-sm pt-2 flex-shrink-0 font-medium">{label}</label>
    <div className="flex-1">
      {children}
      {error && <p className="text-red-400 text-xs mt-1">{error}</p>}
    </div>
  </div>
);

export const Hint: React.FC<{ children: React.ReactNode }> = ({ children }) => <p className="text-white/25 text-xs mt-2">{children}</p>;

/** Modal that collects argument values. ↩ submits, Esc cancels. */
export const FillValuesDialog: React.FC<{
  title: string;
  subtitle?: string;
  fields: ArgField[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  onCancel: () => void;
  onSubmit: () => void;
  submitLabel: string;
  children?: React.ReactNode;
}> = ({ title, subtitle, fields, values, onChange, onCancel, onSubmit, submitLabel, children }) => {
  const { t } = useI18n();
  const firstRef = useRef<HTMLInputElement>(null);
  useEffect(() => { const timer = setTimeout(() => firstRef.current?.focus(), 0); return () => clearTimeout(timer); }, []);
  const button = 'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border text-xs transition-colors';
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center px-5" style={{ background: 'var(--bg-scrim)' }} onMouseDown={onCancel}
      onKeyDown={(e) => {
        if (isImeComposing(e.nativeEvent, e.keyCode)) return;
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onCancel(); }
        else if (e.key === 'Enter' && !e.shiftKey && !e.altKey && !e.ctrlKey) { e.preventDefault(); e.stopPropagation(); onSubmit(); }
      }}>
      <div className="w-[520px] max-w-[92vw] max-h-[94vh] flex flex-col rounded-xl overflow-hidden" onMouseDown={(e) => e.stopPropagation()}
        style={getQuickLinkPromptPanelStyle(isNativeLiquidGlass(), isGlassyTheme())}>
        <div className="px-4 py-3 border-b border-[var(--snippet-divider)] text-[var(--text-primary)] text-sm font-medium">{title}</div>
        {subtitle && <div className="px-4 pt-3 text-xs text-[var(--text-muted)]">{subtitle}</div>}
        <div className={`p-4 ${subtitle ? 'pt-3' : ''} space-y-3 min-h-0 overflow-y-auto`}>
          {fields.map((field, index) => (
            <div key={field.key}>
              <label className="block text-xs text-[var(--text-muted)] mb-1.5">{field.name}</label>
              <input ref={index === 0 ? firstRef : undefined} type="text" value={values[field.key] || ''} placeholder={field.defaultValue || ''}
                onChange={(e) => onChange({ ...values, [field.key]: e.target.value })}
                className="w-full bg-[var(--ui-segment-bg)] border border-[var(--snippet-divider)] rounded-lg px-2.5 py-1.5 text-[13px] text-[var(--text-secondary)] placeholder:text-[color:var(--text-subtle)] outline-none focus:border-[var(--snippet-divider-strong)]" />
            </div>
          ))}
          {children}
        </div>
        <div className="px-4 py-3 border-t border-[var(--snippet-divider)] flex items-center justify-end gap-2">
          <button onClick={onCancel} className={`${button} border-[var(--snippet-divider)] bg-[var(--ui-segment-bg)] text-[var(--text-muted)] hover:text-[var(--text-secondary)] hover:bg-[var(--ui-segment-hover-bg)]`}>
            <span>{t('common.cancel')}</span><Kbd keys={['Esc']} />
          </button>
          <button onClick={onSubmit} className={`${button} border-[var(--snippet-divider-strong)] bg-[var(--ui-segment-active-bg)] text-[var(--text-primary)] hover:bg-[var(--ui-segment-hover-bg)]`}>
            <span>{submitLabel}</span><Kbd keys={['↩']} />
          </button>
        </div>
      </div>
    </div>
  );
};
