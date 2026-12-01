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

// Only the 30 s launch delay is shortened; everything else runs as shipped.
const realSetTimeout = global.setTimeout;
global.setTimeout = (callback, ms, ...args) => realSetTimeout(callback, ms === 30000 ? 1500 : ms, ...args);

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
    if (text.endsWith('\n')) {
      const mode = fs.statSync(file).mode & 0o777;
      const listening = ipcMain.listenerCount('memory-diagnostics-heap');
      stop();
      finish({
        ok: true, record: JSON.parse(text), mode, listening,
        listeningAfterStop: ipcMain.listenerCount('memory-diagnostics-heap') + ipcMain.listenerCount('memory-diagnostics-views'),
      });
    } else if (Date.now() - started > 15000) finish({ ok: false, error: 'timeout' });
    else realSetTimeout(poll, 50);
  };
  poll();
});
app.on('window-all-closed', () => {});
