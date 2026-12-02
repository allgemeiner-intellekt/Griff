// Local record of process memory, for explaining growth after the fact. See
// docs/memory-diagnostics.md. This module has no Electron references; clock,
// timers, metrics and filesystem are injected (memory-diagnostics-electron.ts).
//
// Records hold numbers and allowlisted identifiers only. Nothing here may carry
// user content, and nothing leaves the machine.

import { parseMemoryDiagnosticsViews, type MemoryDiagnosticsView } from '../shared/memory-diagnostics-views';

export const FIRST_SAMPLE_DELAY_MS = 30_000;
export const CHECK_INTERVAL_MS = 60_000;
export const SAMPLE_INTERVAL_MS = 10 * 60_000;
export const GROWTH_THRESHOLD_BYTES = 256 * 1024 * 1024;
export const GROWTH_MIN_GAP_MS = 5 * 60_000;
/** Covers both files. */
export const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
// The app has no single-instance lock, so a second instance may append between
// this one's size check and write. A record is under 16 KiB; the headroom keeps
// the total within the cap anyway.
export const ROTATE_AT_BYTES = MAX_TOTAL_BYTES / 2 - 64 * 1024;
export const MAX_PROCESSES = 32;

const PROCESS_TYPES = ['Browser', 'Tab', 'GPU', 'Utility', 'Zygote', 'Sandbox helper'];
export const HEAP_FIELDS = [
  'usedHeapBytes', 'totalHeapBytes', 'heapLimitBytes', 'mallocedBytes', 'externalBytes',
  'nativeContexts', 'detachedContexts', 'blinkAllocatedBytes', 'blinkTotalBytes', 'arrayBufferBytes',
] as const;

export type HeapFigures = Partial<Record<(typeof HEAP_FIELDS)[number], number>>;

export interface ProcessMemory {
  pid: number;
  type: string;
  createdAt: number | null;
  /** RSS. On macOS this excludes compressed and swapped pages. */
  residentBytes: number | null;
  /** macOS phys_footprint, including compressed pages. */
  physFootprintBytes: number | null;
  /** The highest footprint over the process lifetime. */
  peakPhysFootprintBytes: number | null;
}

export interface LauncherState {
  pid: number | null;
  visible: boolean | null;
}

export interface MemoryDiagnosticsDeps {
  now: () => number;
  monotonicMs: () => number;
  /** Returns a cancel function. The timer must not keep the process alive. */
  setTimer: (callback: () => void, ms: number) => () => void;
  appVersion: string;
  uptimeSec: () => number;
  readProcesses: () => ProcessMemory[];
  readLauncher: () => LauncherState;
  readMainHeap: () => unknown;
  /** Must settle by itself even when the renderer never answers. */
  askLauncher: () => Promise<{ heap: unknown; views: unknown } | null>;
  directory: string;
  fs: {
    mkdir: (path: string, options: { recursive: true }) => Promise<unknown>;
    stat: (path: string) => Promise<{ size: number }>;
    rename: (from: string, to: string) => Promise<void>;
    appendFile: (path: string, data: string, options: { mode: number }) => Promise<void>;
  };
}

/** Keeps known numeric fields only; anything else that crossed IPC is dropped. */
export function parseHeapFigures(value: unknown): HeapFigures | null {
  if (!value || typeof value !== 'object') return null;
  const figures: HeapFigures = {};
  for (const field of HEAP_FIELDS) {
    const figure = sizeOrNull((value as Record<string, unknown>)[field]);
    if (figure !== null) figures[field] = figure;
  }
  return Object.keys(figures).length > 0 ? figures : null;
}

function sizeOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function attempt<T>(read: () => T, fallback: T): T {
  try { return read(); } catch { return fallback; }
}

/**
 * Whether the hidden launcher window still has a view mounted, the root list
 * included. Views in their own window (`detached-*`) do not count: they can be
 * shown while the launcher is hidden.
 */
function viewMountedWhileHidden(visible: boolean | null, views: MemoryDiagnosticsView[] | null): boolean | null {
  if (visible === null || views === null) return null;
  return !visible && views.some((view) => !view.startsWith('detached-'));
}

/** Caps the list, keeping main and the launcher wherever they appear in it. */
function capProcesses(processes: ProcessMemory[], launcherPid: number | null): ProcessMemory[] {
  const kept = (entry: ProcessMemory) => entry.type === 'Browser' || entry.pid === launcherPid;
  let others = MAX_PROCESSES - processes.filter(kept).length;
  return processes.filter((entry) => kept(entry) || others-- > 0).slice(0, MAX_PROCESSES);
}

function isMissing(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'ENOENT';
}

/** Why a sample has no view or no launcher heap. */
type MissingReason = 'no-launcher' | 'no-answer' | 'process-changed' | 'invalid-answer' | 'not-mounted';

