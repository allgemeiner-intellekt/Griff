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

app.whenReady().then(() => {
  let win = null;
  const stop = startElectronMemoryDiagnostics({ getLauncherWindow: () => win, getNativeHelpers: () => null });
  win = new BrowserWindow({
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, backgroundThrottling: false, preload },
  });
  win.loadURL('data:text/html,' + encodeURIComponent(
    '<script>window.electron.reportMemoryDiagnosticsViews(["extension"])</script>'));
  const file = path.join(app.getPath('userData'), 'diagnostics', 'memory.jsonl');
  const started = Date.now();
  const poll = () => {
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch {}
    const lines = text.split('\n').filter(Boolean);
    if (text.endsWith('\n') && lines.length === 1 && monotonicOffset === 0) {
      // Navigate to a server that never responds: the old document is being
      // replaced and no new preload can report.
      const hung = require('http').createServer(() => {});
      hung.listen(0, '127.0.0.1', () => {
        win.webContents.once('did-start-navigation', () => { monotonicOffset = 20 * 60000; });
        win.loadURL(`http://127.0.0.1:${hung.address().port}/`).catch(() => {});
      });
      monotonicOffset = 1;
    }
    if (text.endsWith('\n') && lines.length >= 2) {
      const mode = fs.statSync(file).mode & 0o777;
      const listening = ipcMain.listenerCount('memory-diagnostics-heap');
      stop();
      const { views, viewMountedWhileHidden } = JSON.parse(lines[1]).launcher;
      finish({
        ok: true, record: JSON.parse(lines[0]), afterReload: { views, viewMountedWhileHidden }, mode, listening,
        listeningAfterStop: ipcMain.listenerCount('memory-diagnostics-heap') + ipcMain.listenerCount('memory-diagnostics-views'),
      });
    } else if (Date.now() - started > 15000) finish({ ok: false, error: 'timeout' });
    else realSetTimeout(poll, 50);
  };
  poll();
});
app.on('window-all-closed', () => {});
