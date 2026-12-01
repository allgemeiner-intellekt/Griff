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

// The launch delay and check interval are shortened; the rest runs as shipped.
const realSetTimeout = global.setTimeout;
global.setTimeout = (callback, ms, ...args) => realSetTimeout(callback, ms === 30000 ? 1500 : ms === 60000 ? 300 : ms, ...args);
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
let count = 0;
async function nextSample() {
  if (count > 0) monotonicOffset += 20 * 60000;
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
  const navigate = async (name) => {
    const navigating = new Promise((resolve) => contents.once('did-start-navigation', resolve));
    win.loadURL(url(name)).catch(() => {});
    await navigating;
    await sleep(200);
  };
  const records = {};

  await win.loadURL(url('page'));
  records.loaded = await nextSample();
  await navigate('hang');
  records.hungNavigation = await nextSample();
  contents.stop();
  await navigate('204');
  records.noContent = await nextSample();
  await win.loadURL(url('page'));
  records.reloaded = await nextSample();
  contents.executeJavaScript('setTimeout(() => { for (;;); }, 0); 1').catch(() => {});
  await sleep(300);
  records.wedged = await nextSample();
  await navigate('hang');
  records.wedgedNavigation = await nextSample();

  // Crash while a request is outstanding: the renderer is still wedged.
  const send = contents.send.bind(contents);
  let crashedAt = 0;
  contents.send = (channel, ...args) => {
    send(channel, ...args);
    if (channel === 'memory-diagnostics-heap-request') {
      realSetTimeout(() => { crashedAt = Date.now(); contents.forcefullyCrashRenderer(); }, 100);
    }
  };
  records.crashed = await nextSample();
  const crashSettledMs = Date.now() - crashedAt;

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
