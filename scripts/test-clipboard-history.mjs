import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const mainDir = fileURLToPath(new URL('../src/main/', import.meta.url));
const compiled = new Map();

function loadModule(name, requireStub) {
  const filename = path.join(mainDir, `${name}.ts`);
  if (!compiled.has(name)) {
    const code = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;
    compiled.set(name, vm.runInThisContext(
      `(function(require, module, exports, __filename, __dirname) {\n${code}\n})`, { filename }));
  }
  const module = { exports: {} };
  compiled.get(name)(requireStub, module, module.exports, filename, mainDir);
  return module.exports;
}

const storeModule = loadModule('clipboard-history-store', (specifier) => {
  const allowed = { fs, path, crypto };
  return allowed[specifier] ?? assert.fail(`unexpected dependency: ${specifier}`);
});
const queryModule = loadModule('clipboard-history-query', (specifier) => ({ os, path, crypto })[specifier] ?? assert.fail(specifier));
const { createClipboardHistoryStore, MAX_ITEMS, MAX_TEXT_LENGTH, MAX_IMAGE_SIZE } = storeModule;

// Failed saves and unreadable files log on purpose.
test.before(() => {
  console.error = () => {};
  console.log = () => {};
});

const realRoot = fs.realpathSync(os.tmpdir());

