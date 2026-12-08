import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import util from 'node:util';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
const compiled = new Map();

/** Loads real main-process modules against a temporary userData folder. */
function fixture(t, { readFault = null, renameFault = null, encryption = false } = {}) {
  const userData = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'griff-collection-test-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const state = { readFault, renameFault, unlinked: [] };
  const filesystem = {
    ...fs,
    readFileSync(target, ...args) {
      if (state.readFault && String(target).endsWith(state.readFault)) throw Object.assign(new Error('Injected read failure'), { code: 'EIO' });
      return fs.readFileSync(target, ...args);
    },
    renameSync(from, to) {
      if (state.renameFault && String(to).endsWith(state.renameFault)) throw Object.assign(new Error('Injected write failure'), { code: 'ENOSPC' });
      return fs.renameSync(from, to);
    },
    unlinkSync(target) {
      state.unlinked.push(String(target));
      return fs.unlinkSync(target);
    },
  };
  const promises = {
    ...fs.promises,
    async rename(from, to) {
      if (state.renameFault && String(to).endsWith(state.renameFault)) throw Object.assign(new Error('Injected write failure'), { code: 'ENOSPC' });
      return fs.promises.rename(from, to);
    },
  };
  const unexpectedProcess = () => assert.fail('unexpected native invocation');
  const safeStorage = encryption
    ? { isEncryptionAvailable: () => true, encryptString: (text) => Buffer.from(`enc:${text}`), decryptString: (buf) => buf.toString().replace(/^enc:/, '') }
    : { isEncryptionAvailable: () => false };
  const electron = { app: { isPackaged: false, getPath: () => userData }, dialog: {}, shell: {}, safeStorage };
  const modules = new Map();
  const load = (relative) => {
    const filename = path.join(srcDir, `${relative}.ts`);
    if (modules.has(filename)) return modules.get(filename).exports;
    if (!compiled.has(filename)) {
      const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
      }).outputText;
      compiled.set(filename, vm.runInThisContext(`(function(require, module, exports) {\n${code}\n})`, { filename }));
    }
    const module = { exports: {} };
    modules.set(filename, module);
    const dir = path.dirname(path.relative(srcDir, filename));
    compiled.get(filename)((specifier) => {
      if (specifier === 'electron') return electron;
      if (specifier === 'fs') return filesystem;
      if (specifier === 'fs/promises') return promises;
      if (specifier === 'path') return path;
      if (specifier === 'crypto') return crypto;
      if (specifier === 'os') return os;
      if (specifier === 'util') return util;
      if (specifier === 'https') return {};
      if (specifier === 'child_process') return { spawnSync: unexpectedProcess, execFile: unexpectedProcess };
      if (specifier.startsWith('.')) return load(path.join(dir, specifier));
      return assert.fail(`unexpected dependency: ${specifier}`);
    }, module, module.exports);
    return module.exports;
  };
  /** Forget loaded modules, as a restart would. */
  const restart = () => modules.clear();
  return { userData, state, load, restart };
}

// Failed reads and saves log on purpose.
test.before(() => { console.error = () => {}; console.log = () => {}; console.warn = () => {}; });

test('an unreadable canvas index refuses edits and is not written over', (t) => {
  const h = fixture(t, { readFault: 'canvas.json' });
  const dir = path.join(h.userData, 'canvas');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const index = JSON.stringify([{ id: 'a', title: 'Kept', createdAt: 1, updatedAt: 1 }]);
  fs.writeFileSync(path.join(dir, 'canvas.json'), index);
  fs.writeFileSync(path.join(dir, 'data', 'a.excalidraw'), '{}');
  fs.writeFileSync(path.join(dir, 'data', 'a.thumb.svg'), '<svg/>');

  const canvases = h.load('main/canvas-store');
  canvases.initCanvasStore();
  assert.deepEqual(h.state.unlinked, []);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'data')).sort(), ['a.excalidraw', 'a.thumb.svg']);
  // Edits are refused rather than kept in memory: a scene saved for an
  // unrecorded canvas would look orphaned once the index reads again.
  assert.throws(() => canvases.createCanvas({ title: 'New' }), /could not be read/);
  assert.equal(fs.readFileSync(path.join(dir, 'canvas.json'), 'utf8'), index);
});

