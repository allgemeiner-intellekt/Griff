// System-wide `:name` emoji trigger: a native keystroke monitor plus a small
// non-focusable picker window drawn at the caret.
import { BrowserWindow, screen } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import type { ChildProcess } from 'child_process';
import { loadSettings } from './settings-store';
import { nativeBinary } from './native-binary';
import { disableWindowAnimation } from './glass';
import { spawnJsonLines, stopProcess } from './proc';
import { replaceBeforeCaret } from './text-input';

type Emoji = { name: string; emoji: string; keywords: string[] };
type Caret = { x: number; y: number; w: number; h: number };

let data: Emoji[] | null = null;
function emojiData(): Emoji[] {
  if (data) return data;
  let loaded: Emoji[] = [];
  try {
    // emoji-data.json is copied next to main.js at build time; dev reads the source.
    const file = [path.join(__dirname, 'emoji-data.json'), path.join(__dirname, '..', '..', 'src', 'main', 'emoji-data.json')].find(fs.existsSync);
    if (!file) console.warn('[EmojiTrigger] emoji-data.json not found');
    else loaded = JSON.parse(fs.readFileSync(file, 'utf8')).map((r: any) => ({ name: r.n, emoji: r.e, keywords: r.k || [] }));
  } catch (error) {
    console.warn('[EmojiTrigger] Failed to load emoji-data.json:', error);
  }
  return (data = loaded);
}

/** Exact name, then name prefix, keyword prefix, and substring matches. */
export function searchEmoji(query: string, max = 8): Emoji[] {
  if (!query) return [];
  const q = query.toLowerCase();
  const rank = (e: Emoji) => e.name === q ? 0 : e.name.startsWith(q) ? 1 : e.keywords.some((k) => k.startsWith(q)) ? 2
    : e.name.includes(q) || e.keywords.some((k) => k.includes(q)) ? 3 : -1;
  const buckets: Emoji[][] = [[], [], [], []];
  for (const e of emojiData()) {
    const r = rank(e);
    if (r >= 0) buckets[r].push(e);
  }
  return buckets.flat().slice(0, max);
}

const PICKER_HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;-webkit-font-smoothing:antialiased;user-select:none;pointer-events:none;color:rgba(255,255,255,.92)}
*{box-sizing:border-box}body{display:flex;align-items:flex-start}
#wrap{display:inline-flex;flex-direction:column;align-items:center;gap:5px}
#card{display:inline-flex;align-items:center;gap:2px;padding:5px 6px;border-radius:12px;background:rgba(18,18,20,.86);border:1px solid rgba(255,255,255,.1);box-shadow:0 6px 22px rgba(0,0,0,.38);backdrop-filter:blur(24px) saturate(160%)}
.item{display:flex;align-items:center;justify-content:center;width:36px;height:36px;border-radius:8px;font-size:26px;line-height:1;transition:background 60ms,transform 60ms}
.item.sel{background:rgba(86,140,255,.95);transform:scale(1.06)}
#hint{display:inline-flex;align-items:center;gap:5px;padding:0 7px;border-radius:8px;background:rgba(18,18,20,.78);border:1px solid rgba(255,255,255,.13);color:rgba(255,255,255,.76);font-size:10.5px;font-weight:500;line-height:18px;box-shadow:0 5px 16px rgba(0,0,0,.3)}
kbd{display:inline-flex;align-items:center;justify-content:center;min-width:18px;height:14px;padding:0 4px;border-radius:4px;background:rgba(255,255,255,.14);color:rgba(255,255,255,.88);font:inherit;font-size:9px;line-height:14px}
</style></head><body><div id="wrap"><div id="card"></div><div id="hint">Press <kbd>Esc</kbd> to close</div></div><script>
window.__render=(m,s)=>{document.getElementById('card').innerHTML=(m||[]).map((e,i)=>'<div class="item'+(i===s?' sel':'')+'">'+e.emoji+'</div>').join('')};
</script></body></html>`;

let monitor: ChildProcess | null = null;
let picker: BrowserWindow | null = null;
const state = { query: '', prefixLen: 1, selected: 0 };

const send = (cmd: Record<string, unknown>) => { try { monitor?.stdin?.write(`${JSON.stringify(cmd)}\n`); } catch {} };

async function ensurePicker(): Promise<BrowserWindow | null> {
  if (picker && !picker.isDestroyed()) return picker;
  // Explicit x/y so it never flashes at screen center; it is moved before showing.
  const win = new BrowserWindow({
    width: 340, height: 80, x: 0, y: 0, frame: false, transparent: true, backgroundColor: '#00000000', hasShadow: false,
    resizable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true,
    focusable: false, show: false, acceptFirstMouse: false, webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  picker = win;
  disableWindowAnimation(win);
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: false });
  win.setAlwaysOnTop(true, 'pop-up-menu');
  win.webContents.setBackgroundThrottling(false);
  if (process.platform === 'darwin') win.setWindowButtonVisibility(false);
  win.on('closed', () => { if (picker === win) picker = null; });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PICKER_HTML)}`);
    return win;
  } catch (error) {
    console.warn('[EmojiTrigger] Failed to load picker window:', error);
    win.destroy();
    return null;
  }
}