function fixture(t, { history } = {}) {
  const userData = fs.mkdtempSync(path.join(realRoot, 'supercmd-clipboard-test-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const dir = path.join(userData, 'clipboard-history');
  const images = path.join(dir, 'images');
  const file = path.join(dir, 'history.json');
  fs.mkdirSync(images, { recursive: true });
  const write = (value) => fs.writeFileSync(file, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value));
  if (history !== undefined) write(history);

  const state = { fault: null, clock: 10_000, beforeRename: null, unlinked: [], writes: 0 };
  const fail = (code = 'EIO') => { throw Object.assign(new Error('Injected clipboard I/O failure'), { code }); };
  const historyTemps = new Set();
  const dirFds = new Set();
  const imageDirFds = new Set();
  const parentFds = new Set();
  const isTemp = (target) => /history\.json\..*\.tmp$/.test(String(target));
  const faultFs = {
    ...fs,
    readFileSync(target, ...args) {
      if (target === file && state.fault === 'read') fail();
      return fs.readFileSync(target, ...args);
    },
    lstatSync(target, ...args) {
      if (state.fault === 'lstat' && String(target).startsWith(images + path.sep)) fail('EACCES');
      if (state.fault === 'lstat-dir' && target === dir) fail('EACCES');
      if (state.fault === 'lstat-images' && target === images) fail('EACCES');
      if (state.fault === 'lstat-history' && target === file) fail('EACCES');
      return fs.lstatSync(target, ...args);
    },
    openSync(target, ...args) {
      if (isTemp(target) && state.fault === 'open') fail();
      const fd = fs.openSync(target, ...args);
      if (isTemp(target)) historyTemps.add(fd);
      if (target === dir) dirFds.add(fd);
      if (target === userData) parentFds.add(fd);
      if (target === images) imageDirFds.add(fd);
      return fd;
    },
    writeFileSync(target, data, ...args) {
      if (historyTemps.has(target)) {
        state.writes++;
        if (state.fault === 'write') {
          // A short write, not merely a failure before the first byte.
          fs.writeFileSync(target, String(data).slice(0, 5), ...args);
          fail('ENOSPC');
        }
      } else if (state.fault === 'image-write') {
        fs.writeFileSync(target, data.subarray(0, 1), ...args);
        fail('ENOSPC');
      }
      return fs.writeFileSync(target, data, ...args);
    },
    fsyncSync(fd) {
      if (historyTemps.has(fd) && state.fault === 'fsync') fail();
      if (dirFds.has(fd) && state.fault === 'dir-fsync') fail('ENOTSUP');
      if (parentFds.has(fd) && state.fault === 'parent-fsync') fail();
      if (imageDirFds.has(fd) && state.fault === 'images-dir-fsync') fail();
      return fs.fsyncSync(fd);
    },
    closeSync(fd) {
      const injected = historyTemps.has(fd) && state.fault === 'close';
      fs.closeSync(fd);
      historyTemps.delete(fd);
      dirFds.delete(fd);
      imageDirFds.delete(fd);
      parentFds.delete(fd);
      if (injected) fail();
    },
    renameSync(source, target) {
      if (state.fault === 'rename') fail();
      state.beforeRename?.(source, target);
      return fs.renameSync(source, target);
    },
    unlinkSync(target) {
      if (state.fault === 'image-unlink' && String(target).startsWith(images)) fail('EBUSY');
      fs.unlinkSync(target);
      state.unlinked.push(String(target));
    },
  };
  const open = () => createClipboardHistoryStore({ directory: dir, fs: faultFs, now: () => ++state.clock });
  return {
    userData, dir, images, file, state, open, write, faultFs,
    disk: () => JSON.parse(fs.readFileSync(file, 'utf8')),
    raw: () => fs.readFileSync(file),
    imageFile(name, data = 'img') {
      const target = path.join(images, name);
      fs.writeFileSync(target, data);
      return target;
    },
    temps: () => fs.readdirSync(dir).filter((name) => name.endsWith('.tmp')),
    assertClean() {
      assert.deepEqual(this.temps(), []);
      assert.equal(historyTemps.size, 0, 'temporary descriptors must be closed');
    },
  };
}

const text = (id, content, timestamp, extra = {}) => ({ id, type: 'text', content, preview: content, timestamp, pinned: false, ...extra });
const image = (id, content, timestamp, extra = {}) => ({ id, type: 'image', content, timestamp, pinned: false, ...extra });
const add = (store, content) => store.addText({ type: 'text', content });
const png = () => ({ data: Buffer.from('png-bytes'), format: 'png', metadata: { width: 1, height: 2 } });
const contents = (store) => store.list().map((item) => item.content);
/** A full history whose oldest entry is an image. */
const fullWithOldImage = (imagePath) => [
  ...Array.from({ length: MAX_ITEMS - 1 }, (_, i) => text(`t${i}`, `item ${i}`, 9000 - i)),
  image('old-image', imagePath, 1),
];

const saveFaults = ['open', 'write', 'fsync', 'close', 'rename'];

const sessionHistory = (h) => [
  text('p', 'pinned', 9, { pinned: true, pinnedOrder: 0 }),
  image('i', h.imageFile('stored.png'), 8),
  text('a', 'old', 7),
];
/** Each returns whether the store claimed success. */
const mutations = {
  'capture text': (store) => add(store, 'captured').saved,
  'capture a match': (store) => add(store, 'old\n').saved,
  'capture image': (store) => Boolean(store.addImage(png())?.saved),
  delete: (store) => store.delete('i'),
  'delete text': (store) => store.delete('a'),
  pin: (store) => store.togglePin('a') !== null,
  unpin: (store) => store.togglePin('p') !== null,
  touch: (store) => store.touch('a'),
  prune: (store) => store.pruneOlderThan(Infinity) !== 0,
  clear: (store) => store.clear() !== null,
};

// ─── Loading ────────────────────────────────────────────────────────

test('a missing history file is an empty, writable history', (t) => {
  const h = fixture(t);
  fs.rmSync(h.dir, { recursive: true });
  const store = h.open();
  assert.deepEqual(store.list(), []);
  assert.deepEqual(store.getStatus(), { state: 'ready', unsaved: false });
  assert.equal(fs.existsSync(h.dir), false, 'reading creates nothing');
  assert.deepEqual(add(store, 'first'), { saved: true });
  assert.deepEqual(h.disk().map((item) => item.content), ['first']);
  assert.equal(fs.statSync(h.file).mode & 0o777, 0o600);
});

const invalid = {
  'truncated JSON': '[{"id":"a","type":"text"',
  'an empty file': '',
  'a non-array': '{"items":[]}',
  'a null entry': '[null]',
  'an entry without string content': '[{"id":"a","type":"text","content":7,"timestamp":1}]',
  'an entry without an id': '[{"type":"text","content":"x","timestamp":1}]',
  'an unknown type': '[{"id":"a","type":"imgae","content":"x","timestamp":1}]',
  'an unrepresentable number': '[{"id":"a","type":"image","content":"x","timestamp":1,"metadata":{"width":1e309}}]',
  'a non-string preview': '[{"id":"a","type":"text","content":"x","timestamp":1,"preview":{}}]',
  'a non-string filename': '[{"id":"a","type":"file","content":"x","timestamp":1,"metadata":{"filename":{}}}]',
  'a missing timestamp': '[{"id":"a","type":"text","content":"x"}]',
  'a textual timestamp': '[{"id":"a","type":"text","content":"x","timestamp":"1"}]',
  'a negative timestamp': '[{"id":"a","type":"text","content":"x","timestamp":-1}]',
  'a timestamp past the year 9999': '[{"id":"a","type":"text","content":"x","timestamp":253402300800000}]',
  'a non-finite timestamp': '[{"id":"a","type":"text","content":"x","timestamp":1e309}]',
  'invalid UTF-8': Buffer.concat([Buffer.from('[{"id":"a","type":"text","timestamp":1,"content":"'), Buffer.from([0xff]), Buffer.from('"}]')]),
};
for (const [label, history] of Object.entries(invalid)) {
  test(`${label} is preserved byte for byte and reported as unreadable`, (t) => {
    const h = fixture(t, { history });
    const before = h.raw();
    const store = h.open();
    assert.deepEqual(store.getStatus(), { state: 'unreadable', reason: 'invalid-format', unsaved: false });
    assert.deepEqual(add(store, 'captured'), { saved: false });
    assert.equal(store.addImage(png()), null, 'an image is not recorded');
    assert.deepEqual(fs.readdirSync(h.images), []);
    const [capturedText] = store.list();
    assert.equal(store.togglePin(capturedText.id), null, 'a pin cannot be kept');
    assert.equal(store.movePinned(capturedText.id, 'up'), false);
    assert.equal(store.touch(capturedText.id), false);
    assert.equal(store.getStatus().unsaved, true);
    assert.equal(store.pruneOlderThan(Infinity), 0);
    assert.equal(store.clear(), null, 'the preserved file still holds its entries');
    assert.deepEqual(contents(store), ['captured'], 'a refused edit changes nothing');
    assert.equal(store.delete(capturedText.id), true);
    assert.equal(store.getStatus().unsaved, false);
    store.load();
    assert.deepEqual(h.raw(), before);
    assert.equal(h.state.writes, 0);
    h.assertClean();
  });
}

test('a read failure never becomes an empty history, and a retry keeps both sides', (t) => {
  const kept = text('a', 'on disk', 1);
  const h = fixture(t, { history: [kept, text('b', 'same', 2, { pinned: true, pinnedOrder: 0 })] });
  const before = h.raw();
  h.state.fault = 'read';
  const store = h.open();
  assert.equal(store.getStatus().reason, 'read-failed');
  assert.equal(add(store, 'captured').saved, false);
  assert.equal(add(store, ' same\n').saved, false);
  assert.equal(store.clear(), null);
  assert.deepEqual(h.raw(), before);

  h.state.fault = null;
  store.load();
  assert.deepEqual(store.getStatus(), { state: 'ready', unsaved: false });
  assert.deepEqual(contents(store), [' same\n', 'captured', 'on disk']);
  assert.equal(store.list()[0].id, 'b', 'the pinned identity survives');
  assert.deepEqual(h.disk(), store.list());
});

test('captures folded in by a startup retry keep stored ids and outlive a clock set back', (t) => {
  const stored = [text('a', 'hello', 90_000), text('p', 'pin', 95_000, { pinned: true, pinnedOrder: 0 }), text('b', 'other', 80_000)];
  const h = fixture(t, { history: stored });
  h.state.fault = 'read';
  const store = h.open();
  for (const content of ['hello\n', 'first', 'second', ' pin']) assert.equal(add(store, content).saved, false);
  h.state.fault = null;
  store.load();
  assert.deepEqual(h.disk().map((i) => [i.id, i.content]).filter(([id]) => ['a', 'p', 'b'].includes(id)), [['p', ' pin'], ['a', 'hello\n'], ['b', 'other']]);
  assert.deepEqual(contents(store), [' pin', 'second', 'first', 'hello\n', 'other']);
  assert.deepEqual(h.disk(), store.list());
});

test('captures survive a startup retry that cannot be saved yet', (t) => {
  const h = fixture(t, { history: [text('a', 'stored', 1)] });
  h.state.fault = 'read';
  const store = h.open();
  add(store, 'captured');
  h.state.fault = 'rename';
  store.load();
  assert.deepEqual(store.getStatus(), { state: 'ready', unsaved: true });
  h.state.fault = null;
  store.load();
  assert.deepEqual(h.disk().map((i) => i.content), ['captured', 'stored']);
});

test('a startup retry that finds no file saves the captures; a malformed one is final', (t) => {
  const h = fixture(t);
  h.state.fault = 'read';
  const store = h.open();
  add(store, 'captured');
  h.state.fault = null;
  store.load();
  assert.deepEqual(h.disk().map((i) => i.content), ['captured']);

  const bad = fixture(t, { history: '[broken' });
  const second = bad.open();
  add(second, 'captured');
  bad.write([text('a', 'repaired', 1)]);
  const before = bad.raw();
  second.load();
  assert.equal(add(second, 'more').saved, false);
  assert.equal(second.getStatus().reason, 'invalid-format');
  assert.deepEqual(contents(second), ['more', 'captured']);
  assert.deepEqual(bad.raw(), before);
});

test('duplicate ids all load, later ones with a new id that the next save keeps', (t) => {
  const h = fixture(t, { history: [text('x', 'one', 3), text('x', 'two', 2), text('x', 'three', 1)] });
  const before = h.raw();
  const store = h.open();
  assert.deepEqual(contents(store), ['one', 'two', 'three']);
  assert.equal(new Set(store.list().map((i) => i.id)).size, 3);
  assert.equal(store.list()[0].id, 'x');
  assert.deepEqual(h.raw(), before, 'loading writes nothing');
  assert.equal(store.delete(store.list()[1].id), true);
  assert.deepEqual(contents(h.open()), ['one', 'three']);
  assert.deepEqual(h.open().list(), store.list());
});

for (const [state, enter] of Object.entries({
  unreadable: (h, store) => { h.state.fault = 'read'; store.load(); },
  conflict: (h, store) => { store.load(); h.write([text('o', 'theirs', 1)]); },
})) {
  test(`an image captured while the history is ${state} leaves no file on disk`, (t) => {
    const h = fixture(t, { history: [text('a', 'stored', 1)] });
    const store = h.open();
    enter(h, store);
    const before = snapshot(h.userData);
    assert.equal(store.addImage(png()), null);
    assert.equal(store.addImage(png()), null);
    assert.equal(store.getStatus().state, state);
    assert.deepEqual(snapshot(h.userData), before);
    assert.deepEqual(fs.readdirSync(h.images), []);
    assert.equal(store.list().some((i) => i.type === 'image'), false);
    assert.deepEqual(add(store, 'text is still held'), { saved: false });
    assert.equal(store.list()[0].content, 'text is still held');
  });
}

const MAX_TIMESTAMP = 253_402_300_799_999;

test('timestamps 0 and the last of the year 9999 load; past it captures are refused', (t) => {
  const h = fixture(t, { history: [text('b', 'b', MAX_TIMESTAMP - 1), text('a', 'a', 0)] });
  const store = h.open();
  assert.deepEqual(contents(store), ['b', 'a']);
  assert.equal(add(store, 'last').saved, true);
  assert.equal(h.disk()[0].timestamp, MAX_TIMESTAMP);
  const before = h.raw();
  for (const full of [store, h.open()]) {
    assert.equal(add(full, 'refused'), null);
    assert.equal(add(full, 'last'), null);
    assert.equal(full.addImage(png()), null);
    assert.equal(full.touch('a'), false);
    assert.deepEqual(contents(full), ['last', 'b', 'a']);
  }
  assert.deepEqual(h.raw(), before);
  assert.deepEqual(fs.readdirSync(h.images), []);
  assert.equal(store.delete(store.list()[0].id), true);
  assert.equal(add(store, 'room again').saved, true);
  assert.equal(h.open().getStatus().state, 'ready');
});

test('a clock past the limit refuses captures instead of writing an invalid history', (t) => {
  const h = fixture(t, { history: [text('a', 'a', 1)] });
  h.state.clock = MAX_TIMESTAMP;
  assert.equal(add(h.open(), 'x'), null);
  assert.equal(h.open().getStatus().state, 'ready');
});

test('a startup retry drops only the captures that no timestamp is left for', (t) => {
  const h = fixture(t, { history: [text('a', 'a', MAX_TIMESTAMP - 1)] });
  h.state.fault = 'read';
  const store = h.open();
  add(store, 'one');
  add(store, 'two');
  h.state.fault = null;
  store.load();
  assert.deepEqual(store.getStatus(), { state: 'ready', unsaved: false });
  assert.deepEqual(contents(store), ['one', 'a']);
  assert.deepEqual(h.disk(), store.list());

  const full = fixture(t, { history: [text('a', 'a', MAX_TIMESTAMP)] });
  full.state.fault = 'read';
  const second = full.open();
  add(second, 'one');
  full.state.fault = null;
  second.load();
  assert.deepEqual(contents(second), ['a']);
  assert.equal(second.getStatus().state, 'ready');
});

test('equal timestamps keep list order; new entries never tie', (t) => {
  const h = fixture(t, { history: [text('b', 'b', 90_000), text('a', 'a', 90_000), text('c', 'c', 90_000)] });
  const store = h.open();
  assert.deepEqual(contents(store), ['b', 'a', 'c']);
  add(store, 'x');
  add(store, 'y');
  store.touch('c');
  assert.deepEqual(store.list().map((i) => [i.content, i.timestamp]), [['c', 90_003], ['y', 90_002], ['x', 90_001], ['b', 90_000], ['a', 90_000]]);
});

test('a full history with later timestamps never swallows a new capture', (t) => {
  const h = fixture(t, { history: Array.from({ length: MAX_ITEMS }, (_, i) => text(`t${i}`, `item ${i}`, 90_000 - i)) });
  assert.deepEqual(add(h.open(), 'direct'), { saved: true });
  assert.equal(h.disk()[0].content, 'direct');
});

test('a transient read failure recovers on the next capture', (t) => {
  const h = fixture(t, { history: [text('a', 'on disk', 1)] });
  h.state.fault = 'read';
  const store = h.open();
  store.load();
  h.state.fault = null;
  assert.deepEqual(add(store, 'captured'), { saved: true });
  assert.deepEqual(h.disk().map((item) => item.content), ['captured', 'on disk']);
});

test('image entries survive a failed existence check and leave only when absent', (t) => {
  const h = fixture(t);
  const present = h.imageFile('present.png');
  const absent = path.join(h.images, 'absent.png');
  const unmounted = path.join(h.userData, 'unmounted', 'x.png');
  h.write([image('p', present, 3), image('a', absent, 2), image('u', unmounted, 1)]);
  h.state.fault = 'lstat';
  assert.deepEqual(contents(h.open()), [present, absent, unmounted]);
  h.state.fault = null;
  assert.deepEqual(contents(h.open()), [present, unmounted]);
});

test('a 1.0.30 file loads without loss and keeps its format and unknown fields', (t) => {
  const h = fixture(t);
  const img = h.imageFile('a.png');
  const history = [
    text('p1', 'pinned one', 1, { pinned: true, pinnedOrder: 0 }),
    text('p2', 'pinned two', 5, { pinned: true, pinnedOrder: 1 }),
    image('i', img, 4, { metadata: { width: 3, height: 4, size: 3, format: 'png', filename: 'a.png' } }),
    { id: 'u', type: 'url', content: 'https://example.com', preview: 'https://example.com', timestamp: 3, pinned: false, future: { x: 1 } },
    { id: 'f', type: 'file', content: '/tmp/x', preview: '/tmp/x', timestamp: 2, pinned: false, metadata: { filename: 'x' } },
  ];
  h.write(history);
  const store = h.open();
  assert.deepEqual(store.list(), history);
  assert.equal(add(store, 'new').saved, true);
  assert.equal(store.delete(store.list().find((i) => i.content === 'new').id), true);
  assert.deepEqual(h.disk(), history);
  assert.equal(h.raw().toString(), JSON.stringify(history, null, 2));
});

// ─── Verbatim text and one comparison rule ──────────────────────────

for (const content of ['    indented\n\tcode', 'line\n', 'a\r\nb\r\n', '\n\n  x  \n', '﻿bom', 'é']) {
  test(`stores ${JSON.stringify(content)} exactly, across restart`, (t) => {
    const h = fixture(t);
    assert.equal(add(h.open(), content).saved, true);
    assert.equal(h.disk()[0].content, content);
    assert.equal(h.open().list()[0].content, content);
  });
}

test('a match keeps the entry and takes the newest original', (t) => {
  const h = fixture(t, { history: [text('a', 'x\ny', 1, { pinned: true, pinnedOrder: 0 }), text('b', 'other', 2)] });
  const store = h.open();
  add(store, '  x\r\ny\n');
  assert.equal(store.list().length, 2);
  assert.deepEqual(h.disk()[0], {
    id: 'a', type: 'text', content: '  x\r\ny\n', preview: 'x\ny', timestamp: 10_001, pinned: true, pinnedOrder: 0,
  });
});

test('load-time dedupe takes the newest original, as capture does', (t) => {
  const h = fixture(t, {
    history: [text('p', 'same', 1, { pinned: true, pinnedOrder: 0 }), text('old', 'x', 2), text('new', 'x\n', 3), text('n', ' same', 4)],
  });
  assert.deepEqual(h.open().list().map((i) => [i.id, i.content, i.timestamp]), [['p', ' same', 4], ['new', 'x\n', 3]]);
});

for (const type of ['text', 'url', 'file']) {
  test(`${type} entries differing only by case stay separate across restart`, (t) => {
    const h = fixture(t);
    const store = h.open();
    store.addText({ type, content: 'https://e.com/Foo' });
    store.addText({ type, content: 'https://e.com/foo' });
    assert.deepEqual(contents(store), ['https://e.com/foo', 'https://e.com/Foo']);
    const restarted = h.open();
    assert.deepEqual(contents(restarted), contents(store));
    restarted.addText({ type, content: 'https://e.com/Foo' });
    assert.deepEqual(contents(h.open()), ['https://e.com/Foo', 'https://e.com/foo']);
  });
}

test('whitespace, probes, and oversized content are not recorded', (t) => {
  const h = fixture(t);
  const store = h.open();
  for (const content of ['', ' \r\n\t', '__supercmd_x_probe__1_a', 'x'.repeat(MAX_TEXT_LENGTH + 1)]) {
    assert.equal(add(store, content), null);
  }
  assert.equal(store.addImage({ ...png(), data: Buffer.alloc(0) }), null);
  assert.equal(store.addImage({ ...png(), data: Buffer.alloc(MAX_IMAGE_SIZE + 1) }), null);
  assert.equal(store.addImage({ ...png(), format: '../x' }), null);
  assert.equal(fs.existsSync(h.file), false);
  assert.deepEqual(fs.readdirSync(h.images), []);
  assert.deepEqual(add(store, 'x'.repeat(MAX_TEXT_LENGTH)), { saved: true });
});

// ─── Durable saves ──────────────────────────────────────────────────

for (const fault of saveFaults) {
  test(`failed ${fault}: captures wait in memory, edits are refused, retry is durable`, (t) => {
    const h = fixture(t);
    const imagePath = h.imageFile('keep.png');
    h.write([text('p1', 'one', 1, { pinned: true, pinnedOrder: 0 }), text('p2', 'two', 2, { pinned: true, pinnedOrder: 1 }), image('i', imagePath, 3)]);
    const before = h.raw();
    const store = h.open();
    h.state.fault = fault;

    for (let attempt = 0; attempt < 2; attempt++) {
      assert.equal(store.delete('p2'), false);
      assert.equal(store.togglePin('p1'), null);
      assert.equal(store.movePinned('p1', 'down'), false);
      assert.deepEqual(contents(store), ['one', 'two', imagePath]);
      assert.equal(store.getStatus().unsaved, false);
      assert.deepEqual(h.raw(), before);
      assert.equal(fs.existsSync(imagePath), true);
      h.assertClean();
    }

    assert.deepEqual(add(store, 'captured'), { saved: false });
    assert.equal(store.addImage(png()).saved, false);
    assert.equal(store.getStatus().unsaved, true);
    assert.deepEqual(h.raw(), before);
    h.assertClean();

    h.state.fault = null;
    store.load();
    assert.equal(store.getStatus().unsaved, false);
    assert.deepEqual(h.disk(), store.list());
    assert.deepEqual(contents(h.open()), contents(store));
    assert.equal(store.list().length, 5);
    assert.equal(store.delete('i'), true);
    assert.equal(fs.existsSync(imagePath), false);
    assert.equal(store.movePinned('p1', 'down'), true);
    assert.deepEqual(h.open().list().slice(0, 2).map((i) => i.id), ['p2', 'p1']);
    h.assertClean();
  });
}

test('clearing an empty history still reports a failed save', (t) => {
  const h = fixture(t);
  h.state.fault = 'rename';
  assert.equal(h.open().clear(), null);
});

test('a crash between write and rename leaves the old history; the next start cleans up', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('keep.png');
  h.write([text('a', 'old', 2), image('i', imagePath, 1)]);
  const before = h.raw();
  const store = h.open();
  // Stop exactly where a killed process would: the replacement is complete, the
  // rename has not happened, and no cleanup code gets to run.
  const unlink = h.faultFs.unlinkSync;
  h.state.beforeRename = (source) => {
    assert.deepEqual(JSON.parse(fs.readFileSync(source, 'utf8')).map((i) => i.id), ['i']);
    assert.deepEqual(h.raw(), before);
    h.faultFs.unlinkSync = () => { throw new Error('process is gone'); };
    throw new Error('crash');
  };
  assert.equal(store.delete('a'), false);
  assert.equal(h.temps().length, 1);
  assert.equal(fs.existsSync(imagePath), true);

  h.state.beforeRename = null;
  h.faultFs.unlinkSync = unlink;
  const unrelated = path.join(h.dir, 'history.json.backup.tmp');
  fs.writeFileSync(unrelated, 'mine');
  const restarted = h.open();
  assert.deepEqual(contents(restarted), ['old', imagePath]);
  assert.deepEqual(h.raw(), before);
  assert.deepEqual(h.temps(), ['history.json.backup.tmp']);
  assert.equal(add(restarted, 'new').saved, true);
  assert.deepEqual(h.temps(), ['history.json.backup.tmp']);
  assert.deepEqual(h.open().list().map((i) => i.content), ['new', 'old', imagePath]);
});