for (const [name, index] of [['readable', '[{"id":"a","title":"Kept","createdAt":1,"updatedAt":1}]'], ['missing', null], ['repaired', '[{"title":"lost its id"}]']]) {
  test(`startup with a ${name} canvas index deletes no scene files`, (t) => {
    const h = fixture(t);
    const dir = path.join(h.userData, 'canvas');
    fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
    if (index) fs.writeFileSync(path.join(dir, 'canvas.json'), index);
    for (const file of ['a.excalidraw', 'unlisted.excalidraw', 'unlisted.thumb.svg']) fs.writeFileSync(path.join(dir, 'data', file), '{}');
    h.load('main/canvas-store').initCanvasStore();
    assert.deepEqual(h.state.unlinked, []);
  });
}

test('a scene is written only for a canvas the index records', async (t) => {
  const h = fixture(t, { readFault: 'canvas.json' });
  const dir = path.join(h.userData, 'canvas');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'canvas.json'), '[]');
  const canvases = h.load('main/canvas-store');
  canvases.initCanvasStore();
  await assert.rejects(canvases.saveScene('a', { elements: [], appState: {}, files: {} }));
  assert.deepEqual(fs.readdirSync(path.join(dir, 'data')), []);
  const fresh = fixture(t);
  const canvases2 = fresh.load('main/canvas-store');
  canvases2.initCanvasStore();
  await assert.rejects(canvases2.saveScene('unknown', { elements: [], appState: {}, files: {} }), /not found/);
  const freshData = path.join(fresh.userData, 'canvas', 'data');
  assert.deepEqual(fs.existsSync(freshData) ? fs.readdirSync(freshData) : [], []);
});

/** A canvas store with one listed canvas "a" and the given scene file contents. */
function canvasFixture(t, scene, options) {
  const h = fixture(t, options);
  const data = path.join(h.userData, 'canvas', 'data');
  fs.mkdirSync(data, { recursive: true });
  fs.writeFileSync(path.join(h.userData, 'canvas', 'canvas.json'), '[{"id":"a","title":"Kept","createdAt":1,"updatedAt":1}]');
  if (scene !== null) fs.writeFileSync(path.join(data, 'a.excalidraw'), scene);
  const canvases = h.load('main/canvas-store');
  canvases.initCanvasStore();
  return { h, canvases, scenePath: path.join(data, 'a.excalidraw'), data };
}

test('a failed scene write keeps the last good drawing', async (t) => {
  const good = JSON.stringify({ elements: [{ id: 'kept' }], appState: {}, files: {} });
  const { h, canvases, scenePath, data } = canvasFixture(t, good);
  h.state.renameFault = 'a.excalidraw';
  await assert.rejects(canvases.saveScene('a', { elements: [{ id: 'lost' }], appState: {}, files: {} }), /Injected write failure/);
  assert.equal(fs.readFileSync(scenePath, 'utf8'), good);
  assert.deepEqual(fs.readdirSync(data), ['a.excalidraw']);
});

test('overlapping scene saves land in call order', async (t) => {
  const { canvases, scenePath } = canvasFixture(t, null);
  const saves = [1, 2, 3].map((n) => canvases.saveScene('a', { elements: [{ id: String(n) }], appState: {}, files: {} }));
  await Promise.all(saves);
  assert.deepEqual(JSON.parse(fs.readFileSync(scenePath, 'utf8')).elements, [{ id: '3' }]);
});

test('a scene read failure other than a missing file throws', (t) => {
  const { canvases } = canvasFixture(t, '{"elements":[]}', { readFault: 'a.excalidraw' });
  assert.throws(() => canvases.getScene('a'), /Injected read failure/);
});

test('a scene without an element list throws instead of opening blank', (t) => {
  const { canvases } = canvasFixture(t, '{"elements":{"0":{"id":"x"}}}');
  assert.throws(() => canvases.getScene('a'), /not a drawing/);
});

