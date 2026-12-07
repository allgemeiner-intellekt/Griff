import React from 'react';
import { Sparkles, X } from 'lucide-react';
import InlineArgumentField, { InlineArgumentLeadingIcon, InlineArgumentOverflowBadge } from './InlineArgumentField';
import type { useLauncherInlineArguments } from '../hooks/useLauncherInlineArguments';

type LauncherSearchHeaderProps = {
  inputRef: React.RefObject<HTMLInputElement>;
  placeholder: string;
  value: string;
  autocompleteSuffix?: string;
  onInputChange: (value: string) => void;
  onBlur: () => void;
  onKeyDown: (event: React.KeyboardEvent) => void;
  inline: ReturnType<typeof useLauncherInlineArguments>;
  leadingIcon: React.ReactNode;
  showAskAi: boolean;
  onAskAi: () => void;
  onClearSearch: () => void;
};

const LauncherSearchHeader: React.FC<LauncherSearchHeaderProps> = ({
  inputRef, placeholder, value, autocompleteSuffix, onInputChange, onBlur, onKeyDown, inline, leadingIcon, showAskAi, onAskAi, onClearSearch,
}) => {
  const { fields } = inline;
  const overflow = inline.allFields.length - fields.length;
  return (
    <div className="drag-region flex h-[60px] items-center gap-2 px-4 border-b border-[var(--ui-divider)]">
      <div ref={inline.laneRef} className="relative min-w-0 flex-1">
        <div className="relative flex h-full items-center">
          {/* The ghost completion would overlap inline argument fields. */}
          {autocompleteSuffix && value && !fields.length ? (
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center min-w-0 w-full text-[0.9375rem] font-medium tracking-[0.005em] whitespace-pre overflow-hidden">
              <span className="invisible">{value}</span>
              <span className="text-[color:var(--text-subtle)]">{autocompleteSuffix}</span>
            </div>
          ) : null}
          <input ref={inputRef} type="text" placeholder={placeholder} value={value} onChange={(e) => onInputChange(e.target.value)} onBlur={onBlur} onKeyDown={onKeyDown} autoFocus
            className="launcher-search-input min-w-0 w-full bg-transparent border-none outline-none text-[var(--text-primary)] placeholder:text-[color:var(--text-muted)] placeholder:font-medium text-[0.9375rem] font-medium tracking-[0.005em]" />
        </div>
        {fields.length > 0 ? (
          <div className="pointer-events-none absolute inset-y-0 left-0 flex items-center overflow-x-hidden overflow-y-visible">
            <div ref={inline.clusterRef} className="pointer-events-auto inline-flex min-w-0 items-center gap-1"
              style={{ marginLeft: inline.startPx != null ? `${inline.startPx}px` : '30%' }}>
              {leadingIcon ? <InlineArgumentLeadingIcon>{leadingIcon}</InlineArgumentLeadingIcon> : null}
              {fields.map((field, index) => (
                <InlineArgumentField
                  key={`inline-quicklink-${inline.quickLinkId || 'none'}-${field.key}`}
                  inputRef={(el) => { inline.inputRefs.current[index] = el as HTMLInputElement | null; }}
                  value={inline.values[field.key] || ''}
                  placeholder={field.defaultValue || field.name}
                  onChange={(next) => { if (inline.quickLinkId) inline.setValue(inline.quickLinkId, field.key, next); }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Tab') return onKeyDown(event);
                    event.preventDefault();
                    const next = event.shiftKey ? index - 1 : index + 1;
                    (next >= 0 && next < fields.length ? inline.inputRefs.current[next] : inputRef.current)?.focus();
                  }}
                />
              ))}
              {overflow > 0 ? <InlineArgumentOverflowBadge count={overflow} /> : null}
            </div>
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        {showAskAi && (
          <button onClick={onAskAi} className="flex items-center gap-1.5 px-2 py-1 rounded-md bg-[var(--soft-pill-bg)] hover:bg-[var(--soft-pill-hover-bg)] transition-colors flex-shrink-0 group">
            <Sparkles className="w-3 h-3 text-white/30 group-hover:text-purple-400 transition-colors" />
            <span className="text-[0.6875rem] text-white/30 group-hover:text-white/50 transition-colors">Ask AI</span>
            <kbd className="text-[0.625rem] text-white/20 bg-[var(--soft-pill-bg)] px-1 py-0.5 rounded font-mono leading-none">Tab</kbd>
          </button>
        )}
        {value && (
          <button onClick={onClearSearch} className="text-[var(--text-subtle)] hover:text-[var(--text-muted)] transition-colors flex-shrink-0">
            <X className="w-4 h-4" />
          </button>
        )}
      </div>
    </div>
  );
};

export default LauncherSearchHeader;