const leftoverName = () => `history.json.123.${crypto.randomUUID()}.tmp`;

test('startup removes exactly the leftovers the store could have made', (t) => {
  const h = fixture(t, { history: [text('a', 'old', 1)] });
  const mine = leftoverName();
  fs.writeFileSync(path.join(h.dir, mine), 'deleted by the user');
  const directory = leftoverName();
  fs.mkdirSync(path.join(h.dir, directory));
  const link = leftoverName();
  fs.symlinkSync(h.file, path.join(h.dir, link));
  const others = [directory, link, 'history.json.tmp', 'history.json.backup.tmp', `x${leftoverName()}`, `${leftoverName()}.bak`, 'history.json.1.------------------------------------.tmp'];
  for (const name of others.slice(2)) fs.writeFileSync(path.join(h.dir, name), 'keep');
  const inImages = h.imageFile(leftoverName());
  const before = h.raw();
  h.open().load();
  assert.equal(fs.existsSync(path.join(h.dir, mine)), false);
  for (const name of others) assert.ok(fs.lstatSync(path.join(h.dir, name)), name);
  assert.equal(fs.existsSync(inImages), true);
  assert.deepEqual(h.raw(), before);
});

test('startup removes leftovers even without a history, but not while it is unreadable', (t) => {
  for (const [history, kept] of [[undefined, false], ['[broken', true]]) {
    const h = fixture(t, { history });
    const leftover = path.join(h.dir, leftoverName());
    fs.writeFileSync(leftover, 'x');
    h.open().load();
    assert.equal(fs.existsSync(leftover), kept);
  }
  const h = fixture(t, { history: [] });
  const leftover = path.join(h.dir, leftoverName());
  fs.writeFileSync(leftover, 'x');
  h.state.fault = 'read';
  const store = h.open();
  store.load();
  assert.equal(fs.existsSync(leftover), true);
  h.state.fault = null;
  store.load();
  assert.equal(fs.existsSync(leftover), false, 'the first successful load');
});

