// The status badge that no-view commands report progress through: a small
// click-through window near the bottom of the screen that never takes focus.
import { BrowserWindow, screen } from 'electron';
import { disableWindowAnimation } from './glass';

export type StatusVariant = 'processing' | 'success' | 'error';
const WIDTH = 340;
const HEIGHT = 60;

const HTML = `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;background:transparent;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",sans-serif;-webkit-font-smoothing:antialiased;user-select:none;pointer-events:none;transition:opacity 180ms ease}
.wrap{height:100%;padding:6px;box-sizing:border-box}
.card{height:100%;box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:0 12px;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:rgba(12,12,14,.78);box-shadow:0 2px 8px rgba(0,0,0,.12);backdrop-filter:blur(18px);color:rgba(255,255,255,.92);transition:background 180ms,border-color 180ms,color 180ms}
.card.success{border-color:rgba(52,211,153,.28);background:rgba(2,44,34,.72);color:#d1fae5}
.card.error{border-color:rgba(251,113,133,.3);background:rgba(76,5,25,.72);color:#ffe4e6}
.dot{width:8px;height:8px;flex:none;border-radius:999px;background:rgba(255,255,255,.9);box-shadow:0 0 0 4px rgba(255,255,255,.1);transition:background 180ms,box-shadow 180ms}
.processing .dot{animation:pulse 1s ease-in-out infinite}
.success .dot{background:#34d399;box-shadow:0 0 0 4px rgba(52,211,153,.18)}
.error .dot{background:#fb7185;box-shadow:0 0 0 4px rgba(251,113,133,.18)}
.text{font-size:12px;font-weight:600;line-height:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
@keyframes pulse{0%,100%{transform:scale(.9);opacity:.85}50%{transform:scale(1.15);opacity:1}}
</style></head><body><div class="wrap"><div id="card" class="card processing"><div class="dot"></div><div id="text" class="text"></div></div></div><script>
window.__scUpdate=(v,t)=>{card.className='card '+v;text.textContent=t;document.documentElement.style.opacity='1'};
window.__scFadeOut=()=>{document.documentElement.style.opacity='0'};
</script></body></html>`;

let win: BrowserWindow | null = null;
let hideTimer: NodeJS.Timeout | null = null;
let fadeTimer: NodeJS.Timeout | null = null;
// Bumped on every show/hide so stale async work and timers do nothing.
let seq = 0;

function clearTimers(): void {
  if (hideTimer) clearTimeout(hideTimer);
  if (fadeTimer) clearTimeout(fadeTimer);
  hideTimer = fadeTimer = null;
}

async function ensureWindow(): Promise<BrowserWindow | null> {
  if (win && !win.isDestroyed()) return win;
  const created = new BrowserWindow({
    width: WIDTH, height: HEIGHT, frame: false, titleBarStyle: 'hidden', hasShadow: false, resizable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, alwaysOnTop: true, focusable: false,
    show: false, transparent: true, backgroundColor: '#00000000', webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true },
  });
  win = created;
  disableWindowAnimation(created);
  created.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  created.setIgnoreMouseEvents(true, { forward: true });
  // pop-up-menu floats above normal app windows without screen-saver level's entitlement issues.
  created.setAlwaysOnTop(true, 'pop-up-menu');
  // Hidden windows are throttled; the badge must update immediately.
  created.webContents.setBackgroundThrottling(false);
  if (process.platform === 'darwin') created.setWindowButtonVisibility(false);
  created.on('closed', () => {
    if (win === created) win = null;
    seq += 1;
    clearTimers();
  });
  try {
    await created.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(HTML)}`);
    return created;
  } catch (error) {
    console.warn('[Status] Failed to load status window:', error);
    created.destroy();
    return null;
  }
}

function hide(): void {
  clearTimers();
  const current = ++seq;
  if (!win || win.isDestroyed()) return;
  const target = win;
  target.webContents.executeJavaScript('window.__scFadeOut()').catch(() => {});
  // A new show during the fade cancels the hide.
  fadeTimer = setTimeout(() => { if (current === seq && !target.isDestroyed()) target.hide(); }, 200);
}

export async function showStatus(variant: StatusVariant, text: string): Promise<void> {
  const current = ++seq;
  const target = await ensureWindow();
  if (!target || current !== seq) return;
  clearTimers();
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  target.setBounds({ x: area.x + Math.floor((area.width - WIDTH) / 2), y: area.y + Math.floor(area.height * 0.88 - HEIGHT / 2), width: WIDTH, height: HEIGHT });
  await target.webContents.executeJavaScript(`window.__scUpdate(${JSON.stringify(variant)}, ${JSON.stringify(String(text || ''))})`).catch((error) => {
    if (current === seq) console.warn('[Status] Failed to render status content:', error);
  });
  if (current !== seq || target.isDestroyed()) return;
  // Never steal focus from the user's app.
  target.showInactive();
  target.moveTop();
  if (variant !== 'processing') hideTimer = setTimeout(() => { if (current === seq) hide(); }, 3000);
}
