/** Which command a key press in the clipboard view means. Pure, so it can be tested. */

export type ClipboardKeyCommand =
  | { kind: 'none' }
  | { kind: 'toggle-actions' | 'paste' | 'copy' | 'delete' | 'clear' | 'pin' | 'snippet' | 'file' | 'close' }
  | { kind: 'quick-paste'; index: number }
  | { kind: 'move-pinned'; direction: 'up' | 'down' }
  | { kind: 'move'; delta: 1 | -1 }
  | { kind: 'menu-move'; delta: 1 | -1 }
  | { kind: 'menu-run' | 'menu-close' | 'menu-ignore' };

interface KeyPress {
  key: string;
  code?: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  repeat: boolean;
}

const NONE: ClipboardKeyCommand = { kind: 'none' };

/** The caller drops keys that belong to an input method before asking. */
export function resolveClipboardKey(
  e: KeyPress,
  view: { showActions: boolean; rowCount: number; searchEmpty: boolean }
): ClipboardKeyCommand {
  const key = e.key.toLowerCase();
  if (e.key === 'k' && e.metaKey && !e.repeat) return { kind: 'toggle-actions' };
  if (e.metaKey && !e.shiftKey && !e.ctrlKey && !e.altKey && e.key >= '1' && e.key <= '9') {
    const index = parseInt(e.key, 10) - 1;
    if (index < view.rowCount) return { kind: 'quick-paste', index };
  }
  if (e.metaKey && e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
    return { kind: 'move-pinned', direction: e.key === 'ArrowUp' ? 'up' : 'down' };
  }
  const isEnter = e.key === 'Enter' || e.key === 'Return' || e.code === 'Enter' || e.code === 'NumpadEnter';
  if (e.metaKey && isEnter) return { kind: 'copy' };
  if (key === 'x' && e.ctrlKey) return { kind: e.shiftKey ? 'clear' : 'delete' };

  if (view.showActions) {
    if (key === 's' && e.ctrlKey) return { kind: e.shiftKey ? 'file' : 'snippet' };
    if (key === 'p' && e.ctrlKey) return { kind: 'pin' };
    if (e.key === 'ArrowDown') return { kind: 'menu-move', delta: 1 };
    if (e.key === 'ArrowUp') return { kind: 'menu-move', delta: -1 };
    if (e.key === 'Enter') return { kind: 'menu-run' };
    if (e.key === 'Escape') return { kind: 'menu-close' };
    return { kind: 'menu-ignore' };
  }

  switch (e.key) {
    case 'ArrowDown': return { kind: 'move', delta: 1 };
    case 'ArrowUp': return { kind: 'move', delta: -1 };
    // Holding Enter must not paste again.
    case 'Enter': return e.repeat ? { kind: 'menu-ignore' } : { kind: 'paste' };
    case 'Escape': return { kind: 'close' };
    case 'Backspace': return view.searchEmpty ? { kind: 'close' } : NONE;
    default: return NONE;
  }
}