test('content deleted before a crash does not stay in a leftover', (t) => {
  const h = fixture(t, { history: [text('s', 'secret', 2), text('a', 'old', 1)] });
  const store = h.open();
  const unlink = h.faultFs.unlinkSync;
  h.faultFs.unlinkSync = () => { throw new Error('busy'); };
  h.state.fault = 'rename';
  add(store, 'more');
  assert.equal(h.temps().length, 1);
  h.state.fault = null;
  h.faultFs.unlinkSync = unlink;
  assert.equal(store.delete('s'), true);
  assert.equal(h.temps().length, 1, 'a running session does not sweep');
  h.open().load();
  assert.deepEqual(h.temps(), []);
  assert.equal(fs.readdirSync(h.dir).some((name) => name !== 'images' && fs.readFileSync(path.join(h.dir, name), 'utf8').includes('secret')), false);
});

test('a save whose temp vanished fails cleanly', (t) => {
  const h = fixture(t, { history: [text('a', 'old', 1)] });
  const before = h.raw();
  const store = h.open();
  store.load();
  h.state.beforeRename = (source) => fs.unlinkSync(source);
  assert.equal(store.delete('a'), false);
  assert.deepEqual(add(store, 'x'), { saved: false });
  assert.deepEqual(h.raw(), before);
  h.state.beforeRename = null;
  store.load();
  assert.deepEqual(h.disk().map((i) => i.content), ['x', 'old']);
  h.assertClean();
});

test('two interleaved stores only ever publish a complete version of their own', (t) => {
  // B runs while A is about to rename, at every step B can take or fail in.
  for (const fault of [null, ...saveFaults]) {
    for (const starts of ['before', 'during']) {
      const h = fixture(t, { history: [text('a', 'old', 1)] });
      const other = { ...h.faultFs };
      const startB = () => {
        const store = createClipboardHistoryStore({ directory: h.dir, fs: other, now: () => ++h.state.clock });
        store.load();
        return store;
      };
      const a = h.open();
      a.load();
      let b = starts === 'before' ? startB() : null;
      const complete = () => {
        const found = h.disk().map((i) => i.content);
        assert.ok([['old'], ['from A', 'old'], ['from B', 'old']].some((v) => JSON.stringify(v) === JSON.stringify(found)), JSON.stringify(found));
        return found;
      };
      h.state.beforeRename = () => {
        h.state.beforeRename = null;
        b ??= startB(); // Removes A's temp as a leftover when it starts now.
        h.state.fault = fault;
        const { saved } = add(b, 'from B');
        h.state.fault = null;
        assert.equal(saved, fault === null);
        complete();
      };
      const { saved } = add(a, 'from A');
      assert.equal(saved, starts === 'before', `${fault}, ${starts}`);
      const found = complete();
      if (saved) assert.deepEqual(found, ['from A', 'old']);
      else assert.equal(found[0], fault === null ? 'from B' : 'old');
      assert.equal(h.open().getStatus().state, 'ready');
    }
  }
});

// ─── Unsupported layouts ────────────────────────────────────────────

const replaceWithLink = (target, elsewhere) => {
  fs.renameSync(target, elsewhere);
  fs.symlinkSync(elsewhere, target);
};
const replaceWith = (target, make) => {
  fs.renameSync(target, `${target}.moved`);
  make(target);
};
const dangling = (target) => fs.symlinkSync(`${target}.nowhere`, target);
const layouts = {
  'a linked history': (h) => replaceWithLink(h.file, path.join(h.userData, 'elsewhere.json')),
  'a history linked into images': (h) => replaceWithLink(h.file, path.join(h.images, 'data.json')),
  'a dangling history': (h) => replaceWith(h.file, dangling),
  'a history directory': (h) => replaceWith(h.file, fs.mkdirSync),
  'linked images': (h) => replaceWithLink(h.images, path.join(h.userData, 'Pictures')),
  'dangling images': (h) => replaceWith(h.images, dangling),
  'images as a file': (h) => replaceWith(h.images, (target) => fs.writeFileSync(target, 'file')),
  'a linked directory': (h) => replaceWithLink(h.dir, path.join(h.userData, 'elsewhere')),
  'a dangling directory': (h) => replaceWith(h.dir, dangling),
  'a file as the directory': (h) => replaceWith(h.dir, (target) => fs.writeFileSync(target, 'file')),
  'an undeterminable directory': (h) => { h.state.fault = 'lstat-dir'; },
  'undeterminable images': (h) => { h.state.fault = 'lstat-images'; },
  'an undeterminable history': (h) => { h.state.fault = 'lstat-history'; },
};
/** Everything under `root`, without following links. */
const snapshot = (root) => fs.readdirSync(root, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).map((entry) => {
  const target = path.join(root, entry.name);
  if (entry.isDirectory()) return [entry.name, snapshot(target)];
  return [entry.name, entry.isSymbolicLink() ? fs.readlinkSync(target) : fs.readFileSync(target, 'hex')];
});
for (const [label, change] of Object.entries(layouts)) {
  test(`${label} is refused untouched at startup`, (t) => {
    const h = fixture(t);
    h.write(sessionHistory(h));
    change(h);
    const before = snapshot(h.userData);
    const store = h.open();
    assert.deepEqual(store.getStatus(), { state: 'unreadable', reason: 'read-failed', unsaved: false });
    for (const [name, mutate] of Object.entries(mutations)) assert.equal(mutate(store), false, name);
    assert.deepEqual(contents(store), ['old\n', 'captured']);
    store.load();
    assert.equal(store.delete(store.list()[0].id), true);
    assert.deepEqual(snapshot(h.userData), before);
  });

  test(`${label} during a session is a conflict and left untouched`, (t) => {
    for (const first of [...Object.keys(mutations), 'load']) {
      const h = fixture(t);
      h.write(sessionHistory(h));
      const store = h.open();
      store.load();
      change(h);
      const before = snapshot(h.userData);
      if (first === 'load') store.load();
      else assert.equal(mutations[first](store), false, first);
      assert.equal(store.getStatus().state, 'conflict', first);
      for (const [name, mutate] of Object.entries(mutations)) assert.equal(mutate(store), false, `${first}, ${name}`);
      store.load();
      assert.deepEqual(snapshot(h.userData), before, first);
    }
  });
}

test('a directory above that is a link works while it resolves and is not absence when it does not', (t) => {
  const h = fixture(t, { history: [text('a', 'old', 1)] });
  const link = path.join(h.userData, 'volume');
  fs.mkdirSync(path.join(h.userData, 'disk'));
  fs.renameSync(h.dir, path.join(h.userData, 'disk', 'clipboard-history'));
  const open = () => createClipboardHistoryStore({ directory: path.join(link, 'clipboard-history'), now: () => ++h.state.clock });
  const diskFile = path.join(h.userData, 'disk', 'clipboard-history', 'history.json');
  const read = () => JSON.parse(fs.readFileSync(diskFile, 'utf8')).map((i) => i.content);

  fs.symlinkSync(path.join(h.userData, 'unmounted'), link);
  const store = open();
  assert.equal(store.getStatus().reason, 'read-failed');
  assert.deepEqual(add(store, 'captured'), { saved: false });
  fs.unlinkSync(link);
  fs.symlinkSync(path.join(h.userData, 'disk'), link);
  store.load();
  assert.deepEqual(read(), ['captured', 'old']);

  fs.unlinkSync(link);
  fs.symlinkSync(path.join(h.userData, 'unmounted'), link);
  assert.deepEqual(add(store, 'held'), { saved: false });
  assert.equal(store.getStatus().state, 'conflict', 'the history did not vanish');
  assert.deepEqual(read(), ['captured', 'old']);
  assert.equal(fs.existsSync(path.join(h.userData, 'unmounted')), false);
});

// ─── Outside changes during a session ───────────────────────────────

const outsiders = {
  edit: (h) => h.write([text('a', 'replaced by someone else', 50), image('n', h.imageFile('theirs.png'), 49)]),
  'same entries rewritten': (h) => h.write(JSON.stringify(h.disk(), null, 1)),
  truncation: (h) => h.write(h.raw().subarray(0, 40)),
  'emptied file': (h) => h.write(''),
  'invalid JSON': (h) => h.write('[broken'),
};
for (const [outsider, interfere] of Object.entries(outsiders)) {
  test(`outside ${outsider} is neither adopted nor overwritten, and a restart loads it`, (t) => {
    for (const first of Object.keys(mutations)) {
      const h = fixture(t);
      h.write(sessionHistory(h));
      const store = h.open();
      store.load();
      let changes = 0;
      store.onChange(() => { changes++; });
      interfere(h);
      const theirs = h.raw();
      const images = fs.readdirSync(h.images);
      const preserved = (label) => {
        assert.deepEqual(h.raw(), theirs, label);
        assert.equal(h.state.writes, 0, label);
        for (const name of images) assert.equal(fs.existsSync(path.join(h.images, name)), true, label);
      };
      for (const name of [first, ...Object.keys(mutations)]) {
        assert.equal(mutations[name](store), false, `${first}, ${name}`);
        assert.equal(store.getStatus().state, 'conflict');
        preserved(`${first}, ${name}`);
      }
      assert.ok(changes > 0);
      assert.deepEqual(store.list().map((i) => i.id).filter((id) => ['p', 'i', 'a', 'n'].includes(id)).sort(), ['a', 'i', 'p']);
      store.load();
      preserved('load');
      const memory = contents(store);
      const restarted = h.open();
      if (outsider === 'edit') assert.deepEqual(contents(restarted), ['replaced by someone else', path.join(h.images, 'theirs.png')]);
      else if (outsider === 'same entries rewritten') assert.deepEqual(restarted.list().map((i) => i.id), ['p', 'i', 'a']);
      else assert.deepEqual(restarted.getStatus(), { state: 'unreadable', reason: 'invalid-format', unsaved: false });
      assert.deepEqual(contents(store), memory);
    }
  });
}

