// Onboarding permissions: Accessibility, Input Monitoring, and Home folder access.
import { app, dialog, systemPreferences } from 'electron';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { loadSettings, saveSettings } from './settings-store';
import { rebuildFileSearchIndex, startFileSearchIndexing } from './file-search-index';
import { nativeBinary } from './native-binary';
import { runHelper, lastJsonLine } from './proc';
import { L } from './launcher';

type Target = 'accessibility' | 'input-monitoring' | 'home-folder';
type Result = {
  granted: boolean;
  requested: boolean;
  mode: 'prompted' | 'already-granted' | 'manual';
  status?: 'granted' | 'denied' | 'restricted' | 'not-determined' | 'unknown';
  canPrompt?: boolean;
  error?: string;
};

const GRANTED: Result = { granted: true, requested: false, mode: 'already-granted', status: 'granted', canPrompt: false };

async function checkInputMonitoring(): Promise<boolean> {
  if (process.platform !== 'darwin') return true;
  const binary = nativeBinary('input-monitoring-request');
  if (!binary) return false;
  const { stdout } = await runHelper(binary, ['--check'], { timeout: 1400 });
  return lastJsonLine(stdout)?.granted === true;
}

/** Folders under Home that reading fails for with a permission error. */
async function deniedHomeFolders(): Promise<string[]> {
  if (process.platform !== 'darwin') return [];
  const home = app.getPath('home');
  const targets = [home, ...['Desktop', 'Documents', 'Downloads'].map((name) => path.join(home, name)).filter(fs.existsSync)];
  const denied: string[] = [];
  for (const target of targets) {
    try {
      await fs.promises.readdir(target);
    } catch (error: any) {
      if (/^(EACCES|EPERM)$/i.test(String(error?.code))) denied.push(target);
    }
  }
  return denied;
}

function enableProtectedRoots(): void {
  saveSettings({ fileSearchProtectedRootsEnabled: true });
  startFileSearchIndexing({ homeDir: app.getPath('home'), includeProtectedHomeRoots: true });
}

async function requestHomeFolder(): Promise<Result> {
  if (!(await deniedHomeFolders()).length) {
    enableProtectedRoots();
    return GRANTED;
  }
  // Choosing the Home folder in an open panel grants access to it.
  const home = app.getPath('home');
  let requested = false;
  let error: string | undefined;
  try {
    const parent = L.main && !L.main.isDestroyed() ? L.main : undefined;
    const options: Electron.OpenDialogOptions = {
      title: 'Allow Home Folder Access', message: 'Select your Home folder to let Griff index files for Search Files.',
      defaultPath: home, buttonLabel: 'Select Home Folder', properties: ['openDirectory', 'dontAddToRecent'],
    };
    const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
    requested = !result.canceled && result.filePaths.length > 0;
    if (requested && path.resolve(result.filePaths[0]) !== path.resolve(home)) error = 'Please select your Home folder to grant file search access.';
  } catch (err: any) {
    error = String(err?.message || err || 'Failed to request Home folder access.');
  }
  const denied = await deniedHomeFolders();
  if (!denied.length) {
    enableProtectedRoots();
    void rebuildFileSearchIndex('home-folder-permission').catch(() => {});
    return { ...GRANTED, requested, mode: requested ? 'prompted' : 'already-granted' };
  }
  const blocked = denied.slice(0, 3).map((p) => (p === home ? '~' : p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p)).join(', ');
  return {
    granted: false, requested, mode: requested ? 'prompted' : 'manual', status: 'not-determined', canPrompt: true,
    error: error || `${blocked ? `Blocked folders: ${blocked}. ` : ''}Allow Griff in System Settings -> Privacy & Security -> Files and Folders, then request again.`,
  };
}

export async function requestPermission(target: Target): Promise<Result> {
  if (process.platform !== 'darwin') {
    if (target !== 'home-folder') return { granted: false, requested: false, mode: 'manual' };
    enableProtectedRoots();
    return GRANTED;
  }
  if (target === 'home-folder') return requestHomeFolder();
  if (target === 'accessibility') {
    try {
      if (systemPreferences.isTrustedAccessibilityClient(false)) return { granted: true, requested: true, mode: 'already-granted' };
      return { granted: systemPreferences.isTrustedAccessibilityClient(true), requested: true, mode: 'prompted' };
    } catch {
      return { granted: false, requested: true, mode: 'prompted' };
    }
  }
  if (await checkInputMonitoring()) return GRANTED;
  // Running the helper adds Griff to the Input Monitoring list so the user can
  // enable it; it exits on its own.
  const binary = nativeBinary('input-monitoring-request');
  if (binary) try { spawn(binary, [], { stdio: 'ignore', detached: true }).unref(); } catch {}
  return {
    granted: false, requested: !!binary, mode: 'manual', status: 'not-determined', canPrompt: true,
    error: binary ? undefined : 'Could not prepare Input Monitoring helper. Open System Settings -> Privacy & Security -> Input Monitoring and add Griff manually.',
  };
}

/** Current statuses, without triggering any dialog. */
export async function checkPermissions(): Promise<Record<string, boolean>> {
  if (process.platform !== 'darwin') return {};
  const statuses: Record<string, boolean> = { 'home-folder': !!loadSettings().fileSearchProtectedRootsEnabled };
  try { statuses.accessibility = systemPreferences.isTrustedAccessibilityClient(false); } catch {}
  try { statuses['input-monitoring'] = await checkInputMonitoring(); } catch {}
  return statuses;
}
