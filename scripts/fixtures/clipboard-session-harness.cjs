// Runs the production clipboard view, preload bridge, session owner, and store
// in a real Electron window and measures what they retain. Prints one line,
// `RESULT <json>`, then quits. Touches no user data and no pasteboard.

const { app, BrowserWindow, ipcMain, protocol, nativeImage } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const esbuild = require('esbuild');

const src = (file) => path.join(__dirname, '..', '..', 'src', file);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supercmd-clipboard-live-'));
app.setPath('userData', path.join(dir, 'user-data'));
app.commandLine.appendSwitch('js-flags', '--expose-gc');
app.disableHardwareAcceleration();
protocol.registerSchemesAsPrivileged([{ scheme: 'sc-clipboard', privileges: { standard: true, secure: true, bypassCSP: true, supportFetchAPI: true } }]);

function bundle(entry, outfile, extra) {
  esbuild.buildSync({ entryPoints: [entry], outfile, bundle: true, logLevel: 'silent', external: ['electron'], ...extra });
  return outfile;
}
const loadMain = (name) => require(bundle(src(`main/${name}.ts`), path.join(dir, `${name}.cjs`), { platform: 'node', format: 'cjs' }));

function finish(result) {
  process.stdout.write('RESULT ' + JSON.stringify(result) + '\n');
  setTimeout(() => app.exit(0), 50);
}

