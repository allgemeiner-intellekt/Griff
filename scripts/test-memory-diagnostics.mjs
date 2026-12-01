#!/usr/bin/env node

// Runs the production memory diagnostics module with injected clock, timers,
// metrics and filesystem.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
async function load(entry) {
  const { outputFiles: [{ text }] } = await build({
    entryPoints: [path.join(root, entry)], bundle: true, write: false, format: 'esm', platform: 'node',
  });
  return import(`data:text/javascript;base64,${Buffer.from(text).toString('base64')}`);
}
const m = await load('src/main/memory-diagnostics.ts');
const { parseMemoryDiagnosticsViews, MEMORY_DIAGNOSTICS_VIEWS } = await load('src/shared/memory-diagnostics-views.ts');

const MiB = 1024 * 1024;
const FILE = '/d/memory.jsonl';
const PREVIOUS = '/d/memory.1.jsonl';
const flush = () => new Promise((resolve) => setImmediate(resolve));
const error = (code) => Object.assign(new Error(code), { code });
const proc = (over = {}) => ({
  pid: 10, type: 'Tab', createdAt: 1, residentBytes: 5 * MiB,
  physFootprintBytes: 100 * MiB, peakPhysFootprintBytes: 120 * MiB, ...over,
});

function harness(over = {}) {
  const files = new Map();
  const timers = [];
  let clock = 0;
  const h = {
    files, timers, fail: {}, processes: [proc()],
    launcher: { pid: 10, visible: false, views: ['extension'] },
    heap: async () => ({ usedHeapBytes: 1 }), replyViews: undefined,
    records: () => [PREVIOUS, FILE].flatMap((f) => (files.get(f) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l))),
    async advance(ms) {
      const end = clock + ms;
      for (;;) {
        const next = timers[0];
        if (!next || next.due > end) break;
        timers.shift();
        clock = next.due;
        next.callback();
        for (let i = 0; i < 4; i++) await flush();
      }
      clock = end;
    },
  };
  h.stop = m.startMemoryDiagnostics({
    now: () => 1_700_000_000_000 + clock,
    monotonicMs: () => clock,
    setTimer(callback, ms) {
      const timer = { callback, due: clock + ms };
      timers.push(timer);
      return () => { const i = timers.indexOf(timer); if (i >= 0) timers.splice(i, 1); };
    },
    appVersion: '1.0', uptimeSec: () => clock / 1000,
    readProcesses: () => { if (h.fail.metrics) throw error('metrics'); return h.processes; },
    readLauncher: () => h.launcher,
    readMainHeap: () => ({ usedHeapBytes: 2 }),
    askLauncher: async () => {
      const heap = await h.heap();
      return heap && { heap, views: h.replyViews === undefined ? h.launcher.views : h.replyViews };
    },
    directory: '/d',
    fs: {
      mkdir: async () => { if (h.fail.mkdir) throw error('EACCES'); },
      stat: async (f) => {
        if (h.fail.stat) throw error('EIO');
        if (!files.has(f)) throw error('ENOENT');
        return { size: Buffer.byteLength(files.get(f)) };
      },
      rename: async (from, to) => {
        if (h.fail.rename) throw error('EACCES');
        files.set(to, files.get(from)); files.delete(from);
      },
      appendFile: async (f, data, options) => {
        assert.equal(options.mode, 0o600);
        if (h.fail.partial) { files.set(f, (files.get(f) ?? '') + data.slice(0, 10)); throw error('ENOSPC'); }
        if (h.fail.append) throw error('ENOSPC');
        files.set(f, (files.get(f) ?? '') + data);
      },
    },
    ...over,
  });
  return h;
}

test('cadence: one sample soon after launch, then at a steady interval', async () => {
  const h = harness();
  await h.advance(m.FIRST_SAMPLE_DELAY_MS - 1);
  assert.equal(h.records().length, 0);
  await h.advance(1);
  assert.deepEqual(h.records().map((r) => r.reason), ['launch']);
  await h.advance(m.SAMPLE_INTERVAL_MS - 1);
  assert.equal(h.records().length, 1);
  await h.advance(1 + m.SAMPLE_INTERVAL_MS);
  assert.deepEqual(h.records().map((r) => r.reason), ['launch', 'interval', 'interval']);
  assert.equal(h.timers.length, 1);
});

