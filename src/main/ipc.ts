// IPC for the stores, settings, apps, clipboard, AI, and text insertion.
import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeImage, shell } from 'electron';
import { execFileSync, spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { pathToFileURL, fileURLToPath } from 'url';
import { isRemovedAIModel } from '../shared/ai-models';
import { recordRootSearchLaunchInState, type RootSearchRankingState } from '../shared/root-search-ranking-state';
import * as settingsStore from './settings-store';
import { loadSettings, saveSettings, type AppSettings, type RelocateMode } from './settings-store';
import { getAvailableCommands } from './commands';
import * as snippets from './snippet-store';
import * as notes from './notes-store';
import * as canvases from './canvas-store';
import * as quicklinks from './quicklink-store';
import * as aiChats from './ai-chat-store';
import { isAIAvailable, streamAI, streamAIChat } from './ai-provider';
import { executeScriptCommand, ensureSampleScriptCommand, invalidateScriptCommandsCache } from './script-command-runner';
import { executeRaycastConfigImport, previewRaycastConfigImport } from './raycast-config-import';
import * as clipboardManager from './clipboard-manager';
import { resolveClipboardItem } from './clipboard-history-query';
import { searchIndexedFiles, getFileSearchIndexStatus, rebuildFileSearchIndex, startFileSearchIndexing } from './file-search-index';
import { ensureCalendarAccess, getCalendarEvents } from './calendar-events';
import { scanAppRemnants } from './app-uninstaller';
import * as autoQuit from './auto-quit-manager';
import * as soulver from './soulver-calculator';
import { runAppleScript } from './applescript';
import { getNativeBinaryPath } from './native-binary';
import { isCommandDeepLink } from './app-deeplinks';
import { lastJsonLine, runHelper, sleep, execFileAsync, osascript } from './proc';
import { applyLiquidGlass, syncNativeLiquidGlassClass } from './glass';
import { refreshEmojiTriggerMonitor } from './emoji-picker';
import { globalShortcutStatus, registerGlobalShortcut, syncFnCommandWatchers, syncHyperKeyMonitor, updateCommandHotkey } from './hotkeys';
import { activateLastFrontmostApp, divertToPrompt, frontmost, getSelectedText, pasteText, recentSelection, refreshSnippetExpander, rememberSelection, replaceText, typeText } from './text-input';
import { installCanvasLib, openCanvasWindow, openNotesWindow, pending } from './app-windows';
import { invalidateAndRefreshCommands, isHiddenByAISettings, launchCommandDeepLink, openQuickLink, openTarget, runCommandById } from './system-commands';
import {
  broadcast, clipboardSessions, enterOverlayPolicy, getDialogParentWindow, hidePromptWindow, hideWindow, L,
  resetLauncherPosition, setLauncherMode, withDialog,
} from './launcher';
import { requestPermission, checkPermissions } from './permissions';
import { resolveAppIconDataUrl, applyOpenAtLogin, syncAppTray } from './app-shell';
import { showStatus, type StatusVariant } from './status-hud';

type Handler = (...args: any[]) => unknown;
/** Register handlers that do not need the IPC event. */
function handleAll(handlers: Record<string, Handler>): void {
  for (const [channel, fn] of Object.entries(handlers)) ipcMain.handle(channel, (_event, ...args) => fn(...args));
}
/** Handlers that open a dialog get the sender's window and keep the launcher open. */
function handleDialogs(handlers: Record<string, (parent: BrowserWindow | undefined, ...args: any[]) => Promise<unknown>>): void {
  for (const [channel, fn] of Object.entries(handlers)) {
    ipcMain.handle(channel, (event, ...args) => withDialog(() => fn(getDialogParentWindow(event), ...args)));
  }
}
/** Call `after` once `result` settles, then pass the result through. */
const then = <T>(result: T, after: () => void): T => (after(), result);

export const broadcastSettings = (settings: AppSettings) => broadcast('settings-updated', settings);

function applySettingsSideEffects(patch: Partial<AppSettings>, result: AppSettings): void {
  if (patch.showMenuBarIcon !== undefined) syncAppTray();
  if (patch.uiStyle !== undefined) {
    if (String(result.uiStyle || '').toLowerCase() === 'glassy') {
      for (const win of [L.main, L.prompt]) applyLiquidGlass(win, { cornerRadius: 16 });
      applyLiquidGlass(L.settings, { cornerRadius: 14 });
    } else {
      for (const win of BrowserWindow.getAllWindows()) syncNativeLiquidGlassClass(win, false);
    }
  }
  if (patch.commandAliases !== undefined) invalidateAndRefreshCommands();
  if (patch.scriptCommandFolders !== undefined) {
    invalidateScriptCommandsCache();
    invalidateAndRefreshCommands();
  }
  if (['emojiPickerEnabled', 'emojiPickerTriggerPrefix', 'disabledCommands', 'enabledCommands'].some((key) => key in patch)) refreshEmojiTriggerMonitor();
  if (patch.fileSearchProtectedRootsEnabled !== undefined) startFileSearchIndexing({ homeDir: app.getPath('home'), includeProtectedHomeRoots: !!result.fileSearchProtectedRootsEnabled });
  if (patch.openAtLogin !== undefined) applyOpenAtLogin(!!patch.openAtLogin);
  // Services deferred during onboarding (they can trigger permission dialogs).
  if (patch.hasSeenOnboarding === true) {
    enterOverlayPolicy();
    clipboardManager.startClipboardMonitor();
    clipboardManager.setClipboardAppBlacklist(result.clipboardAppBlacklist);
  }
  if (patch.hasSeenOnboarding === true || patch.ai?.enabled === true) syncFnCommandWatchers(result.commandHotkeys);
  if (patch.hyperKey !== undefined) syncHyperKeyMonitor();
  if (patch.clipboardHistoryRetentionDays !== undefined) clipboardManager.pruneClipboardHistoryOlderThan(result.clipboardHistoryRetentionDays);
  if (patch.clipboardAppBlacklist !== undefined) clipboardManager.setClipboardAppBlacklist(result.clipboardAppBlacklist);
}

function afterRaycastImport(result: any): any {
  if (result.canceled) return result;
  invalidateScriptCommandsCache();
  invalidateAndRefreshCommands();
  if (result.aiChats?.found > 0) broadcast('ai-chats-updated');
  broadcastSettings(loadSettings());
  return result;
}

async function runScriptCommand(payload: { commandId: string; arguments?: Record<string, any> }) {
  try {
    const commandId = String(payload?.commandId || '').trim();
    if (!commandId) return { success: false, error: 'commandId is required' };
    const executed = await executeScriptCommand(commandId, payload?.arguments && typeof payload.arguments === 'object' ? payload.arguments : {});
    if ('missingArguments' in executed) {
      return {
        success: false, needsArguments: true, commandId, mode: executed.command.mode, title: executed.command.title,
        argumentDefinitions: executed.command.arguments.map(({ name, required, type, placeholder, data }) => ({ name, required, type, placeholder, title: placeholder, data })),
        missingArguments: executed.missingArguments.map((arg) => arg.name),
      };
    }
    if (executed.mode === 'inline') {
      // Inline scripts show their output as the command subtitle.
      const metadata = { ...(loadSettings().commandMetadata || {}) } as Record<string, { subtitle?: string }>;
      const subtitle = executed.exitCode === 0 ? String(executed.firstLine || '').trim() : String(executed.lastLine || '').trim() || 'Script failed';
      if (subtitle) metadata[executed.commandId] = { subtitle };
      else delete metadata[executed.commandId];
      saveSettings({ commandMetadata: metadata });
      invalidateAndRefreshCommands();
    }
    return { success: executed.exitCode === 0, ...executed };
  } catch (error: any) {
    console.error('run-script-command error:', error);
    return { success: false, error: error?.message || 'Failed to run script command' };
  }
}

/**
 * Run a command for the renderer. PATH gets the usual tool locations: apps
 * launched from the Dock inherit a minimal PATH. Times out after 5 minutes.
 */
function execCommand(command: string, args: string[], options: { shell?: boolean | string; input?: string; env?: Record<string, string>; cwd?: string } = {}) {
  return new Promise<{ stdout: string; stderr: string; exitCode: number }>((resolve) => {
    let stdout = '';
    let stderr = '';
    try {
      let executable = command;
      if (command?.startsWith('/') && !fs.existsSync(command)) {
        // A missing absolute path: look the tool up by name.
        try {
          const found = execFileSync('/bin/zsh', ['-lc', `command -v -- ${JSON.stringify(path.basename(command))} 2>/dev/null || true`], { encoding: 'utf-8' }).trim();
          if (found && fs.existsSync(found)) executable = found;
        } catch {}
      }
      const extra = ['/opt/homebrew/bin', '/opt/homebrew/sbin', '/usr/local/bin', '/usr/local/sbin', '/usr/bin', '/usr/sbin', '/bin', '/sbin'];
      const PATH = [...new Set([...extra, ...String(options.env?.PATH ?? process.env.PATH ?? '').split(':').filter(Boolean)])].join(':');
      const spawnOptions = { env: { ...process.env, ...options.env, PATH }, cwd: options.cwd || process.cwd() };
      const proc = options.shell
        ? spawn([executable, ...args].join(' '), [], { ...spawnOptions, shell: true })
        : spawn(executable, args, spawnOptions);
      const timer = setTimeout(() => {
        try { proc.kill(); } catch {}
        resolve({ stdout, stderr: stderr || 'Command timed out', exitCode: 124 });
      }, 300_000);
      proc.stdout?.on('data', (data) => { stdout += data; });
      proc.stderr?.on('data', (data) => { stderr += data; });
      if (options.input && proc.stdin) proc.stdin.end(options.input);
      proc.on('close', (code) => { clearTimeout(timer); resolve({ stdout, stderr, exitCode: code ?? 0 }); });
      proc.on('error', (error) => { clearTimeout(timer); resolve({ stdout, stderr: error.message, exitCode: 1 }); });
    } catch (error: any) {
      resolve({ stdout: '', stderr: error?.message || 'Failed to execute command', exitCode: 1 });
    }
  });
}

const IMAGE_UTIS: Record<string, string> = {
  '.gif': 'com.compuserve.gif', '.png': 'public.png', '.jpg': 'public.jpeg', '.jpeg': 'public.jpeg', '.webp': 'org.webmproject.webp',
  '.bmp': 'com.microsoft.bmp', '.tiff': 'public.tiff', '.tif': 'public.tiff', '.heic': 'public.heic',
};

// GIFs: a file URL (chat apps upload the .gif with animation), the raw GIF
// data, and a TIFF frame for apps that only read static images.
const GIF_PASTEBOARD_SWIFT = `import Cocoa
let fileUrl = URL(fileURLWithPath: CommandLine.arguments[1])
guard let gifData = try? Data(contentsOf: fileUrl) else { exit(1) }
let pb = NSPasteboard.general
pb.clearContents()
pb.writeObjects([fileUrl as NSURL])
pb.addTypes([NSPasteboard.PasteboardType("com.compuserve.gif"), .tiff], owner: nil)
pb.setData(gifData, forType: NSPasteboard.PasteboardType("com.compuserve.gif"))
if let tiff = NSImage(data: gifData)?.tiffRepresentation { pb.setData(tiff, forType: .tiff) }`;

/** Focus-safe clipboard write for text, HTML, or a file. */
function clipboardWrite(payload: { text?: string; html?: string; file?: string }): boolean {
  try {
    const text = payload?.text || '';
    const html = payload?.html || '';
    let file = String(payload?.file || '').trim();
    if (file) {
      if (file.startsWith('file://')) try { file = fileURLToPath(file); } catch {}
      if (file.startsWith('~')) file = path.join(app.getPath('home'), file.slice(1));
      file = path.resolve(file);
    }
    if (file && fs.existsSync(file)) {
      const ext = path.extname(file).toLowerCase();
      if (process.platform === 'darwin' && IMAGE_UTIS[ext]) {
        try {
          if (ext === '.gif') {
            try {
              execFileSync('swift', ['-e', GIF_PASTEBOARD_SWIFT, file], { stdio: 'ignore', timeout: 10_000 });
              return true;
            } catch (error) {
              console.error('writeGifToClipboard swift failed:', error);
            }
          }
          clipboard.clear();
          clipboard.writeBuffer(IMAGE_UTIS[ext], fs.readFileSync(file));
          const png = ext === '.gif' ? null : nativeImage.createFromPath(file);
          if (png && !png.isEmpty()) clipboard.writeBuffer('public.png', png.toPNG());
          return true;
        } catch (error) {
          console.error('clipboard-write image buffer failed, falling back:', error);
        }
      }
      if (process.platform === 'darwin') {
        // Other files are copied as a file reference.
        try {
          execFileSync('osascript', ['-e', `set the clipboard to (POSIX file ${JSON.stringify(file)})`], { stdio: 'ignore' });
          return true;
        } catch {
          clipboard.clear();
          clipboard.writeBuffer('public.file-url', Buffer.from(`${pathToFileURL(file)}\0`, 'utf8'));
          return true;
        }
      }
      const image = nativeImage.createFromPath(file);
      if (!image.isEmpty()) clipboard.writeImage(image);
      else if (html) clipboard.write({ text: text || file, html });
      else clipboard.writeText(text || file);
      return true;
    }
    if (html) clipboard.write({ text, html });
    else clipboard.writeText(text);
    return true;
  } catch (error) {
    console.error('clipboard-write failed:', error);
    return false;
  }
}

async function saveClipboardItemAsFile(parent: BrowserWindow | undefined, id: string, version: string): Promise<boolean> {
  const item = resolveClipboardItem(clipboardManager.getClipboardItemById, id, version);
  if (!item) return false;
  try {
    const stamp = new Date(item.timestamp || Date.now()).toISOString().replace(/[:.]/g, '-');
    const image = item.type === 'image';
    const ext = image ? String(item.metadata?.format || '').replace(/^\./, '').toLowerCase() || path.extname(item.content).replace(/^\./, '').toLowerCase() || 'png' : 'txt';
    const options = {
      title: 'Save Clipboard Entry',
      defaultPath: path.join(app.getPath('downloads'), `clipboard-${image ? 'image' : 'entry'}-${stamp}.${ext}`),
      filters: [image ? { name: 'Image', extensions: [ext] } : { name: 'Text', extensions: ['txt'] }],
    };
    const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return false;
    if (image) fs.copyFileSync(item.content, result.filePath);
    else fs.writeFileSync(result.filePath, item.content, 'utf-8');
    return true;
  } catch (error) {
    console.error('clipboard-save-as-file failed:', error);
    return false;
  }
}

/** Ask the menu-item-search helper about the app that was frontmost before the launcher. */
function menuHelper(request: object) {
  return runHelper(getNativeBinaryPath('menu-item-search'), [], {
    input: JSON.stringify({ ...request, bundleId: String(frontmost.last?.bundleId || '').trim(), appPath: String(frontmost.last?.path || '').trim() }),
  });
}

/** Move app files to the Trash; paths outside app and Library folders are ignored. */
async function uninstallPaths(paths: string[]) {
  const home = app.getPath('home');
  const allowed = ['/Applications/', `${home}/Applications/`, `${home}/Library/`, '/Library/LaunchAgents/', '/Library/LaunchDaemons/'];
  const valid = (Array.isArray(paths) ? paths : []).filter((p) => path.isAbsolute(p) && !p.includes('/../') && !p.endsWith('/..') && allowed.some((prefix) => p.startsWith(prefix)));
  const errors: string[] = [];
  const needsElevation: string[] = [];
  for (const p of valid) {
    try {
      await shell.trashItem(p);
    } catch (error: any) {
      if (/permission|EACCES|Operation not permitted/.test(String(error?.message))) needsElevation.push(p);
      else errors.push(`${p}: ${error?.message || error}`);
    }
  }
  if (needsElevation.length) {
    // Finder's own trash prompts for an administrator password when needed.
    const items = needsElevation.map((p) => `(POSIX file "${p.replace(/["\\]/g, '\\$&')}") as alias`).join(', ');
    try {
      await execFileAsync('/usr/bin/osascript', ['-e', `tell application "Finder" to delete {${items}}`], { timeout: 30000 });
    } catch {
      errors.push(...needsElevation.map((p) => `${p}: Permission denied`));
    }
  }
  return { success: errors.length === 0, errors };
}

function addAutoQuitApp(entry: { appPath: string; appName: string; timeoutSeconds: number }): string | undefined {
  if (typeof entry?.appPath !== 'string' || typeof entry.appName !== 'string' || typeof entry.timeoutSeconds !== 'number') return;
  // Absolute .app paths in the application folders only.
  const appPath = path.resolve(entry.appPath);
  if (appPath !== entry.appPath || !appPath.endsWith('.app')) return;
  if (!['/Applications', '/System/Applications', path.join(os.homedir(), 'Applications')].some((prefix) => appPath.startsWith(`${prefix}/`))) return;
  const appName = entry.appName.replace(/[^\w\s\-().]/g, '').slice(0, 200);
  const timeoutSeconds = Math.max(30, Math.min(3600, Math.floor(entry.timeoutSeconds)));
  if (!appName || !Number.isFinite(timeoutSeconds)) return;
  let bundleId = '';
  try {
    bundleId = execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', path.join(appPath, 'Contents', 'Info.plist')], { encoding: 'utf-8', timeout: 3000 }).trim();
  } catch {
    bundleId = `supercmd.autoquit.${appName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}`;
  }
  // The bundle id ends up in AppleScript; allow only safe characters.
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.\-]*$/.test(bundleId) || bundleId.length > 255) return;
  const apps = (loadSettings().autoQuitApps || []).filter((a) => a.bundleId !== bundleId);
  apps.push({ bundleId, appName, appPath, timeoutSeconds });
  saveSettings({ autoQuitApps: apps });
  autoQuit.updateAutoQuitApps(apps);
  return bundleId;
}