for (const contents of ['{not json', '{"not":"a list"}']) {
  test(`a snippet file that is not a list (${contents}) is not written over`, (t) => {
    const h = fixture(t);
    const file = path.join(h.userData, 'snippets', 'snippets.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    const snippets = h.load('main/snippet-store');
    snippets.initSnippetStore();
    assert.throws(() => snippets.createSnippet({ name: 'Added', content: 'text' }));
    assert.equal(fs.readFileSync(file, 'utf8'), contents);
  });
}

test('a missing file is an empty collection that saves normally', (t) => {
  const h = fixture(t);
  const snippets = h.load('main/snippet-store');
  snippets.initSnippetStore();
  snippets.createSnippet({ name: 'First', content: 'text' });
  const saved = JSON.parse(fs.readFileSync(path.join(h.userData, 'snippets', 'snippets.json'), 'utf8'));
  assert.deepEqual(saved.map((s) => s.name), ['First']);
});

test('default window hotkeys keep their keys, including "="', (t) => {
  const h = fixture(t);
  const hotkeys = h.load('main/settings-store').loadSettings().commandHotkeys;
  assert.equal(hotkeys['system-window-management-increase-size-10'], 'Control+Alt+=');
  assert.equal(hotkeys['system-window-management-decrease-size-10'], 'Control+Alt+-');
  assert.equal(hotkeys['system-window-management-left'], 'Control+Alt+Left');
  assert.ok(Object.values(hotkeys).every((value) => !value.endsWith('+')));
});

test('a failed save throws and changes neither the file nor what is read back', (t) => {
  const h = fixture(t);
  const snippets = h.load('main/snippet-store');
  snippets.initSnippetStore();
  const kept = snippets.createSnippet({ name: 'Kept', content: 'text' });
  const file = path.join(h.userData, 'snippets', 'snippets.json');
  const before = fs.readFileSync(file, 'utf8');
  h.state.renameFault = 'snippets.json';
  assert.throws(() => snippets.createSnippet({ name: 'Lost', content: 'text' }), /Injected write failure/);
  assert.throws(() => snippets.updateSnippet(kept.id, { name: 'Renamed' }), /Injected write failure/);
  assert.throws(() => snippets.deleteSnippet(kept.id), /Injected write failure/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(snippets.getAllSnippets().map((s) => s.name), ['Kept']);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['snippets.json']);
  h.state.renameFault = null;
  snippets.createSnippet({ name: 'Later', content: 'text' });
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((s) => s.name), ['Kept', 'Later']);
});

test('a scene that cannot be understood throws instead of opening blank', (t) => {
  const h = fixture(t);
  const dir = path.join(h.userData, 'canvas');
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'canvas.json'), '[{"id":"a","title":"Kept","createdAt":1,"updatedAt":1}]');
  fs.writeFileSync(path.join(dir, 'data', 'a.excalidraw'), '{"elements": [');
  const canvases = h.load('main/canvas-store');
  canvases.initCanvasStore();
  assert.throws(() => canvases.getScene('a'));
  assert.deepEqual(canvases.getScene('b').elements, []);
});

test('exports of an unreadable collection throw before asking where to save', async (t) => {
  for (const [module, init, exporter, file] of [
    ['main/snippet-store', 'initSnippetStore', 'exportSnippetsToFile', 'snippets.json'],
    ['main/notes-store', 'initNoteStore', 'exportNotesToFile', 'notes.json'],
  ]) {
    const h = fixture(t, { readFault: file });
    const store = h.load(module);
    store[init]();
    // The mocked dialog has no methods: reaching it would fail differently.
    await assert.rejects(store[exporter](), /could not be read/);
  }
});

for (const [name, contents] of [['corrupt', '[{"query":'], ['not a list', '{"entries":[]}']]) {
  test(`${name} browser-search history is not written over`, (t) => {
    const h = fixture(t);
    const file = path.join(h.userData, 'browser-search', 'history.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, contents);
    const history = h.load('main/browser-search-history');
    history.pruneByRetentionNow();
    history.recordResolvedInput('example', { type: 'search', url: 'https://example.com/?q=example', host: 'example.com' });
    // Clearing would only clear memory: it says so instead of seeming to work.
    assert.throws(() => history.clearHistory(), /not cleared/);
    assert.equal(fs.readFileSync(file, 'utf8'), contents);
  });
}

test('browser-search history saves normally when the file is missing', (t) => {
  const h = fixture(t);
  const history = h.load('main/browser-search-history');
  history.pruneByRetentionNow();
  history.recordResolvedInput('example', { type: 'search', url: 'https://example.com/?q=example', host: 'example.com' });
  const file = path.join(h.userData, 'browser-search', 'history.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).map((e) => e.query), ['example']);
});

test('settings that cannot be read keep the vault keys and the file', (t) => {
  const h = fixture(t, { encryption: true });
  const file = path.join(h.userData, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ ai: { openaiApiKey: 'sk-kept' } }));
  // First launch moves the key into the vault.
  assert.equal(h.load('main/settings-store').loadSettings().ai.openaiApiKey, 'sk-kept');
  assert.equal(h.load('main/safe-storage').getSecret('ai.openaiApiKey'), 'sk-kept');

  fs.writeFileSync(file, '{"ai": {');
  h.restart();
  const settings = h.load('main/settings-store');
  assert.equal(settings.loadSettings().ai.openaiApiKey, 'sk-kept');
  settings.saveSettings({ debugMode: true });
  assert.equal(h.load('main/safe-storage').getSecret('ai.openaiApiKey'), 'sk-kept');
  assert.equal(fs.readFileSync(file, 'utf8'), '{"ai": {');
});

