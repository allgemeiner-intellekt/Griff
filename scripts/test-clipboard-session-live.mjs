#!/usr/bin/env node

// The clipboard view in a real Electron renderer: what it retains, what it asks
// main for, and that composition keys stay with the input method. Self-skips
// where Electron is not installed. On Linux it runs headless and offscreen.

import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const harness = path.join(root, 'scripts/fixtures/clipboard-session-harness.cjs');

function resolveElectronBinary() {
  try {
    const electronPath = createRequire(import.meta.url)('electron');
    return typeof electronPath === 'string' ? electronPath : null;
  } catch {
    return null;
  }
}

const electronBin = resolveElectronBinary();
const skip = !electronBin || process.env.SUPERCMD_SKIP_ELECTRON_TESTS === '1';

function runHarness() {
  return new Promise((resolve) => {
    const env = { ...process.env, ELECTRON_DISABLE_SECURITY_WARNINGS: '1' };
    delete env.ELECTRON_RUN_AS_NODE;
    const flags = [];
    if (process.platform === 'linux') {
      // Never attach to a desktop session.
      delete env.DISPLAY;
      delete env.WAYLAND_DISPLAY;
      flags.push('--no-sandbox', '--ozone-platform=headless', '--disable-gpu');
    }
    const child = spawn(electronBin, [...flags, harness], { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const killTimer = setTimeout(() => child.kill('SIGKILL'), 120_000);
    child.on('close', () => {
      clearTimeout(killTimer);
      const line = stdout.split('\n').find((l) => l.startsWith('RESULT '));
      resolve(line ? JSON.parse(line.slice(7)) : { ok: false, error: `no result: ${stderr.slice(-2000)}` });
    });
  });
}

test('Clipboard view (live Electron)', { skip: skip ? 'Electron not launchable here' : false }, async (t) => {
  const result = await runHarness();
  t.diagnostic(JSON.stringify(result));
  assert.equal(result.ok, true, JSON.stringify(result));

  await t.test('asks main for nothing while idle or hidden', () => {
    assert.equal(result.ipcWhileIdle, 0);
    assert.equal(result.ipcWhileHidden, 0);
  });
  await t.test('the list shows thumbnails; only the selected image loads its original', () => {
    assert.ok(result.thumbnailWidth > 0 && result.thumbnailWidth < 400, String(result.thumbnailWidth));
    assert.equal(result.originalsForList, 0);
    assert.deepEqual([...new Set(result.originals)], ['a.png']);
  });
  await t.test('Enter that confirms a composition does not paste; the next one does', () => {
    assert.equal(result.pastedWhileComposing, 0);
    assert.deepEqual(result.pasted, ['png']);
  });
  await t.test('the selection survives hiding and captures', () => assert.equal(result.keptSelection, true));
  await t.test('nothing is retained after 100 open/paste cycles or 300 refreshes', () => {
    assert.ok(result.growthAfterCycles < 4 * 1024 * 1024, `${result.growthAfterCycles}`);
    assert.ok(result.growthAfterRefreshes < 4 * 1024 * 1024, `${result.growthAfterRefreshes}`);
    assert.equal(result.subscriptions, 0);
    assert.deepEqual(result.thumbnails, { entries: 0, bytes: 0, pending: 0 });
    assert.equal(result.viewListeners, 0);
  });
});