test('an unreadable file during a session is a conflict too, and stays one', (t) => {
  for (const first of Object.keys(mutations)) {
    const h = fixture(t);
    h.write(sessionHistory(h));
    const before = h.raw();
    const store = h.open();
    store.load();
    h.state.fault = 'read';
    assert.equal(mutations[first](store), false, first);
    assert.equal(store.getStatus().state, 'conflict', first);
    h.state.fault = null;
    store.load();
    for (const [name, mutate] of Object.entries(mutations)) assert.equal(mutate(store), false, `${first}, ${name}`);
    assert.deepEqual(h.raw(), before, first);
    assert.equal(h.state.writes, 0);
    assert.equal(fs.existsSync(path.join(h.images, 'stored.png')), true);
    assert.deepEqual(h.open().list().map((i) => i.id), ['p', 'i', 'a']);
  }
});

test('a file that appears where there was none is a conflict', (t) => {
  const h = fixture(t);
  const store = h.open();
  store.load();
  h.write([text('a', 'restored', 1)]);
  const theirs = h.raw();
  store.load();
  assert.equal(store.getStatus().state, 'conflict', 'noticed without a mutation');
  assert.equal(add(store, 'captured').saved, false);
  assert.deepEqual(h.raw(), theirs);
});

for (const [name, mutate] of Object.entries(mutations)) {
  test(`a vanished history is written back by ${name}`, (t) => {
    const h = fixture(t);
    h.write(sessionHistory(h));
    const store = h.open();
    store.load();
    fs.unlinkSync(h.file);
    assert.equal(mutate(store), true);
    assert.deepEqual(h.disk(), store.list());
    assert.equal(store.getStatus().state, 'ready');
    const referenced = store.list().some((i) => i.id === 'i');
    assert.equal(fs.existsSync(path.join(h.images, 'stored.png')), referenced);
  });
}

test('a vanished history is written back on load, as at shutdown', (t) => {
  const h = fixture(t, { history: [text('a', 'old', 1)] });
  const store = h.open();
  store.load();
  fs.unlinkSync(h.file);
  store.load();
  assert.deepEqual(h.disk().map((i) => i.content), ['old']);
});

test('in a conflict only captures that exist only in memory can be deleted', (t) => {
  const h = fixture(t, { history: [text('a', 'old', 1)] });
  const store = h.open();
  store.load();
  h.state.fault = 'rename';
  add(store, 'unsaved');
  h.state.fault = null;
  h.write('[broken');
  assert.equal(store.delete(store.list()[0].id), true, 'even when this call is the one that notices');
  assert.equal(store.getStatus().state, 'conflict');
  assert.equal(store.getStatus().unsaved, false);
  assert.equal(store.delete('a'), false);
  add(store, 'old\n');
  assert.equal(store.getStatus().unsaved, true);
  assert.equal(store.delete('a'), false, 'a stored entry stays one when it is copied again');
  for (let i = 0; i < MAX_ITEMS; i++) add(store, `flood ${i}`);
  assert.equal(store.list().length, MAX_ITEMS);
  assert.equal(h.raw().toString(), '[broken');
});

test('a conflict keeps every image, also those already waiting for cleanup', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('a.png');
  h.write([image('i', imagePath, 1)]);
  for (const then of [(store) => add(store, 'x'), (store) => store.load()]) {
    h.write([image('i', imagePath, 1)]);
    const store = h.open();
    h.state.fault = 'image-unlink';
    assert.equal(store.delete('i'), true);
    h.state.fault = null;
    h.write([image('i', imagePath, 1), text('t', 'theirs', 2)]);
    then(store);
    assert.equal(store.getStatus().state, 'conflict');
    assert.equal(fs.existsSync(imagePath), true);
  }

  const full = fixture(t);
  const oldest = full.imageFile('old.png');
  full.write(fullWithOldImage(oldest));
  const store = full.open();
  store.load();
  full.write('[broken');
  add(store, 'evicts the image from memory');
  assert.equal(store.list().some((i) => i.id === 'old-image'), false);
  assert.equal(fs.existsSync(oldest), true);
});

// ─── Entry and image lifetime ───────────────────────────────────────

test('text that evicts an image deletes its file, after the history is durable', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('old.png');
  h.write(fullWithOldImage(imagePath));
  const store = h.open();
  h.state.beforeRename = () => assert.equal(fs.existsSync(imagePath), true);
  assert.equal(add(store, 'newest').saved, true);
  assert.equal(fs.existsSync(imagePath), false);
  assert.equal(h.disk().length, MAX_ITEMS);
  assert.equal(h.disk().some((item) => item.id === 'old-image'), false);
});

test('a failed evicting save keeps the image until a later save succeeds', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('old.png');
  h.write(fullWithOldImage(imagePath));
  const store = h.open();
  h.state.fault = 'rename';
  assert.equal(add(store, 'newest').saved, false);
  assert.equal(store.delete('t1'), false);
  assert.equal(fs.existsSync(imagePath), true);
  assert.equal(h.open().list().some((item) => item.id === 'old-image'), true);
  h.state.fault = null;
  assert.equal(add(store, 'next').saved, true);
  assert.equal(fs.existsSync(imagePath), false);
  assert.equal(h.disk().length, MAX_ITEMS);
});

test('an evicted image waits for the rename itself to be flushed, and a failed unlink is retried', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('old.png');
  h.write(fullWithOldImage(imagePath));
  const store = h.open();
  store.load();
  h.state.fault = 'dir-fsync';
  assert.deepEqual(add(store, 'evicts'), { saved: false });
  assert.equal(store.getStatus().unsaved, true);
  assert.deepEqual(h.disk(), store.list(), 'memory follows the replaced file');
  assert.equal(fs.existsSync(imagePath), true);
  h.state.fault = 'image-unlink';
  store.load();
  assert.equal(store.getStatus().unsaved, false, 'load retries the flush');
  assert.equal(fs.existsSync(imagePath), true);
  h.state.fault = null;
  assert.equal(add(store, 'more').saved, true);
  assert.equal(fs.existsSync(imagePath), false);
});

const userRemovals = {
  delete: (store) => store.delete('i'),
  clear: (store) => store.clear() !== null,
  prune: (store) => store.pruneOlderThan(2) !== 0,
};
for (const [label, remove] of Object.entries(userRemovals)) {
  test(`${label} removes the image before saving; a crash in between leaves no image content`, (t) => {
    for (const crash of ['open', 'write', 'rename', 'dir-fsync']) {
      const h = fixture(t);
      const imagePath = h.imageFile('a.png');
      h.write([text('p', 'pinned', 1, { pinned: true, pinnedOrder: 0 }), image('i', imagePath, 1), text('t', 'x', 5)]);
      const before = h.raw();
      const store = h.open();
      store.load();
      h.state.beforeRename = () => assert.equal(fs.existsSync(imagePath), false, 'already gone');
      h.state.fault = crash;
      // The process stops here: nothing after the failed step runs.
      const applied = remove(store);
      h.state.fault = null;
      h.state.beforeRename = null;
      assert.equal(applied, crash === 'dir-fsync', crash);
      assert.equal(fs.existsSync(imagePath), false, crash);
      if (crash !== 'dir-fsync') assert.deepEqual(h.raw(), before, 'the history still lists it');
      const restarted = h.open();
      assert.equal(restarted.getStatus().state, 'ready');
      assert.equal(restarted.getById('i'), null, 'an entry without its image is dropped at load');
      assert.equal(Boolean(restarted.getById('p')), true, 'delete all keeps pinned entries');
    }
  });
}

test('a removal whose save failed can be retried and then finishes', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('a.png');
  h.write([image('i', imagePath, 1), text('t', 'x', 2)]);
  const store = h.open();
  store.load();
  h.state.fault = 'rename';
  assert.equal(store.delete('i'), false);
  assert.ok(store.getById('i'), 'the entry stays until its removal is saved');
  h.state.fault = null;
  assert.equal(store.delete('i'), true);
  assert.deepEqual(h.disk().map((i) => i.id), ['t']);
});

test('an image whose save hit a read error goes with its entry, though the store is now in conflict', (t) => {
  const h = fixture(t, { history: [text('a', 'stored', 1)] });
  const store = h.open();
  store.load();
  const read = h.faultFs.readFileSync;
  let reads = 0;
  h.faultFs.readFileSync = (target, ...args) => {
    if (target === h.file && ++reads === 2) throw Object.assign(new Error('Injected read failure'), { code: 'EIO' });
    return read(target, ...args);
  };
  assert.deepEqual(store.addImage(png()), { saved: false });
  h.faultFs.readFileSync = read;
  assert.equal(store.getStatus().state, 'conflict');
  const [captured] = store.list();
  assert.equal(fs.existsSync(captured.content), true);
  assert.equal(store.delete(captured.id), true);
  assert.equal(fs.existsSync(captured.content), false);
  assert.deepEqual(fs.readdirSync(h.images), []);
  assert.equal(store.delete('a'), false, 'a stored entry stays refused');
  const restarted = h.open();
  assert.deepEqual(contents(restarted), ['stored']);
  assert.deepEqual(fs.readdirSync(h.images), []);
});