test('record holds the documented fields and nothing else', async () => {
  const h = harness();
  h.processes = [
    proc({ name: 'secret', title: 'secret' }),
    proc({ pid: 11, type: 'secret-type', physFootprintBytes: null, residentBytes: NaN, peakPhysFootprintBytes: -1 }),
  ];
  h.heap = async () => ({ usedHeapBytes: 7, totalHeapBytes: 'secret', externalBytes: Infinity, secret: 'secret' });
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  assert.deepEqual(h.records(), [{
    v: 1, at: new Date(1_700_000_030_000).toISOString(), reason: 'launch', appVersion: '1.0',
    appUptimeSec: 30, samplingForSec: 30,
    launcher: { visible: false, views: ['extension'], viewMountedWhileHidden: true },
    processes: [
      { pid: 10, type: 'Tab', launcher: true, createdAt: 1, residentBytes: 5 * MiB, physFootprintBytes: 100 * MiB, peakPhysFootprintBytes: 120 * MiB },
      { pid: 11, type: 'Other', launcher: false, createdAt: 1, residentBytes: null, physFootprintBytes: null, peakPhysFootprintBytes: null },
    ],
    mainHeap: { usedHeapBytes: 2 }, launcherHeap: { usedHeapBytes: 7 },
  }]);
});

test('view allowlist rejects anything else, whole payload', () => {
  assert.deepEqual(parseMemoryDiagnosticsViews([...MEMORY_DIAGNOSTICS_VIEWS]), [...MEMORY_DIAGNOSTICS_VIEWS]);
  assert.deepEqual(parseMemoryDiagnosticsViews(['root', 'root']), ['root']);
  for (const bad of [null, 'root', {}, ['my secret title'], ['root', '/Users/me'], [{ toString: () => 'root' }], ['__proto__'], [1], Array(100).fill('root')]) {
    assert.equal(parseMemoryDiagnosticsViews(bad), null);
  }
});

test('an unknown view is recorded as unknown, never verbatim', async () => {
  const h = harness();
  h.launcher = { pid: 10, visible: 'secret', views: ['secret'] };
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  assert.deepEqual(h.records()[0].launcher, { visible: null, views: null, viewMountedWhileHidden: null });
  assert.ok(!h.files.get(FILE).includes('secret'));
});

test('view mounted while hidden', async () => {
  for (const [visible, views, expected] of [
    [false, ['root'], false], [false, ['clipboard'], true], [true, ['clipboard'], false],
    [false, ['root', 'detached-window-manager'], false], [false, null, null],
  ]) {
    const h = harness();
    h.launcher = { pid: 10, visible, views };
    await h.advance(m.FIRST_SAMPLE_DELAY_MS);
    assert.equal(h.records()[0].launcher.viewMountedWhileHidden, expected);
  }
});

test('the document answer wins over the last announcement, which is the fallback', async () => {
  for (const [replyViews, heap, expected] of [
    [['clipboard'], { usedHeapBytes: 1 }, ['clipboard']], [[], { usedHeapBytes: 1 }, null],
    [['secret'], { usedHeapBytes: 1 }, null], [['clipboard'], null, ['extension']],
  ]) {
    const h = harness();
    h.replyViews = replyViews;
    h.heap = async () => heap;
    await h.advance(m.FIRST_SAMPLE_DELAY_MS);
    assert.deepEqual(h.records()[0].launcher.views, expected);
  }
});

test('a launcher that dies while being asked leaves no stale view', async () => {
  const h = harness();
  h.heap = async () => { h.launcher = { pid: null, visible: false, views: null }; return null; };
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  const [record] = h.records();
  assert.deepEqual(record.launcher, { visible: false, views: null, viewMountedWhileHidden: null });
  assert.equal(record.processes[0].launcher, true);
});

test('a replacement process does not lend its view to the old one', async () => {
  for (const heap of [null, { usedHeapBytes: 1 }]) {
    const h = harness();
    h.heap = async () => { h.launcher = { pid: 77, visible: false, views: ['root'] }; return heap; };
    await h.advance(m.FIRST_SAMPLE_DELAY_MS);
    assert.equal(h.records()[0].launcher.views, null);
    assert.equal(h.records()[0].launcherHeap, null);
    assert.equal(h.records()[0].processes[0].launcher, true);
  }
});

test('the preload bounds hold every allowlisted view', () => {
  assert.ok(MEMORY_DIAGNOSTICS_VIEWS.length <= 22);
  assert.ok(MEMORY_DIAGNOSTICS_VIEWS.every((view) => view.length <= 32));
});

