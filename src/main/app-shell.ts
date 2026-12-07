// App-level integration: menu bar icon, login item, application menu, custom
// protocols, app icons, and watching for installed apps.
import { app, Menu, nativeImage, net, protocol, Tray } from 'electron';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL } from 'url';
import { createAppTray, type AppTray } from './app-icon';
import { getSearchApplicationsScope, loadSettings } from './settings-store';
import { invalidateCache, refreshCommandsNow } from './commands';
import { clipboardSessions, openLauncherFromUserEntry } from './launcher';
import { openSettingsWindow } from './app-windows';

let tray: AppTray | null = null;

/** Create or destroy the menu bar icon to match "Show menu bar icon". */
export function syncAppTray(): void {
  const show = loadSettings().showMenuBarIcon !== false;
  if (show && !tray) {
    try {
      tray = createAppTray({
        electron: { app, nativeImage, Tray, Menu }, resourcesPath: process.resourcesPath || '', platform: process.platform,
        showMenuBarIcon: show, onOpen: () => void openLauncherFromUserEntry(), onQuit: () => app.quit(),
      });
    } catch (error) {
      console.error('[Tray] Failed to create the menu bar icon:', error);
    }
  } else if (!show && tray) {
    destroyAppTray();
  }
}

export function destroyAppTray(): void {
  try { tray?.destroy(); } catch {}
  tray = null;
}

export function applyOpenAtLogin(enabled: boolean): boolean {
  try {
    app.setLoginItemSettings({ openAtLogin: enabled, openAsHidden: true });
    return true;
  } catch (error) {
    console.warn('[LoginItems] Failed to update open-at-login:', error);
    return false;
  }
}

/** An .app bundle's icon as a PNG data URL, read from its .icns file. */
export function resolveAppIconDataUrl(appPath: string, size = 32): string | null {
  if (!appPath) return null;
  const tmp = path.join(os.tmpdir(), `sc-icon-${process.pid}-${Date.now()}.png`);
  try {
    let icon = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIconFile', path.join(appPath, 'Contents', 'Info.plist')], { encoding: 'utf-8', timeout: 3000 }).trim();
    if (!icon) return null;
    if (!icon.endsWith('.icns')) icon += '.icns';
    const icns = path.join(appPath, 'Contents', 'Resources', icon);
    if (!fs.existsSync(icns)) return null;
    execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '-z', String(size * 2), String(size * 2), icns, '--out', tmp], { timeout: 5000 });
    return `data:image/png;base64,${fs.readFileSync(tmp).toString('base64')}`;
  } catch {
    return null;
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

// ─── Installed apps ──────────────────────────────────────────────────

let watchers: fs.FSWatcher[] = [];
let refreshTimer: NodeJS.Timeout | null = null;

export function startInstalledAppsWatchers(): void {
  for (const dir of getSearchApplicationsScope()) {
    if (!dir || !fs.existsSync(dir)) continue;
    try {
      // Only top-level .app bundles appearing or disappearing matter; null
      // names (spurious FSEvents) and writes inside bundles do not.
      const watcher = fs.watch(dir, { persistent: false }, (_type, filename) => {
        if (!String(filename || '').toLowerCase().endsWith('.app')) return;
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => {
          refreshTimer = null;
          invalidateCache();
          void refreshCommandsNow().catch((error) => console.warn('[Commands] App change refresh failed:', error));
        }, 1200);
      });
      watcher.on('error', (error) => console.warn(`[Commands] App watcher error on ${dir}:`, error));
      watchers.push(watcher);
    } catch (error) {
      console.warn(`[Commands] Failed to watch ${dir}:`, error);
    }
  }
}

export function stopInstalledAppsWatchers(): void {
  for (const watcher of watchers) try { watcher.close(); } catch {}
  watchers = [];
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = null;
}

// ─── Menu and protocols ──────────────────────────────────────────────

/**
 * Only essential Edit commands: Electron's default menu would grab shortcuts
 * (⌘D, ⌘T, ...) before the renderer's key handlers see them.
 */
export function setApplicationMenu(): void {
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      label: app.name,
      submenu: [
        { role: 'about' }, { type: 'separator' },
        { label: 'Preferences...', accelerator: 'Cmd+,', click: () => openSettingsWindow() },
        { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' },
      ],
    },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
  ]));
}

const SCHEME_PRIVILEGES = { standard: true, secure: true, corsEnabled: true, bypassCSP: true, supportFetchAPI: true, stream: true };

/** Must run before app ready. */
export function registerSchemes(): void {
  protocol.registerSchemesAsPrivileged([{ scheme: 'sc-asset', privileges: SCHEME_PRIVILEGES }, { scheme: 'sc-clipboard', privileges: SCHEME_PRIVILEGES }]);
}

const MIME: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.png': 'image/png' };

export function handleProtocols(): void {
  // sc-asset://canvas-lib/<file>: the downloaded Excalidraw bundle.
  protocol.handle('sc-asset', (request) => {
    try {
      const url = new URL(request.url);
      const rel = decodeURIComponent(url.pathname || '').replace(/^\//, '');
      if (url.hostname !== 'canvas-lib') return new Response('Not Found', { status: 404 });
      if (!rel) return new Response('Bad Request', { status: 400 });
      const file = path.join(app.getPath('userData'), 'canvas-lib', rel);
      try {
        return new Response(fs.readFileSync(file), { headers: { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream' } });
      } catch {
        console.error('[sc-asset:canvas-lib] File not found:', file);
        return new Response('Not Found', { status: 404 });
      }
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
  });
  // sc-clipboard:// serves clipboard images and thumbnails to any origin
  // (the dev renderer on http://localhost cannot load file:// URLs).
  protocol.handle('sc-clipboard', (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname === 'thumbnail') {
        return clipboardSessions.thumbnail(decodeURIComponent(url.pathname.slice(1))).then((png) => png
          ? new Response(new Uint8Array(png), { headers: { 'content-type': 'image/png', 'cache-control': 'no-store' } })
          : new Response('Not Found', { status: 404 }));
      }
      const file = decodeURIComponent(url.pathname || '');
      return file ? net.fetch(pathToFileURL(file).toString()) : new Response('Bad Request', { status: 400 });
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
  });
}
