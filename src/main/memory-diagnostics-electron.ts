// Electron and macOS adapter for memory-diagnostics.ts.

import { app, ipcMain, type BrowserWindow, type IpcMainEvent, type WebContents } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import * as v8 from 'v8';
import { startMemoryDiagnostics, type HeapFigures, type ProcessMemory } from './memory-diagnostics';

const HEAP_REPLY_TIMEOUT_MS = 2_000;

interface ProcessMemoryAddon {
  getProcessMemory?: (pid: number) => { physFootprintBytes: number; peakPhysFootprintBytes: number } | null;
}

interface LauncherReply { heap: unknown; views: unknown }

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
  let requestId = 0;
  let pending: { id: number; contents: WebContents; settle: (reply: LauncherReply | null) => void } | null = null;

  const launcherContents = () => {
    const win = getLauncherWindow();
    if (!win || win.isDestroyed()) return null;
    const contents = win.webContents;
    return contents.isDestroyed() || contents.isCrashed() ? null : contents;
  };
  const onAnswer = (event: IpcMainEvent, id: unknown, heap: unknown, views: unknown) => {
    try {
      if (!pending || id !== pending.id || event.sender !== pending.contents) return;
      if (event.senderFrame !== pending.contents.mainFrame) return;
      pending.settle({ heap, views });
    } catch {}
  };
  ipcMain.on('memory-diagnostics-answer', onAnswer);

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
      return {
        pid: launcherContents()?.getOSProcessId() || null,
        visible: win && !win.isDestroyed() ? win.isVisible() : null,
      };
    },
    askLauncher: () => new Promise((resolve) => {
      const contents = launcherContents();
      if (!contents) return resolve(null);
      const id = ++requestId;
      const settle = (reply: LauncherReply | null) => {
        clearTimeout(timer);
        pending = null;
        resolve(reply);
      };
      const timer = setTimeout(() => settle(null), HEAP_REPLY_TIMEOUT_MS);
      timer.unref();
      pending = { id, contents, settle };
      try { contents.send('memory-diagnostics-request', id); } catch { settle(null); }
    }),
  });

  return () => {
    stop();
    ipcMain.off('memory-diagnostics-answer', onAnswer);
    pending?.settle(null);
  };
}