test('samples do not overlap: the next check waits for a slow sample', async () => {
  const h = harness();
  let release;
  let calls = 0;
  h.heap = () => { calls++; return new Promise((resolve) => { release = () => resolve(null); }); };
  await h.advance(m.SAMPLE_INTERVAL_MS * 5);
  assert.equal(calls, 1);
  assert.equal(h.timers.length, 0);
  assert.equal(h.records().length, 0);
  release();
  for (let i = 0; i < 4; i++) await flush();
  assert.equal(h.records().length, 1);
  assert.equal(h.timers.length, 1);
});

test('growth adds a rate-limited sample', async () => {
  const h = harness();
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  h.processes = [proc({ physFootprintBytes: 100 * MiB + m.GROWTH_THRESHOLD_BYTES - 1 })];
  await h.advance(m.CHECK_INTERVAL_MS);
  assert.equal(h.records().length, 1);
  h.processes = [proc({ physFootprintBytes: 100 * MiB + m.GROWTH_THRESHOLD_BYTES })];
  await h.advance(m.CHECK_INTERVAL_MS);
  assert.deepEqual(h.records().map((r) => r.reason), ['launch', 'growth']);
  // Unchanged memory does not trigger again.
  await h.advance(m.CHECK_INTERVAL_MS);
  assert.equal(h.records().length, 2);
  // Growing again inside the gap is held back until the gap has passed.
  h.processes = [proc({ physFootprintBytes: 100 * MiB + 3 * m.GROWTH_THRESHOLD_BYTES })];
  await h.advance(m.GROWTH_MIN_GAP_MS - 2 * m.CHECK_INTERVAL_MS);
  assert.equal(h.records().length, 2);
  await h.advance(m.CHECK_INTERVAL_MS);
  assert.deepEqual(h.records().map((r) => r.reason), ['launch', 'growth', 'growth']);
});

test('a failed write does not use up the growth trigger or the launch sample', async () => {
  const h = harness();
  h.fail.append = true;
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  h.fail.append = false;
  await h.advance(m.CHECK_INTERVAL_MS);
  assert.deepEqual(h.records().map((r) => r.reason), ['launch']);
  h.processes = [proc({ physFootprintBytes: 100 * MiB + m.GROWTH_THRESHOLD_BYTES })];
  h.fail.append = true;
  await h.advance(m.CHECK_INTERVAL_MS);
  h.fail.append = false;
  await h.advance(m.CHECK_INTERVAL_MS);
  assert.deepEqual(h.records().map((r) => r.reason), ['launch', 'growth']);
});

test('an unavailable footprint reading does not lose the growth baseline', async () => {
  const grown = proc({ physFootprintBytes: 100 * MiB + m.GROWTH_THRESHOLD_BYTES });
  const outage = proc({ physFootprintBytes: null });
  const h = harness();
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  h.processes = [outage];
  await h.advance(m.CHECK_INTERVAL_MS);
  h.processes = [grown];
  await h.advance(m.CHECK_INTERVAL_MS);
  assert.deepEqual(h.records().map((r) => r.reason), ['launch', 'growth']);

  // The same when the outage falls on a sample that resets the baseline.
  const i = harness();
  await i.advance(m.FIRST_SAMPLE_DELAY_MS + m.SAMPLE_INTERVAL_MS - m.CHECK_INTERVAL_MS);
  i.processes = [outage];
  await i.advance(m.CHECK_INTERVAL_MS);
  i.processes = [grown];
  await i.advance(m.CHECK_INTERVAL_MS);
  assert.deepEqual(i.records().map((r) => r.reason), ['launch', 'interval', 'growth']);
});

test('RSS growth counts only without a footprint', async () => {
  for (const [physFootprintBytes, expected] of [[null, 2], [100 * MiB, 1]]) {
    const h = harness();
    h.processes = [proc({ physFootprintBytes })];
    await h.advance(m.FIRST_SAMPLE_DELAY_MS);
    h.processes = [proc({ physFootprintBytes, residentBytes: 5 * MiB + m.GROWTH_THRESHOLD_BYTES })];
    await h.advance(m.CHECK_INTERVAL_MS);
    assert.equal(h.records().length, expected);
  }
});

test('sustained growth keeps to the rate limit', async () => {
  const h = harness();
  let size = 0;
  Object.defineProperty(h, 'processes', { get: () => [proc({ physFootprintBytes: (size += m.GROWTH_THRESHOLD_BYTES) })] });
  await h.advance(60 * 60_000);
  const growth = h.records().filter((r) => r.reason === 'growth').map((r) => r.samplingForSec * 1000);
  assert.ok(growth.length > 1);
  for (let i = 1; i < growth.length; i++) assert.ok(growth[i] - growth[i - 1] >= m.GROWTH_MIN_GAP_MS);
});

