// Global shortcuts: the launcher shortcut, per-command hotkeys, Fn/modifier
// hotkeys (native CGEventTap watcher), and the Hyper key.
import { globalShortcut, type BrowserWindow } from 'electron';
import { execFileSync, execSync, type ChildProcess } from 'child_process';
import * as os from 'os';
import { loadSettings, saveSettings } from './settings-store';
import { nativeBinary } from './native-binary';
import { spawnJsonLines, stopProcess, sleep } from './proc';

type Source = 'launcher' | 'hotkey' | 'widget';
let deps: {
  toggleLauncher: () => void;
  runCommand: (commandId: string, source: Source) => Promise<boolean>;
  hyperComboWindows: () => Array<BrowserWindow | null>;
  openDevTools: () => boolean;
};
export function configureHotkeys(value: typeof deps): void { deps = value; }

const isMac = process.platform === 'darwin';
const COMMAND_TOKENS = ['cmd', 'command', 'meta', 'super', 'leftcmd', 'leftcommand', 'leftmeta', 'rightcmd', 'rightcommand', 'rightmeta'];
const ALT_TOKENS = ['alt', 'option', 'leftalt', 'leftoption', 'rightalt', 'rightoption'];
const CONTROL_TOKENS = ['ctrl', 'control'];

const splitShortcut = (shortcut: string) => String(shortcut || '').split('+').map((part) => part.trim()).filter(Boolean);
export const isHyperShortcut = (shortcut: string) => splitShortcut(shortcut).some((part) => /^(hyper|✦)$/i.test(part));

export function normalizeAccelerator(shortcut: string): string {
  const raw = String(shortcut || '').trim();
  const parts = splitShortcut(raw);
  if (!parts.length) return raw;
  const mods = parts.slice(0, -1).map((part) => part.toLowerCase());
  // Keep legacy Hyper shortcuts intact instead of downgrading them to plain keys.
  if (mods.some((token) => token === 'hyper' || token === '✦')) return raw;
  const has = (tokens: string[]) => mods.some((token) => tokens.includes(token));
  const cmdOrCtrl = has(['commandorcontrol', 'cmdorctrl']);
  const out = [
    (has(COMMAND_TOKENS) || (cmdOrCtrl && isMac)) && 'Command',
    (has(CONTROL_TOKENS) || (cmdOrCtrl && !isMac)) && 'Control',
    has(ALT_TOKENS) && 'Alt',
    has(['shift']) && 'Shift',
    has(['fn', 'function']) && 'Fn',
    /^period$/i.test(parts[parts.length - 1]) ? '.' : parts[parts.length - 1],
  ];
  return out.filter(Boolean).join('+');
}

// ─── Swallow the opening shortcut ────────────────────────────────────
// Without this, macOS beeps when the key-equivalent lands on the newly focused
// launcher while the key is still held.
let suppressShortcut = '';
let suppressUntil = 0;
const keyToken = (value: string) => {
  const key = String(value || '').toLowerCase();
  return key === ' ' || key === 'spacebar' ? 'space' : key === 'period' ? '.' : key;
};

export function shouldSuppressOpeningShortcutInput(input: any): boolean {
  if (Date.now() > suppressUntil || !suppressShortcut) return false;
  const parts = splitShortcut(suppressShortcut);
  const mods = new Set(parts.slice(0, -1).map((part) => part.toLowerCase()));
  const cmdOrCtrl = mods.has('commandorcontrol') || mods.has('cmdorctrl');
  const actualKey = keyToken(input?.key) || (String(input?.code || '').toLowerCase() === 'space' ? 'space' : '');
  return actualKey === keyToken(parts[parts.length - 1] || '')
    && !!input?.meta === (['command', 'cmd', 'meta', 'super'].some((m) => mods.has(m)) || cmdOrCtrl)
    && !!input?.control === (mods.has('control') || mods.has('ctrl') || (!isMac && cmdOrCtrl))
    && !!input?.alt === (mods.has('alt') || mods.has('option'))
    && !!input?.shift === mods.has('shift');
}