async function streamToRenderer(event: Electron.IpcMainInvokeEvent, requestId: string, model: string | undefined, start: (signal: AbortSignal) => AsyncIterable<string>) {
  const fail = (error: string) => event.sender.send('ai-stream-error', { requestId, error });
  const settings = loadSettings();
  if (settings.ai?.llmEnabled === false) return fail('LLM is disabled in Settings → AI.');
  if (model && isRemovedAIModel(model)) return fail('This AI provider has been removed. Choose OpenAI or Custom in Settings → AI → LLM.');
  if (!isAIAvailable(settings.ai)) return fail('AI is not configured. Please set up an API key in Settings → AI.');
  const controller = new AbortController();
  activeAIRequests.set(requestId, controller);
  try {
    for await (const chunk of start(controller.signal)) {
      if (controller.signal.aborted) break;
      event.sender.send('ai-stream-chunk', { requestId, chunk });
    }
    if (!controller.signal.aborted) event.sender.send('ai-stream-done', { requestId });
  } catch (error: any) {
    if (!controller.signal.aborted) fail(error?.message || 'AI request failed');
  } finally {
    activeAIRequests.delete(requestId);
  }
}
const activeAIRequests = new Map<string, AbortController>();

/** Paste snippet text, or send it to the visible AI prompt instead. */
async function pasteSnippet(id: string, values?: Record<string, string>): Promise<boolean> {
  const snippet = snippets.getSnippetById(id);
  if (!snippet) return false;
  const resolved = snippets.resolveSnippetPlaceholdersWithCursor(snippet.content, values || {});
  const hide = () => { if (L.visible) hideWindow(); };
  if (divertToPrompt(L.prompt, resolved.text, hide)) return true;
  // Hide so the paste lands in the app the user was in.
  hide();
  return pasteText(resolved.text, { cursorOffsetFromEnd: resolved.cursorOffsetFromEnd ?? 0 });
}

