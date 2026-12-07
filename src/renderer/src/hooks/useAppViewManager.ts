/**
 * Which launcher screen is showing. Every open*() resets the others first, so
 * only one view is ever visible; setters cover the rare partial updates.
 */
import { useCallback, useMemo, useState } from 'react';
import type { CommandInfo } from '../../types/electron';

export interface ScriptCommandSetup { command: CommandInfo; values: Record<string, any> }
export interface ScriptCommandOutput { command: CommandInfo; output: string; exitCode: number }

type Views = {
  scriptCommandSetup: ScriptCommandSetup | null;
  scriptCommandOutput: ScriptCommandOutput | null;
  showClipboardManager: boolean;
  clipboardManagerOpenedViaShortcut: boolean;
  showSnippetManager: 'search' | 'create' | null;
  showNotesSearch: boolean;
  showCanvasSearch: boolean;
  showQuickLinkManager: 'search' | 'create' | null;
  showFileSearch: boolean;
  showCursorPrompt: boolean;
  showCamera: boolean;
  showSchedule: boolean;
  showWindowManager: boolean;
  showMenuItemSearch: boolean;
  showAppUninstall: string | null;
  showOnboarding: boolean;
  aiMode: boolean;
};

const CLOSED: Views = {
  scriptCommandSetup: null, scriptCommandOutput: null, showClipboardManager: false, clipboardManagerOpenedViaShortcut: false, showSnippetManager: null,
  showNotesSearch: false, showCanvasSearch: false, showQuickLinkManager: null, showFileSearch: false, showCursorPrompt: false, showCamera: false,
  showSchedule: false, showWindowManager: false, showMenuItemSearch: false, showAppUninstall: null, showOnboarding: false, aiMode: false,
};

type Setter<K extends keyof Views> = React.Dispatch<React.SetStateAction<Views[K]>>;
const cap = (key: string) => key.charAt(0).toUpperCase() + key.slice(1);

export function useAppViewManager() {
  const [views, setViews] = useState<Views>(CLOSED);
  const resetAllViews = useCallback(() => setViews(CLOSED), []);
  const open = useCallback((patch: Partial<Views>) => setViews({ ...CLOSED, ...patch }), []);
  const close = useCallback((...keys: Array<keyof Views>) => setViews((prev) => {
    const next = { ...prev };
    for (const key of keys) (next as Record<string, unknown>)[key] = CLOSED[key];
    return keys.some((key) => prev[key] !== CLOSED[key]) ? next : prev;
  }), []);

  // A setter per field, like individual useState setters.
  const setters = useMemo(() => Object.fromEntries((Object.keys(CLOSED) as Array<keyof Views>).map((key) => [
    `set${cap(key)}`,
    (value: any) => setViews((prev) => {
      const next = typeof value === 'function' ? value(prev[key]) : value;
      return Object.is(next, prev[key]) ? prev : { ...prev, [key]: next };
    }),
  ])) as { [K in keyof Views as `set${Capitalize<K & string>}`]: Setter<K> }, []);

  return {
    ...views,
    ...setters,
    resetAllViews,
    close,
    openScriptCommandSetup: useCallback((setup: ScriptCommandSetup) => open({ scriptCommandSetup: setup }), [open]),
    openScriptCommandOutput: useCallback((output: ScriptCommandOutput) => open({ scriptCommandOutput: output }), [open]),
    openClipboardManager: useCallback((viaShortcut = false) => open({ showClipboardManager: true, clipboardManagerOpenedViaShortcut: viaShortcut }), [open]),
    openSnippetManager: useCallback((mode: 'search' | 'create') => open({ showSnippetManager: mode }), [open]),
    openNotesSearch: useCallback(() => open({ showNotesSearch: true }), [open]),
    openCanvasSearch: useCallback(() => open({ showCanvasSearch: true }), [open]),
    openQuickLinkManager: useCallback((mode: 'search' | 'create') => open({ showQuickLinkManager: mode }), [open]),
    openFileSearch: useCallback(() => open({ showFileSearch: true }), [open]),
    openCursorPrompt: useCallback(() => open({ showCursorPrompt: true }), [open]),
    openCamera: useCallback(() => open({ showCamera: true }), [open]),
    openSchedule: useCallback(() => open({ showSchedule: true }), [open]),
    openWindowManager: useCallback(() => open({ showWindowManager: true }), [open]),
    openMenuItemSearch: useCallback(() => open({ showMenuItemSearch: true }), [open]),
    // Shown over the current view rather than replacing it.
    openAppUninstall: useCallback((appPath: string) => setViews((prev) => ({ ...prev, showAppUninstall: appPath })), []),
    openOnboarding: useCallback(() => open({ showOnboarding: true }), [open]),
    openAiMode: useCallback(() => open({ aiMode: true }), [open]),
  };
}

export type AppViewManager = ReturnType<typeof useAppViewManager>;
