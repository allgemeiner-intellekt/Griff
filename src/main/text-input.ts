// Reading from and typing into the app the user is working in: frontmost app,
// selected text, paste/type/replace, and the snippet keyword expander.
import { clipboard, type BrowserWindow } from 'electron';
import { execFileSync, type ChildProcess } from 'child_process';
import { APP_BUNDLE_ID, APP_NAME } from '../shared/app-identity';
import { getNativeBinaryPath, getNativeHelpersAddon, nativeBinary } from './native-binary';
import { execFileAsync, osascript, osascriptSync, repeatKey, sleep, spawnJsonLines, stopProcess, systemEventsScript } from './proc';
import { getAllSnippets, getSnippetByKeyword, resolveSnippetPlaceholdersWithCursor } from './snippet-store';

const isMac = process.platform === 'darwin';
export type FrontmostApp = { name: string; path: string; bundleId?: string };

/**
 * Automation permission for System Events. Until a System Events call has
 * succeeded once, non-essential System Events scripts are skipped so the
 * permission dialog never appears unexpectedly (e.g. on the first launcher show).
 */
export const automation = { systemEventsGranted: false };

/** Frontmost app captured before the launcher took focus. */
export const frontmost: { last: FrontmostApp | null } = { last: null };
const isOwnApp = (app: FrontmostApp) => app.bundleId === APP_BUNDLE_ID || app.name === APP_NAME || app.name === 'Electron';

export function cloneFrontmostApp(value: FrontmostApp | null | undefined): FrontmostApp | null {
  const name = String(value?.name || '').trim();
  const path = String(value?.path || '').trim();
  const bundleId = String(value?.bundleId || '').trim();
  if (!name && !path && !bundleId) return null;
  return { name: name || bundleId || 'Unknown', path, ...(bundleId ? { bundleId } : {}) };
}

/** undefined: lsappinfo unavailable; null: it answered without an app. */
function frontFromLsappinfo(): FrontmostApp | null | undefined {
  try {
    const asn = execFileSync('/usr/bin/lsappinfo', ['front'], { encoding: 'utf-8' }).trim();
    if (!asn) return undefined;
    const info = execFileSync('/usr/bin/lsappinfo', ['info', '-only', 'bundleid,name,path', asn], { encoding: 'utf-8' });
    const pick = (...patterns: RegExp[]) => patterns.map((re) => info.match(re)?.[1]?.trim()).find(Boolean) || '';
    return cloneFrontmostApp({
      bundleId: pick(/"CFBundleIdentifier"\s*=\s*"([^"]*)"/, /"bundleid"\s*=\s*"([^"]*)"/i),
      name: pick(/"LSDisplayName"\s*=\s*"([^"]*)"/, /"name"\s*=\s*"([^"]*)"/i),
      path: pick(/"path"\s*=\s*"([^"]*)"/),
    });
  } catch {
    return undefined;
  }
}

function frontFromSystemEvents(): FrontmostApp | null {
  if (!automation.systemEventsGranted) return null;
  const out = osascriptSync(systemEventsScript(`set frontApp to first application process whose frontmost is true
return (name of frontApp) & "|||" & (POSIX path of (file of frontApp as alias)) & "|||" & (bundle identifier of frontApp)`));
  if (!out) return null;
  automation.systemEventsGranted = true;
  const [name, path, bundleId] = out.split('|||');
  return { name, path, bundleId };
}

export function captureFrontmostAppContext(): void {
  if (!isMac) return;
  const fromLs = frontFromLsappinfo();
  const app = fromLs === undefined ? frontFromSystemEvents() : fromLs;
  if (app && !isOwnApp(app)) frontmost.last = app;
}

/** Frontmost app including Griff itself (for the renderer). */
export function getFrontmostApplication(): FrontmostApp {
  const app = frontFromLsappinfo() || frontFromSystemEvents();
  return app ? { ...app, bundleId: app.bundleId || undefined } : { name: APP_NAME, path: '', bundleId: APP_BUNDLE_ID };
}

export async function activateLastFrontmostApp(): Promise<boolean> {
  const { bundleId, name, path } = frontmost.last || ({} as Partial<FrontmostApp>);
  const attempts = [
    bundleId && (() => osascript(`tell application id "${bundleId}" to activate`)),
    name && (() => osascript(`tell application "${name}" to activate`)),
    path && (() => execFileAsync('open', ['-a', path])),
    bundleId && (() => execFileAsync('open', ['-b', bundleId])),
  ];
  for (const attempt of attempts) {
    if (!attempt) continue;
    try {
      await attempt();
      return true;
    } catch {}
  }
  return false;
}