test('a new process, or a pid reused by one, is not growth; neither is a first or a falling reading', async () => {
  const h = harness();
  h.processes = [proc({ residentBytes: 1 })];
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  h.processes = [proc({ createdAt: 2, physFootprintBytes: 2048 * MiB }), proc({ pid: 99, physFootprintBytes: 2048 * MiB })];
  await h.advance(m.CHECK_INTERVAL_MS);
  h.processes = [proc({ createdAt: 2, physFootprintBytes: 10 * MiB }), proc({ pid: 99, physFootprintBytes: null, residentBytes: 1 })];
  await h.advance(m.CHECK_INTERVAL_MS);
  assert.equal(h.records().length, 1);
});

test('rotation stays within the fixed cap and keeps the newest records', async () => {
  const h = harness();
  h.processes = Array.from({ length: 200 }, (_, pid) => proc({ pid }));
  h.launcher = { pid: 10, visible: true, views: [...MEMORY_DIAGNOSTICS_VIEWS] };
  let rotated = 0;
  for (let i = 0; i < 1200; i++) {
    const before = h.files.get(FILE)?.length ?? 0;
    await h.advance(i === 0 ? m.FIRST_SAMPLE_DELAY_MS : m.SAMPLE_INTERVAL_MS);
    if ((h.files.get(FILE)?.length ?? 0) < before) rotated++;
    const total = [...h.files.values()].reduce((sum, text) => sum + Buffer.byteLength(text), 0);
    assert.ok(total <= m.MAX_TOTAL_BYTES);
    assert.ok([...h.files.values()].every((text) => Buffer.byteLength(text) <= m.ROTATE_AT_BYTES));
  }
  assert.ok(rotated >= 2, 'the test must actually rotate');
  assert.deepEqual([...h.files.keys()].sort(), [PREVIOUS, FILE].sort());
  const records = h.records();
  assert.ok(Math.max(...records.map((r) => JSON.stringify(r).length)) < 16 * 1024);
  assert.equal(records[0].processes.length, m.MAX_PROCESSES);
  assert.equal(records.at(-1).samplingForSec, 30 + 1199 * 600);
});

test('a failed rotation drops samples instead of exceeding the cap', async () => {
  const h = harness();
  h.files.set(FILE, 'x'.repeat(m.MAX_TOTAL_BYTES / 2));
  h.fail.rename = true;
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  assert.equal(h.files.get(FILE).length, m.MAX_TOTAL_BYTES / 2);
  h.fail.rename = false;
  await h.advance(m.SAMPLE_INTERVAL_MS);
  assert.equal(h.files.get(FILE).trim().split('\n').length, 1);
});

for (const step of ['mkdir', 'stat', 'append', 'metrics']) {
  test(`${step} failure is contained and sampling recovers`, async () => {
    const h = harness();
    h.fail[step] = true;
    await h.advance(m.FIRST_SAMPLE_DELAY_MS + m.SAMPLE_INTERVAL_MS);
    h.fail[step] = false;
    assert.equal(h.records().length, 0);
    await h.advance(m.CHECK_INTERVAL_MS);
    assert.equal(h.records().length, 1);
    assert.equal(h.timers.length, 1);
  });
}

test('a partial line from a failed append does not corrupt the next record', async () => {
  const h = harness();
  h.fail.partial = true;
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  h.fail.partial = false;
  await h.advance(m.SAMPLE_INTERVAL_MS);
  const lines = h.files.get(FILE).trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[1]).reason, 'launch');
});

test('an unanswered or failing launcher heap request still records the rest', async () => {
  const h = harness();
  h.heap = async () => { throw error('gone'); };
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  assert.equal(h.records()[0].launcherHeap, null);
});

test('dispose cancels the timer and is idempotent', async () => {
  const h = harness();
  h.stop(); h.stop();
  assert.equal(h.timers.length, 0);
  await h.advance(m.SAMPLE_INTERVAL_MS * 3);
  assert.equal(h.files.size, 0);
});

test('dispose during a sample writes nothing and schedules nothing', async () => {
  const h = harness();
  let release;
  h.heap = () => new Promise((resolve) => { release = () => resolve(null); });
  await h.advance(m.FIRST_SAMPLE_DELAY_MS);
  h.stop();
  release();
  for (let i = 0; i < 4; i++) await flush();
  assert.equal(h.files.size, 0);
  assert.equal(h.timers.length, 0);
});

