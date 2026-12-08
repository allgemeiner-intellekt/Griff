/** Keys in the launcher search field: selection, history recall, shortcuts, compact mode. */
import { useRef } from 'react';
import type React from 'react';
import type { CommandInfo, QuickLinkDynamicField } from '../../types/electron';
import type { CalcResult } from '../smart-calculator';
import { isBrowserSearchCommand, BROWSER_SEARCH_SHOW_ALL_RESULTS_ID } from '../utils/browser-search-commands';
import { WEB_SEARCH_ROOT_BANG_PREFIX } from '../utils/web-search-bangs';
import { LAST_LAUNCHER_QUERY_KEY } from '../utils/constants';
import { isImeComposing } from '../utils/keyboard';

function readQueryHistory(): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(LAST_LAUNCHER_QUERY_KEY) || '[]');
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0) : [];
  } catch {
    return [];
  }
}

/** Browser rows open in the browser rather than through the command runner. */
export const opensInBrowser = (command: CommandInfo | null | undefined): command is CommandInfo =>
  Boolean(command && isBrowserSearchCommand(command) && command.id !== BROWSER_SEARCH_SHOW_ALL_RESULTS_ID && !command.id.startsWith(WEB_SEARCH_ROOT_BANG_PREFIX));

export type LauncherKeyboardOptions = {
  inputRef: React.RefObject<HTMLInputElement>;
  inlineInputRefs: React.MutableRefObject<(HTMLInputElement | null)[]>;
  displayCommands: CommandInfo[];
  selectedCommand: CommandInfo | null;
  selectedIndex: number;
  selectedFileResultPath: string | null;
  calcOffset: number;
  calcResult: CalcResult | null;
  searchQuery: string;
  autoCompletion: string | null;
  canAskAi: boolean;
  inlineFields: QuickLinkDynamicField[];
  blocked: boolean;
  compact: boolean;
  compactCollapsed: boolean;
  setSearchQuery: (query: string) => void;
  setSelectedIndex: React.Dispatch<React.SetStateAction<number>>;
  setCompactCollapsed: (collapsed: boolean) => void;
  toggleActions: () => void;
  startAiChat: (query: string) => void;
  execute: (command: CommandInfo) => unknown;
  openInBrowser: (command: CommandInfo, options: { focusExistingTab?: boolean; event?: { altKey?: boolean; numberKey?: string | null } }) => unknown;
  copyCalculatorResult: () => void;
  shortcuts: (file: string | null, command: CommandInfo | null) => Record<string, () => unknown>;
};

/** 'cmd+shift+p', 'ctrl+x', 'cmd+alt+ArrowUp'... */
export const keyCombo = (e: React.KeyboardEvent | KeyboardEvent) =>
  [e.ctrlKey && 'ctrl', e.metaKey && 'cmd', e.altKey && 'alt', e.shiftKey && 'shift', e.key.length === 1 ? e.key.toLowerCase() : e.key].filter(Boolean).join('+');

