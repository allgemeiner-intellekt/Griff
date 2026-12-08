// Running a command by id from the launcher, a hotkey, a deep link, or a widget.
import { dialog, nativeImage, shell } from 'electron';
import * as path from 'path';
import { isRetiredSystemCommand } from '../shared/retired-commands';
import { executeCommand, getAvailableCommands, invalidateCache, refreshCommandsNow } from './commands';
import { clearWindowState, loadSettings, type AppSettings } from './settings-store';
import { createScriptCommandTemplate, getScriptCommandBySlug, getSuperCmdScriptCommandsDirectory, invalidateScriptCommandsCache } from './script-command-runner';
import { exportSnippetsToFile, importSnippetsFromFile } from './snippet-store';
import { getQuickLinkByCommandId, getQuickLinkById, isQuickLinkCommandId, resolveQuickLinkUrlTemplate } from './quicklink-store';
import { parseCommandDeepLink } from './app-deeplinks';
import { execFileAsync, osascript } from './proc';
import { showStatus } from './status-hud';
import {
  applyLauncherBounds, dispatchRendererCustomEvent, hidePromptWindow, hideWindow, isPromptVisible, L,
  openLauncherAndRunSystemCommand, scheduleFocusRestore, showPromptWindow, showWindow,
} from './launcher';
import { openCanvasWindow, openNotesWindow, openSettingsWindow } from './app-windows';
import { captureWindowManagementTarget, isFineTuneCommand, isLayoutCommand, isPresetCommand, isWindowManagementCommand, normalizeRect, runWindowCommand, wmTarget } from './window-management';
import { captureFrontmostAppContext, cloneFrontmostApp, frontmost, getSelectedText, recentSelection, rememberSelection, selection } from './text-input';

export type CommandSource = 'launcher' | 'hotkey' | 'widget';

export function invalidateAndRefreshCommands(): void {
  invalidateCache();
  void refreshCommandsNow().catch((error) => console.warn('[Commands] Mutation refresh failed:', error));
}

/** The cursor prompt needs AI and the LLM turned on. */
export const isHiddenByAISettings = (commandId: string, settings: AppSettings = loadSettings()) =>
  commandId === 'system-cursor-prompt' && (settings.ai?.enabled === false || settings.ai?.llmEnabled === false);

async function closeAllRegularApps(): Promise<void> {
  await osascript(`use framework "AppKit"
set protectedBundleIds to {"com.apple.finder"}
repeat with runningApp in current application's NSWorkspace's sharedWorkspace()'s runningApplications()
  try
    if (runningApp's activationPolicy() as integer) is 0 and (runningApp's processIdentifier() as integer) is not ${process.pid} then
      set bundleIdValue to runningApp's bundleIdentifier()
      if bundleIdValue is missing value then set bundleIdValue to ""
      if protectedBundleIds does not contain (bundleIdValue as text) then runningApp's terminate()
    end if
  end try
end repeat`);
}

const POWER_ACTIONS: Record<string, { run: () => Promise<unknown>; confirm?: string }> = {
  'system-sleep': { run: () => execFileAsync('/usr/bin/pmset', ['sleepnow']) },
  'system-lock-screen': { run: () => osascript('tell application "System Events" to keystroke "q" using {command down, control down}') },
  'system-toggle-appearance': { run: () => osascript('tell app "System Events" to tell appearance preferences to set dark mode to not dark mode') },
  'system-restart': { run: () => osascript('tell application "Finder" to restart'), confirm: 'Your Mac will restart. Make sure to save your work first.' },
  'system-logout': { run: () => osascript('tell application "Finder" to log out'), confirm: 'You will be logged out of your current session.' },
  'system-shutdown': { run: () => osascript('tell application "Finder" to shut down'), confirm: 'Your Mac will shut down. Make sure to save your work first.' },
  'system-close-all-apps': { run: closeAllRegularApps, confirm: 'This will ask all currently running apps to quit. Finder and Griff stay open.' },
};

async function confirmAction(commandId: string, detail: string, source: CommandSource): Promise<boolean> {
  const command = (await getAvailableCommands()).find((item) => item.id === commandId);
  const title = String(command?.title || '').trim() || (commandId === 'system-close-all-apps' ? 'Quit All Apps' : commandId);
  let icon: Electron.NativeImage | undefined;
  try {
    const image = command?.iconDataUrl ? nativeImage.createFromDataURL(command.iconDataUrl) : null;
    if (image && !image.isEmpty()) icon = image.resize({ width: 64, height: 64 });
  } catch {}
  const options: Electron.MessageBoxOptions = { type: 'question', buttons: [title, 'Cancel'], defaultId: 0, cancelId: 1, noLink: true, title, message: `${title}?`, detail, icon };
  const parent = source === 'launcher' && L.main && !L.main.isDestroyed() ? L.main : null;
  const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
  return response === 0;
}