function unregisterShortcutVariants(shortcut: string): void {
  const raw = String(shortcut || '').trim();
  if (!raw) return;
  for (const variant of new Set([raw, normalizeAccelerator(raw)])) {
    try { globalShortcut.unregister(variant); } catch {}
  }
}

// ─── Hold/modifier shortcuts (native watcher) ────────────────────────

const MODIFIER_KEYCODES: Record<string, number> = {
  alt: 58, option: 58, leftoption: 58, leftalt: 58, rightoption: 61, rightalt: 61,
  command: 55, cmd: 55, meta: 55, leftcommand: 55, leftcmd: 55, leftmeta: 55,
  rightcommand: 54, rightcmd: 54, rightmeta: 54, control: 59, ctrl: 59, shift: 56,
};
const KEYCODES: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '=': 24, '9': 25, '7': 26, '-': 27, '8': 28, '0': 29,
  ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42, ',': 43, '/': 44,
  n: 45, m: 46, '.': 47, '`': 50, period: 47, comma: 43, slash: 44, semicolon: 41, quote: 39,
  tab: 48, space: 49, return: 36, enter: 36, escape: 53, fn: 63, function: 63, backspace: 51, delete: 117, forwarddelete: 117,
  up: 126, down: 125, left: 123, right: 124, home: 115, end: 119, pageup: 116, pagedown: 121,
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
  ...MODIFIER_KEYCODES,
};

export const isStandaloneModifierShortcut = (shortcut: string) => normalizeAccelerator(shortcut).trim().toLowerCase() in MODIFIER_KEYCODES;

export function parseHoldShortcutConfig(shortcut: string) {
  const parts = splitShortcut(normalizeAccelerator(shortcut)).map((part) => part.toLowerCase());
  if (!parts.length) return null;
  const key = parts[parts.length - 1];
  const keyCode = KEYCODES[key];
  if (!Number.isFinite(keyCode)) return null;
  // A standalone modifier key also sets its own flag, like the Fn key.
  const flag = (tokens: string[]) => tokens.includes(key) || parts.slice(0, -1).some((token) => tokens.includes(token));
  return {
    keyCode,
    cmd: flag(COMMAND_TOKENS.filter((token) => token !== 'super')),
    ctrl: flag(CONTROL_TOKENS),
    alt: flag(ALT_TOKENS),
    shift: flag(['shift']),
    fn: flag(['fn', 'function']),
  };
}

export const isFnShortcut = (shortcut: string) => !!parseHoldShortcutConfig(shortcut)?.fn;

const fnWatchers = new Map<string, { shortcut: string; proc: ChildProcess | null; restart: NodeJS.Timeout | null }>();

function startFnWatcher(commandId: string): void {
  const watcher = fnWatchers.get(commandId);
  const config = watcher && parseHoldShortcutConfig(watcher.shortcut);
  const binary = config?.fn ? nativeBinary('hotkey-hold-monitor') : null;
  if (!watcher || watcher.proc || !config || !binary) return;
  const flags = [config.cmd, config.ctrl, config.alt, config.shift, config.fn].map((on) => (on ? '1' : '0'));
  const proc = spawnJsonLines(binary, [String(config.keyCode), ...flags], 'Hotkey][fn-watcher', (message) => {
    if (message?.pressed) void deps.runCommand(commandId, 'hotkey');
  });
  watcher.proc = proc;
  const restart = () => {
    if (fnWatchers.get(commandId) !== watcher || watcher.proc !== proc) return;
    watcher.proc = null;
    watcher.restart = setTimeout(() => { watcher.restart = null; startFnWatcher(commandId); }, 120);
  };
  proc.on('error', restart);
  proc.on('exit', restart);
}

function stopFnWatcher(commandId: string): void {
  const watcher = fnWatchers.get(commandId);
  if (!watcher) return;
  if (watcher.restart) clearTimeout(watcher.restart);
  stopProcess(watcher.proc);
  fnWatchers.delete(commandId);
}