// ─── Selected text ───────────────────────────────────────────────────

export const selection = { snapshot: '', snapshotAt: 0, lastCursorPrompt: '' };

export async function getSelectedText(options: { allowClipboardFallback?: boolean; clipboardWaitMs?: number } = {}): Promise<string> {
  try {
    // Native AX read (~5-10 ms) instead of osascript (~50-200 ms, permission dialog risk).
    const { stdout } = await execFileAsync(getNativeBinaryPath('get-selected-text'), [], { timeout: 500 });
    const text = String(stdout || '').trim();
    if (text) return text;
  } catch {}
  if (options.allowClipboardFallback === false) return '';
  const previous = clipboard.readText();
  try {
    await execFileAsync('/usr/bin/osascript', ['-e', 'tell application "System Events" to keystroke "c" using command down']);
    // Apps may fill the clipboard asynchronously; poll instead of writing a probe.
    const until = Date.now() + Math.max(0, Number(options.clipboardWaitMs ?? 380) || 380);
    let latest = '';
    while (Date.now() < until) {
      latest = clipboard.readText();
      if (latest !== previous) break;
      await sleep(35);
    }
    const captured = String(latest || clipboard.readText() || '').trim();
    return captured && captured !== previous.trim() ? captured : '';
  } catch {
    return '';
  } finally {
    try { clipboard.writeText(previous); } catch {}
  }
}

export function rememberSelection(text: string): void {
  const raw = String(text || '');
  selection.snapshot = raw.trim() ? raw : '';
  selection.snapshotAt = raw.trim() ? Date.now() : 0;
  if (raw.trim()) selection.lastCursorPrompt = raw;
}

export function recentSelection(): string {
  if (selection.snapshot && Date.now() - selection.snapshotAt > 15_000) rememberSelection('');
  return selection.snapshot;
}

/** AX-only by default: a synthetic ⌘C after show would land in the launcher. */
export async function captureSelectionBeforeShow(allowClipboardFallback = false): Promise<string> {
  if (allowClipboardFallback && !automation.systemEventsGranted) {
    rememberSelection('');
    return '';
  }
  try {
    const selected = await getSelectedText({ allowClipboardFallback, clipboardWaitMs: 90 });
    // Keep an existing snapshot when AX returns nothing (common in some apps).
    if (selected.trim()) rememberSelection(selected);
  } catch {}
  return recentSelection();
}

// ─── Typing and pasting ──────────────────────────────────────────────

// Snippet expansion and paste both borrow the clipboard; serialize them so
// neither saves the other's temporary content as the "original".
let clipboardQueue: Promise<void> = Promise.resolve();
const enqueueClipboard = (task: () => Promise<void>) => { clipboardQueue = clipboardQueue.then(task).catch(() => {}); };

/** In-process: activate the previous app, wait until frontmost, post ⌘V. */
export function nativeActivateAndPaste(): boolean {
  const target = frontmost.last?.bundleId || frontmost.last?.name;
  if (!target) return false;
  try {
    return !!getNativeHelpersAddon()?.activateAndPaste?.(target);
  } catch (error: any) {
    console.warn('[paste] native-helpers addon failed:', error?.message);
    return false;
  }
}

export const keystrokePaste = () => osascript('tell application "System Events" to keystroke "v" using command down');

export function pasteText(text: string, options: { cursorOffsetFromEnd?: number } = {}): Promise<boolean> {
  const value = String(text || '');
  if (!value) return Promise.resolve(false);
  const moveLeft = Math.max(0, Math.floor(options.cursorOffsetFromEnd ?? 0));
  // Resolve once the paste fires, but hold the queue until the clipboard is restored.
  return new Promise<boolean>((resolve) => enqueueClipboard(async () => {
    try {
      const previous = clipboard.readText();
      clipboard.writeText(value);
      if (!nativeActivateAndPaste()) await keystrokePaste();
      resolve(true);
      if (moveLeft > 0) {
        // A short delay so the target app handles the paste before the arrows arrive.
        await osascript(systemEventsScript(`delay 0.05\n${repeatKey(123, moveLeft)}`))
          .catch((error) => console.warn('[pasteText] cursor positioning failed:', error?.message));
      }
      await sleep(250);
      try { clipboard.writeText(previous); } catch {}
    } catch (error) {
      console.error('pasteText failed:', error);
      resolve(false);
      await sleep(50);
    }
  }));
}

export async function typeText(text: string): Promise<boolean> {
  const value = String(text || '');
  if (!value) return false;
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n');
  try {
    await osascript(`tell application "System Events" to keystroke "${escaped}"`);
    return true;
  } catch (error) {
    console.error('Direct keystroke fallback failed:', error);
    return false;
  }
}