export function useLauncherKeyboardControls(o: LauncherKeyboardOptions) {
  // Up at the top with an empty field first "primes" history recall; the next Up recalls,
  // so arrowing back to the top does not immediately replace the input.
  const recallPrimed = useRef(false);

  const showQuery = (value: string) => {
    o.setSearchQuery(value);
    o.setSelectedIndex(0);
    requestAnimationFrame(() => { try { o.inputRef.current?.setSelectionRange(value.length, value.length); } catch {} });
  };
  const move = (step: number) => o.setSelectedIndex((i) => Math.min(Math.max(i + step, 0), Math.max(0, o.displayCommands.length + o.calcOffset - 1)));

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // An Enter that confirms an IME candidate must not run anything (#637 / #296).
    if (isImeComposing(e.nativeEvent, e.keyCode) || o.blocked) return;
    const onSearchField = e.target === o.inputRef.current;

    if (e.metaKey && e.key.toLowerCase() === 'k' && !e.repeat) {
      e.preventDefault();
      if (o.selectedCommand) o.toggleActions();
      return;
    }
    const shortcut = o.shortcuts(o.selectedFileResultPath, o.selectedCommand)[keyCombo(e)];
    if (shortcut) {
      e.preventDefault();
      void shortcut();
      return;
    }
    const digit = e.key >= '1' && e.key <= '9' && !e.shiftKey && !e.ctrlKey;
    // ⌘1-⌘9 run the nth row; ⌥1-⌥9 open a browser row in the nth profile.
    if (digit && e.metaKey && !e.altKey && o.displayCommands[Number(e.key) - 1]) {
      e.preventDefault();
      void o.execute(o.displayCommands[Number(e.key) - 1]);
      return;
    }
    if (digit && e.altKey && !e.metaKey && opensInBrowser(o.selectedCommand)) {
      e.preventDefault();
      void o.openInBrowser(o.selectedCommand, { focusExistingTab: false, event: { altKey: true, numberKey: e.key } });
      return;
    }

    switch (e.key) {
      case 'Tab':
        if (onSearchField && o.inlineFields.length > 0) {
          e.preventDefault();
          o.inlineInputRefs.current[e.shiftKey ? o.inlineFields.length - 1 : 0]?.focus();
          return;
        }
        if (onSearchField && o.autoCompletion && !e.shiftKey) {
          e.preventDefault();
          showQuery(o.autoCompletion);
          return;
        }
        if (onSearchField && o.canAskAi) {
          e.preventDefault();
          if (o.compact) o.setCompactCollapsed(false);
          o.startAiChat(o.searchQuery);
        }
        return;

      case 'ArrowDown': {
        e.preventDefault();
        recallPrimed.current = false;
        if (o.compact && o.compactCollapsed) return o.setCompactCollapsed(false);
        // On a recalled entry, Down steps forward through history (to empty after the newest).
        const position = onSearchField && o.selectedIndex === 0 && o.searchQuery ? readQueryHistory().indexOf(o.searchQuery) : -1;
        if (position === 0) return showQuery('');
        if (position > 0) return showQuery(readQueryHistory()[position - 1]);
        return move(1);
      }

      case 'ArrowUp': {
        e.preventDefault();
        const history = onSearchField && o.selectedIndex === 0 ? readQueryHistory() : [];
        if (history.length > 0) {
          if (o.searchQuery) {
            const position = history.indexOf(o.searchQuery);
            if (position >= 0 && position + 1 < history.length) return showQuery(history[position + 1]);
          } else if (recallPrimed.current) {
            recallPrimed.current = false;
            return showQuery(history[0]);
          } else {
            recallPrimed.current = true;
            return;
          }
        }
        recallPrimed.current = false;
        return move(-1);
      }

      case 'Enter': {
        e.preventDefault();
        if (o.calcResult && o.selectedIndex === 0) return o.copyCalculatorResult();
        const selected = o.displayCommands[o.selectedIndex - o.calcOffset];
        if (!selected) return;
        if (o.selectedFileResultPath && e.metaKey) return void o.shortcuts(o.selectedFileResultPath, null)['cmd+Enter']?.();
        if (opensInBrowser(selected)) {
          return void o.openInBrowser(selected, {
            focusExistingTab: selected.browserResultKind === 'open-tab' && e.metaKey && !e.altKey,
            event: { altKey: e.altKey, numberKey: null },
          });
        }
        return void o.execute(selected);
      }

      case 'Escape':
        e.preventDefault();
        if (o.searchQuery) {
          o.setSearchQuery('');
          o.setSelectedIndex(0);
          if (o.compact) o.setCompactCollapsed(true);
          return;
        }
        if (o.compact && !o.compactCollapsed) return o.setCompactCollapsed(true);
        window.electron.hideWindow();
    }
  };

  const handleInputChange = (value: string) => {
    o.setSearchQuery(value);
    recallPrimed.current = false;
    if (o.compact && o.compactCollapsed === (value.length > 0)) o.setCompactCollapsed(!value.length);
  };

  return { handleKeyDown, handleInputChange };
}