test('a missing default settings file is a fresh install that saves', (t) => {
  const h = fixture(t, { encryption: true });
  const settings = h.load('main/settings-store');
  settings.saveSettings({ debugMode: true });
  assert.equal(JSON.parse(fs.readFileSync(path.join(h.userData, 'settings.json'), 'utf8')).debugMode, true);
});

test('local settings that cannot be read are not saved over', (t) => {
  const h = fixture(t);
  const file = path.join(h.userData, 'settings.local.json');
  fs.writeFileSync(file, '{"pinnedFiles": [');
  const settings = h.load('main/settings-store');
  settings.loadSettings();
  settings.saveSettings({ debugMode: true });
  assert.equal(fs.readFileSync(file, 'utf8'), '{"pinnedFiles": [');
});

test('a new canvas has no scene file until its first save, and opens empty', async (t) => {
  const h = fixture(t);
  const canvases = h.load('main/canvas-store');
  canvases.initCanvasStore();
  const canvas = canvases.createCanvas({ title: 'New' });
  await new Promise((resolve) => setTimeout(resolve, 20));
  const data = path.join(h.userData, 'canvas', 'data');
  assert.deepEqual(fs.existsSync(data) ? fs.readdirSync(data) : [], []);
  assert.deepEqual(canvases.getScene(canvas.id).elements, []);
  await canvases.saveScene(canvas.id, { elements: [{ id: 'x' }], appState: {}, files: {} });
  assert.deepEqual(canvases.getScene(canvas.id).elements, [{ id: 'x' }]);
});

test('a duplicate is listed only once its scene is copied, with nothing left staged', async (t) => {
  const scene = JSON.stringify({ elements: [{ id: 'kept' }], appState: {}, files: {} });
  const { canvases, data } = canvasFixture(t, scene);
  const pending = canvases.duplicateCanvas('a');
  assert.equal(canvases.getAllCanvases().length, 1, 'not listed while its scene is being copied');
  const copy = await pending;
  assert.ok(canvases.getAllCanvases().some((c) => c.id === copy.id));
  assert.deepEqual(canvases.getScene(copy.id).elements, [{ id: 'kept' }]);
  // A save of the copy right away does not collide with the copy's staging file.
  await Promise.all([canvases.saveScene(copy.id, { elements: [{ id: 'new' }], appState: {}, files: {} }), canvases.duplicateCanvas('a')]);
  assert.deepEqual(canvases.getScene(copy.id).elements, [{ id: 'new' }]);
  assert.deepEqual(fs.readdirSync(data).filter((f) => f.endsWith('.tmp')), []);
});

test('reading a scene waits for a save already asked for', async (t) => {
  const { canvases } = canvasFixture(t, JSON.stringify({ elements: [{ id: 'old' }], appState: {}, files: {} }));
  const saving = canvases.saveScene('a', { elements: [{ id: 'newer' }], appState: {}, files: {} });
  assert.deepEqual((await canvases.readScene('a')).elements, [{ id: 'newer' }]);
  await saving;
});

test('with unreadable local settings, per-machine keys stay in settings.json until it is repaired and reloaded', (t) => {
  const h = fixture(t);
  const synced = path.join(h.userData, 'settings.json');
  const local = path.join(h.userData, 'settings.local.json');
  fs.writeFileSync(synced, JSON.stringify({ pinnedFiles: ['/kept'] }));
  fs.writeFileSync(local, '{"pinnedFiles": [');
  const settings = h.load('main/settings-store');
  assert.deepEqual(settings.loadSettings().pinnedFiles, ['/kept']);
  settings.saveSettings({ debugMode: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(synced, 'utf8')).pinnedFiles, ['/kept']);
  assert.equal(fs.readFileSync(local, 'utf8'), '{"pinnedFiles": [');
  // Repaired, then restarted: saves write the local file again.
  fs.writeFileSync(local, JSON.stringify({ pinnedFiles: ['/repaired'] }));
  h.restart();
  const restarted = h.load('main/settings-store');
  assert.deepEqual(restarted.loadSettings().pinnedFiles, ['/repaired']);
  restarted.saveSettings({ debugMode: false });
  assert.deepEqual(JSON.parse(fs.readFileSync(local, 'utf8')).pinnedFiles, ['/repaired']);
  assert.equal(JSON.parse(fs.readFileSync(synced, 'utf8')).pinnedFiles, undefined);
});
