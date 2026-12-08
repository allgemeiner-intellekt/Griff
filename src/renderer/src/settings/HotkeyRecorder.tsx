/**
 * Captures a keyboard shortcut as an Electron accelerator. Click to record,
 * press a combination; Escape cancels and Backspace/Delete clears. Fn alone or
 * Fn+key is recorded on release; Hyper combos arrive from the native monitor.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Trash2 } from 'lucide-react';
import { formatShortcutForDisplay } from '../utils/hyper-key';

const CODE_TOKENS: Record<string, string> = {
  Space: 'Space', Enter: 'Return', Tab: 'Tab', Escape: 'Escape', Backspace: 'Backspace', Delete: 'Delete', ArrowUp: 'Up', ArrowDown: 'Down',
  ArrowLeft: 'Left', ArrowRight: 'Right', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Backquote: '`', Comma: ',', Period: '.', Slash: '/',
};
const KEY_TOKENS: Record<string, string> = {
  ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', ' ': 'Space', Enter: 'Return', Backspace: 'Backspace', Delete: 'Delete', Tab: 'Tab', Escape: 'Escape',
};
const MODIFIER_KEYS = ['Meta', 'Control', 'Alt', 'Shift'];

/** The physical key, layout-independent where possible. */
function keyToken(e: KeyboardEvent): string | null {
  const code = e.code || '';
  if (code.startsWith('Key') && code.length === 4) return code.slice(3).toUpperCase();
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
  if (code.startsWith('Numpad') && code.length > 6) return code;
  if (/^F\d{1,2}$/i.test(code)) return code.toUpperCase();
  if (CODE_TOKENS[code]) return CODE_TOKENS[code];
  if (KEY_TOKENS[e.key]) return KEY_TOKENS[e.key];
  if (e.key.length === 1 && e.key !== ' ' && e.key !== ' ') return e.key.toUpperCase();
  return e.key;
}

const isFn = (e: KeyboardEvent) => e.key === 'Fn' || e.key === 'Function';

function toAccelerator(e: KeyboardEvent): string | null {
  if (isFn(e)) return 'Fn';
  // CapsLock belongs to the Hyper monitor; bare modifiers are not shortcuts.
  if ([...MODIFIER_KEYS, 'CapsLock'].includes(e.key)) return null;
  const mods = [
    (e.getModifierState?.('Fn') || e.getModifierState?.('Function')) && 'Fn',
    e.metaKey && 'Command', e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift',
  ].filter(Boolean) as string[];
  const key = keyToken(e)!;
  if (!mods.length && !/^F\d{1,2}$/i.test(key)) return null;
  return [...mods, key].join('+');
}

const HotkeyRecorder: React.FC<{ value: string; onChange: (hotkey: string) => void; compact?: boolean; large?: boolean; active?: boolean; autoRecord?: boolean }> = ({
  value, onChange, compact, large, active, autoRecord,
}) => {
  const [recording, setRecording] = useState(Boolean(autoRecord));
  const ref = useRef<HTMLDivElement>(null);
  const fnPending = useRef(false);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useEffect(() => { if (autoRecord) setRecording(true); }, [autoRecord]);
  useEffect(() => {
    if (!recording) return;
    ref.current?.focus();
    const finish = (hotkey?: string) => {
      fnPending.current = false;
      if (hotkey !== undefined) onChangeRef.current(hotkey);
      setRecording(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') return finish();
      if ((e.key === 'Backspace' || e.key === 'Delete') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) return finish('');
      if (isFn(e)) return void (fnPending.current = true);
      const token = fnPending.current ? keyToken(e) : null;
      if (token && token !== 'Fn' && !MODIFIER_KEYS.includes(token)) return finish(`Fn+${token}`);
      const accelerator = toAccelerator(e);
      if (accelerator) finish(accelerator);
    };
    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (fnPending.current && isFn(e)) finish('Fn');
    };
    const offHyper = window.electron?.onHyperKeyCombo?.((combo) => finish(combo));
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      offHyper?.();
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, [recording]);

  const tone = recording ? 'bg-blue-500/20 border border-blue-500/40 text-blue-400'
    : active ? 'bg-[var(--ui-segment-active-bg)] border border-[var(--ui-divider)] text-[var(--text-primary)]'
      : value || !compact ? 'bg-[var(--ui-segment-bg)] border border-[var(--ui-divider)] text-[var(--text-secondary)] hover:border-[var(--ui-segment-border)]'
        : 'text-white/20 hover:text-white/40';
  const field = (className: string, content: React.ReactNode) => (
    <div ref={ref} tabIndex={0} data-hotkey-recorder="" onClick={() => setRecording(true)} onBlur={() => { fnPending.current = false; setRecording(false); }}
      className={`${className} cursor-pointer transition-all select-none outline-none ${tone}`}>
      {content}
    </div>
  );

  if (!compact) {
    return field(`inline-flex items-center gap-2 rounded-lg ${large ? 'px-6 py-3 text-base' : 'px-4 py-2 text-sm'}`,
      recording ? <span>Press a key combination…</span> : <span className="font-mono">{value ? formatShortcutForDisplay(value) : 'Click to record'}</span>);
  }
  return (
    <div className="inline-flex items-center gap-1">
      {field(`inline-flex items-center justify-center rounded text-[13px] leading-none px-2.5 py-1${recording ? ' min-w-[80px]' : ''}`,
        recording ? 'Type shortcut…' : value ? formatShortcutForDisplay(value) : '—')}
      {value && !recording && (
        <button type="button" title="Remove hotkey" aria-label="Remove hotkey" onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); onChange(''); setRecording(false); }}
          className="w-6 h-6 rounded flex items-center justify-center text-[color:var(--status-danger-text)] hover:text-[color:var(--status-danger)] hover:bg-[color:var(--status-danger-soft)] transition-colors">
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      )}
    </div>
  );
};

export default HotkeyRecorder;
