import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import v8 from 'node:v8';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { importBundle } from './lib/bundle-import.mjs';
import { importTs } from './lib/ts-import.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = (file) => path.join(root, 'src', file);
const { createClipboardHistoryStore } = await importBundle(src('main/clipboard-history-store.ts'));
const { createClipboardSessions } = await importBundle(src('main/clipboard-session.ts'));
const { createClipboardThumbnails } = await importBundle(src('main/clipboard-thumbnails.ts'));
const { clipboardItemVersion, queryClipboardItems, readClipboardOffset, resolveClipboardItem } = await importBundle(src('main/clipboard-history-query.ts'));
const { shouldRepeatCommand, shouldRetryShow } = await importBundle(src('main/launcher-show.ts'));
const { ClipboardListController, PAGE_SIZE } = await importTs(src('renderer/src/utils/clipboard-list-controller.ts'));
const { resolveClipboardKey } = await importTs(src('renderer/src/utils/clipboard-keys.ts'));
const { isImeComposing } = await importTs(src('renderer/src/utils/keyboard.ts'));
const { readClipboardAtOffset } = await importTs(src('renderer/src/raycast-api/clipboard-offset.ts'));

const realError = console.error;
test.before(() => { console.error = () => {}; console.log = () => {}; });
test.after(() => { console.error = realError; });

