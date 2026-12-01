// Runs the production memory adapter and the production preload in real Electron
// with a hidden, launcher-like window, and prints the recorded sample.
const { app, BrowserWindow, ipcMain } = require('electron');
const esbuild = require('esbuild');
const fs = require('fs');
const os = require('os');
const path = require('path');

const root = path.join(__dirname, '..', '..');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-memory-live-'));
const bundle = (entry, out) => {
  const outfile = path.join(temp, out);
  esbuild.buildSync({
    entryPoints: [path.join(root, entry)], outfile,
    bundle: true, platform: 'node', format: 'cjs', external: ['electron'],
  });
  return outfile;
};
const { startElectronMemoryDiagnostics } = require(bundle('src/main/memory-diagnostics-electron.ts', 'adapter.cjs'));
const preload = bundle('src/main/preload.ts', 'preload.cjs');

// The first sample is released by the harness and the check interval is shortened;
// the rest runs as shipped.
const realSetTimeout = global.setTimeout;
let releaseFirstSample = null;
global.setTimeout = (callback, ms, ...args) => {
  if (ms === 30000) {
    releaseFirstSample = callback;
    return realSetTimeout(() => {}, 0);
  }
  return realSetTimeout(callback, ms === 60000 ? 300 : ms, ...args);
};
// Lets the harness make the steady interval elapse at once.
let monotonicOffset = 0;
const realNow = performance.now.bind(performance);
performance.now = () => realNow() + monotonicOffset;

app.setPath('userData', path.join(temp, 'user data'));
app.disableHardwareAcceleration();

function finish(result) {
  process.stdout.write(`RESULT ${JSON.stringify(result)}\n`);
  try { fs.rmSync(temp, { recursive: true, force: true }); } catch {}
  realSetTimeout(() => app.exit(0), 50);
}

const sleep = (ms) => new Promise((resolve) => realSetTimeout(resolve, ms));
const file = path.join(app.getPath('userData'), 'diagnostics', 'memory.jsonl');
const readLines = () => {
  try { return fs.readFileSync(file, 'utf8').split('\n').slice(0, -1).filter(Boolean); } catch { return []; }
};
// Resolves once main has handled a message; the adapter's listener runs first.
const ipcMessage = (channel, matches = () => true) => new Promise((resolve) => {
  const listener = (_event, ...args) => {
    if (!matches(...args)) return;
    ipcMain.off(channel, listener);
    resolve();
  };
  ipcMain.on(channel, listener);
});
let count = 0;
async function nextSample() {
  if (count > 0) monotonicOffset += 20 * 60000;
  else releaseFirstSample();
  for (let waited = 0; waited < 8000; waited += 20) {
    const lines = readLines();
    if (lines.length > count) return JSON.parse(lines[count++]);
    await sleep(20);
  }
  throw new Error(`no sample ${count}`);
}

async function run() {
  let win = null;
  let loads = 0;
  const stop = startElectronMemoryDiagnostics({ getLauncherWindow: () => win, getNativeHelpers: () => null });
  const server = require('http').createServer((request, response) => {
    if (request.url === '/hang') return;
    if (request.url === '/204') { response.writeHead(204); response.end(); return; }
    if (request.url !== '/page') { response.writeHead(404); response.end(); return; }
    const view = loads++ === 0 ? 'extension' : 'clipboard';
    response.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
    response.end(`<script>window.electron.reportMemoryDiagnosticsViews(["${view}"])</script>`);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = (name) => `http://127.0.0.1:${server.address().port}/${name}`;
  win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false, preload },
  });
  const contents = win.webContents;
  const loadPage = async (view) => {
    const reported = ipcMessage('memory-diagnostics-views', (views) => views[0] === view);
    await Promise.all([reported, win.loadURL(url('page'))]);
  };
  const startHungNavigation = () => new Promise((resolve) => {
    contents.once('did-start-navigation', resolve);
    win.loadURL(url('hang')).catch(() => {});
  });
  const wedge = async () => {
    const wedging = ipcMessage('wedging');
    contents.executeJavaScript(
      "setTimeout(() => { require('electron').ipcRenderer.send('wedging'); for (;;); }, 0); 1").catch(() => {});
    await wedging;
  };
  const send = contents.send.bind(contents);
  const onceAsked = (action) => {
    contents.send = (channel, ...args) => {
      send(channel, ...args);
      if (channel !== 'memory-diagnostics-heap-request') return;
      contents.send = send;
      setImmediate(action);
    };
  };
  const records = {};

  await loadPage('extension');
  records.loaded = await nextSample();
  const retained = ipcMessage('memory-diagnostics-heap', (_id, _heap, views) => views.length === 0);
  const rejected = ipcMessage('memory-diagnostics-views', (views) => views.length === 0);
  await contents.executeJavaScript("window.electron.reportMemoryDiagnosticsViews(['x'.repeat(1e6)])");
  await rejected;
  records.oversized = await nextSample();
  await retained;
  const restored = ipcMessage('memory-diagnostics-views', (views) => views[0] === 'extension');
  await contents.executeJavaScript('window.electron.reportMemoryDiagnosticsViews(["extension"])');
  await restored;
  await startHungNavigation();
  records.hungNavigation = await nextSample();
  contents.stop();
  // Rejects once the attempt has ended without replacing the document.
  const noContent = await win.loadURL(url('204')).then(() => 'loaded', () => 'rejected');
  if (noContent !== 'rejected') throw new Error('204 replaced the document');
  records.noContent = await nextSample();
  await loadPage('clipboard');
  records.reloaded = await nextSample();
  await wedge();
  records.wedged = await nextSample();

  let crashedAt = 0;
  onceAsked(() => { crashedAt = Date.now(); contents.forcefullyCrashRenderer(); });
  records.crashedDuringSample = await nextSample();
  const crashSettledMs = Date.now() - crashedAt;
  await sleep(500);

  await loadPage('clipboard');
  await wedge();
  onceAsked(() => { void startHungNavigation(); });
  records.navigatedDuringSample = await nextSample();

  const mode = fs.statSync(file).mode & 0o777;
  const listening = ipcMain.listenerCount('memory-diagnostics-heap');
  stop();
  finish({
    ok: true, records, crashSettledMs, mode, listening,
    listeningAfterStop: ipcMain.listenerCount('memory-diagnostics-heap') + ipcMain.listenerCount('memory-diagnostics-views'),
  });
}

app.on('window-all-closed', () => {});
app.whenReady().then(run).catch((error) => finish({ ok: false, error: String(error && error.stack) }));