function placeAtCaret(win: BrowserWindow, caret: Caret | null): void {
  const [width, height] = win.getSize();
  const cursor = screen.getCursorScreenPoint();
  const anchor = caret ? { x: caret.x, y: caret.y + caret.h + 2, top: caret.y } : { x: cursor.x + 4, y: cursor.y + 18, top: cursor.y };
  const area = screen.getDisplayNearestPoint(anchor).workArea;
  let { x, y } = anchor;
  if (x + width > area.x + area.width) x = area.x + area.width - width - 4;
  if (x < area.x) x = area.x + 4;
  // Flip above the caret when it would run off the bottom of the screen.
  if (y + height > area.y + area.height) y = anchor.top - height - 2;
  if (y < area.y) y = area.y + 4;
  // setBounds is more reliable than setPosition on hidden windows.
  win.setBounds({ x: Math.round(x), y: Math.round(y), width, height });
}

const draw = (win: BrowserWindow, matches: Emoji[]) =>
  win.webContents.executeJavaScript(`window.__render(${JSON.stringify(matches)}, ${state.selected});`, true).catch(() => {});

async function showMatches(query: string, caret: Caret | null, prefixLen: number, bundleId: string): Promise<void> {
  const excluded = (loadSettings().emojiPickerExcludedAppBundleIds || []).map((id) => String(id || '').trim().toLowerCase());
  if (bundleId.trim() && excluded.includes(bundleId.trim().toLowerCase())) return send({ cmd: 'dismiss' });
  Object.assign(state, { query, prefixLen, selected: 0 });
  const matches = searchEmoji(query);
  if (!matches.length) return hidePicker();
  const win = await ensurePicker();
  if (!win) return;
  placeAtCaret(win, caret);
  await draw(win, matches);
  if (!win.isVisible()) {
    win.showInactive();
    // macOS may not commit setBounds on a hidden window; apply it again.
    placeAtCaret(win, caret);
  }
  send({ cmd: 'intercept', enabled: true });
}

function hidePicker(): void {
  // Reset so a stale prefix length can never corrupt the deletion count.
  Object.assign(state, { query: '', prefixLen: 1, selected: 0 });
  send({ cmd: 'intercept', enabled: false });
  if (picker && !picker.isDestroyed() && picker.isVisible()) picker.hide();
}

function navigate(key: string): void {
  const matches = searchEmoji(state.query);
  if (!matches.length || key === 'escape') return hidePicker();
  if (key === 'left' || key === 'right') {
    if (!picker || picker.isDestroyed() || !picker.isVisible()) return;
    state.selected = (state.selected + (key === 'left' ? -1 : 1) + matches.length) % matches.length;
    void draw(picker, matches);
    return;
  }
  if (key !== 'enter' && key !== 'tab') return;
  const pick = matches[state.selected];
  const deleteCount = state.query.length + state.prefixLen;
  hidePicker();
  if (!pick) return;
  send({ cmd: 'dismiss' });
  // Target whatever is frontmost now: the launcher was never opened, so the
  // remembered frontmost app may be stale.
  void replaceBeforeCaret(pick.emoji, deleteCount, 0, 300).catch((error) => console.warn('[EmojiTrigger] Failed to insert emoji:', error));
}

export function stopEmojiTriggerMonitor(): void {
  stopProcess(monitor);
  monitor = null;
  hidePicker();
}

export function refreshEmojiTriggerMonitor(): void {
  stopEmojiTriggerMonitor();
  const settings = loadSettings();
  if (process.platform !== 'darwin' || !settings.emojiPickerEnabled || settings.disabledCommands?.includes('system-emoji-picker')) return;
  const binary = nativeBinary('emoji-trigger-monitor');
  if (!binary) return;
  const dev = process.env.NODE_ENV === 'development';
  try {
    const proc = spawnJsonLines(binary, [settings.emojiPickerTriggerPrefix || ':'], 'EmojiTrigger', (message) => {
      if (message?.type === 'query' && typeof message.value === 'string') {
        const c = message.caret;
        const caret = typeof c?.x === 'number' ? { x: c.x, y: c.y, w: c.w, h: c.h } : null;
        // Log metadata only, never the typed text.
        if (dev) console.log(`[EmojiTrigger] queryLen=${message.value.length} caret=${caret ? `${Math.round(caret.x)},${Math.round(caret.y)} tier=${c?.tier ?? '?'}` : 'null'}`);
        void showMatches(message.value, caret, message.prefixLen > 0 ? message.prefixLen : 1, String(message.bundleId || ''));
      } else if (message?.type === 'dismiss') hidePicker();
      else if (message?.type === 'nav' && typeof message.key === 'string') navigate(message.key);
    }, { stdin: true, env: dev ? { ...process.env, AX_CARET_DEBUG: '1' } : process.env });
    monitor = proc;
    proc.on('exit', () => {
      if (monitor !== proc) return;
      monitor = null;
      hidePicker();
    });
    console.log('[EmojiTrigger] Started system-wide emoji monitor');
  } catch (error) {
    console.warn('[EmojiTrigger] Failed to spawn native helper:', error);
  }
}