/**
 * Replace the still-selected original text. One backspace clears the whole
 * selection; more would eat characters before it.
 */
export async function replaceText(previous: string, next: string, via: 'type' | 'paste'): Promise<boolean> {
  try {
    if (previous) {
      await osascript(systemEventsScript('key code 51'));
      if (via === 'paste') await sleep(18);
    }
    if (!next) return true;
    return via === 'paste' ? await pasteText(next) : await typeText(next);
  } catch (error) {
    console.error(`replaceText (${via}) failed:`, error);
    return false;
  }
}

/** Delete `deleteCount` characters before the caret, then paste `text` (restoring the clipboard). */
export async function replaceBeforeCaret(text: string, deleteCount: number, moveLeft = 0, restoreAfterMs = 80): Promise<void> {
  const original = clipboard.readText();
  clipboard.writeText(text);
  try {
    // Wait until the pasteboard reflects the new text, or ⌘V pastes the old one.
    for (let i = 0; i < 20 && clipboard.readText() !== text; i += 1) await sleep(10);
    await osascript(systemEventsScript(`${repeatKey(51, deleteCount)}\nkeystroke "v" using command down${moveLeft > 0 ? `\ndelay 0.05\n${repeatKey(123, moveLeft)}` : ''}`));
    await sleep(restoreAfterMs);
  } finally {
    clipboard.writeText(original);
  }
}

// ─── Snippet expander ────────────────────────────────────────────────

let expander: ChildProcess | null = null;
let lastExpansion = { key: '', at: 0 };

function expandKeyword(keyword: string, delimiter: string): void {
  // A lingering expander and its replacement can both report one keystroke;
  // expansion is destructive, so drop the duplicate.
  const key = `${keyword}\u0000${delimiter}`;
  if (lastExpansion.key === key && Date.now() - lastExpansion.at < 250) return;
  lastExpansion = { key, at: Date.now() };
  enqueueClipboard(async () => {
    try {
      const snippet = getSnippetByKeyword(keyword);
      if (!snippet) return;
      const resolved = resolveSnippetPlaceholdersWithCursor(snippet.content, {});
      if (!resolved.text && resolved.cursorOffsetFromEnd === null) return;
      // The trailing delimiter sits between the {cursor-position} marker and the end.
      const moveLeft = resolved.cursorOffsetFromEnd ? resolved.cursorOffsetFromEnd + delimiter.length : 0;
      await replaceBeforeCaret(`${resolved.text}${delimiter}`, keyword.length + (delimiter ? 1 : 0), moveLeft);
    } catch (error) {
      console.error('[SnippetExpander] Failed to expand keyword:', error);
    }
  });
}

export function stopSnippetExpander(): void {
  // The CGEvent tap may outlive SIGTERM; stopProcess detaches it first and hard-kills later.
  stopProcess(expander, 1000);
  expander = null;
}

export function refreshSnippetExpander(): void {
  if (!isMac) return;
  stopSnippetExpander();
  const keywords = getAllSnippets().map((s) => (s.keyword || '').trim().toLowerCase()).filter(Boolean);
  if (!keywords.length) return;
  // A crashed earlier session can leave an expander tapping keystrokes; ours is not spawned yet.
  try { execFileSync('pkill', ['-f', 'native/snippet-expander'], { stdio: 'ignore' }); } catch {}
  const binary = nativeBinary('snippet-expander');
  if (!binary) return;
  try {
    const proc = spawnJsonLines(binary, [JSON.stringify(keywords)], 'SnippetExpander', (message) => {
      if (message?.keyword) expandKeyword(message.keyword, message.delimiter || '');
    });
    expander = proc;
    proc.on('exit', () => {
      if (expander !== proc) return;
      expander = null;
      console.warn('[SnippetExpander] Process exited unexpectedly, restarting...');
      setTimeout(refreshSnippetExpander, 500);
    });
    console.log(`[SnippetExpander] Started with ${keywords.length} keyword(s)`);
  } catch (error) {
    console.warn('[SnippetExpander] Failed to spawn native helper:', error);
  }
}

/** Send text to the visible AI prompt window instead of pasting it. */
export function divertToPrompt(prompt: BrowserWindow | null, text: string, beforeSend: () => void): boolean {
  if (!text || !prompt || prompt.isDestroyed() || !prompt.isVisible()) return false;
  beforeSend();
  prompt.webContents.send('prompt-insert-text', text);
  prompt.focus();
  return true;
}