const SETTINGS_COMMANDS: Record<string, () => void> = {
  'system-open-settings': () => openSettingsWindow(),
  'system-open-ai-settings': () => openSettingsWindow({ tab: 'ai' }),
  'system-open-extensions-settings': () => openSettingsWindow({ tab: 'extensions' }),
  'system-create-note': () => openNotesWindow('create'),
  'system-create-canvas': () => openCanvasWindow('create'),
  'system-reset-launcher-position': () => {
    clearWindowState();
    applyLauncherBounds('default');
  },
};

const LAUNCHER_VIEWS = new Set([
  'system-clipboard-manager', 'system-search-snippets', 'system-create-snippet', 'system-search-notes', 'system-search-canvases',
  'system-search-quicklinks', 'system-create-quicklink', 'system-search-files', 'system-search-open-tabs', 'system-search-bookmarks',
  'system-search-history', 'system-my-schedule', 'system-menu-item-search', 'system-camera', 'system-search-web',
]);

export async function openQuickLink(id: string, dynamicValues?: Record<string, string>): Promise<boolean> {
  const quickLink = getQuickLinkById(String(id || '').trim());
  if (!quickLink) return void console.warn(`[QuickLinks] Quick link not found: ${id}`), false;
  const target = resolveQuickLinkUrlTemplate(quickLink.urlTemplate, dynamicValues);
  if (!target) return void console.warn(`[QuickLinks] Resolved URL is empty for: ${quickLink.name}`), false;
  return openTarget(target, quickLink.applicationName);
}

/**
 * Open a URL or path, optionally with a named application. Fire-and-forget:
 * awaiting LaunchServices would keep the launcher visible for 1-3 s.
 */
export function openTarget(target: string, application?: string): boolean {
  const raw = String(target || '').trim();
  if (!raw) return false;
  let resolved = raw;
  if (raw.startsWith('file://')) try { resolved = decodeURIComponent(new URL(raw).pathname); } catch {}
  else if (raw === '~' || raw.startsWith('~/')) resolved = path.join(require('os').homedir(), raw.slice(2));
  if (application?.trim()) {
    const { spawn } = require('child_process');
    const proc = spawn('/usr/bin/open', ['-a', application.trim(), path.isAbsolute(resolved) ? resolved : raw], { detached: true, stdio: 'ignore' });
    proc.on('error', (error: Error) => console.error(`Failed to open target with ${application}: ${raw}`, error));
    proc.unref();
  } else if (path.isAbsolute(resolved)) {
    shell.openPath(resolved).then((error) => error && console.error(`Failed to open path: ${resolved}`, error), () => {});
  } else {
    const encoded = raw.includes(' ') ? encodeURI(raw) : raw;
    shell.openExternal(encoded).catch((error) => (encoded !== raw ? shell.openExternal(raw) : Promise.reject(error)))
      .catch((error) => console.error(`Failed to open URL: ${raw}`, error));
  }
  return true;
}

/** griff://script-commands/<slug> and griff://commands/<id> (plus legacy schemes). */
export async function launchCommandDeepLink(url: string): Promise<boolean> {
  const link = parseCommandDeepLink(url);
  if (!link) return void console.warn(`Unsupported command deep link: ${url}`), false;
  try {
    if (link.type === 'scriptCommand') {
      const script = getScriptCommandBySlug(link.commandName);
      if (!script) return void console.warn(`Script command deeplink target not found: ${link.commandName}`), false;
      await showWindow();
      return await dispatchRendererCustomEvent('sc-run-script-command', { commandId: script.id, arguments: link.arguments || [], source: 'deeplink' });
    }
    if (!(await getAvailableCommands()).some((command) => command.id === link.commandId)) {
      return void console.warn(`Command deeplink target not found: ${link.commandId}`), false;
    }
    return await runCommandById(link.commandId, 'launcher');
  } catch (error) {
    console.error(`Failed to launch command deeplink: ${url}`, error);
    return false;
  }
}

async function openCursorPrompt(source: CommandSource): Promise<boolean> {
  captureFrontmostAppContext();
  // From a hotkey the original app is still frontmost; from the launcher the
  // launcher is, so rely on the snapshot taken when it opened.
  const selectionPromise = source === 'launcher' ? Promise.resolve('') : getSelectedText({ allowClipboardFallback: false });
  if (L.visible) hideWindow();
  if (isPromptVisible()) {
    hidePromptWindow();
    return true;
  }
  const selected = String((await selectionPromise) || recentSelection() || selection.lastCursorPrompt || '');
  if (selected.trim()) rememberSelection(selected);
  showPromptWindow();
  return true;
}

