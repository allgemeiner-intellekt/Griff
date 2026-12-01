// Electron and macOS adapter for memory-diagnostics.ts.

import { app, ipcMain, type BrowserWindow, type IpcMainEvent, type WebContents } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as v8 from 'v8';
import { startMemoryDiagnostics, type HeapFigures, type ProcessMemory } from './memory-diagnostics';
import { parseMemoryDiagnosticsViews } from '../shared/memory-diagnostics-views';

const HEAP_REPLY_TIMEOUT_MS = 2_000;

interface ProcessMemoryAddon {
  getProcessMemory?: (pid: number) => { physFootprintBytes: number; peakPhysFootprintBytes: number } | null;
}

interface Options {
  getLauncherWindow: () => BrowserWindow | null;
  getNativeHelpers: () => ProcessMemoryAddon | null;
}

function readProcesses(addon: ProcessMemoryAddon | null): ProcessMemory[] {
  return app.getAppMetrics().map((metric) => {
    let footprint: ReturnType<NonNullable<ProcessMemoryAddon['getProcessMemory']>> = null;
    try { footprint = addon?.getProcessMemory?.(metric.pid) ?? null; } catch {}
    return {
      pid: metric.pid,
      type: metric.type,
      createdAt: Number.isFinite(metric.creationTime) ? Math.round(metric.creationTime) : null,
      // KiB. Electron reports 0 when it could not read the process. The optional
      // privateBytes field is Windows-only,
      // and Linux has no memory field at all, whatever the type says.
      residentBytes: metric.memory?.workingSetSize > 0 ? metric.memory.workingSetSize * 1024 : null,
      physFootprintBytes: footprint?.physFootprintBytes ?? null,
      peakPhysFootprintBytes: footprint?.peakPhysFootprintBytes ?? null,
    };
  });
}

function readMainHeap(): HeapFigures {
  const heap = v8.getHeapStatistics();
  return {
    usedHeapBytes: heap.used_heap_size,
    totalHeapBytes: heap.total_heap_size,
    heapLimitBytes: heap.heap_size_limit,
    mallocedBytes: heap.malloced_memory,
    externalBytes: heap.external_memory,
    nativeContexts: heap.number_of_native_contexts,
    detachedContexts: heap.number_of_detached_contexts,
    arrayBufferBytes: process.memoryUsage().arrayBuffers,
  };
}

export function startElectronMemoryDiagnostics({ getLauncherWindow, getNativeHelpers }: Options): () => void {
  let views: { pid: number; value: unknown } | null = null;
  let requestId = 0;
  let pending: { id: number; settle: (value: unknown) => void } | null = null;

  // The old document's view and any heap reply it owes stop being valid as soon
  // as it is replaced or dies, not when the next preload reports.
  const forgetDocument = () => {
    views = null;
    pending?.settle(null);
  };
  const watched = new WeakSet<WebContents>();
  const watchDocument = (contents: WebContents) => {
    if (watched.has(contents)) return;
    watched.add(contents);
    contents.on('did-start-navigation', (details) => {
      if (details.isMainFrame && !details.isSameDocument) forgetDocument();
    });
    contents.on('render-process-gone', forgetDocument);
  };

  const launcherContents = () => {
    const win = getLauncherWindow();
    if (!win || win.isDestroyed()) return null;
    const contents = win.webContents;
    return contents.isDestroyed() || contents.isCrashed() ? null : contents;
  };
  const isFromLauncher = (event: IpcMainEvent) => {
    const contents = launcherContents();
    return contents !== null && event.sender === contents && event.senderFrame === contents.mainFrame;
  };

  const onViews = (event: IpcMainEvent, payload: unknown) => {
    try {
      if (!isFromLauncher(event)) return;
      // The preload reports on every load, so this runs before any view is recorded.
      watchDocument(event.sender);
      const value = parseMemoryDiagnosticsViews(payload);
      // The preload reports an empty list on each load, and React on unmount.
      views = value && value.length > 0 ? { pid: event.sender.getOSProcessId(), value } : null;
    } catch {}
  };
  const onHeap = (event: IpcMainEvent, id: unknown, payload: unknown) => {
    try {
      if (pending && id === pending.id && isFromLauncher(event)) pending.settle(payload);
    } catch {}
  };
  ipcMain.on('memory-diagnostics-views', onViews);
  ipcMain.on('memory-diagnostics-heap', onHeap);

  const stop = startMemoryDiagnostics({
    now: Date.now,
    monotonicMs: () => performance.now(),
    setTimer: (callback, ms) => {
      const timer = setTimeout(callback, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
    appVersion: app.getVersion(),
    uptimeSec: () => process.uptime(),
    directory: path.join(app.getPath('userData'), 'diagnostics'),
    fs: fs.promises,
    readProcesses: () => readProcesses(process.platform === 'darwin' ? getNativeHelpers() : null),
    readMainHeap,
    readLauncher: () => {
      const win = getLauncherWindow();
      const contents = launcherContents();
      const pid = contents?.getOSProcessId() || null;
      return {
        pid,
        visible: win && !win.isDestroyed() ? win.isVisible() : null,
        views: views && views.pid === pid ? views.value : null,
      };
    },
    readLauncherHeap: () => new Promise((resolve) => {
      const contents = launcherContents();
      if (!contents) return resolve(null);
      const id = ++requestId;
      const settle = (value: unknown) => {
        clearTimeout(timer);
        pending = null;
        resolve(value);
      };
      const timer = setTimeout(() => settle(null), HEAP_REPLY_TIMEOUT_MS);
      timer.unref();
      pending = { id, settle };
      try { contents.send('memory-diagnostics-heap-request', id); } catch { settle(null); }
    }),
  });

  return () => {
    stop();
    ipcMain.off('memory-diagnostics-views', onViews);
    ipcMain.off('memory-diagnostics-heap', onHeap);
    pending?.settle(null);
  };
}
