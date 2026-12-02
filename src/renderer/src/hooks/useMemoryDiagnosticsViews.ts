/**
 * useMemoryDiagnosticsViews.ts
 *
 * Keeps the preload's note of which kinds of view are mounted, for the local memory
 * record. No IPC: main reads it with its next sample.
 */

import { useEffect } from 'react';
import type { MemoryDiagnosticsView } from '../../../shared/memory-diagnostics-views';

type ViewState = { view: MemoryDiagnosticsView; mounted: boolean };

/**
 * @param fullViews views that replace the launcher, in the order App renders them;
 *                  the first mounted one wins and otherwise the root list is shown
 * @param detached  views portaled into their own windows
 */
export function useMemoryDiagnosticsViews(fullViews: ViewState[], detached: ViewState[]): void {
  const main = fullViews.find((entry) => entry.mounted)?.view ?? 'root';
  const key = [main, ...detached.filter((entry) => entry.mounted).map((entry) => entry.view)].join(',');

  useEffect(() => {
    window.electron.setMemoryDiagnosticsViews(key.split(',') as MemoryDiagnosticsView[]);
  }, [key]);

  useEffect(() => () => window.electron.setMemoryDiagnosticsViews([]), []);
}