async function runWindowPreset(commandId: string, source: CommandSource): Promise<boolean> {
  const preserveFocus = source === 'launcher' || L.visible;
  if (source === 'hotkey' || !L.visible) {
    captureFrontmostAppContext();
    await captureWindowManagementTarget();
  }
  // From the open launcher, target what the user was in when it opened.
  const fromLauncher = source === 'launcher' && L.visible;
  const app = (fromLauncher && cloneFrontmostApp(L.entry.app)) || cloneFrontmostApp(frontmost.last);
  const windowId = (fromLauncher && L.entry.windowId) || wmTarget.windowId || null;
  const workArea = normalizeRect(fromLauncher ? L.entry.workArea ?? wmTarget.workArea : wmTarget.workArea);
  if (fromLauncher) Object.assign(wmTarget, { windowId, workArea });
  if (app) frontmost.last = app;
  const hint = app?.bundleId || app?.path || windowId || workArea
    ? { bundleId: app?.bundleId || '', appPath: app?.path || '', windowId: windowId || '', workArea } : undefined;
  const ok = await runWindowCommand(commandId, { preferNative: isLayoutCommand(commandId) || !L.visible || !!hint, hint });
  if (!ok) {
    // The panel shows its own status; elsewhere this is a no-view command.
    if (source !== 'widget') void showStatus('error', 'Window action failed. Check Accessibility permission.');
    return false;
  }
  if (source === 'launcher') setTimeout(hideWindow, 25);
  if (preserveFocus) scheduleFocusRestore();
  return true;
}

let lastPresetHotkeyAt = 0;

export async function runCommandById(commandId: string, source: CommandSource = 'launcher'): Promise<boolean> {
  if (isRetiredSystemCommand(commandId) || isHiddenByAISettings(commandId)) return false;
  // Coalesce auto-repeat from a held window-preset hotkey.
  if (source === 'hotkey' && isPresetCommand(commandId)) {
    if (Date.now() - lastPresetHotkeyAt < 18) return true;
    lastPresetHotkeyAt = Date.now();
  }
  const hideIfLauncher = (delay = 0) => {
    if (source !== 'launcher') return;
    if (delay) setTimeout(hideWindow, delay);
    else hideWindow();
  };

  if (commandId === 'system-cursor-prompt') return openCursorPrompt(source);
  if (SETTINGS_COMMANDS[commandId]) {
    SETTINGS_COMMANDS[commandId]();
    hideIfLauncher();
    return true;
  }
  const power = POWER_ACTIONS[commandId];
  if (power) {
    try {
      if (power.confirm && !(await confirmAction(commandId, power.confirm, source))) return false;
      hideIfLauncher();
      await power.run();
      return true;
    } catch (error) {
      console.error(`Failed to run ${commandId}:`, error);
      return false;
    }
  }
  if (LAUNCHER_VIEWS.has(commandId)) return openLauncherAndRunSystemCommand(commandId, { showWindow: true, mode: 'default' });
  if (commandId === 'system-open-onboarding') return openLauncherAndRunSystemCommand(commandId, { showWindow: true, mode: 'onboarding' });
  if (isLayoutCommand(commandId) || isFineTuneCommand(commandId)) return runWindowPreset(commandId, source);
  if (isWindowManagementCommand(commandId)) {
    // Only the panel keeps focus in Griff: the detached window manager closes on blur.
    return openLauncherAndRunSystemCommand(commandId, { showWindow: false, mode: L.mode, preserveFocusWhenHidden: commandId !== 'system-window-management' });
  }
  // No view to show a failure in: say it through the status HUD.
  const failed = (error: unknown) => { void showStatus('error', String((error as any)?.message || error)); return true; };
  if (commandId === 'system-import-snippets') return importSnippetsFromFile(L.main || undefined).then((result) => (result.error ? failed(result.error) : true));
  if (commandId === 'system-export-snippets') return exportSnippetsToFile(L.main || undefined).then(() => true, failed);
  if (commandId === 'system-create-script-command' || commandId === 'system-open-script-commands') {
    try {
      if (commandId === 'system-create-script-command') {
        const created = createScriptCommandTemplate();
        invalidateScriptCommandsCache();
        invalidateAndRefreshCommands();
        void shell.openPath(created.scriptPath).catch(() => {});
      } else {
        void shell.openPath(getSuperCmdScriptCommandsDirectory()).catch((error) => console.error('Failed to open script command directory:', error));
      }
      hideIfLauncher(50);
      return true;
    } catch (error) {
      console.error(`[ScriptCommand] ${commandId} failed:`, error);
      return false;
    }
  }
  if (isQuickLinkCommandId(commandId)) {
    const quickLink = getQuickLinkByCommandId(commandId);
    const opened = quickLink ? await openQuickLink(quickLink.id) : (console.warn(`[QuickLinks] Command not found: ${commandId}`), false);
    if (opened) hideIfLauncher(50);
    return opened;
  }
  const command = (await getAvailableCommands()).find((item) => item.id === commandId);
  if (command?.category === 'script') {
    try {
      await showWindow();
      return await dispatchRendererCustomEvent('sc-run-script-command', { commandId: command.id, arguments: [] });
    } catch (error) {
      console.error(`Failed to launch script command via hotkey: ${commandId}`, error);
      return false;
    }
  }
  // Hide up front so the launcher feels instant even if a path is slow.
  hideIfLauncher(50);
  return executeCommand(commandId);
}