export function syncFnCommandWatchers(hotkeys: Record<string, string>): void {
  const desired = new Map(Object.entries(hotkeys || {})
    .map(([commandId, shortcut]) => [commandId, normalizeAccelerator(String(shortcut || '').trim())] as const)
    .filter(([, shortcut]) => shortcut && isFnShortcut(shortcut)));
  for (const [commandId, watcher] of fnWatchers) {
    if (desired.get(commandId) !== watcher.shortcut) stopFnWatcher(commandId);
  }
  for (const [commandId, shortcut] of desired) {
    if (!fnWatchers.has(commandId)) fnWatchers.set(commandId, { shortcut, proc: null, restart: null });
    startFnWatcher(commandId);
  }
}

export function stopAllFnCommandWatchers(): void {
  for (const commandId of [...fnWatchers.keys()]) stopFnWatcher(commandId);
}

// ─── Hyper key ───────────────────────────────────────────────────────

const HYPER_SOURCE_KEYCODES: Record<string, number> = {
  'caps-lock': 57, 'left-control': 59, 'left-shift': 56, 'left-option': 58, 'left-command': 55,
  'right-control': 62, 'right-shift': 60, 'right-option': 61, 'right-command': 54,
};
// CapsLock toggles at the IOKit level before events reach a CGEvent tap, so
// (like Karabiner and Hyperkey) remap it to F18 via hidutil and watch F18.
const CAPSLOCK_HID = 0x700000039;
const F18_HID = 0x70000006d;
const F18_KEYCODE = 79;
let capsLockRemapped = false;
let hyperProc: ChildProcess | null = null;
let hyperRestart: NodeJS.Timeout | null = null;
let hyperEnabled = false;

function setCapsLockRemap(enabled: boolean): void {
  try {
    const mappings: Array<{ HIDKeyboardModifierMappingSrc: number; HIDKeyboardModifierMappingDst: number }> = [];
    try {
      const raw = execSync('hidutil property --get UserKeyMapping 2>/dev/null', { encoding: 'utf-8' });
      for (const m of raw.matchAll(/HIDKeyboardModifierMappingSrc\s*=\s*(\d+)[^}]*HIDKeyboardModifierMappingDst\s*=\s*(\d+)/g)) {
        if (Number(m[1]) !== CAPSLOCK_HID) mappings.push({ HIDKeyboardModifierMappingSrc: Number(m[1]), HIDKeyboardModifierMappingDst: Number(m[2]) });
      }
    } catch {}
    if (enabled) mappings.push({ HIDKeyboardModifierMappingSrc: CAPSLOCK_HID, HIDKeyboardModifierMappingDst: F18_HID });
    execSync(`hidutil property --set '${JSON.stringify({ UserKeyMapping: mappings })}'`);
    capsLockRemapped = enabled;
    console.log(`[HyperKey] CapsLock ${enabled ? 'remapped to F18' : 'mapping restored'} via hidutil`);
  } catch (error) {
    console.warn('[HyperKey] Failed to update CapsLock mapping via hidutil:', error);
  }
}

function handleHyperCombo(key: string): void {
  // Always forward to renderers so the HotkeyRecorder can capture it.
  const combo = `Hyper+${key.length === 1 ? key.toUpperCase() : key}`;
  for (const win of deps.hyperComboWindows()) {
    if (win && !win.isDestroyed()) win.webContents.send('hyper-key-combo', combo);
  }
  const settings = loadSettings();
  const matches = (shortcut: string) => {
    const normalized = normalizeAccelerator(shortcut || '');
    return isHyperShortcut(normalized) && (normalized.split('+').pop() || '').trim().toLowerCase() === key.toLowerCase();
  };
  if (matches(settings.globalShortcut)) return deps.toggleLauncher();
  const hit = Object.entries(settings.commandHotkeys).find(([, hotkey]) => hotkey && matches(hotkey));
  if (hit) void deps.runCommand(hit[0], 'hotkey');
}