const removals = {
  delete: (store) => store.delete('i'),
  prune: (store) => store.pruneOlderThan(2) === 1,
  clear: (store) => store.clear() !== null,
};
for (const [label, remove] of Object.entries(removals)) {
  test(`${label} removes the entry's image but nothing outside the images directory`, (t) => {
    for (const where of ['inside', 'outside', 'traversal', 'nested', 'symlinked directory', 'through a link and back', 'trailing slash']) {
      const h = fixture(t);
      const outside = path.join(h.userData, 'precious.png');
      fs.writeFileSync(outside, 'precious');
      fs.mkdirSync(path.join(h.images, 'sub'));
      fs.writeFileSync(path.join(h.images, 'sub', 'n.png'), 'nested');
      const orphan = h.imageFile('orphan.png');
      fs.mkdirSync(path.join(h.userData, 'a', 'b'), { recursive: true });
      fs.writeFileSync(path.join(h.userData, 'a', 'orphan.png'), 'other');
      fs.symlinkSync(path.join(h.userData, 'a', 'b'), path.join(h.images, 'deep'));
      fs.symlinkSync(h.userData, path.join(h.images, 'link'));
      const target = {
        inside: h.imageFile('in.png'),
        outside,
        traversal: `${h.images}/../../precious.png`,
        nested: path.join(h.images, 'sub', 'n.png'),
        // The kernel opens a/orphan.png; collapsing the path names images/orphan.png.
        'trailing slash': `${orphan}/`,
        'through a link and back': `${h.images}/deep/../orphan.png`,
        'symlinked directory': path.join(h.images, 'link', 'precious.png'),
      }[where];
      h.write([image('i', target, 1), text('p', 'pinned', 1, { pinned: true, pinnedOrder: 0 }), text('t', 'x', 5)]);
      const store = h.open();
      assert.equal(remove(store), true);
      assert.equal(h.disk().some((item) => item.id === 'i'), false);
      if (where !== 'trailing slash') assert.equal(fs.existsSync(target), where !== 'inside', where);
      assert.equal(fs.existsSync(orphan), true, where);
      assert.equal(fs.readFileSync(outside, 'utf8'), 'precious');
    }
  });
}

test('an image shared by another entry is kept', (t) => {
  const h = fixture(t);
  const shared = h.imageFile('shared.png');
  h.write([image('a', shared, 1), image('b', shared, 2)]);
  const store = h.open();
  assert.equal(store.delete('a'), true);
  assert.equal(fs.existsSync(shared), true);
  assert.equal(store.delete('b'), true);
  assert.equal(fs.existsSync(shared), false);
});

test('a file that takes over a pending image path is not deleted', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('a.png');
  h.write([image('i', imagePath, 1)]);
  const store = h.open();
  h.state.fault = 'image-unlink';
  assert.equal(store.delete('i'), true);
  h.state.fault = null;
  fs.writeFileSync(path.join(h.images, 'new.png'), 'someone else');
  fs.renameSync(path.join(h.images, 'new.png'), imagePath);
  assert.equal(add(store, 'x').saved, true);
  assert.equal(fs.readFileSync(imagePath, 'utf8'), 'someone else');
});

test('an image that may not survive a power loss is not recorded', (t) => {
  const h = fixture(t);
  const store = h.open();
  h.state.fault = 'images-dir-fsync';
  assert.equal(store.addImage(png()), null);
  assert.deepEqual(fs.readdirSync(h.images), []);
  assert.equal(fs.existsSync(h.file), false);
});

test('a capture that only pinned entries could make room for is not reported as saved', (t) => {
  const h = fixture(t, {
    history: Array.from({ length: MAX_ITEMS }, (_, i) => text(`p${i}`, `pin ${i}`, 1, { pinned: true, pinnedOrder: i })),
  });
  const store = h.open();
  assert.deepEqual(add(store, 'x'), { saved: false });
  assert.equal(h.disk().length, MAX_ITEMS);
  assert.deepEqual(store.addImage(png()), { saved: false });
  assert.deepEqual(fs.readdirSync(h.images), []);
});

test('using an older entry moves it first even if the clock moved back', (t) => {
  const h = fixture(t, { history: [text('a', 'a', 90_000), text('b', 'b', 80_000)] });
  assert.equal(h.open().touch('b'), true);
  assert.deepEqual(contents(h.open()), ['b', 'a']);
});

for (const [label, remove] of Object.entries(removals)) {
  test(`${label} is refused as a whole while an image cannot be examined`, (t) => {
    const h = fixture(t);
    const imagePath = h.imageFile('a.png');
    h.write([text('p', 'pin', 1, { pinned: true, pinnedOrder: 0 }), image('i', imagePath, 1), text('t', 'x', 1)]);
    const before = h.raw();
    const store = h.open();
    store.load();
    h.state.fault = 'lstat';
    assert.equal(remove(store), false);
    assert.equal(store.getStatus().state, 'ready');
    assert.equal(store.list().length, 3);
    assert.deepEqual(h.raw(), before);
    h.state.fault = null;
    if (label === 'prune') assert.equal(store.pruneOlderThan(2), 2);
    else assert.equal(remove(store), true);
    assert.equal(fs.existsSync(imagePath), false);
  });
}

for (const [label, make] of Object.entries({
  'a symlink': (h, target) => fs.symlinkSync(path.join(h.images, 'x.png'), target),
  'a dangling symlink': (h, target) => fs.symlinkSync(path.join(h.images, 'nowhere.png'), target),
  'a directory': (h, target) => fs.mkdirSync(target),
})) {
  test(`no image is deleted while a remaining entry's file is ${label}`, (t) => {
    const alias = (h) => path.join(h.images, 'alias.png');
    const setup = (count) => {
      const h = fixture(t);
      const x = h.imageFile('x.png');
      make(h, alias(h));
      h.write([
        image('alias', alias(h), 1, { pinned: true, pinnedOrder: 0 }),
        ...Array.from({ length: count }, (_, i) => text(`t${i}`, `item ${i}`, 9000 - i)),
        image('i', x, 5),
      ]);
      const store = h.open();
      store.load();
      return { h, x, store };
    };
    for (const remove of [(store) => store.delete('i'), (store) => store.pruneOlderThan(6) !== 0]) {
      const { h, x, store } = setup(1);
      const before = h.raw();
      assert.equal(remove(store), false);
      assert.equal(store.list().length, 3);
      assert.deepEqual(h.raw(), before);
      assert.equal(store.delete('t0'), true, 'an edit that drops no image is not affected');
      assert.equal(store.delete('alias'), true, 'nor is removing the offending entry');
      assert.ok(fs.lstatSync(alias(h)));
      assert.equal(store.delete('i'), true);
      assert.equal(fs.existsSync(x), false);
    }
    const cleared = setup(1);
    assert.equal(cleared.store.clear(), null, 'the pinned alias remains, so delete all is refused like delete');
    assert.ok(fs.lstatSync(alias(cleared.h)));

    const { x, store } = setup(MAX_ITEMS - 2);
    assert.equal(add(store, 'evicts').saved, true);
    assert.equal(store.getById('i'), null);
    store.load();
    assert.equal(fs.existsSync(x), true);
    assert.equal(store.delete('alias'), true);
    assert.equal(fs.existsSync(x), false, 'cleanup resumes');
  });
}

test('an entry that reaches images through another ancestor counts too', (t) => {
  const h = fixture(t);
  const volume = path.join(h.userData, 'volume');
  fs.symlinkSync(h.userData, volume);
  const directory = path.join(volume, 'clipboard-history');
  const x = h.imageFile('x.png');
  const alias = path.join(h.images, 'alias.png');
  fs.symlinkSync(x, alias);
  for (const spelled of [alias, path.join(directory, 'images', 'alias.png'), `${h.images}//alias.png`]) {
    h.write([image('i', path.join(directory, 'images', 'x.png'), 2), image('alias', spelled, 1)]);
    const store = createClipboardHistoryStore({ directory });
    assert.equal(store.delete('i'), false, spelled);
    assert.equal(fs.readFileSync(alias, 'utf8'), 'img');
  }
});

test('an entry spelled differently counts too; an absent or outside file does not', (t) => {
  const cases = [
    [(h) => `${h.images}/./alias.png`, false],
    [(h) => path.join(h.userData, 'outside-link.png'), true],
  ];
  for (const [spell, allowed] of cases) {
    const h = fixture(t);
    const x = h.imageFile('x.png');
    fs.symlinkSync(x, path.join(h.images, 'alias.png'));
    fs.symlinkSync(path.join(h.userData, 'away'), path.join(h.userData, 'outside-link.png'));
    h.write([image('i', x, 2), image('o', spell(h), 1)]);
    assert.equal(h.open().delete('i'), allowed);
  }
  const h = fixture(t);
  const [x, y] = [h.imageFile('x.png'), h.imageFile('y.png')];
  h.write([image('i', x, 2), image('y', y, 1)]);
  const store = h.open();
  store.load();
  fs.unlinkSync(y);
  assert.equal(store.delete('i'), true);
  assert.equal(fs.existsSync(x), false);
});

test('an image whose file is already gone does not block its removal', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('a.png');
  h.write([image('i', imagePath, 1)]);
  const store = h.open();
  store.load();
  fs.unlinkSync(imagePath);
  assert.equal(store.delete('i'), true);
});

test('eviction leaves an image that cannot be examined', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('old.png');
  h.write(fullWithOldImage(imagePath));
  const store = h.open();
  store.load();
  h.state.fault = 'lstat';
  assert.equal(add(store, 'newest').saved, true);
  h.state.fault = null;
  store.load();
  assert.equal(fs.existsSync(imagePath), true);
});