export function registerIpc(): void {
  const withSnippetRefresh = <T>(result: T) => then(result, refreshSnippetExpander);
  const withCommandsRefresh = <T>(result: T) => then(result, () => { if (result) invalidateAndRefreshCommands(); });

  handleAll({
    // Launcher
    'calculator-evaluate': (expression: string) => soulver.evaluate(String(expression ?? '')).catch((error: any) =>
      ({ id: 0, value: null, raw: null, type: 'unknown', error: error?.message || String(error) })),
    'get-commands': async () => {
      const settings = loadSettings();
      const disabled = new Set(settings.disabledCommands || []);
      const enabled = new Set(settings.enabledCommands || []);
      return (await getAvailableCommands()).filter((c) => !isHiddenByAISettings(c.id, settings) && !disabled.has(c.id) && (!c.disabledByDefault || enabled.has(c.id)));
    },
    'get-all-commands': () => getAvailableCommands(),
    'execute-command': (commandId: string) => runCommandById(commandId, 'launcher'),
    'execute-command-from-widget': (commandId: string) => runCommandById(commandId, 'widget'),
    'hide-window': () => hideWindow(),
    'no-view-status': (variant: StatusVariant, text: string) => void showStatus(variant, String(text || '')),
    'close-prompt-window': () => hidePromptWindow(),
    'reset-launcher-position': () => resetLauncherPosition(),
    'set-launcher-mode': (mode: string) => { if (mode === 'default' || mode === 'onboarding') setLauncherMode(mode); },
    'get-last-frontmost-app': () => frontmost.last,
    'resize-launcher-window': (expanded: boolean) => {
      if (!L.main) return;
      const bounds = L.main.getBounds();
      L.main.setBounds({ ...bounds, height: expanded ? 480 : 100 });
    },

    // Settings
    'get-settings': () => loadSettings(),
    'save-settings': (patch: Partial<AppSettings>) => {
      const result = saveSettings(patch);
      broadcastSettings(result);
      applySettingsSideEffects(patch, result);
      return result;
    },
    'record-root-search-launch': (stableKey: string, query: string) => {
      const key = String(stableKey || '').trim();
      const q = String(query || '').trim();
      if (!key || !q) throw new Error('A root search launch requires a stable key and query.');
      const rootSearchRanking = recordRootSearchLaunchInState((loadSettings().rootSearchRanking || {}) as RootSearchRankingState, key, q);
      const updated = saveSettings({ rootSearchRanking } as Partial<AppSettings>);
      broadcastSettings(updated);
      return updated.rootSearchRanking;
    },
    'get-global-shortcut-status': () => ({ ...globalShortcutStatus }),
    'update-global-shortcut': (shortcut: string) => registerGlobalShortcut(shortcut) && !!saveSettings({ globalShortcut: shortcut }),
    'set-open-at-login': (enabled: boolean) => applyOpenAtLogin(!!enabled) && !!saveSettings({ openAtLogin: !!enabled }),
    'update-command-hotkey': (commandId: string, hotkey: string) => updateCommandHotkey(commandId, hotkey),
    'toggle-command-enabled': (commandId: string, enabled: boolean) => {
      const settings = loadSettings();
      const disabledCommands = settings.disabledCommands.filter((id) => id !== commandId);
      const enabledCommands = (settings.enabledCommands || []).filter((id) => id !== commandId);
      (enabled ? enabledCommands : disabledCommands).push(commandId);
      saveSettings({ disabledCommands, enabledCommands });
      broadcast('commands-updated');
      return true;
    },
    'check-onboarding-permissions': () => checkPermissions(),
    'onboarding-request-permission': (target: any) => requestPermission(target),
    'open-custom-scripts-folder': () => {
      try {
        const ensured = ensureSampleScriptCommand();
        void shell.openPath(ensured.scriptsDir).catch(() => {});
        return { success: true, folderPath: ensured.scriptsDir, createdSample: ensured.created };
      } catch (error) {
        console.error('Failed to open custom scripts folder:', error);
        return { success: false, folderPath: '', createdSample: false };
      }
    },
    'get-settings-location': () => ({ path: settingsStore.loadSettingsLocation(), defaultPath: settingsStore.getDefaultSettingsPath() }),
    'relocate-settings': (args: { targetDir: string; mode: RelocateMode }) => {
      const mode: RelocateMode = args?.mode === 'adopt' || args?.mode === 'replace' ? args.mode : 'move';
      const result = settingsStore.relocateSettingsFile(String(args?.targetDir || ''), mode);
      if (result.ok && result.settings) broadcastSettings(result.settings);
      return result;
    },
    'reset-settings-location': () => {
      const result = settingsStore.resetSettingsLocation();
      if (result.ok && result.settings) broadcastSettings(result.settings);
      return result;
    },

    // AI chats
    'get-ai-chat-snapshot': () => aiChats.getAiChatSnapshot(),
    'upsert-ai-chat-conversation': (conversation: unknown) => then(aiChats.upsertAiChatConversation(conversation), () => broadcast('ai-chats-updated')),
    'delete-ai-chat-conversation': (id: string) => then(aiChats.deleteAiChatConversation(id), () => broadcast('ai-chats-updated')),
    'merge-ai-chat-snapshot': (snapshot: any) => then(aiChats.mergeAiChatSnapshot(snapshot), () => broadcast('ai-chats-updated')),
    'ai-cancel': (requestId: string) => {
      activeAIRequests.get(requestId)?.abort();
      activeAIRequests.delete(requestId);
    },
    'ai-is-available': () => {
      const settings = loadSettings();
      return settings.ai?.llmEnabled !== false && isAIAvailable(settings.ai);
    },

    // Scripts, apps, and files
    'run-script-command': (payload: any) => runScriptCommand(payload),
    'exec-command': (command: string, args: string[], options?: any) => execCommand(command, args || [], options || {}),
    'run-applescript': (script: string, options?: any) => runAppleScript(script, options),
    'open-url': async (target: string, application?: string) => {
      const raw = String(target || '').trim();
      if (!raw) return false;
      return isCommandDeepLink(raw) ? launchCommandDeepLink(raw) : openTarget(raw, typeof application === 'string' ? application : '');
    },
    'quit-app': (appPath: string, force?: boolean) => {
      const name = String(appPath || '').split('/').pop()?.replace('.app', '') || '';
      if (!name) return false;
      try {
        execFileSync('/usr/bin/pgrep', ['-x', name]);
        if (force) execFileSync('/usr/bin/killall', ['-9', name]);
        else execFileSync('/usr/bin/osascript', ['-e', `quit app "${name}"`]);
        return true;
      } catch {
        return false;
      }
    },
    'fs-write-binary-file': async (filePath: string, data: Uint8Array) => {
      await fs.promises.mkdir(path.dirname(filePath), { recursive: true });
      await fs.promises.writeFile(filePath, Buffer.from(data));
    },
    'get-applications': async () => (await getAvailableCommands()).filter((c) => c.category === 'app').map((c) => {
      let bundleId: string | undefined;
      try {
        if (c.path) bundleId = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', path.join(c.path, 'Contents', 'Info.plist')], { encoding: 'utf-8' }).trim() || undefined;
      } catch {}
      return { name: c.title, path: c.path || '', bundleId, iconDataUrl: typeof c.iconDataUrl === 'string' ? c.iconDataUrl : undefined };
    }),
    'get-default-application': async (target: string) => {
      const value = String(target || '').trim();
      const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const urlLine = /^[a-z][a-z0-9+.\-]*:\/\//i.test(value)
        ? `set targetURL to current application's NSURL's URLWithString:"${escaped}"`
        : `set targetURL to current application's NSURL's fileURLWithPath:"${escaped}"`;
      try {
        const [name, appPath, bundleId] = (await osascript(`use framework "AppKit"
${urlLine}
set appURL to current application's NSWorkspace's sharedWorkspace()'s URLForApplicationToOpenURL:targetURL
if appURL is missing value then error "No default application found"
set appPath to appURL's |path|() as text
set appBundle to current application's NSBundle's bundleWithPath:appPath
return ((appBundle's infoDictionary()'s objectForKey:"CFBundleName") as text) & "|||" & appPath & "|||" & ((appBundle's bundleIdentifier()) as text)`)).split('|||');
        return { name, path: appPath, bundleId };
      } catch (error) {
        console.error('get-default-application error:', error);
        throw new Error(`No default application found for: ${target}`);
      }
    },
    'get-file-icon-data-url': async (filePath: string, size = 20) => {
      try {
        const icon = await app.getFileIcon(filePath, { size: size <= 16 ? 'small' : size >= 64 ? 'large' : 'normal' });
        return icon.isEmpty() ? null : icon.resize({ width: size, height: size }).toDataURL();
      } catch {
        return null;
      }
    },
    'get-app-icon-data-url': (appPath: string, size = 32) => resolveAppIconDataUrl(appPath, size),
    'file-search-query': (query: string, options?: { limit?: number }) => searchIndexedFiles(query, { limit: Number(options?.limit) || undefined }),
    'file-search-status': () => getFileSearchIndexStatus(),
    'file-search-refresh': async (reason?: string) => {
      await rebuildFileSearchIndex(String(reason || 'manual'));
      return getFileSearchIndexStatus();
    },
    'get-app-menu-items': async () => {
      const { stdout, stderr } = await menuHelper({ action: 'list' });
      const result = lastJsonLine(stdout);
      if (!result) return { ok: false, error: stderr || 'Failed to parse menu item search output' };
      // The icon of the app the helper actually targeted.
      const iconPath = String(result.appPath || frontmost.last?.path || '').trim();
      return { ...result, appIconDataUrl: iconPath ? resolveAppIconDataUrl(iconPath, 32) : null };
    },
    'press-app-menu-item': async (data: { path: string }) => {
      const target = String(data?.path || '').trim();
      if (!target) return { ok: false, error: 'Missing menu item path' };
      const { stdout, stderr } = await menuHelper({ action: 'press', path: target });
      return lastJsonLine(stdout) || { ok: false, error: stderr || 'Failed to parse press result' };
    },
    'calendar-ensure-access': async (options?: { prompt?: boolean }) => {
      const prompt = options?.prompt !== false;
      const result = await ensureCalendarAccess(prompt);
      // The permission dialog takes focus; refocus so blur-to-hide works again.
      if (prompt && L.main && !L.main.isDestroyed() && L.main.isVisible()) L.main.focus();
      return result;
    },
    'calendar-get-events': (payload: { start?: string; end?: string }) => {
      const start = String(payload?.start || '').trim();
      const end = String(payload?.end || '').trim();
      return start && end ? getCalendarEvents(start, end)
        : { granted: false, accessStatus: 'unknown', events: [], error: 'Calendar request requires both start and end timestamps.' };
    },
    'app-uninstall-scan': (appPath: string) => scanAppRemnants(appPath).catch((error) => {
      console.error('[app-uninstall-scan] Error:', error);
      return { appName: path.basename(appPath, '.app'), bundleId: '', appPath, appIconDataUrl: '', remnants: [], totalSizeBytes: 0 };
    }),
    'app-uninstall-execute': (paths: string[]) => uninstallPaths(paths),
    'auto-quit-add-app': (entry: any) => addAutoQuitApp(entry),
    'auto-quit-remove-app': (appPath: string) => {
      if (typeof appPath !== 'string' || !path.isAbsolute(appPath)) return;
      const apps = (loadSettings().autoQuitApps || []).filter((a) => a.appPath !== appPath);
      saveSettings({ autoQuitApps: apps });
      autoQuit.updateAutoQuitApps(apps);
    },
    'auto-quit-get-default-timeout': () => loadSettings().autoQuitDefaultTimeoutSeconds ?? 180,
    'auto-quit-set-default-timeout': (seconds: number) => {
      if (Number.isFinite(seconds)) saveSettings({ autoQuitDefaultTimeoutSeconds: Math.max(30, Math.min(3600, Math.floor(seconds))) });
    },

    // Clipboard history
    'clipboard-clear-history': () => clipboardManager.clearClipboardHistory(),
    'clipboard-delete-item': (id: string) => clipboardManager.deleteClipboardItem(id),
    'clipboard-toggle-pin': (id: string) => clipboardManager.togglePinClipboardItem(id) !== null,
    'clipboard-move-pinned': (id: string, direction: 'up' | 'down') => clipboardManager.moveClipboardPinnedItem(id, direction),
    'clipboard-save-as-snippet': (id: string, version: string) => {
      const item = resolveClipboardItem(clipboardManager.getClipboardItemById, id, version);
      if (!item || (item.type !== 'text' && item.type !== 'url')) return null;
      const firstLine = String(item.preview || item.content || '').split(/\r?\n/g)[0].trim();
      const name = (firstLine || (item.type === 'url' ? 'Saved URL' : 'Saved Clipboard Text')).slice(0, 80);
      return withSnippetRefresh(snippets.createSnippet({ name, content: item.content }));
    },
    'clipboard-write': (payload: any) => clipboardWrite(payload),

    // Text in other apps
    'get-selected-text-strict': async () => {
      const fresh = await getSelectedText();
      if (fresh.trim()) {
        rememberSelection(fresh);
        return fresh;
      }
      return recentSelection();
    },
    'type-text-live': async (text: string) => {
      if (!text) return false;
      await activateLastFrontmostApp();
      await sleep(70);
      return (await typeText(text)) || pasteText(text);
    },
    'replace-live-text': async (previous: string, next: string) => {
      await activateLastFrontmostApp();
      await sleep(70);
      return (await replaceText(String(previous || ''), String(next || ''), 'type')) || replaceText(String(previous || ''), String(next || ''), 'paste');
    },
    'prompt-apply-generated-text': async (payload: { previousText?: string; nextText: string }) => {
      const previous = String(payload?.previousText || '');
      const next = String(payload?.nextText || '');
      if (!next.trim()) return false;
      // Close the prompt first so keystrokes land in the original app.
      hidePromptWindow();
      await activateLastFrontmostApp();
      await sleep(70);
      // Paste first: it keeps newlines exactly.
      if (previous.trim()) return (await replaceText(previous, next, 'paste')) || replaceText(previous, next, 'type');
      return (await pasteText(next)) || typeText(next);
    },

    // Snippets
    'snippet-get-all': () => snippets.getAllSnippets(),
    'snippet-create': (data: any) => withSnippetRefresh(snippets.createSnippet(data)),
    'snippet-update': (id: string, data: any) => withSnippetRefresh(snippets.updateSnippet(id, data)),
    'snippet-delete': (id: string) => withSnippetRefresh(snippets.deleteSnippet(id)),
    'snippet-delete-all': () => withSnippetRefresh(snippets.deleteAllSnippets()),
    'snippet-duplicate': (id: string) => snippets.duplicateSnippet(id),
    'snippet-toggle-pin': (id: string) => snippets.togglePinSnippet(id),
    'snippet-copy-to-clipboard': (id: string) => snippets.copySnippetToClipboard(id),
    'snippet-copy-to-clipboard-resolved': (id: string, values?: Record<string, string>) => snippets.copySnippetToClipboardResolved(id, values),
    'snippet-paste': (id: string) => pasteSnippet(id),
    'snippet-paste-resolved': (id: string, values?: Record<string, string>) => pasteSnippet(id, values),

    // Notes
    'note-get-all': () => notes.getAllNotes(),
    'note-search': (query: string) => notes.searchNotes(query),
    'note-create': (data: any) => notes.createNote(data),
    'note-update': (id: string, data: any) => notes.updateNote(id, data),
    'note-delete': (id: string) => notes.deleteNote(id),
    'note-duplicate': (id: string) => notes.duplicateNote(id),
    'note-toggle-pin': (id: string) => notes.togglePinNote(id),
    'note-copy-to-clipboard': (id: string, format: any) => notes.copyNoteToClipboard(id, format),
    'open-notes-window': (mode?: any, noteJson?: string) => {
      if (noteJson) pending.noteJson = noteJson;
      openNotesWindow(mode);
    },
    'notes-get-pending': () => {
      const json = pending.noteJson;
      // Not cleared at once: React StrictMode mounts twice in development.
      if (json) setTimeout(() => { if (pending.noteJson === json) pending.noteJson = null; }, 3000);
      return json;
    },

    // Canvas
    'canvas-get-all': () => canvases.getAllCanvases(),
    'canvas-create': (data: any) => canvases.createCanvas(data),
    'canvas-update': (id: string, data: any) => canvases.updateCanvas(id, data),
    'canvas-delete': (id: string) => canvases.deleteCanvas(id),
    'canvas-duplicate': (id: string) => canvases.duplicateCanvas(id),
    'canvas-toggle-pin': (id: string) => canvases.togglePinCanvas(id),
    'canvas-get-scene': (id: string) => canvases.getScene(id),
    'canvas-save-scene': async (id: string, scene: any) => {
      await canvases.saveScene(id, scene);
      L.main?.webContents.send('canvas-list-updated');
    },
    'canvas-save-thumbnail': async (id: string, svg: string) => {
      await canvases.saveThumbnail(id, svg);
      L.main?.webContents.send('canvas-thumbnail-updated', id);
    },
    'canvas-get-thumbnail': (id: string) => canvases.getThumbnail(id),
    'open-canvas-window': (mode?: any, canvasJson?: string) => {
      if (canvasJson) pending.canvasJson = canvasJson;
      openCanvasWindow(mode);
    },
    'canvas-check-installed': () => canvases.isCanvasLibInstalled(),
    'canvas-save-library': (items: any[]) => fs.promises.writeFile(path.join(app.getPath('userData'), 'canvas-library.json'), JSON.stringify(items)),
    'canvas-load-library': () => fs.promises.readFile(path.join(app.getPath('userData'), 'canvas-library.json'), 'utf8').then(JSON.parse, () => []),

    // Quick links
    'quicklink-get-all': () => quicklinks.getAllQuickLinks(),
    'quicklink-get-dynamic-fields': (id: string) => quicklinks.getQuickLinkDynamicFieldsById(id),
    'quicklink-create': (data: any) => withCommandsRefresh(quicklinks.createQuickLink(data || {})),
    'quicklink-update': (id: string, data: any) => withCommandsRefresh(quicklinks.updateQuickLink(id, data || {})),
    'quicklink-delete': (id: string) => withCommandsRefresh(quicklinks.deleteQuickLink(id)),
    'quicklink-duplicate': (id: string) => withCommandsRefresh(quicklinks.duplicateQuickLink(id)),
    'quicklink-open': (id: string, values?: Record<string, string>) => openQuickLink(id, values),
  });

  handleDialogs({
    'rayconfig-preview': (parent) => previewRaycastConfigImport(parent),
    'clipboard-save-as-file': (parent, id: string, version: string) => saveClipboardItemAsFile(parent, id, version),
    'snippet-import': (parent) => snippets.importSnippetsFromFile(parent).then(withSnippetRefresh),
    'snippet-export': (parent) => snippets.exportSnippetsToFile(parent),
    'note-export-to-file': (parent, id: string, format: any) => notes.exportNoteToFile(id, format, parent),
    'note-export': (parent) => notes.exportNotesToFile(parent),
    'note-import': (parent) => notes.importNotesFromFile(parent),
    'canvas-export': (parent, id: string, format: any) => canvases.exportCanvas(id, format, parent),
    'pick-files': async (parent, options: any = {}) => {
      const properties: Electron.OpenDialogOptions['properties'] = [];
      if (options.canChooseFiles !== false) properties.push('openFile');
      if (options.canChooseDirectories) properties.push('openDirectory');
      if (options.allowMultipleSelection) properties.push('multiSelections');
      if (options.showHiddenFiles) properties.push('showHiddenFiles');
      if (!properties.includes('openFile') && !properties.includes('openDirectory')) properties.push('openFile');
      const result = await dialog.showOpenDialog(parent!, { properties });
      return result.canceled ? [] : result.filePaths;
    },
    'pick-launcher-background-image': async (parent) => {
      const result = await dialog.showOpenDialog(parent!, {
        properties: ['openFile'],
        filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'tiff', 'heic', 'heif', 'avif'] }],
      });
      return result.canceled ? null : result.filePaths[0] || null;
    },
    'pick-settings-folder': async (parent) => {
      const result = await dialog.showOpenDialog(parent!, {
        properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'], buttonLabel: 'Choose',
        message: 'Choose a folder to store Griff settings', defaultPath: app.getPath('home'),
      });
      const folder = result.canceled ? '' : String(result.filePaths[0] || '').trim();
      if (!folder) return null;
      let hasExisting = false;
      try { hasExisting = settingsStore.settingsFileExistsOrICloudPlaceholder(path.join(folder, 'settings.json')); } catch {}
      return { path: folder, hasExisting };
    },
  });

  ipcMain.handle('rayconfig-import-apply', async (event, options: any) => afterRaycastImport(await executeRaycastConfigImport(options, (payload) => {
    if (!event.sender.isDestroyed()) event.sender.send('rayconfig-import-progress', { sessionId: String(options?.sessionId || ''), ...payload });
  })));
  ipcMain.handle('ai-ask', (event, requestId: string, prompt: string, options?: { model?: string; creativity?: number; systemPrompt?: string }) =>
    streamToRenderer(event, requestId, options?.model, (signal) => streamAI(loadSettings().ai, { prompt, ...options, signal })));
  ipcMain.handle('ai-chat', (event, requestId: string, messages: Array<{ role: 'user' | 'assistant'; content: string }>, options?: { model?: string; creativity?: number; systemPrompt?: string }) =>
    streamToRenderer(event, requestId, options?.model, (signal) => streamAIChat(loadSettings().ai, {
      messages: (messages || []).map((m) => ({ role: m.role, content: String(m.content || '') })), ...options, signal,
    })));
  ipcMain.handle('canvas-install', (event) => installCanvasLib(event.sender));
  ipcMain.on('canvas-save-complete', () => { if (L.canvas && !L.canvas.isDestroyed()) L.canvas.destroy(); });
  ipcMain.on('stat-sync', (event, filePath: string) => {
    try {
      const stat = fs.statSync(filePath);
      event.returnValue = { exists: true, isDirectory: stat.isDirectory(), isFile: stat.isFile(), size: stat.size };
    } catch {
      event.returnValue = { exists: false, isDirectory: false, isFile: false, size: 0 };
    }
  });

  // Clipboard sessions are bound to the requesting renderer.
  for (const [channel, method] of [
    ['clipboard-session-open', 'open'], ['clipboard-session-close', 'close'], ['clipboard-session-query', 'query'],
    ['clipboard-session-item', 'item'], ['clipboard-copy-item', 'copy'], ['clipboard-paste-item', 'paste'],
  ] as const) {
    ipcMain.handle(channel, (event, ...args: any[]) => (clipboardSessions[method] as (...a: any[]) => unknown)(event.sender, ...args));
  }
}