/** Starts sampling. The returned function stops it and is safe to call repeatedly. */
export function startMemoryDiagnostics(deps: MemoryDiagnosticsDeps): () => void {
  const file = `${deps.directory}/memory.jsonl`;
  const previousFile = `${deps.directory}/memory.1.jsonl`;
  const startedAt = deps.monotonicMs();
  let disposed = false;
  let cancelTimer: () => void = () => {};
  let lastSampleAt: number | null = null;
  let lastGrowthAt: number | null = null;
  // A previous run or a failed append may have left a partial last line.
  let needsSeparator = true;
  // Growth is measured per process and metric since its last sample, or since first seen.
  // Only live processes are kept, so this stays as small as the process list.
  let baseline = new Map<string, number>();

  /**
   * Compares each process with its baseline; with `reset`, makes these readings
   * the baseline. A missing reading keeps the baseline while the process lives.
   */
  function trackGrowth(processes: ProcessMemory[], reset: boolean): boolean {
    const next = new Map<string, number>();
    let grew = false;
    for (const process of processes) {
      for (const metric of ['physFootprintBytes', 'residentBytes'] as const) {
        const key = `${process.pid}:${process.createdAt}:${metric}`;
        const value = process[metric];
        const base = (reset ? value : null) ?? baseline.get(key) ?? value;
        if (base === null) continue;
        next.set(key, base);
        // RSS also rises when pages are decompressed, so it counts only on its own.
        const counts = metric === 'physFootprintBytes' || process.physFootprintBytes === null;
        if (counts && value !== null && value - base >= GROWTH_THRESHOLD_BYTES) grew = true;
      }
    }
    baseline = next;
    return grew;
  }

  function schedule(ms: number): void {
    if (disposed) return;
    cancelTimer = deps.setTimer(() => {
      // The next check is scheduled after this one settles, so samples never overlap.
      void check().catch(() => {}).then(() => schedule(CHECK_INTERVAL_MS));
    }, ms);
  }

  const readLauncher = () => attempt(() => deps.readLauncher(), { pid: null, visible: null });

  async function check(): Promise<void> {
    if (disposed) return;
    const at = deps.monotonicMs();
    const launcherPid = readLauncher().pid;
    const processes = capProcesses(deps.readProcesses(), launcherPid);
    const grew = trackGrowth(processes, false);
    if (lastSampleAt === null) await sample('launch', at, processes, launcherPid);
    else if (at - lastSampleAt >= SAMPLE_INTERVAL_MS) await sample('interval', at, processes, launcherPid);
    else if (grew && (lastGrowthAt === null || at - lastGrowthAt >= GROWTH_MIN_GAP_MS)) {
      await sample('growth', at, processes, launcherPid);
      lastGrowthAt = at;
    }
  }

  async function sample(reason: 'launch' | 'interval' | 'growth', at: number, processes: ProcessMemory[], launcherPid: number | null): Promise<void> {
    const timestamp = new Date(deps.now()).toISOString();
    const mainHeap = parseHeapFigures(attempt(() => deps.readMainHeap(), null));
    const answer = launcherPid === null ? null : await deps.askLauncher().catch(() => null);
    if (disposed) return;

    const launcher = readLauncher();
    let missing: MissingReason | null = null;
    let launcherHeap: HeapFigures | null = null;
    let views: MemoryDiagnosticsView[] | null = null;
    if (launcherPid === null) missing = 'no-launcher';
    else if (launcher.pid !== launcherPid) missing = 'process-changed';
    else if (!answer) missing = 'no-answer';
    else {
      launcherHeap = parseHeapFigures(answer.heap);
      views = parseMemoryDiagnosticsViews(answer.views);
      if (!launcherHeap || !views) missing = 'invalid-answer';
      else if (views.length === 0) missing = 'not-mounted';
      if (views?.length === 0) views = null;
    }
    const visible = typeof launcher.visible === 'boolean' ? launcher.visible : null;
    await append(`${JSON.stringify({
      v: 1,
      at: timestamp,
      reason,
      appVersion: deps.appVersion,
      appUptimeSec: Math.round(deps.uptimeSec()),
      samplingForSec: Math.round((at - startedAt) / 1000),
      launcher: { visible, views, viewMountedWhileHidden: viewMountedWhileHidden(visible, views), missing },
      processes: processes.map((entry) => ({
        pid: entry.pid,
        type: PROCESS_TYPES.includes(entry.type) ? entry.type : 'Other',
        launcher: launcherPid !== null && entry.pid === launcherPid,
        createdAt: entry.createdAt,
        residentBytes: sizeOrNull(entry.residentBytes),
        physFootprintBytes: sizeOrNull(entry.physFootprintBytes),
        peakPhysFootprintBytes: sizeOrNull(entry.peakPhysFootprintBytes),
      })),
      mainHeap,
      launcherHeap,
    })}\n`);
    // Only a written sample counts. After a failure the next check, a minute
    // later, tries again against the same baseline.
    lastSampleAt = at;
    trackGrowth(processes, true);
  }

  async function append(line: string): Promise<void> {
    await deps.fs.mkdir(deps.directory, { recursive: true });
    let size = 0;
    try {
      size = (await deps.fs.stat(file)).size;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const prefix = needsSeparator && size > 0 ? '\n' : '';
    const data = prefix + line;
    if (disposed) return;
    if (size > 0 && size + Buffer.byteLength(data) > ROTATE_AT_BYTES) {
      // If this fails the sample is dropped rather than exceeding the cap.
      await deps.fs.rename(file, previousFile);
    }
    if (disposed) return;
    needsSeparator = true;
    await deps.fs.appendFile(file, data, { mode: 0o600 });
    needsSeparator = false;
  }

  schedule(FIRST_SAMPLE_DELAY_MS);

  return () => {
    disposed = true;
    cancelTimer();
  };
}