function startHyperKeyMonitor(): void {
  const { hyperKey } = loadSettings();
  if (hyperProc || !hyperKey.enabled) return;
  let keyCode = HYPER_SOURCE_KEYCODES[hyperKey.sourceKey];
  if (keyCode === undefined) return void console.warn('[HyperKey] Unknown source key:', hyperKey.sourceKey);
  const binary = nativeBinary('hyper-key-monitor');
  if (!binary) return;
  // "toggle" lets CapsLock pass through so a tap still toggles it.
  const tapBehavior = hyperKey.capsLockTapBehavior || 'escape';
  const remap = hyperKey.sourceKey === 'caps-lock' && tapBehavior !== 'toggle';
  if (remap) {
    setCapsLockRemap(true);
    keyCode = F18_KEYCODE;
  }
  hyperEnabled = true;
  const proc = spawnJsonLines(binary, [String(keyCode), tapBehavior, ...(remap ? ['remapped'] : [])], 'HyperKey', (message) => {
    if (message?.combo) handleHyperCombo(message.combo);
    if (message?.ready) console.log('[HyperKey] Monitor ready');
    if (message?.error) console.warn('[HyperKey] Monitor error:', message.error);
  });
  hyperProc = proc;
  const restart = () => {
    if (hyperProc !== proc) return;
    hyperProc = null;
    if (hyperEnabled) hyperRestart = setTimeout(() => { hyperRestart = null; if (hyperEnabled) startHyperKeyMonitor(); }, 250);
  };
  proc.on('error', restart);
  proc.on('exit', restart);
}

export function stopHyperKeyMonitor(): void {
  hyperEnabled = false;
  if (hyperRestart) clearTimeout(hyperRestart);
  hyperRestart = null;
  stopProcess(hyperProc);
  hyperProc = null;
  if (capsLockRemapped) setCapsLockRemap(false);
}

/** Restart to pick up configuration changes. */
export function syncHyperKeyMonitor(): void {
  stopHyperKeyMonitor();
  startHyperKeyMonitor();
}

// ─── Registration ────────────────────────────────────────────────────

let currentShortcut = '';
const registeredHotkeys = new Map<string, string>(); // shortcut → commandId
export const globalShortcutStatus = { requestedShortcut: '', activeShortcut: '', ok: true };

function registerLauncherShortcut(shortcut: string): boolean {
  return globalShortcut.register(shortcut, () => {
    suppressShortcut = shortcut;
    suppressUntil = Date.now() + 220;
    deps.toggleLauncher();
  });
}

export function registerGlobalShortcut(shortcut: string): boolean {
  const normalized = normalizeAccelerator(shortcut);
  globalShortcutStatus.requestedShortcut = normalized;
  if (currentShortcut) unregisterShortcutVariants(currentShortcut);
  try {
    if (registerLauncherShortcut(normalized)) {
      currentShortcut = globalShortcutStatus.activeShortcut = normalized;
      globalShortcutStatus.ok = true;
      console.log(`Global shortcut registered: ${normalized}`);
      return true;
    }
    console.error(`Failed to register shortcut: ${normalized}`);
    if (currentShortcut && currentShortcut !== normalized) try { registerLauncherShortcut(currentShortcut); } catch {}
  } catch (error) {
    console.error(`Error registering shortcut: ${error}`);
  }
  globalShortcutStatus.ok = false;
  return false;
}

export const getCurrentShortcut = () => currentShortcut;

function registerCommandShortcut(shortcut: string, commandId: string): boolean {
  try {
    const ok = globalShortcut.register(shortcut, () => void deps.runCommand(commandId, 'hotkey'));
    if (ok) registeredHotkeys.set(shortcut, commandId);
    return ok;
  } catch {
    return false;
  }
}

export function registerCommandHotkeys(hotkeys: Record<string, string>): void {
  for (const shortcut of registeredHotkeys.keys()) unregisterShortcutVariants(shortcut);
  registeredHotkeys.clear();
  for (const [commandId, shortcut] of Object.entries(hotkeys)) {
    const normalized = shortcut && normalizeAccelerator(shortcut);
    if (normalized && !isFnShortcut(normalized) && !isHyperShortcut(normalized)) registerCommandShortcut(normalized, commandId);
  }
  syncFnCommandWatchers(hotkeys);
  syncHyperKeyMonitor();
}