process.on('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} });

async function run() {
  const historyDir = path.join(dir, 'history');
  fs.mkdirSync(historyDir);
  const images = path.join(historyDir, 'images');
  fs.mkdirSync(images);
  const png = path.join(images, 'a.png');
  fs.writeFileSync(png, nativeImage.createFromBitmap(Buffer.alloc(400 * 300 * 4, 200), { width: 400, height: 300 }).toPNG());
  const svg = path.join(images, 'b.svg');
  fs.writeFileSync(svg, 'not an image');
  const items = Array.from({ length: 1000 }, (_, i) => ({
    id: `id-${i}`, type: 'text', content: `item ${i} ${'x'.repeat(1200)}`, preview: `item ${i}`, timestamp: 1_000_000 - i,
  }));
  items[1] = { id: 'png', type: 'image', content: png, timestamp: 999_999, metadata: { width: 400, height: 300, filename: 'a.png' } };
  items[2] = { id: 'svg', type: 'image', content: svg, timestamp: 999_998, metadata: { filename: 'b.svg' } };
  fs.writeFileSync(path.join(historyDir, 'history.json'), JSON.stringify(items));

  const store = loadMain('clipboard-history-store').createClipboardHistoryStore({ directory: historyDir });
  const { renderClipboardThumbnail } = loadMain('clipboard-manager');
  const thumbnails = loadMain('clipboard-thumbnails').createClipboardThumbnails({
    // Quick Look may draw a generic icon for a broken file.
    render: async (file) => (file.endsWith('.svg') ? null : renderClipboardThumbnail(file)),
  });
  let subscriptions = 0;
  const subscribe = store.onChange;
  store.onChange = (listener) => {
    subscriptions++;
    const stop = subscribe(listener);
    return () => { subscriptions--; stop(); };
  };
  const originals = [];
  let ipc = 0;
  let visible = true;
  let timeout = 60_000;
  let pasted = [];
  const hide = () => {
    if (!visible) return;
    sessions.launcherHidden();
    win.webContents.send('window-hidden');
    visible = false;
  };
  const sessions = loadMain('clipboard-session').createClipboardSessions({
    store: () => store,
    thumbnails,
    timeoutMs: () => timeout,
    isLauncherVisible: () => visible,
    hideLauncher: hide,
    divertPaste: () => false,
    writeToPasteboard: (id) => { pasted.push(id); return true; },
    hideAndPaste: async () => { hide(); return true; },
  });
  const show = () => {
    visible = true;
    win.webContents.send('window-shown', { mode: 'default', clipboardSessionKept: sessions.launcherShown() });
  };
  const handle = (channel, listener) => ipcMain.handle(channel, (event, ...args) => { ipc++; return listener(event.sender, ...args); });
  handle('clipboard-session-open', (sender, id) => sessions.open(sender, id));
  handle('clipboard-session-close', (sender, id) => sessions.close(sender, id));
  handle('clipboard-session-query', (sender, id, query) => sessions.query(sender, id, query));
  handle('clipboard-session-item', (sender, id, item) => sessions.item(sender, id, item));
  handle('clipboard-paste-item', (sender, id, item, version) => sessions.paste(sender, id, item, version));
  handle('clipboard-copy-item', (sender, id, item, version) => sessions.copy(sender, id, item, version));
  handle('get-settings', () => ({ appLanguage: 'en' }));
  handle('get-last-frontmost-app', () => ({ name: 'Test' }));
  protocol.handle('sc-clipboard', async (request) => {
    const url = new URL(request.url);
    if (url.hostname !== 'thumbnail') {
      originals.push(url.pathname);
      return new Response(fs.readFileSync(decodeURIComponent(url.pathname)), { headers: { 'content-type': 'image/png' } });
    }
    const data = await sessions.thumbnail(decodeURIComponent(url.pathname.slice(1)));
    return data ? new Response(new Uint8Array(data), { headers: { 'content-type': 'image/png' } }) : new Response('', { status: 404 });
  });

  const entry = path.join(dir, 'entry.tsx');
  fs.writeFileSync(entry, `
    import React, { useCallback, useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { I18nProvider } from ${JSON.stringify(src('renderer/src/i18n/index.ts'))};
    import ClipboardManager from ${JSON.stringify(src('renderer/src/ClipboardManager.tsx'))};
    import { useClipboardSession } from ${JSON.stringify(src('renderer/src/hooks/useClipboardSession.ts'))};
    function Root() {
      const [open, setOpen] = useState(false);
      const close = useCallback(() => setOpen(false), []);
      const { clipboardViewKey, handleClipboardSessionEnded } = useClipboardSession(close);
      (window as any).openView = () => flushSync(() => setOpen(true));
      (window as any).isOpen = open;
      return open ? <ClipboardManager key={clipboardViewKey} onClose={close} onSessionEnded={handleClipboardSessionEnded} /> : null;
    }
    createRoot(document.getElementById('root')!).render(<I18nProvider><Root /></I18nProvider>);
  `);
  bundle(entry, path.join(dir, 'page.js'), {
    platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    nodePaths: [path.join(__dirname, '..', '..', 'node_modules')], absWorkingDir: path.join(__dirname, '..', '..'),
  });
  fs.writeFileSync(path.join(dir, 'page.html'), '<!doctype html><meta charset="utf-8"><body style="height:600px"><div id="root" style="height:600px"></div><script src="page.js"></script>');

  const win = new BrowserWindow({
    show: false, width: 800, height: 600,
    webPreferences: {
      offscreen: true, nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false,
      preload: bundle(src('main/preload.ts'), path.join(dir, 'preload.cjs'), { platform: 'node', format: 'cjs' }),
    },
  });
  await win.loadFile(path.join(dir, 'page.html'));
  const js = (code) => win.webContents.executeJavaScript(code);
  const until = async (what, check) => {
    for (let i = 0; i < 400; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`timed out: ${what}`);
  };
  const open = async () => {
    await js('openView()');
    await until('rows', () => js(`document.querySelectorAll('kbd').length > 0 && document.querySelector('pre, img[alt]') !== null && document.body.innerText.includes('item 0 ')`));
  };
  const closed = () => until('unmounted', async () => !(await js('isOpen')) && subscriptions === 0);
  const key = (init) => js(`document.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', ${JSON.stringify({ bubbles: true, cancelable: true, ...init })}))`);
  const heap = async () => {
    for (let i = 0; i < 4; i++) { await js('gc()'); await new Promise((resolve) => setTimeout(resolve, 20)); }
    return js(`require('v8').getHeapStatistics().used_heap_size + process.memoryUsage().external`);
  };
  const result = { ok: false };

  await until('root', () => js('typeof openView === "function"'));
  await open();
  await until('thumbnail', () => js(`[...document.querySelectorAll('img')].some((img) => img.src.includes('thumbnail') && img.naturalWidth > 0)`));
  result.thumbnailWidth = await js(`document.querySelector('img[src*="thumbnail/png"]').naturalWidth`);
  await until('fallback', () => js(`document.querySelector('img[src*="thumbnail/svg"]') === null`));
  result.originalsForList = originals.length;
  await key({ key: 'ArrowDown' });
  await until('original', () => originals.length > 0);
  result.originals = originals.map((file) => path.basename(file));

  // Composition: the Enter that confirms a candidate must not paste.
  await key({ key: 'Enter', isComposing: true });
  await key({ key: 'Enter', keyCode: 229 });
  await new Promise((resolve) => setTimeout(resolve, 100));
  result.pastedWhileComposing = pasted.length;

  // Open and idle, then hidden with the clipboard changing.
  ipc = 0;
  await new Promise((resolve) => setTimeout(resolve, 2000));
  result.ipcWhileIdle = ipc;
  hide();
  ipc = 0;
  for (let i = 0; i < 20; i++) store.addText({ type: 'text', content: `hidden ${i}` });
  await new Promise((resolve) => setTimeout(resolve, 500));
  result.ipcWhileHidden = ipc;
  show();
  await until('refresh', () => js(`document.body.innerText.includes('hidden 19')`));
  for (let i = 0; i < 20; i++) store.delete(store.list()[0].id);
  await until('refresh', () => js(`!document.body.innerText.includes('hidden')`));
  result.keptSelection = originals.length > 0 && await js(`document.querySelector('img[src*="image/"], img[src*="image%2F"], img[src*="//image"]') !== null`);
  await key({ key: 'Enter' });
  await closed();
  result.pasted = [...pasted];

  // Real use of the view, as often as the heap can show a leak.
  const cycle = async () => {
    pasted = [];
    show();
    await open();
    await key({ key: 'ArrowDown' });
    await key({ key: 'ArrowUp' });
    await key({ key: 'Enter' });
    await closed();
  };
  for (let i = 0; i < 20; i++) await cycle();
  const before = await heap();
  for (let i = 0; i < 100; i++) await cycle();
  result.growthAfterCycles = (await heap()) - before;
  result.subscriptions = subscriptions;
  result.thumbnails = thumbnails.retained();
  result.viewListeners = win.webContents.listenerCount('did-start-navigation');

  // 300 refreshes of an open view.
  show();
  await open();
  for (let i = 0; i < 20; i++) store.togglePin('id-900');
  const openBefore = await heap();
  for (let i = 0; i < 300; i++) { store.togglePin('id-900'); if (i % 10 === 0) await new Promise((resolve) => setTimeout(resolve, 5)); }
  await new Promise((resolve) => setTimeout(resolve, 300));
  result.growthAfterRefreshes = (await heap()) - openBefore;

  // Reload with the view open.
  win.webContents.reload();
  await until('reload ends the session', () => subscriptions === 0);
  await until('reloaded', () => js('typeof openView === "function"').catch(() => false));

  // A short timeout really unmounts the hidden view.
  show();
  await open();
  timeout = 50;
  hide();
  await closed();
  result.ok = true;
  return result;
}

app.whenReady().then(run).then(finish, (error) => finish({ ok: false, error: String(error && error.stack || error) }));
app.on('window-all-closed', () => {});
