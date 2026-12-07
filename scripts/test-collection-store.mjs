import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const srcDir = fileURLToPath(new URL('../src/', import.meta.url));
const compiled = new Map();

/** Loads real main-process modules against a temporary userData folder. */
function fixture(t, { readFault = null, renameFault = null } = {}) {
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
  const electron = { app: { isPackaged: false, getPath: () => userData }, dialog: {}, safeStorage: { isEncryptionAvailable: () => false } };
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
      if (specifier === 'fs/promises') return fs.promises;
      if (specifier === 'path') return path;
      if (specifier === 'crypto') return crypto;
      if (specifier === 'child_process') return { spawnSync: () => assert.fail('unexpected native invocation') };
      if (specifier.startsWith('.')) return load(path.join(dir, specifier));
      return assert.fail(`unexpected dependency: ${specifier}`);
    }, module, module.exports);
    return module.exports;
  };
  return { userData, state, load };
}

// Failed reads and saves log on purpose.
test.before(() => { console.error = () => {}; console.log = () => {}; });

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
  h.state.readFault = null;
  const fresh = fixture(t).load('main/canvas-store');
  fresh.initCanvasStore();
  await assert.rejects(fresh.saveScene('unknown', { elements: [], appState: {}, files: {} }), /not found/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'data')), []);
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