test('load retries a failed image cleanup, as shutdown does', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('a.png');
  h.write([image('i', imagePath, 1)]);
  const store = h.open();
  h.state.fault = 'image-unlink';
  assert.equal(store.delete('i'), true);
  h.state.fault = null;
  store.load();
  assert.equal(fs.existsSync(imagePath), false);
});

const edits = {
  touch: [(store) => store.touch('a'), (store) => contents(store).indexOf('a') < contents(store).indexOf('b')],
  delete: [(store) => store.delete('a'), (store) => store.getById('a') === null],
  pin: [(store) => store.togglePin('a')?.pinned === true, (store) => store.getById('a').pinned],
  unpin: [(store) => store.togglePin('p')?.pinned === false, (store) => !store.getById('p').pinned],
  move: [(store) => store.movePinned('p', 'down'), (store) => contents(store)[1] === 'p'],
  prune: [(store) => store.pruneOlderThan(3) === 1, (store) => store.getById('a') === null],
  clear: [(store) => store.clear() !== null, (store) => store.list().every((item) => item.pinned)],
};
for (const [name, [edit, applied]] of Object.entries(edits)) {
  test(`${name} whose flush failed is applied and reported so; the flush is retried`, (t) => {
    for (const retry of [(store) => store.load(), (store) => add(store, 'next save')]) {
      const h = fixture(t, {
        history: [text('p', 'p', 1, { pinned: true, pinnedOrder: 0 }), text('q', 'q', 1, { pinned: true, pinnedOrder: 1 }), text('b', 'b', 3), text('a', 'a', 2)],
      });
      const store = h.open();
      store.load();
      h.state.fault = 'dir-fsync';
      assert.equal(edit(store), true);
      assert.equal(applied(store), true);
      assert.deepEqual(h.disk(), store.list());
      assert.deepEqual(store.getStatus(), { state: 'ready', unsaved: true });
      const written = contents(store);
      store.load();
      assert.equal(store.getStatus().unsaved, true);
      h.state.fault = null;
      retry(store);
      assert.equal(store.getStatus().unsaved, false);
      assert.deepEqual(h.disk(), store.list());
      assert.deepEqual(contents(store).filter((c) => c !== 'next save'), written);
    }
  });

  test(`${name} whose rename failed changes nothing and is reported so`, (t) => {
    const h = fixture(t, {
      history: [text('p', 'p', 1, { pinned: true, pinnedOrder: 0 }), text('q', 'q', 1, { pinned: true, pinnedOrder: 1 }), text('b', 'b', 3), text('a', 'a', 2)],
    });
    const store = h.open();
    store.load();
    const [memory, disk] = [store.list(), h.raw()];
    h.state.fault = 'rename';
    assert.equal(edit(store), false);
    assert.deepEqual(store.list(), memory);
    assert.deepEqual(h.raw(), disk);
    h.state.fault = null;
    assert.equal(edit(store), true);
    assert.equal(applied(store), true);
  });
}

test('a failed flush is retried by flushing alone, without another copy of the history', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('a.png');
  h.write([image('i', imagePath, 1), text('t', 'x', 2)]);
  const store = h.open();
  store.load();
  h.state.fault = 'dir-fsync';
  assert.equal(store.delete('i'), true);
  assert.equal(store.getStatus().unsaved, true);
  const written = h.raw();
  const writes = h.state.writes;
  h.state.fault = 'open'; // No space left for another temp file.
  store.load();
  assert.equal(store.getStatus().unsaved, false);
  assert.equal(h.state.writes, writes);
  assert.deepEqual(h.raw(), written);
  assert.equal(fs.existsSync(imagePath), false);
  h.assertClean();
});

test('a first save is durable only once its new directories are', (t) => {
  const h = fixture(t);
  fs.rmSync(h.dir, { recursive: true });
  const store = h.open();
  h.state.fault = 'parent-fsync';
  assert.deepEqual(add(store, 'first'), { saved: false });
  assert.deepEqual(add(store, 'second'), { saved: false });
  assert.deepEqual(store.addImage(png()), { saved: false }, 'still ready: held in memory');
  h.state.fault = null;
  store.load();
  assert.equal(store.getStatus().unsaved, false);
  assert.deepEqual(h.disk().map((i) => i.type === 'image' || i.content), [true, 'second', 'first']);
});

test('evicted memory-only captures do not leave the status unsaved', (t) => {
  const h = fixture(t, { history: '[broken' });
  const store = h.open();
  for (let i = 0; i <= MAX_ITEMS; i++) add(store, `item ${i}`);
  for (const { id } of [...store.list()]) assert.equal(store.delete(id), true);
  assert.equal(store.getStatus().unsaved, false);
});

test('a failed image write records nothing and leaves no partial file', (t) => {
  const h = fixture(t);
  const store = h.open();
  h.state.fault = 'image-write';
  assert.equal(store.addImage(png()), null);
  assert.deepEqual(fs.readdirSync(h.images), []);
  assert.deepEqual(store.list(), []);
  h.state.fault = null;
  assert.equal(store.addImage(png()).saved, true);
  const [item] = h.disk();
  assert.equal(path.dirname(item.content), h.images);
  assert.equal(fs.readFileSync(item.content, 'utf8'), 'png-bytes');
  assert.deepEqual(item.metadata, { width: 1, height: 2, size: 9, format: 'png' });
});

test('saves never delete images no entry refers to', (t) => {
  const h = fixture(t);
  const orphan = h.imageFile('orphan.png', 'orphaned');
  h.write([text('a', 'old', 1)]);
  const store = h.open();
  add(store, 'x');
  assert.equal(store.delete('a'), true);
  assert.notEqual(store.clear(), null);
  assert.equal(fs.readFileSync(orphan, 'utf8'), 'orphaned');
  assert.deepEqual(h.state.unlinked, []);
});
// ─── Interface for callers ──────────────────────────────────────────

test('pinned order is recency-independent and pins are never pruned', (t) => {
  const h = fixture(t, { history: [text('a', 'a', 3), text('b', 'b', 2), text('c', 'c', 1)] });
  const store = h.open();
  assert.equal(store.togglePin('c').pinnedOrder, 0);
  assert.deepEqual(store.togglePin('b'), { ...text('b', 'b', 2, { pinned: true }), pinnedOrder: 1 });
  store.touch('b');
  assert.deepEqual(contents(store), ['c', 'b', 'a']);
  assert.equal(store.movePinned('c', 'up'), false);
  assert.equal(store.movePinned('a', 'up'), false);
  assert.equal(store.movePinned('b', 'up'), true);
  assert.deepEqual(contents(h.open()), ['b', 'c', 'a']);
  assert.equal(store.pruneOlderThan(Infinity), 1);
  const unpinned = store.togglePin('b');
  assert.equal(unpinned.pinned, false);
  assert.equal('pinnedOrder' in unpinned, false);
  assert.deepEqual(contents(h.open()), ['c', 'b']);
});

test('lookup and change notification', (t) => {
  const h = fixture(t, { history: [text('a', 'Hello World', 1)] });
  const store = h.open();
  store.load();
  let changes = 0;
  store.onChange(() => { throw new Error('a bad listener must not break captures'); });
  const stop = store.onChange(() => { changes++; });
  const copy = store.getById('a');
  copy.content = 'mutated';
  assert.equal(store.getById('a').content, 'Hello World');
  assert.equal(store.getById('missing'), null);
  assert.equal(changes, 0, 'reads do not signal');
  assert.equal(add(store, 'x').saved, true);
  assert.equal(changes, 1);
  stop();
  store.delete('a');
  assert.equal(changes, 1);
});

test('delete all keeps pinned entries and their images', (t) => {
  const h = fixture(t);
  const store = h.open();
  store.addImage(png());
  const kept = store.list()[0];
  store.togglePin(kept.id);
  store.addImage(png());
  const dropped = store.list().find((item) => item.id !== kept.id);
  add(store, 'text');
  assert.deepEqual(new Set(store.clear()).size, 2);
  assert.deepEqual(h.disk().map((item) => item.id), [kept.id]);
  assert.equal(fs.existsSync(kept.content), true);
  assert.equal(fs.existsSync(dropped.content), false);
  assert.deepEqual(store.clear(), [], 'nothing left to remove is not a failure');
});

/** A monitor over a simulated macOS pasteboard, with the native change count unless `counted` is false. */
function monitorFixture(t, { counted = true } = {}) {
  const h = fixture(t);
  const board = { count: 0, text: '', image: null, formats: ['text/plain'], file: null, reads: 0 };
  const clipboard = {
    readText: () => { board.reads++; return board.text; },
    writeText: (value) => { Object.assign(board, { count: board.count + 1, text: value, image: null, formats: ['text/plain'], file: null }); },
    availableFormats: () => { board.reads++; return board.image ? ['public.png'] : board.formats; },
    read: () => { board.reads++; return ''; },
    readBuffer: (format) => { board.reads++; return (format === 'public.png' && board.image) || Buffer.alloc(0); },
    readImage: () => { board.reads++; return { isEmpty: () => !board.image, getSize: () => ({ width: 1, height: 1 }), toPNG: () => board.image }; },
  };
  const electron = { app: { getPath: () => h.userData }, clipboard, nativeImage: { createFromPath: () => ({ isEmpty: () => true }) } };
  const execFileSync = (command) => { board.reads++; return command.endsWith('osascript') ? board.file ?? '' : ''; };
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...platform, value: 'darwin' });
  t.after(() => Object.defineProperty(process, 'platform', platform));
  const manager = loadModule('clipboard-manager', (specifier) => {
    if (specifier === './clipboard-history-store') return storeModule;
    if (specifier.endsWith('native_helpers.node') && counted) return { getPasteboardChangeCount: () => board.count };
    const allowed = { electron, fs, path, crypto, child_process: { execFileSync } };
    if (allowed[specifier]) return allowed[specifier];
    throw new Error('not available in this test');
  });
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  manager.startClipboardMonitor();
  t.after(() => manager.stopClipboardMonitor());
  const set = (next) => Object.assign(board, { count: board.count + 1, text: '', image: null, formats: ['text/plain'], file: null }, next);
  return {
    h, manager, board, clipboard, set,
    copy: (next) => { set(next); t.mock.timers.tick(1000); },
    poll: () => t.mock.timers.tick(1000),
    readOffset: (offset) => queryModule.readClipboardOffset(manager.getClipboardHistoryStore().list(), offset),
    contents: () => manager.getClipboardHistoryStore().list().map((item) => item.content),
  };
}
const CONCEALED = ['org.nspasteboard.ConcealedType'];