const flush = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); };
const deferred = () => {
  let resolve; let reject;
  const promise = new Promise((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const entry = (i, extra = {}) => ({
  id: `id-${String(i).padStart(4, '0')}`, type: 'text', content: `entry ${String(i).padStart(4, '0')}`,
  preview: `entry ${String(i).padStart(4, '0')}`, timestamp: 100_000 - i, ...extra,
});

/** Production store, session owner, and view controller joined by an IPC that counts. */
function harness(t, { history = [], timeoutMs = 5000 } = {}) {
  const directory = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'supercmd-session-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'history.json'), typeof history === 'string' ? history : JSON.stringify(history));
  const h = {
    directory, now: 1_000_000, timeoutMs, visible: true, calls: [], sent: [], hold: null,
    pasted: [], timers: new Map(), writeOk: true, pasteResult: async () => true, divert: false, views: [],
  };
  const store = createClipboardHistoryStore({ directory, now: () => h.now });
  h.subscriptions = 0;
  const subscribe = store.onChange;
  store.onChange = (listener) => {
    h.subscriptions++;
    const stop = subscribe(listener);
    return () => { h.subscriptions--; stop(); };
  };
  h.store = store;
  h.thumbnails = createClipboardThumbnails({ render: async (file) => Buffer.from(file) });
  let timerId = 0;
  const hide = () => { if (h.visible) { h.sessions.launcherHidden(); h.visible = false; } };
  h.sessions = createClipboardSessions({
    store: () => store,
    thumbnails: h.thumbnails,
    timeoutMs: () => h.timeoutMs,
    isLauncherVisible: () => h.visible,
    hideLauncher: hide,
    divertPaste: (item) => { if (h.divert) { hide(); h.pasted.push(item.id); } return h.divert; },
    writeToPasteboard: (id) => { if (h.writeOk) h.pasted.push(id); return h.writeOk; },
    hideAndPaste: () => { hide(); return h.pasteResult(); },
    now: () => h.now,
    setTimeout: (run, ms) => { h.timers.set(++timerId, { run, at: h.now + ms }); return timerId; },
    clearTimeout: (id) => h.timers.delete(id),
  });
  h.hide = hide;
  h.show = () => { const kept = h.sessions.launcherShown(); h.visible = true; return kept; };
  h.tick = (ms) => {
    h.now += ms;
    for (const [id, timer] of [...h.timers]) if (timer.at <= h.now) { h.timers.delete(id); timer.run(); }
  };
  h.makeWebContents = (id = 1) => Object.assign(new EventEmitter(), {
    id, bus: new EventEmitter().setMaxListeners(0), destroyed: false,
    isDestroyed() { return this.destroyed; },
    send(channel, ...args) { h.sent.push(channel); this.bus.emit(channel, ...args); },
  });
  h.contents = h.makeWebContents();
  const call = async (name, run) => {
    h.calls.push(name);
    // Main answers when the message arrives; only the reply may be late.
    const result = run();
    if (h.hold) await h.hold(name, result);
    return result;
  };
  const on = (channel) => (listener) => {
    h.contents.bus.on(channel, listener);
    return () => h.contents.bus.off(channel, listener);
  };
  const api = {
    open: (s) => call('open', () => h.sessions.open(h.contents, s)),
    close: (s) => call('close', () => h.sessions.close(h.contents, s)),
    query: (s, q) => call('query', () => structuredClone(h.sessions.query(h.contents, s, q))),
    item: (s, id) => call('item', () => h.sessions.item(h.contents, s, id)),
    onChanged: on('clipboard-session-changed'),
    onEnded: on('clipboard-session-ended'),
    paste: (s, id, version) => call('paste', () => h.sessions.paste(h.contents, s, id, version)),
    copy: (s, id, version) => call('copy', () => h.sessions.copy(h.contents, s, id, version)),
    remove: (id) => call('remove', async () => store.delete(id)),
    clear: () => call('clear', async () => store.clear() ?? Promise.reject(new Error('not cleared'))),
    togglePin: (id) => call('togglePin', async () => store.togglePin(id) !== null),
    movePinned: (id, d) => call('movePinned', async () => store.movePinned(id, d)),
  };
  let ids = 0;
  h.mount = async () => {
    h.ended = null;
    const view = new ClipboardListController(api, (restart) => { h.ended = restart ? 'restart' : 'unmount'; }, () => `s${++ids}`);
    view.open();
    await flush();
    return view;
  };
  h.capture = (content) => { h.now += 1; return store.addText({ type: 'text', content }); };
  h.assertNothingLeft = () => {
    assert.equal(h.subscriptions, 0, 'no store subscription');
    assert.equal(h.timers.size, 0, 'no timer');
    assert.deepEqual(h.thumbnails.retained(), { entries: 0, bytes: 0, pending: 0 });
    for (const event of ['destroyed', 'render-process-gone', 'did-start-navigation']) assert.equal(h.contents.listenerCount(event), 0);
    for (const event of ['clipboard-session-changed', 'clipboard-session-ended']) assert.equal(h.contents.bus.listenerCount(event), 0);
  };
  return h;
}
const rows = (view) => view.getState().items.map((item) => item.id);
const many = (count) => Array.from({ length: count }, (_, i) => entry(i));

// ─── 1. One data owner ──────────────────────────────────────────────

test('the first screen costs the same for 100 and 1000 items', async (t) => {
  const size = async (count) => {
    const h = harness(t, { history: many(count) });
    const view = await h.mount();
    assert.equal(rows(view).length, PAGE_SIZE);
    assert.equal(view.getState().total, count);
    return v8.serialize(h.sessions.query(h.contents, 's1', {
      text: '', filter: 'all', offset: 0, limit: PAGE_SIZE, selectedId: null,
    }).items).length;
  };
  assert.equal(await size(100), await size(1000));
});

test('summaries are bounded even for huge items, and a request cannot ask for everything', () => {
  const big = 'x'.repeat(100_000);
  const items = Array.from({ length: 1000 }, (_, i) => entry(i, { content: big, preview: big, metadata: { filename: big } }));
  const result = queryClipboardItems(items, { text: '', filter: 'all', offset: 0, limit: 1e9, selectedId: null });
  assert.equal(result.items.length, 100);
  assert.ok(JSON.stringify(result).length < 50_000);
});

test('search has the meaning it had in the view', () => {
  const items = [
    entry(1, { content: 'Hello World', preview: 'Hello World' }),
    entry(2, { content: `${'x'.repeat(5000)}needle`, preview: 'x' }),
    entry(3, { type: 'image', content: '/data/uuid.png', metadata: { filename: 'Holiday.png', width: 640, height: 480 } }),
    entry(4, { type: 'image', content: '/data/hello.png', metadata: {} }),
    entry(5, { type: 'url', content: 'https://example.com/' }),
    entry(6, { type: 'file', content: '/tmp/Report.pdf', metadata: { filename: 'Report.pdf' } }),
  ];
  const ids = (text, filter = 'all') => queryClipboardItems(items, { text, filter, offset: 0, limit: 50, selectedId: null })
    .items.map((item) => Number(item.id.slice(3)));
  assert.deepEqual(ids('hello'), [1], 'an image is not found by its stored path');
  assert.deepEqual(ids('NEEDLE'), [2]);
  assert.deepEqual(ids('holiday'), [3]);
  assert.deepEqual(ids('640×480'), [3]);
  assert.deepEqual(ids('480'), [3]);
  assert.deepEqual(ids('image'), [4], 'an unnamed image is titled Image');
  assert.deepEqual(ids('/tmp/rep'), [6]);
  assert.deepEqual(ids('   '), [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(ids('hello '), [1], 'spaces around the search count');
  assert.deepEqual(ids(' hello'), []);
  assert.deepEqual(ids('', 'url'), [5]);
  assert.deepEqual(ids('report', 'text'), []);
});

test('all 1000 items are reachable by keyboard and by scrolling', async (t) => {
  const h = harness(t, { history: many(1000) });
  const view = await h.mount();
  for (let i = 0; i < 1200; i++) { view.move(1); await flush(); }
  assert.equal(view.getState().selectedId, 'id-0999');
  assert.equal(view.getState().selectedIndex, 999);
  view.close();
  const scrolled = await h.mount();
  for (let i = 0; i < 40; i++) { await scrolled.loadMore(); await flush(); }
  assert.equal(rows(scrolled).length, 1000);
  assert.equal(new Set(rows(scrolled)).size, 1000);
});

test('there is no request while nothing changes or while hidden, and one refresh after showing', async (t) => {
  const h = harness(t, { history: many(100), timeoutMs: 60_000 });
  const view = await h.mount();
  h.calls.length = 0;
  h.tick(10_000);
  await flush();
  assert.deepEqual(h.calls, []);
  h.hide();
  h.sent.length = 0;
  for (let i = 0; i < 20; i++) h.capture(`while hidden ${i}`);
  h.tick(10_000);
  await flush();
  assert.deepEqual([h.calls, h.sent], [[], []]);
  h.show();
  await flush();
  assert.deepEqual(h.sent, ['clipboard-session-changed']);
  assert.equal(view.getState().total, 120);
  assert.equal(h.calls.filter((name) => name === 'query').length, 1);
});

test('only the open session gets answers and signals', async (t) => {
  const h = harness(t, { history: many(3) });
  h.capture('before any view');
  assert.deepEqual(h.sent, []);
  const view = await h.mount();
  const query = { text: '', filter: 'all', offset: 0, limit: 5, selectedId: null };
  assert.equal(h.sessions.query(h.makeWebContents(2), 's1', query), null);
  assert.equal(h.sessions.query(h.contents, 'other', query), null);
  assert.equal(h.sessions.item(h.contents, 'other', 'id-0000'), null);
  view.close();
  await flush();
  assert.equal(h.sessions.query(h.contents, 's1', query), null);
  h.sent.length = 0;
  h.capture('after');
  assert.deepEqual(h.sent, []);
  h.assertNothingLeft();
});

// ─── 2. Images ──────────────────────────────────────────────────────

test('thumbnails are bounded by entries, bytes, and concurrency, and fall back to the source', async () => {
  const gates = [];
  let running = 0; let peak = 0;
  const thumbnails = createClipboardThumbnails({
    maxEntries: 5, maxBytes: 350, concurrency: 2,
    render: async (file) => {
      peak = Math.max(peak, ++running);
      await new Promise((resolve) => gates.push(resolve));
      running--;
      if (file.startsWith('broken')) return null;
      return Buffer.alloc(file === 'huge' ? 1000 : 100);
    },
  });
  const get = (item) => thumbnails.get(item);
  const settle = async () => { for (let i = 0; i < 50; i++) { gates.splice(0).forEach((open) => open()); await flush(); } };
  const many = Promise.all(Array.from({ length: 20 }, (_, i) => get({ id: `i${i}`, content: `f${i}` })));
  await settle();
  assert.equal((await many).filter(Boolean).length, 20);
  assert.equal(peak, 2);
  assert.ok(thumbnails.retained().entries <= 5 && thumbnails.retained().bytes <= 350);
  const viaSource = get({ id: 's', content: 'broken.heic', metadata: { sourcePath: 'ok' } });
  const none = get({ id: 'n', content: 'broken.svg' });
  const huge = get({ id: 'h', content: 'huge' });
  await settle();
  assert.equal((await viaSource).length, 100);
  assert.equal(await none, null);
  assert.equal(await huge, null, 'an oversized result is not a thumbnail');
  const late = [get({ id: 'x', content: 'x' }), get({ id: 'y', content: 'y' }), get({ id: 'z', content: 'z' })];
  thumbnails.clear();
  await settle();
  assert.deepEqual(await Promise.all(late), [null, null, null]);
  assert.deepEqual(thumbnails.retained(), { entries: 0, bytes: 0, pending: 0 });
});

test('thumbnails are served for images of the open session only; details load one item', async (t) => {
  const image = entry(1, { type: 'image', content: os.tmpdir(), metadata: { filename: 'a.png', width: 1, height: 2 } });
  const h = harness(t, { history: [entry(0), image, entry(2, { content: 'y'.repeat(90_000) })] });
  assert.equal(await h.sessions.thumbnail(image.id), null);
  const view = await h.mount();
  assert.equal(String(await h.sessions.thumbnail(image.id)), os.tmpdir());
  assert.equal(await h.sessions.thumbnail('id-0000'), null);
  assert.equal(view.getState().detail.id, 'id-0000');
  view.move(1); view.move(1);
  assert.equal(view.getState().detail, null, 'never the previous item');
  await flush();
  assert.equal(view.getState().detail.content.length, 90_000);
  view.close();
  h.assertNothingLeft();
});

test('moving quickly asks for details one at a time and shows only the last', async (t) => {
  const h = harness(t, { history: many(60) });
  const view = await h.mount();
  const gates = [];
  h.calls.length = 0;
  h.hold = (name) => (name === 'item' ? new Promise((resolve) => gates.push(resolve)) : undefined);
  for (let i = 0; i < 20; i++) { view.move(1); await flush(); }
  assert.equal(h.calls.filter((name) => name === 'item').length, 1);
  while (gates.length) { gates.shift()(); await flush(); }
  assert.equal(h.calls.filter((name) => name === 'item').length, 2);
  assert.equal(view.getState().detail.id, 'id-0020');
});

test('the preview follows content that changed under the same id', async (t) => {
  const h = harness(t, { history: [entry(0, { content: '  same', preview: 'same' })] });
  const view = await h.mount();
  assert.equal(view.getState().detail.content, '  same');
  h.now = 100_000;
  h.store.addText({ type: 'text', content: 'same' });
  assert.equal(h.store.getById('id-0000').content, 'same', 'a whitespace variant keeps the id');
  await flush();
  assert.equal(view.getState().detail.content, 'same');
});

test('a rejected detail does not stop the next one', async (t) => {
  const h = harness(t, { history: many(10) });
  const view = await h.mount();
  const gate = deferred();
  h.hold = (name) => (name === 'item' ? gate.promise : undefined);
  view.move(1);
  await flush();
  view.move(1);
  h.hold = null;
  gate.reject(new Error('ipc'));
  await flush();
  assert.equal(view.getState().detail.id, 'id-0002');
});

// ─── 3. Session lifetime ────────────────────────────────────────────

test('a successful paste or copy ends the session and leaves nothing', async (t) => {
  for (const action of ['paste', 'copy']) {
    const h = harness(t, { history: many(10) });
    const view = await h.mount();
    assert.equal(await view[action](), 'done');
    assert.equal(h.ended, 'unmount');
    assert.equal(h.visible, false);
    assert.deepEqual(h.pasted, ['id-0000']);
    h.assertNothingLeft();
    assert.equal(h.show(), false);
  }
});

test('pasting into the prompt window ends the session too', async (t) => {
  const h = harness(t, { history: many(10) });
  h.divert = true;
  const view = await h.mount();
  assert.equal(await view.paste(), 'done');
  assert.equal(h.ended, 'unmount');
  h.assertNothingLeft();
});

test('nothing is retained after 100 open/paste cycles', async (t) => {
  const h = harness(t, { history: many(1000) });
  for (let i = 0; i < 100; i++) {
    h.show();
    const view = await h.mount();
    view.setText(`entry 00${String(i % 100).padStart(2, '0')}`);
    await flush();
    assert.equal(await view.paste(), 'done');
    assert.equal(view.getState().items.length, 0);
    assert.equal(view.getState().detail, null);
    h.assertNothingLeft();
  }
});

for (const [name, setup, outcome] of [
  ['the item is gone', (h) => h.store.delete('id-0001'), 'missing'],
  ['the pasteboard refuses', (h) => { h.writeOk = false; }, 'clipboard'],
  ['the keystroke fails', (h) => { h.pasteResult = async () => false; }, 'keystroke'],
  ['pasting throws', (h) => { h.pasteResult = async () => { throw new Error('x'); }; }, 'keystroke'],
]) {
  for (const timeoutMs of [5000, 0]) {
    test(`a failed paste keeps the session (${name}, timeout ${timeoutMs})`, async (t) => {
      const h = harness(t, { history: many(60), timeoutMs });
      const view = await h.mount();
      view.setText('entry');
      await flush();
      view.move(1);
      await flush();
      const gate = deferred();
      if (outcome === 'missing') h.hold = (call) => (call === 'query' ? gate.promise : undefined);
      setup(h);
      assert.equal(await view.paste('id-0001'), outcome);
      gate.resolve();
      await flush();
      assert.equal(h.ended, null);
      assert.equal(h.show(), true, 'it is still there when the launcher is shown again');
      assert.equal(view.getState().text, 'entry');
      view.close();
      await flush();
      h.assertNothingLeft();
    });
  }
}

test('hiding keeps search and selection within the timeout and really ends after it', async (t) => {
  const h = harness(t, { history: many(10) });
  const view = await h.mount();
  view.setText('entry');
  await flush();
  view.move(1); view.move(1);
  h.hide();
  h.tick(4999);
  assert.equal(h.ended, null);
  assert.equal(h.show(), true);
  assert.deepEqual([view.getState().text, view.getState().selectedId], ['entry', 'id-0002']);
  h.tick(60_000);
  assert.equal(h.ended, null, 'a shown view has no deadline');
  h.hide();
  h.tick(5000);
  assert.equal(h.ended, 'unmount', 'ended while hidden, without being shown');
  h.assertNothingLeft();
  assert.equal(h.show(), false);
  const fresh = await h.mount();
  assert.deepEqual([fresh.getState().text, fresh.getState().selectedId], ['', 'id-0000']);
});

test('a timeout of 0 ends the session as it is hidden', async (t) => {
  const h = harness(t, { history: many(10), timeoutMs: 0 });
  await h.mount();
  h.hide();
  assert.equal(h.ended, 'unmount');
  h.assertNothingLeft();
});

test('a deadline passed during sleep counts before the timer fires', async (t) => {
  const h = harness(t, { history: many(10) });
  await h.mount();
  h.hide();
  h.now += 3_600_000;
  assert.equal(h.show(), false);
  assert.equal(h.ended, 'unmount');
  h.assertNothingLeft();
});

test('reload, crash, and destruction end the session; other navigation does not', async (t) => {
  const h = harness(t, { history: many(10) });
  for (const gone of [
    () => h.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false }),
    () => h.contents.emit('render-process-gone', {}, { reason: 'crashed' }),
    () => { h.contents.destroyed = true; h.contents.emit('destroyed'); },
  ]) {
    h.contents = h.makeWebContents();
    await h.mount();
    h.contents.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    h.contents.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    assert.equal(h.subscriptions, 1);
    gone();
    h.contents.bus.removeAllListeners();
    h.assertNothingLeft();
  }
});

test('a paste still under way when the launcher is shown again restarts the view fresh', async (t) => {
  const h = harness(t, { history: many(10) });
  const gate = deferred();
  h.pasteResult = () => gate.promise;
  const view = await h.mount();
  const pasting = view.paste();
  await flush();
  h.tick(10_000);
  assert.equal(h.ended, null, 'the countdown waits for the outcome');
  assert.equal(h.show(), true);
  gate.resolve(true);
  await pasting;
  assert.equal(h.ended, 'restart');
  h.assertNothingLeft();
});

test('hidden again before that paste succeeds, the view is not restarted', async (t) => {
  const h = harness(t, { history: many(10) });
  const gate = deferred();
  h.pasteResult = () => gate.promise;
  const view = await h.mount();
  const pasting = view.paste();
  await flush();
  h.show();
  h.hide();
  gate.resolve(true);
  await pasting;
  assert.equal(h.ended, 'unmount');
  h.assertNothingLeft();
});

test('hiding again during a paste starts the timeout then, not when the paste fails', async (t) => {
  const h = harness(t, { history: many(10) });
  const gate = deferred();
  h.pasteResult = () => gate.promise;
  const view = await h.mount();
  const pasting = view.paste();
  await flush();
  h.show();
  h.hide();
  h.tick(3000);
  gate.resolve(false);
  assert.equal(await pasting, 'keystroke');
  assert.equal(h.ended, null);
  h.tick(2000);
  assert.equal(h.ended, 'unmount');
  h.assertNothingLeft();
});

test('one paste at a time, and a late outcome cannot end a newer session', async (t) => {
  const h = harness(t, { history: many(10) });
  const gate = deferred();
  h.pasteResult = () => gate.promise;
  const view = await h.mount();
  const first = view.paste();
  assert.equal(await view.paste('id-0001'), 'ignored');
  assert.equal(await view.copy('id-0001'), 'ignored');
  view.close();
  h.show();
  const newer = await h.mount();
  assert.equal(await newer.copy('id-0002'), 'ignored', 'the older paste has yet to read the pasteboard');
  gate.resolve(true);
  assert.equal(await first, 'done');
  assert.equal(h.ended, null);
  assert.equal(h.subscriptions, 1);
  assert.deepEqual(h.pasted, ['id-0000']);
  assert.equal(await newer.copy('id-0002'), 'done');
});

test('a view opened while the launcher is hidden follows the same rule', async (t) => {
  const h = harness(t, { history: many(10) });
  h.visible = false;
  await h.mount();
  h.tick(5000);
  assert.equal(h.ended, 'unmount');
  h.assertNothingLeft();
});

test('opening again without closing replaces the session', async (t) => {
  const h = harness(t, { history: many(10) });
  await h.mount();
  const second = await h.mount();
  assert.equal(h.subscriptions, 1);
  assert.equal(h.contents.listenerCount('destroyed'), 1);
  assert.equal(second.getState().items.length, 10);
});

// ─── 4. Selection by identity ───────────────────────────────────────

test('captures, reorders, and pins do not move the selection to another item', async (t) => {
  const h = harness(t, { history: many(200) });
  const view = await h.mount();
  for (let i = 0; i < 49; i++) view.move(1);
  await flush();
  assert.equal(view.getState().selectedId, 'id-0049');
  h.capture('new 1');
  h.capture('new 2');
  await flush();
  assert.deepEqual([view.getState().selectedId, view.getState().selectedIndex], ['id-0049', 51]);
  h.store.togglePin('id-0049');
  await flush();
  assert.deepEqual([view.getState().selectedId, view.getState().selectedIndex], ['id-0049', 0]);
  h.store.touch('id-0150');
  await flush();
  assert.equal(await view.paste(), 'done');
  assert.deepEqual(h.pasted, ['id-0049']);
});

test('the selection survives being pushed beyond the rows loaded so far', async (t) => {
  const h = harness(t, { history: many(1000) });
  const view = await h.mount();
  view.select('id-0049');
  h.hide();
  for (let i = 0; i < 220; i++) h.capture(`n${i}`);
  h.show();
  await flush();
  assert.deepEqual([view.getState().selectedId, view.getState().selectedIndex], ['id-0049', 269]);
});

test('an item removed elsewhere leaves nothing selected, so Enter does nothing', async (t) => {
  const h = harness(t, { history: many(10) });
  const view = await h.mount();
  view.select('id-0004');
  h.store.delete('id-0004');
  await flush();
  assert.equal(view.getState().selectedId, null);
  assert.equal(view.getState().detail, null);
  assert.equal(await view.paste(), 'ignored');
  assert.equal(await view.copy(), 'ignored');
  assert.equal(await view.remove(), undefined);
  assert.deepEqual(h.pasted, []);
  view.move(1);
  assert.equal(view.getState().selectedId, 'id-0005', 'continues from the same place');
});

test('the first capture in an empty view is selected', async (t) => {
  const h = harness(t);
  const view = await h.mount();
  h.hide();
  h.capture('first');
  h.show();
  await flush();
  assert.equal(view.target()?.preview, 'first');
});

for (const [name, empty] of [
  ['deleting the only row', async (view) => { await view.remove(); }],
  ['delete all', async (view) => { await view.clear(); }],
]) {
  test(`the first capture after ${name} is selected`, async (t) => {
    const h = harness(t, { history: many(1) });
    const view = await h.mount();
    await empty(view);
    await flush();
    assert.equal(view.getState().total, 0);
    h.capture('next');
    await flush();
    assert.equal(view.target()?.preview, 'next');
  });
}

for (const action of ['remove', 'clear']) {
  test(`the reply to ${action} before the change does not leave the next capture unselected`, async (t) => {
    const h = harness(t, { history: many(1) });
    const view = await h.mount();
    const gates = [];
    h.hold = (name) => (name === 'query' ? new Promise((resolve) => gates.push(resolve)) : undefined);
    const done = view[action]();
    await flush();
    void view.refresh();
    while (gates.length) { gates.shift()(); await flush(); }
    await done;
    h.hold = null;
    h.capture('next');
    await flush();
    assert.equal(view.target()?.preview, 'next');
  });
}

test('an item deleted here hands the selection to its neighbor, and cannot be used meanwhile', async (t) => {
  const h = harness(t, { history: many(10) });
  const view = await h.mount();
  view.select('id-0004');
  const gate = deferred();
  h.hold = (name) => (name === 'query' ? gate.promise : undefined);
  const removing = view.remove();
  assert.equal(await view.paste(), 'ignored', 'the deleted item is still on screen');
  assert.equal(await view.remove(), undefined, 'a second press is not a second deletion');
  h.hold = null;
  gate.resolve();
  assert.equal(await removing, true);
  await flush();
  assert.equal(view.getState().selectedId, 'id-0005');
  view.select('id-0009');
  await view.remove();
  await flush();
  assert.equal(view.getState().selectedId, 'id-0008', 'the last row hands over to the new last row');
});

test('a deletion elsewhere is not taken for the user\'s own, refused, one', async (t) => {
  const h = harness(t, { history: many(10) });
  const view = await h.mount();
  view.select('id-0004');
  const gates = [];
  h.hold = (name) => (name === 'query' ? new Promise((resolve) => gates.push(resolve)) : undefined);
  h.store.delete('id-0004');
  const reply = deferred();
  h.hold = (name) => (name === 'remove' ? reply.promise : undefined);
  const removing = view.remove();
  gates[0]();
  await flush();
  assert.equal(view.getState().selectedId, null);
  reply.resolve();
  assert.equal(await removing, false);
  assert.equal(view.getState().selectedId, null);
  assert.equal(await view.paste(), 'ignored');
  view.select('id-0006');
  const late = deferred();
  h.hold = (name) => (name === 'remove' ? late.promise : undefined);
  const second = view.remove();
  await flush();
  assert.equal(view.getState().selectedId, null, 'not confirmed yet');
  late.resolve();
  await second;
  assert.equal(view.getState().selectedId, 'id-0007');
});

test('quick paste uses the item on screen when a capture arrives before the new rows', async (t) => {
  const h = harness(t, { history: many(10) });
  const view = await h.mount();
  const onScreen = view.getState().items[1].id;
  const gate = deferred();
  h.hold = (name) => (name === 'query' ? gate.promise : undefined);
  h.capture('arrives first');
  await view.paste(onScreen);
  assert.deepEqual(h.pasted, ['id-0001']);
  gate.resolve();
});

test('typing then Enter before the results arrive acts on nothing', async (t) => {
  const h = harness(t, { history: many(10) });
  const view = await h.mount();
  const gate = deferred();
  h.hold = (name) => (name === 'query' ? gate.promise : undefined);
  view.setText('0007');
  for (const act of ['paste', 'copy']) assert.equal(await view[act](), 'ignored');
  assert.equal(await view.paste(view.getState().items[2].id), 'ignored', 'quick paste too');
  assert.equal(await view.remove(), undefined);
  assert.equal(await view.togglePin(), undefined);
  view.move(1);
  gate.resolve();
  await flush();
  assert.deepEqual(rows(view), ['id-0007']);
  assert.equal(await view.paste(), 'done');
  assert.deepEqual(h.pasted, ['id-0007']);
});

test('responses in any order never replace newer results', async (t) => {
  const h = harness(t, { history: many(100) });
  const view = await h.mount();
  const gates = [];
  h.hold = (name) => (name === 'query' ? new Promise((resolve) => gates.push(resolve)) : undefined);
  for (const text of ['0', '00', '000', '0003']) view.setText(text);
  view.setFilter('text');
  assert.equal(gates.length, 5);
  gates[4]();
  await flush();
  assert.deepEqual(rows(view), ['id-0003']);
  for (const index of [2, 0, 3, 1]) { gates[index](); await flush(); }
  assert.deepEqual(rows(view), ['id-0003']);
  assert.equal(view.getState().selectedId, 'id-0003');
});

test('a late page is not appended to newer results', async (t) => {
  const h = harness(t, { history: many(300) });
  const view = await h.mount();
  const gates = [];
  h.hold = (name) => (name === 'query' ? new Promise((resolve) => gates.push(resolve)) : undefined);
  const more = view.loadMore();
  view.setText('0299');
  gates[1]();
  await flush();
  gates[0]();
  await more;
  assert.deepEqual(rows(view), ['id-0299']);
});

test('a selection made during a refresh is not lost to it', async (t) => {
  const h = harness(t, { history: many(300) });
  const view = await h.mount();
  const gates = [];
  h.hold = (name) => (name === 'query' ? new Promise((resolve) => gates.push(resolve)) : undefined);
  h.capture('new');
  view.select('id-0049');
  h.hold = null;
  gates[0]();
  await flush();
  assert.deepEqual([view.getState().selectedId, view.getState().selectedIndex], ['id-0049', 50]);
});

test('a failed query shows a failure and blocks actions until one succeeds', async (t) => {
  const h = harness(t, { history: many(10) });
  const view = await h.mount();
  h.hold = (name) => { if (name === 'query') throw new Error('ipc'); };
  h.capture('x');
  await flush();
  assert.equal(view.getState().failed, true);
  assert.equal(await view.paste(), 'ignored');
  h.hold = null;
  h.capture('y');
  await flush();
  assert.equal(view.getState().failed, false);
  assert.equal(view.target()?.id, 'id-0000');
});

test('pinned order can be moved only where the list shows it', async (t) => {
  const pins = [0, 1, 2].map((i) => entry(i, { pinned: true, pinnedOrder: i }));
  const h = harness(t, { history: [...pins, entry(5)] });
  const view = await h.mount();
  assert.equal(view.canMovePinned('id-0000', 'up'), false);
  assert.equal(view.canMovePinned('id-0002', 'down'), false);
  assert.equal(await view.movePinned('down'), true);
  await flush();
  assert.deepEqual(rows(view), ['id-0001', 'id-0000', 'id-0002', 'id-0005']);
  assert.equal(view.getState().selectedId, 'id-0000');
  view.setText('entry');
  await flush();
  assert.equal(await view.movePinned('down', 'id-0001'), undefined);
});

// ─── Keys and input methods ─────────────────────────────────────────

test('keys mean what they did, and composition keys are left to the input method', () => {
  const press = (key, modifiers = {}, view = {}) => resolveClipboardKey(
    { key, code: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, ...modifiers },
    { showActions: false, rowCount: 5, searchEmpty: true, ...view });
  assert.equal(press('Enter').kind, 'paste');
  assert.equal(press('Enter', { repeat: true }).kind, 'menu-ignore');
  assert.equal(press('Enter', { metaKey: true }).kind, 'copy');
  assert.deepEqual(press('5', { metaKey: true }), { kind: 'quick-paste', index: 4 });
  assert.equal(press('6', { metaKey: true }).kind, 'none');
  assert.equal(press('1').kind, 'none');
  assert.equal(press('x', { ctrlKey: true }).kind, 'delete');
  assert.equal(press('X', { ctrlKey: true, shiftKey: true }).kind, 'clear');
  assert.equal(press('k', { metaKey: true }).kind, 'toggle-actions');
  assert.deepEqual(press('ArrowUp', { metaKey: true, altKey: true }), { kind: 'move-pinned', direction: 'up' });
  assert.equal(press('Backspace').kind, 'close');
  assert.equal(press('Backspace', {}, { searchEmpty: false }).kind, 'none');
  assert.equal(press('Escape').kind, 'close');
  assert.equal(press('Escape', {}, { showActions: true }).kind, 'menu-close');
  assert.equal(press('Enter', {}, { showActions: true }).kind, 'menu-run');
  assert.equal(press('s', { ctrlKey: true }, { showActions: true }).kind, 'snippet');
  assert.equal(press('S', { ctrlKey: true, shiftKey: true }, { showActions: true }).kind, 'file');
  assert.equal(press('p', { ctrlKey: true }, { showActions: true }).kind, 'pin');
  assert.equal(isImeComposing({ isComposing: true }, 13), true);
  assert.equal(isImeComposing({}, 229), true);
});

// ─── 5, 7. Delete all, unreadable history, refused edits ────────────

test('delete all keeps pinned items and selects what remains', async (t) => {
  const h = harness(t, { history: [entry(0, { pinned: true, pinnedOrder: 0 }), ...many(10).slice(1)] });
  const view = await h.mount();
  view.select('id-0005');
  assert.equal(await view.clear(), true);
  assert.deepEqual(rows(view), ['id-0000']);
  assert.equal(view.getState().selectedId, 'id-0000');
});

test('delete all does not select for an item that was already gone', async (t) => {
  const h = harness(t, { history: [entry(0, { pinned: true, pinnedOrder: 0 }), ...many(10).slice(1)] });
  const view = await h.mount();
  view.select('id-0005');
  h.store.delete('id-0005');
  await flush();
  assert.equal(await view.clear(), true);
  assert.equal(view.getState().selectedId, null);
  assert.equal(await view.paste(), 'ignored');
});

test('a row selected while delete all is under way hands over to a pinned one', async (t) => {
  const h = harness(t, { history: [entry(0, { pinned: true, pinnedOrder: 0 }), ...many(10).slice(1)] });
  const view = await h.mount();
  view.select('id-0005');
  const gate = deferred();
  h.hold = (name) => (name === 'query' ? gate.promise : undefined);
  const clearing = view.clear();
  view.select('id-0007');
  h.hold = null;
  gate.resolve();
  await clearing;
  assert.equal(view.getState().selectedId, 'id-0000');
});

test('delete all does not hand over from a row pruned while its refresh is in flight', async (t) => {
  const h = harness(t, { history: [entry(0, { pinned: true, pinnedOrder: 0 }), ...many(10).slice(1)] });
  const view = await h.mount();
  view.select('id-0009');
  const gate = deferred();
  h.hold = (name) => (name === 'query' ? gate.promise : undefined);
  h.store.pruneOlderThan(entry(9).timestamp + 1);
  const clearing = view.clear();
  await flush();
  gate.resolve();
  assert.equal(await clearing, true);
  assert.deepEqual(rows(view), ['id-0000']);
  assert.equal(view.getState().selectedId, null);
  assert.equal(await view.paste(), 'ignored');
});

test('delete all does not hand over from a pinned item that something else deleted', async (t) => {
  const pins = [0, 1].map((i) => entry(i, { pinned: true, pinnedOrder: i }));
  const h = harness(t, { history: [...pins, entry(5)] });
  const view = await h.mount();
  const gate = deferred();
  h.hold = (name) => (name === 'clear' ? gate.promise : undefined);
  const clearing = view.clear();
  h.store.delete('id-0000');
  await flush();
  gate.resolve();
  await clearing;
  assert.deepEqual(rows(view), ['id-0001']);
  assert.equal(view.getState().selectedId, null);
});

test('a failed detail refresh does not leave obsolete content on screen', async (t) => {
  const h = harness(t, { history: [entry(0, { content: '  same', preview: 'same' })] });
  const view = await h.mount();
  h.now = 100_000;
  h.hold = (name) => { if (name === 'item') throw new Error('ipc'); };
  h.store.addText({ type: 'text', content: 'same' });
  await flush();
  assert.equal(view.getState().detail, null);
});

test('a failed refresh does not lose the selection when the next one succeeds', async (t) => {
  const h = harness(t, { history: many(100) });
  const view = await h.mount();
  view.select('id-0030');
  h.hide();
  h.hold = (name) => { if (name === 'query') throw new Error('ipc'); };
  h.capture('meanwhile');
  h.show();
  await flush();
  assert.equal(view.getState().failed, true);
  assert.equal(await view.paste(), 'ignored');
  h.hold = null;
  h.capture('later');
  await flush();
  assert.deepEqual([view.getState().selectedId, view.getState().selectedIndex], ['id-0030', 32]);
});

test('nothing acts on content other than what is on screen under the same id', async (t) => {
  const h = harness(t, { history: [entry(0, { content: '  same', preview: 'same' })] });
  const view = await h.mount();
  h.now = 100_000;
  const query = deferred();
  h.hold = (name) => (name === 'query' ? query.promise : undefined);
  h.store.addText({ type: 'text', content: 'same' });
  assert.equal(await view.paste(), 'changed', 'the old row is still on screen');
  assert.equal(await view.copy(), 'changed');
  assert.deepEqual([h.pasted, h.ended], [[], null]);
  const item = deferred();
  h.hold = (name) => (name === 'item' ? item.promise : undefined);
  query.resolve();
  await flush();
  assert.equal(view.getState().detail, null, 'the old preview went with the old row');
  item.resolve();
  await flush();
  assert.equal(view.getState().detail.content, 'same');
  assert.equal(await view.paste(), 'done');
});

test('a late reply to delete all confirms only what it removed', async (t) => {
  const h = harness(t, { history: [entry(0, { pinned: true, pinnedOrder: 0 }), ...many(10).slice(1)] });
  const view = await h.mount();
  view.select('id-0003');
  const clearReply = deferred();
  const removeReply = deferred();
  h.hold = (name) => (name === 'clear' ? clearReply.promise : name === 'remove' ? removeReply.promise : undefined);
  const clearing = view.clear();
  const removing = view.remove('id-0003');
  await flush();
  removeReply.resolve();
  assert.equal(await removing, false, 'delete all got there first');
  assert.equal(view.getState().selectedId, null);
  h.hold = null;
  clearReply.resolve();
  assert.equal(await clearing, true);
  assert.equal(view.getState().selectedId, 'id-0000', 'delete all removed it, so the remaining row follows');

  const other = harness(t, { history: [entry(0, { pinned: true, pinnedOrder: 0 }), ...many(10).slice(1)] });
  const second = await other.mount();
  second.select('id-0000');
  const late = deferred();
  other.hold = (name) => (name === 'clear' ? late.promise : undefined);
  const all = second.clear();
  other.hold = null;
  other.store.togglePin('id-0000');
  other.store.delete('id-0000');
  await flush();
  late.resolve();
  await all;
  await flush();
  assert.equal(second.getState().selectedId, null, 'removed by something else after delete all was asked for');
});

test('equal timestamps keep the store order for offsets', async (t) => {
  const pins = [0, 1].map((i) => entry(i, { pinned: true, pinnedOrder: i, timestamp: 5 }));
  const h = harness(t, { history: [...pins, ...many(6).slice(2).map((item) => ({ ...item, timestamp: 5 }))] });
  const order = () => Array.from({ length: 5 }, (_, i) => readClipboardOffset(h.store.list(), i + 1)?.text);
  const listed = h.store.list().map((item) => item.content);
  assert.deepEqual(order(), listed.slice(1));
  h.store.movePinned('id-0000', 'down');
  assert.deepEqual(order(), h.store.list().map((item) => item.content).slice(1));
  assert.deepEqual(readClipboardOffset(h.store.list(), 99), null, 'no upper limit, but past the end is empty');
});

test('saving as snippet or file uses only the version the user acted on', () => {
  let item = entry(1, { content: '  old' });
  const version = clipboardItemVersion(item);
  const resolve = () => resolveClipboardItem((id) => (id === item.id ? item : null), 'id-0001', version);
  assert.equal(resolve(), item);
  item = { ...item, timestamp: 5, pinned: true };
  assert.equal(resolve(), item, 'use and pins do not change what it holds');
  item = { ...item, content: 'old' };
  assert.equal(resolve(), null);
  item = entry(2);
  assert.equal(resolve(), null);
  const main = fs.readFileSync(src('main/main.ts'), 'utf8');
  for (const channel of ['clipboard-save-as-snippet', 'clipboard-save-as-file']) {
    const handler = main.slice(main.indexOf(`ipcMain.handle('${channel}'`)).slice(0, 220);
    assert.match(handler, /resolveClipboardItem\(getClipboardItemById, id, version\);\s+if \(!item\) return/);
  }
});

test('work postponed by showing the launcher is dropped once it was hidden or shown again', () => {
  const now = { visible: true, show: 3, latestShow: 3 };
  assert.equal(shouldRetryShow(now), true);
  for (const stale of [{ ...now, visible: false }, { ...now, latestShow: 4 }]) {
    assert.equal(shouldRetryShow(stale), false);
    assert.equal(shouldRepeatCommand('system-clipboard-manager', stale), false);
    assert.equal(shouldRepeatCommand('system-search-notes', stale), true, 'other views as before');
  }
  assert.equal(shouldRepeatCommand('system-clipboard-manager', now), true);
});

test('an unreadable history and refused edits are visible', async (t) => {
  const h = harness(t, { history: '[broken' });
  h.capture('only in memory');
  h.store.addText({ type: 'text', content: 'second' });
  const view = await h.mount();
  assert.deepEqual(view.getState().status, { state: 'unreadable', unsaved: true });
  assert.equal(await view.togglePin(), false);
  assert.equal(await view.clear(), false);
  assert.equal(await view.remove(), true, 'a capture that exists only in memory can go');
  await flush();
  view.close();
  fs.writeFileSync(path.join(h.directory, 'history.json'), JSON.stringify(many(2)));
  const reopened = await h.mount();
  assert.equal(reopened.getState().status.state, 'unreadable', 'a malformed file stays preserved until restart');
  assert.equal(reopened.getState().total, 1);
});

test('a history changed from outside refuses edits and keeps the rows usable', async (t) => {
  const h = harness(t, { history: many(3) });
  const view = await h.mount();
  fs.writeFileSync(path.join(h.directory, 'history.json'), '[broken');
  assert.equal(await view.remove(), false);
  await flush();
  assert.equal(view.getState().status.state, 'conflict');
  assert.equal(view.target()?.id, 'id-0000');
  assert.equal(await view.togglePin(), false);
  assert.equal(await view.paste(), 'done', 'what is in memory can still be pasted');
});

// ─── 8. Raycast by-offset read ──────────────────────────────────────

test('offsets count copies by recency and have no content out of range', () => {
  const items = [
    entry(90, { pinned: true, content: 'old pin' }),
    ...many(3),
    entry(3, { type: 'image', content: '/d/i.png', metadata: { filename: 'shot.png' } }),
    entry(4, { type: 'file', content: '~/r.pdf', metadata: {} }),
  ];
  const read = (offset) => readClipboardOffset(items, offset);
  assert.equal(read(0), null, 'the live clipboard is not read here');
  assert.deepEqual(read(1), { text: 'entry 0001' });
  assert.deepEqual(read(3), { text: 'shot.png', file: '/d/i.png' });
  assert.deepEqual(read(4), { text: 'r.pdf', file: path.join(os.homedir(), 'r.pdf') });
  assert.deepEqual(read(5), { text: 'old pin' });
  assert.deepEqual(read(5), { text: 'old pin' });
  for (const offset of [0, -1, 6, 99, 1.5, NaN, Infinity, '1', undefined, null]) assert.equal(read(offset), null, String(offset));
  assert.equal(readClipboardOffset(items.slice(0, 2), 2), null);
});

test('only offset 0 or none reads the current clipboard; a failure never does', async () => {
  const read = async (offset) => (offset === 1 ? { text: 'previous' } : null);
  assert.equal(await readClipboardAtOffset(undefined, read), undefined);
  assert.equal(await readClipboardAtOffset(0, read), undefined);
  assert.deepEqual(await readClipboardAtOffset(1, read), { text: 'previous' });
  assert.equal(await readClipboardAtOffset(6, read), null);
  assert.equal(await readClipboardAtOffset(-1, read), null);
  assert.equal(await readClipboardAtOffset(1, undefined), null);
  assert.equal(await readClipboardAtOffset(1, async () => { throw new Error('ipc'); }), null);
});

// ─── Wiring and copy ────────────────────────────────────────────────

test('every locale has the new copy, and nothing transfers the whole history', () => {
  const dir = src('renderer/src/i18n/locales');
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8')).clipboard;
  for (const file of fs.readdirSync(dir)) {
    const messages = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')).clipboard;
    assert.deepEqual(Object.keys(messages.notices), Object.keys(en.notices), file);
    if (file === 'en.json') continue;
    assert.notEqual(messages.confirmDeleteAll, en.confirmDeleteAll, file);
    for (const key of Object.keys(en.notices)) assert.notEqual(messages.notices[key], en.notices[key], `${file} ${key}`);
  }
  for (const file of ['main/main.ts', 'main/preload.ts', 'renderer/types/electron.d.ts', 'renderer/src/ClipboardManager.tsx', 'renderer/src/raycast-api/index.tsx']) {
    const source = fs.readFileSync(src(file), 'utf8');
    assert.doesNotMatch(source, /clipboard-get-history|clipboardGetHistory|clipboard-search|clipboardSearch/, file);
  }
  assert.doesNotMatch(fs.readFileSync(src('renderer/src/ClipboardManager.tsx'), 'utf8'), /setInterval/);
});
