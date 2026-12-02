// The only view identifiers the local memory record may contain. They describe
// which kind of view is mounted, never what it shows. Every extension is
// recorded as 'extension'.
export const MEMORY_DIAGNOSTICS_VIEWS = [
  'root', 'extension', 'extension-preferences', 'script-setup', 'script-output',
  'clipboard', 'camera', 'schedule', 'cursor-prompt', 'web-search',
  'browser-results', 'notes-search', 'canvas-search', 'snippets', 'quick-links',
  'file-search', 'menu-item-search', 'ai-chat', 'app-uninstall', 'onboarding',
  // Portals into their own windows; they can be shown while the launcher is hidden.
  'detached-cursor-prompt', 'detached-window-manager',
] as const;

export type MemoryDiagnosticsView = (typeof MEMORY_DIAGNOSTICS_VIEWS)[number];

/** Returns null unless the whole payload is a short list of allowlisted ids. */
export function parseMemoryDiagnosticsViews(value: unknown): MemoryDiagnosticsView[] | null {
  if (!Array.isArray(value) || value.length > MEMORY_DIAGNOSTICS_VIEWS.length) return null;
  for (const item of value) {
    if (!(MEMORY_DIAGNOSTICS_VIEWS as readonly unknown[]).includes(item)) return null;
  }
  return Array.from(new Set(value as MemoryDiagnosticsView[]));
}