test('an offset read never captures text that is on the pasteboard for a moment', (t) => {
  const m = monitorFixture(t);
  m.copy({ text: 'earlier' });
  m.copy({ text: 'password', formats: CONCEALED });
  m.clipboard.writeText('pasted by an extension');
  m.board.reads = 0;
  for (const offset of [1, 2, 5]) m.readOffset(offset);
  assert.equal(m.board.reads, 0, 'it does not look at the pasteboard at all');
  m.clipboard.writeText('password');
  m.poll();
  assert.deepEqual(m.contents(), ['earlier']);
});

test('an offset read leaves nothing in the file path cache the monitor uses', (t) => {
  const m = monitorFixture(t);
  const secret = path.join(m.h.userData, 'secret', 'report.pdf');
  fs.mkdirSync(path.dirname(secret));
  fs.writeFileSync(secret, '');
  const open = path.join(m.h.userData, 'report.pdf');
  fs.writeFileSync(open, '');
  m.set({ text: 'report.pdf', file: secret, formats: ['public.file-url', ...CONCEALED] });
  m.readOffset(1);
  m.copy({ text: 'report.pdf', file: open, formats: ['public.file-url'] });
  assert.deepEqual(m.contents(), [open]);
});

for (const counted of [true, false]) {
  test(`skipped sources never become entries (${counted ? 'with' : 'without'} the change count)`, (t) => {
    const m = monitorFixture(t, { counted });
    const file = path.join(m.h.userData, 'secret.pdf');
    fs.writeFileSync(file, '');
    m.copy({ text: 'secret', formats: CONCEALED });
    m.copy({ file, formats: ['public.file-url', ...CONCEALED] });
    m.manager.setClipboardAppBlacklist(['com.secret']);
    m.clipboard.read = (format) => (format === 'org.nspasteboard.source' ? 'com.secret' : '');
    m.copy({ text: 'secret 2' });
    m.copy({ image: Buffer.from('raw bytes of an image') });
    for (const offset of [1, 2, 3]) assert.equal(m.readOffset(offset), null);
    m.poll();
    assert.deepEqual(m.contents(), []);
  });
}

test('an image that cannot be read is not reported as copied', (t) => {
  const h = fixture(t);
  const written = [];
  let empty = true;
  const electron = {
    app: { getPath: () => h.userData },
    clipboard: { readText: () => '', writeImage: (image) => written.push(image) },
    nativeImage: { createFromPath: () => ({ isEmpty: () => empty }) },
  };
  const manager = loadModule('clipboard-manager', (specifier) => {
    if (specifier === './clipboard-history-store') return storeModule;
    const allowed = { electron, fs, path, crypto, child_process: { execFileSync: () => '' } };
    if (allowed[specifier]) return allowed[specifier];
    throw new Error('native addon is not available in this test');
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const store = manager.getClipboardHistoryStore();
  store.addImage({ ...png(), format: 'svg' });
  const { id } = store.list()[0];
  assert.equal(manager.copyItemToClipboard(id), false);
  assert.equal(written.length, 0);
  empty = false;
  assert.equal(manager.copyItemToClipboard(id), true);
  assert.equal(written.length, 1);
  store.addImage({ ...png(), format: 'gif' });
  const gif = store.list()[0];
  fs.truncateSync(gif.content);
  assert.equal(manager.copyItemToClipboard(gif.id), false);
});

// ─── Pasteboard adapter ─────────────────────────────────────────────

test('the monitor captures and pastes text verbatim; a failed clear throws', (t) => {
  const h = fixture(t);
  let pasteboard = '';
  const clipboard = {
    readText: () => pasteboard,
    writeText: (value) => { pasteboard = value; },
    availableFormats: () => ['text/plain'],
    read: () => '',
    readBuffer: () => Buffer.alloc(0),
    readImage: () => ({ isEmpty: () => true }),
  };
  const electron = { app: { getPath: () => h.userData }, clipboard, nativeImage: {} };
  const manager = loadModule('clipboard-manager', (specifier) => {
    if (specifier === './clipboard-history-store') return storeModule;
    const allowed = { electron, fs, path, crypto, child_process: { execFileSync: () => '' } };
    if (allowed[specifier]) return allowed[specifier];
    throw new Error('native addon is not available in this test');
  });
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  manager.startClipboardMonitor();
  t.after(() => manager.stopClipboardMonitor());

  const copied = '    if (x) {\r\n\treturn;\r\n}\r\n';
  pasteboard = copied;
  t.mock.timers.tick(1000);
  assert.equal(h.disk()[0].content, copied);
  pasteboard = 'Foo';
  t.mock.timers.tick(1000);
  pasteboard = ' \n';
  t.mock.timers.tick(1000);
  assert.deepEqual(manager.getClipboardHistoryStore().list().map((i) => i.content), ['Foo', copied]);
  assert.equal(manager.copyItemToClipboard(h.disk()[1].id), true);
  assert.equal(pasteboard, copied);
  t.mock.timers.tick(2000);
  assert.equal(manager.getClipboardHistoryStore().list().length, 2);
  // Text that merely begins with an existing path is not a file reference.
  const listing = `  ${h.userData}\nsecond line\r\n`;
  pasteboard = listing;
  t.mock.timers.tick(1000);
  assert.equal(h.disk()[0].content, listing);
  pasteboard = h.userData;
  t.mock.timers.tick(1000);
  pasteboard = ` ${h.userData}\n`;
  t.mock.timers.tick(1000);
  assert.deepEqual([h.disk()[0].type, h.disk()[0].content], ['file', ` ${h.userData}\n`]);
  pasteboard = ` ${h.userData}\n`;
  t.mock.timers.tick(1000);
  pasteboard = h.userData;
  t.mock.timers.tick(1000);
  assert.equal(h.disk()[0].content, h.userData, 'the newest original wins');
  const spaced = path.join(h.userData, 'document ');
  fs.writeFileSync(spaced, '');
  pasteboard = spaced;
  t.mock.timers.tick(1000);
  assert.deepEqual([h.disk()[0].type, h.disk()[0].content], ['file', spaced]);
  pasteboard = h.userData;
  t.mock.timers.tick(1000);
  assert.deepEqual([h.disk()[0].type, h.disk()[0].content], ['file', h.userData]);
  manager.clearClipboardHistory();
  assert.deepEqual(h.disk(), []);

  h.write('[broken');
  fs.rmSync(h.images, { recursive: true });
  manager.stopClipboardMonitor();
  const fresh = loadModule('clipboard-manager', (specifier) => {
    if (specifier === './clipboard-history-store') return storeModule;
    const allowed = { electron, fs, path, crypto, child_process: { execFileSync: () => '' } };
    if (allowed[specifier]) return allowed[specifier];
    throw new Error('native addon is not available in this test');
  });
  assert.throws(() => fresh.clearClipboardHistory());
  assert.equal(h.raw().toString(), '[broken');
});

test('an image entry whose file is gone lists and loads without error, and is not pasted', (t) => {
  const h = fixture(t);
  const imagePath = h.imageFile('gone.png');
  h.write([image('i', imagePath, 2), text('a', 'text', 1)]);
  let pasteboardWrites = 0;
  const clipboard = {
    readText: () => '', writeText: () => { pasteboardWrites++; }, writeImage: () => { pasteboardWrites++; },
    writeBuffer: () => { pasteboardWrites++; }, clear: () => {}, availableFormats: () => [],
    read: () => '', readBuffer: () => Buffer.alloc(0), readImage: () => ({ isEmpty: () => true }),
  };
  const nativeImage = { createFromPath: () => { pasteboardWrites++; return { isEmpty: () => true }; } };
  const electron = { app: { getPath: () => h.userData }, clipboard, nativeImage };
  const manager = loadModule('clipboard-manager', (specifier) => {
    if (specifier === './clipboard-history-store') return storeModule;
    const allowed = { electron, fs, path, crypto, child_process: { execFileSync: () => '' } };
    if (allowed[specifier]) return allowed[specifier];
    throw new Error('native addon is not available in this test');
  });
  assert.equal(manager.getClipboardHistoryStore().list().length, 2);
  fs.unlinkSync(imagePath); // As after a crash between removing the image and saving.
  assert.equal(manager.getClipboardHistoryStore().list().length, 2);
  assert.equal(manager.copyItemToClipboard('i'), false);
  assert.equal(pasteboardWrites, 0);
  assert.equal(manager.deleteClipboardItem('i'), true);
  assert.deepEqual(h.disk().map((i) => i.id), ['a']);
});