export function updateCommandHotkey(commandId: string, hotkey: string) {
  const hotkeys = { ...loadSettings().commandHotkeys };
  const normalized = hotkey ? normalizeAccelerator(hotkey) : '';
  const oldHotkey = hotkeys[commandId];
  if (oldHotkey) {
    unregisterShortcutVariants(oldHotkey);
    registeredHotkeys.delete(normalizeAccelerator(oldHotkey));
  }
  if (hotkey) {
    // Two commands must not share an accelerator.
    const conflict = Object.entries(hotkeys).find(([other, value]) => other !== commandId && normalizeAccelerator(value) === normalized);
    if (conflict) return { success: false, error: 'duplicate' as const, conflictCommandId: conflict[0] };
    const fn = isFnShortcut(normalized);
    const hyper = isHyperShortcut(normalized);
    // Bare modifiers only work through the native watcher, so reject them here.
    const ok = !isStandaloneModifierShortcut(normalized) && (fn
      ? !!nativeBinary('hotkey-hold-monitor')
      : hyper || registerCommandShortcut(normalized, commandId));
    if (!ok) {
      if (oldHotkey && !isFnShortcut(oldHotkey)) registerCommandShortcut(normalizeAccelerator(oldHotkey), commandId);
      return { success: false, error: 'unavailable' as const };
    }
  }
  hotkeys[commandId] = hotkey || '';
  saveSettings({ commandHotkeys: hotkeys });
  syncFnCommandWatchers(hotkeys);
  return { success: true as const };
}

const DEVTOOLS_SHORTCUT = normalizeAccelerator('CommandOrControl+Option+I');
export function registerDevToolsShortcut(): void {
  unregisterShortcutVariants(DEVTOOLS_SHORTCUT);
  if (process.env.NODE_ENV !== 'development') return;
  try {
    if (!globalShortcut.register(DEVTOOLS_SHORTCUT, () => deps.openDevTools() || console.warn('[DevTools] No window available.'))) {
      console.warn(`[DevTools] Failed to register shortcut: ${DEVTOOLS_SHORTCUT}`);
    }
  } catch (error) {
    console.warn(`[DevTools] Error registering shortcut: ${DEVTOOLS_SHORTCUT}`, error);
  }
}

/** Turn off Spotlight's ⌘Space / ⌥⌘Space and take ⌘Space for the launcher. */
export async function replaceSpotlightWithLauncherShortcut(): Promise<boolean> {
  let disabled = false;
  if (isMac) {
    const plist = `${os.homedir()}/Library/Preferences/com.apple.symbolichotkeys.plist`;
    for (const [key, mask] of [['64', 1048576], ['65', 1572864]] as const) {
      try {
        // PlistBuddy keeps the rest of the entry so macOS can re-enable it later.
        execFileSync('/usr/libexec/PlistBuddy', ['-c', `Set :AppleSymbolicHotKeys:${key}:enabled false`, plist]);
        disabled = true;
      } catch {
        try {
          execFileSync('/usr/bin/defaults', ['write', 'com.apple.symbolichotkeys', 'AppleSymbolicHotKeys', '-dict-add', key,
            `{ enabled = 0; value = { parameters = (32, 49, ${mask}); type = standard; }; }`]);
          disabled = true;
        } catch (error) {
          console.warn(`[Spotlight] Failed to disable macOS symbolic hotkey ${key}:`, error);
        }
      }
    }
    for (const proc of ['cfprefsd', 'SystemUIServer']) try { execFileSync('/usr/bin/killall', [proc]); } catch {}
  }
  const target = 'Command+Space';
  for (const delay of [0, 140, 340]) {
    if (delay) await sleep(delay);
    if (registerGlobalShortcut(target)) {
      saveSettings({ globalShortcut: target });
      if (!disabled && isMac) console.warn('[Spotlight] Spotlight shortcut might still be enabled.');
      return true;
    }
  }
  if (!disabled || !isMac) return false;
  // Symbolic hotkey changes take a moment to propagate: persist now, retry soon.
  saveSettings({ globalShortcut: target });
  setTimeout(() => { try { registerGlobalShortcut(target); } catch {} }, 1000);
  return true;
}