test('phys_footprint of another process on macOS', { skip: process.platform !== 'darwin' }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-footprint-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const source = path.join(dir, 'probe.cc');
  const binary = path.join(dir, 'probe');
  // The child dirties 64 MiB and reports ready; the parent reads it by pid.
  fs.writeFileSync(source, `
#include "process_memory.h"
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <signal.h>
#include <unistd.h>
int main() {
  int ready[2]; pipe(ready);
  pid_t child = fork();
  if (child == 0) {
    volatile char *p = (volatile char *)malloc(64 << 20);
    for (size_t i = 0; i < (64u << 20); i += 4096) p[i] = (char)i;
    write(ready[1], "x", 1); pause(); _exit(0);
  }
  char c; read(ready[0], &c, 1);
  ProcessMemory m = {}, none = {};
  bool ok = ReadProcessMemory(child, &m);
  kill(child, SIGKILL);
  printf("%d %llu %llu %d\\n", ok, (unsigned long long)m.physFootprintBytes,
    (unsigned long long)m.peakPhysFootprintBytes, ReadProcessMemory(-1, &none));
}`);
  execFileSync('xcrun', ['clang++', '-std=c++17', '-I', path.join(root, 'src/native/native-helpers-addon'), '-o', binary, source]);
  const [ok, footprint, peak, invalid] = execFileSync(binary, { encoding: 'utf8' }).trim().split(' ').map(Number);
  assert.equal(ok, 1);
  assert.ok(footprint >= 64 * MiB && footprint < 256 * MiB, `footprint ${footprint}`);
  assert.ok(peak >= footprint);
  assert.equal(invalid, 0);
});

const electronBin = (() => {
  try { return createRequire(import.meta.url)('electron'); } catch { return null; }
})();
const skipLive = !electronBin || process.env.SUPERCMD_SKIP_ELECTRON_TESTS === '1'
  || (process.platform === 'linux' && !process.env.DISPLAY);

test('live Electron: production adapter and preload', { skip: skipLive && 'Electron not launchable here' }, async () => {
  const env = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronBin, [path.join(root, 'scripts/fixtures/memory-diagnostics-harness.cjs')], { cwd: root, env });
  let out = '';
  child.stdout.on('data', (data) => { out += data; });
  child.stderr.on('data', (data) => { out += data; });
  const killer = setTimeout(() => child.kill('SIGKILL'), 60_000);
  await new Promise((resolve) => child.on('close', resolve));
  clearTimeout(killer);
  const line = out.split('\n').find((l) => l.startsWith('RESULT '));
  assert.ok(line, out);
  const result = JSON.parse(line.slice(7));
  assert.equal(result.ok, true, out);
  const record = result.records.loaded;
  assert.equal(result.mode, 0o600);
  assert.equal(result.listening, 1);
  assert.equal(result.listeningAfterStop, 0);
  assert.deepEqual(record.launcher, { visible: false, views: ['extension'], viewMountedWhileHidden: true });
  const launcher = record.processes.find((p) => p.launcher);
  assert.equal(launcher.type, 'Tab');
  const browser = record.processes.find((p) => p.type === 'Browser');
  // Electron reports no memory on Linux, but the processes must still be listed.
  for (const entry of [launcher, browser]) {
    if (process.platform === 'linux') assert.equal(entry.residentBytes, null);
    else assert.ok(entry.residentBytes > MiB);
  }
  const seen = Object.fromEntries(Object.entries(result.records).map(([step, r]) =>
    [step, [r.launcher.views, r.launcher.viewMountedWhileHidden, r.launcherHeap !== null]]));
  assert.deepEqual(seen, {
    loaded: [['extension'], true, true],
    oversized: [null, null, true],
    // Navigations that do not replace the document leave it answering.
    hungNavigation: [['extension'], true, true],
    noContent: [['extension'], true, true],
    reloaded: [['clipboard'], true, true],
    wedged: [['clipboard'], true, false],
    // Both happen while the sample waits for an answer that never comes.
    crashedDuringSample: [null, null, false],
    navigatedDuringSample: [null, null, false],
  });
  // The crash settled the outstanding request instead of waiting for its timeout.
  assert.ok(result.crashSettledMs < 1500, `${result.crashSettledMs}`);
  for (const heap of [record.mainHeap, record.launcherHeap]) {
    assert.ok(heap.usedHeapBytes > 0, JSON.stringify(heap));
    for (const field of ['totalHeapBytes', 'externalBytes', 'nativeContexts', 'detachedContexts']) {
      assert.equal(typeof heap[field], 'number', field);
    }
  }
  assert.equal(typeof record.launcherHeap.blinkTotalBytes, 'number');
});
