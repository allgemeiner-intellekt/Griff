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
  const stop = startElectronMemoryDiagnostics({ getLauncherWindow: () => win, getNativeHelpers: () => null });
  const page = (view) => 'data:text/html,' + encodeURIComponent(
    `<script>window.electron.setMemoryDiagnosticsViews(["${view}"])</script>`);
  win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false, preload },
  });
  const contents = win.webContents;
  // Resolves just before the renderer blocks.
  const wedge = () => new Promise((resolve) => {
    ipcMain.once('wedging', resolve);
    contents.executeJavaScript(
      "setTimeout(() => { require('electron').ipcRenderer.send('wedging'); for (;;); }, 0); 1").catch(() => {});
  });
  const records = {};

  await win.loadURL(page('script-output'));
  records.loaded = await nextSample();
  await contents.executeJavaScript("window.electron.setMemoryDiagnosticsViews(['x'.repeat(1e6)])");
  records.oversized = await nextSample();
  await win.loadURL(page('clipboard'));
  records.reloaded = await nextSample();
  await wedge();
  records.wedged = await nextSample();

  const send = contents.send.bind(contents);
  contents.send = (channel, ...args) => {
    send(channel, ...args);
    if (channel === 'memory-diagnostics-request') setImmediate(() => contents.forcefullyCrashRenderer());
  };
  records.crashedDuringSample = await nextSample();
  contents.send = send;
  await sleep(500);
  await win.loadURL(page('clipboard'));
  records.afterCrash = await nextSample();

  const mode = fs.statSync(file).mode & 0o777;
  const listening = ipcMain.listenerCount('memory-diagnostics-answer');
  stop();
  finish({
    ok: true, records, mode, listening,
    listeningAfterStop: ipcMain.listenerCount('memory-diagnostics-answer'),
  });
}

app.on('window-all-closed', () => {});
app.whenReady().then(run).catch((error) => finish({ ok: false, error: String(error && error.stack) }));
