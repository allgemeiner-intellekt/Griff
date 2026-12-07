/**
 * Command registry: installed applications, System Settings panes, script
 * commands, quick links, and built-in commands. Icons come from .icns files
 * (sips) or NSWorkspace (JXA) and are cached on disk; the catalog itself is
 * cached on disk so a cold start shows the last list immediately.
 */
import { app } from 'electron';
import { exec, execFile, spawn } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { isRetiredSystemCommand } from '../shared/retired-commands';
import { APP_NAME, buildAppDeepLink } from '../shared/app-identity';
import { discoverScriptCommands } from './script-command-runner';
import { getAllQuickLinks, getQuickLinkCommandId } from './quicklink-store';
import { loadSettings, getSearchApplicationsScope } from './settings-store';
import { createCommandCatalogCache } from './command-catalog-cache';

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

export interface CommandInfo {
  id: string;
  title: string;
  subtitle?: string;
  keywords?: string[];
  iconDataUrl?: string;
  iconEmoji?: string;
  iconName?: string;
  category: 'app' | 'settings' | 'system' | 'script';
  /** .app path for apps, bundle identifier for settings panes, script path for scripts. */
  path?: string;
  /** Script command mode (fullOutput, compact, silent, inline). */
  mode?: string;
  /** Refresh interval for inline script commands, e.g. 1m or 12h. */
  interval?: string;
  disabledByDefault?: boolean;
  needsConfirmation?: boolean;
  /** Always listed first, even while searching. */
  alwaysOnTop?: boolean;
  commandArgumentDefinitions?: Array<{ name: string; required?: boolean; type?: string; placeholder?: string; title?: string; data?: Array<{ title?: string; value?: string }> }>;
  /** e.g. griff://script-commands/<slug> or griff://commands/<id>. */
  deeplink?: string;
  /** Bundle on disk, for icon extraction during discovery only. */
  _bundlePath?: string;
}

// ─── Built-in commands ───────────────────────────────────────────────

/** Lucide glyph centered on a gradient tile (64×64). */
const badge = (from: string, to: string, body: string) => `data:image/svg+xml;base64,${Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64" fill="none"><defs><linearGradient id="bg" x1="12" y1="10" x2="52" y2="54" gradientUnits="userSpaceOnUse"><stop stop-color="${from}" stop-opacity="0.7"/><stop offset="1" stop-color="${to}" stop-opacity="0.82"/></linearGradient></defs><rect x="8" y="8" width="48" height="48" rx="15" fill="url(#bg)"/><g transform="translate(18,18) scale(1.167)" stroke="rgba(255,255,255,0.92)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`,
).toString('base64')}`;

const ICONS: Record<string, string> = {
  quitAll: badge('#fda4af', '#be123c', '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>'),
  sleep: badge('#c4b5fd', '#7c3aed', '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'),
  restart: badge('#93c5fd', '#1d4ed8', '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/>'),
  lock: badge('#fcd34d', '#b45309', '<rect width="18" height="11" x="3" y="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>'),
  logout: badge('#fdba74', '#ea580c', '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/>'),
  trash: badge('#6ee7b7', '#047857', '<polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/>'),
  reset: badge('#7dd3fc', '#0369a1', '<polyline points="5 9 2 12 5 15"/><polyline points="9 5 12 2 15 5"/><polyline points="15 19 12 22 9 19"/><polyline points="19 9 22 12 19 15"/><line x1="2" y1="12" x2="22" y2="12"/><line x1="12" y1="2" x2="12" y2="22"/>'),
  appearance: badge('#cbd5e1', '#475569', '<circle cx="12" cy="12" r="10"/><path d="M12 2a10 10 0 0 1 0 20z" fill="rgba(255,255,255,0.92)"/>'),
  shutdown: badge('#fca5a5', '#dc2626', '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/>'),
};

// id (without "system-") | title | keywords | subtitle | icon | "!" when it asks for confirmation
const SYSTEM_COMMANDS = `
cursor-prompt|Inline AI Prompt|ai,prompt,cursor,inline,rewrite,edit,command+shift+k
clipboard-manager|Clipboard History|clipboard,history,copy,paste,manager
emoji-picker|Emoji Picker|emoji,picker,trigger,smiley,emoticon
reset-launcher-position|Reset Launcher Position|reset,position,center,move,launcher,window,default||reset
open-settings|Griff Settings|settings,preferences,config,configuration,griff
open-ai-settings|Griff AI|ai,model,provider,openai,anthropic,gemini,ollama,griff
menu-item-search|Search Menu Items|menu,search,menu item,commands,actions,accessibility,app menu,toolbar
window-management|Window Management|window,manage,tile,snap,top left,top right,bottom left,bottom right,third,fourth,sixth,grid,auto organize
window-management-left|Window: Left Half|window,management,left,half,tile,snap
window-management-right|Window: Right Half|window,management,right,half,tile,snap
window-management-top|Window: Top Half|window,management,top,half,tile,snap
window-management-bottom|Window: Bottom Half|window,management,bottom,half,tile,snap
window-management-center|Window: Center|window,management,center,middle,resize
window-management-center-80|Window: Almost Maximize|window,management,center,middle,80%,resize,almost maximize
window-management-fill|Window: Maximize|window,management,maximize,fill,fullscreen
window-management-maximize-width|Window: Maximize Width|window,management,maximize,width,horizontal,fill,stretch
window-management-maximize-height|Window: Maximize Height|window,management,maximize,height,vertical,fill,stretch
window-management-top-left|Window: Top Left|window,management,top,left,quadrant
window-management-top-right|Window: Top Right|window,management,top,right,quadrant
window-management-bottom-left|Window: Bottom Left|window,management,bottom,left,quadrant
window-management-bottom-right|Window: Bottom Right|window,management,bottom,right,quadrant
window-management-first-third|Window: First Third|window,management,first,third,left third,tile,snap
window-management-center-third|Window: Center Third|window,management,center,third,middle third,tile,snap
window-management-last-third|Window: Last Third|window,management,last,third,right third,tile,snap
window-management-first-two-thirds|Window: First Two Thirds|window,management,first,two thirds,left two thirds,tile,snap
window-management-center-two-thirds|Window: Center Two Thirds|window,management,center,two thirds,middle,tile,snap
window-management-last-two-thirds|Window: Last Two Thirds|window,management,last,two thirds,right two thirds,tile,snap
window-management-first-fourth|Window: First Fourth|window,management,first,fourth,left fourth,tile,snap
window-management-second-fourth|Window: Second Fourth|window,management,second,fourth,tile,snap
window-management-third-fourth|Window: Third Fourth|window,management,third,fourth,tile,snap
window-management-last-fourth|Window: Last Fourth|window,management,last,fourth,right fourth,tile,snap
window-management-first-three-fourths|Window: First Three Fourths|window,management,first,three fourths,left three fourths,tile,snap
window-management-center-three-fourths|Window: Center Three Fourths|window,management,center,three fourths,middle,tile,snap
window-management-last-three-fourths|Window: Last Three Fourths|window,management,last,three fourths,right three fourths,tile,snap
window-management-top-left-sixth|Window: Top Left Sixth|window,management,top,left,sixth,grid
window-management-top-center-sixth|Window: Top Center Sixth|window,management,top,center,sixth,grid
window-management-top-right-sixth|Window: Top Right Sixth|window,management,top,right,sixth,grid
window-management-bottom-left-sixth|Window: Bottom Left Sixth|window,management,bottom,left,sixth,grid
window-management-bottom-center-sixth|Window: Bottom Center Sixth|window,management,bottom,center,sixth,grid
window-management-bottom-right-sixth|Window: Bottom Right Sixth|window,management,bottom,right,sixth,grid
window-management-increase-size-10|Window: Increase Size by 10%|window,management,increase,size,10%
window-management-decrease-size-10|Window: Decrease Size by 10%|window,management,decrease,size,10%
window-management-increase-left-10|Window: Increase Left by 10%|window,management,increase,left,10%
window-management-increase-right-10|Window: Increase Right by 10%|window,management,increase,right,10%
window-management-increase-top-10|Window: Increase Top by 10%|window,management,increase,top,10%
window-management-increase-bottom-10|Window: Increase Bottom by 10%|window,management,increase,bottom,10%
window-management-decrease-left-10|Window: Decrease Left by 10%|window,management,decrease,left,10%
window-management-decrease-right-10|Window: Decrease Right by 10%|window,management,decrease,right,10%
window-management-decrease-top-10|Window: Decrease Top by 10%|window,management,decrease,top,10%
window-management-decrease-bottom-10|Window: Decrease Bottom by 10%|window,management,decrease,bottom,10%
window-management-move-up-10|Window: Move Up by 10%|window,management,move,up,10%
window-management-move-down-10|Window: Move Down by 10%|window,management,move,down,10%
window-management-move-left-10|Window: Move Left by 10%|window,management,move,left,10%
window-management-move-right-10|Window: Move Right by 10%|window,management,move,right,10%
open-extensions-settings|Griff Extensions|extensions,store,community,hotkey,griff
open-onboarding|Griff Onboarding|welcome,onboarding,intro,setup,griff
quit-launcher|Quit Griff|exit,close,quit,stop
create-snippet|Create Snippet|snippet,create,new,text expansion
search-snippets|Search Snippets|snippet,search,find,text expansion
search-notes|Search Notes|notes,search,find,markdown,writing
create-note|Create Note|notes,create,new,markdown,writing
search-canvases|Search Canvases|canvas,search,find,drawing,whiteboard,excalidraw,sketch,diagram
create-canvas|Create Canvas|canvas,create,new,drawing,whiteboard,excalidraw,sketch,diagram
create-quicklink|Create Quick Link|quick link,quicklink,create,new,url
search-quicklinks|Search Quick Links|quick link,quicklink,search,find,url
search-files|Search Files|files,finder,search,find,open
search-web|Search Web|web,search,google,duckduckgo,bang|Search
search-open-tabs|Search Open Tabs|browser,tabs,open tabs,search,find,web|Browser
search-bookmarks|Search Bookmarks|browser,bookmarks,favorites,search,find,web|Browser
search-history|Search History|browser,history,visited,search,find,web|Browser
my-schedule|My Schedule|calendar,schedule,agenda,events,today,upcoming
camera|Open Camera|open,camera,photo,webcam,capture,picture
create-script-command|Create Script Command|script,command,create,custom,raycast,shell
open-script-commands|Open Script Commands Folder|script,command,folder,directory,raycast,custom
import-snippets|Import Snippets|snippet,import,load,file
export-snippets|Export Snippets|snippet,export,save,backup,file
close-all-apps|Quit All Apps|close,quit,all,apps,applications,exit,kill|Quit all running applications|quitAll|!
sleep|Sleep|sleep,power,rest,suspend,hibernate|Put the Mac to sleep|sleep
restart|Restart|restart,reboot,power,reset|Restart the Mac|restart|!
lock-screen|Lock Screen|lock,screen,security,password,suspend|Lock the screen|lock
logout|Log Out|logout,log out,sign out,session,user|Log out of the current user session|logout|!
empty-trash|Empty Trash|trash,empty,delete,bin,garbage,clean,recycle|Permanently delete items in the Trash|trash|!
toggle-appearance|Toggle System Appearance|dark,light,mode,appearance,theme,toggle,system,display,contrast|Switch between dark and light mode|appearance
shutdown|Shutdown|shutdown,shut down,power off,turn off,halt,power|Shut down the Mac|shutdown|!
`;

function systemCommands(): CommandInfo[] {
  return SYSTEM_COMMANDS.trim().split('\n').map((row) => {
    const [id, title, keywords, subtitle, icon, confirm] = row.split('|');
    return {
      id: `system-${id}`, title, keywords: keywords.split(','), category: 'system' as const,
      ...(subtitle ? { subtitle } : {}), ...(icon ? { iconDataUrl: ICONS[icon] } : {}), ...(confirm ? { needsConfirmation: true } : {}),
    };
  });
}

// ─── Caches ──────────────────────────────────────────────────────────

const commandCatalog = createCommandCatalogCache({ discover: discoverAndBuildCommands, ttlMs: 30 * 60_000, staleRefreshCooldownMs: 15_000 });
// Only valid publications reach disk; obsolete scans cannot seed the next launch.
commandCatalog.subscribe(saveDiskCache);

// The catalog without icons (those are cached per bundle). Bump the version on breaking shape changes.
const DISK_CACHE_VERSION = 1;
const diskCachePath = () => path.join(app.getPath('userData'), 'commands-disk-cache.json');

function saveDiskCache(commands: CommandInfo[]): void {
  try {
    fs.writeFileSync(diskCachePath(), JSON.stringify({ version: DISK_CACHE_VERSION, commands: commands.map(({ iconDataUrl: _icon, ...rest }) => rest) }), 'utf-8');
  } catch (error) {
    console.warn('[Commands] Failed to save commands disk cache:', error);
  }
}

/** After app ready: seed the catalog from disk, marked stale. */
export function initCommandsCache(): void {
  try {
    const parsed = JSON.parse(fs.readFileSync(diskCachePath(), 'utf-8'));
    if (parsed?.version !== DISK_CACHE_VERSION) return;
    const commands: CommandInfo[] = parsed.commands.filter((cmd: CommandInfo) => !isRetiredSystemCommand(cmd.id));
    for (const cmd of commands) {
      const icon = cmd.path ? getCachedIcon(cmd.path) : undefined;
      if (icon) cmd.iconDataUrl = icon;
    }
    commandCatalog.seedStale(commands);
    console.log(`[Commands] Loaded ${commands.length} commands from disk cache`);
  } catch {}
}

/** Subscribers run after a valid discovery has replaced the cached catalog. */
export const onCommandsPublished = (listener: (commands: CommandInfo[]) => void | Promise<void>) => commandCatalog.subscribe(listener);
export const refreshCommandsNow = () => commandCatalog.refresh();
export const getAvailableCommands = () => commandCatalog.read();
export const invalidateCache = () => commandCatalog.invalidate();

// v6 dropped cached generic settings icons.
function iconCacheFile(bundlePath: string): string {
  const dir = path.join(app.getPath('userData'), 'icon-cache');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `v6-${crypto.createHash('md5').update(bundlePath).digest('hex')}.b64`);
}
function getCachedIcon(bundlePath: string): string | undefined {
  try { return fs.readFileSync(iconCacheFile(bundlePath), 'utf-8'); } catch { return undefined; }
}
function setCachedIcon(bundlePath: string, dataUrl: string): void {
  try { fs.writeFileSync(iconCacheFile(bundlePath), dataUrl); } catch {}
}

// ─── Icons ───────────────────────────────────────────────────────────

let iconCounter = 0;
async function pngDataUrl(source: string, convert: boolean): Promise<string | undefined> {
  const out = convert ? path.join(app.getPath('temp'), `launcher-icon-${++iconCounter}.png`) : source;
  try {
    await execAsync(`/usr/bin/sips ${convert ? '-s format png ' : ''}-z 64 64 "${source}" --out "${out}" 2>/dev/null`);
    const png = fs.readFileSync(out);
    return png.length > 100 ? `data:image/png;base64,${png.toString('base64')}` : undefined;
  } catch {
    return undefined;
  } finally {
    if (convert) try { fs.unlinkSync(out); } catch {}
  }
}

async function readPlist(file: string): Promise<Record<string, any> | null> {
  try {
    if (!fs.existsSync(file)) return null;
    return JSON.parse((await execAsync(`/usr/bin/plutil -convert json -o - "${file.replace(/"/g, '\\"')}" 2>/dev/null`)).stdout);
  } catch {
    return null;
  }
}
const readInfoPlist = (bundlePath: string) => readPlist(path.join(bundlePath, 'Contents', 'Info.plist'));

/** Disk cache, then the bundle's .icns; undefined leaves it for the NSWorkspace batch. */
async function getIconDataUrl(bundlePath: string): Promise<string | undefined> {
  const cached = getCachedIcon(bundlePath);
  if (cached) return cached;
  const resources = path.join(bundlePath, 'Contents', 'Resources');
  const candidates: string[] = [];
  const name = (await readInfoPlist(bundlePath).catch(() => null)) as any;
  const iconFile = name?.CFBundleIconFile || name?.CFBundleIconName;
  if (iconFile) candidates.push(path.join(resources, iconFile), path.join(resources, `${iconFile}.icns`));
  let files: string[] = [];
  try { files = fs.readdirSync(resources); } catch {}
  candidates.push(...['icon.icns', 'AppIcon.icns', 'SharedAppIcon.icns'].filter((f) => files.includes(f)).map((f) => path.join(resources, f)));
  const anyIcns = files.find((f) => f.endsWith('.icns'));
  if (anyIcns) candidates.push(path.join(resources, anyIcns));
  for (const file of candidates) {
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) continue;
    const icon = await pngDataUrl(file, true);
    if (icon) {
      setCachedIcon(bundlePath, icon);
      return icon;
    }
  }
  return undefined;
}

/** NSWorkspace icons for bundles without an .icns (e.g. Assets.car-only settings panes). */
async function batchIconsViaWorkspace(bundlePaths: string[]): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (!bundlePaths.length) return result;
  const stamp = Date.now();
  const tmpDir = path.join(app.getPath('temp'), `launcher-ws-icons-${stamp}`);
  const pathsFile = path.join(app.getPath('temp'), `launcher-icon-paths-${stamp}.json`);
  const scriptFile = path.join(app.getPath('temp'), `launcher-icon-script-${stamp}.js`);
  try {
    fs.mkdirSync(tmpDir, { recursive: true });
    fs.writeFileSync(pathsFile, JSON.stringify(bundlePaths));
    fs.writeFileSync(scriptFile, `ObjC.import("AppKit");
var data = $.NSData.dataWithContentsOfFile(${JSON.stringify(pathsFile)});
var paths = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
var outputDir = ${JSON.stringify(tmpDir)};
var ws = $.NSWorkspace.sharedWorkspace;
var results = {};
for (var i = 0; i < paths.length; i++) {
  try {
    var icon = ws.iconForFile(paths[i]);
    icon.setSize({width: 64, height: 64});
    var png = $.NSBitmapImageRep.imageRepWithData(icon.TIFFRepresentation).representationUsingTypeProperties(4, $({}));
    png.writeToFileAtomically(outputDir + "/" + i + ".png", true);
    results[paths[i]] = outputDir + "/" + i + ".png";
  } catch (e) {}
}
$.NSString.alloc.initWithUTF8String(JSON.stringify(results)).writeToFileAtomicallyEncodingError(outputDir + "/map.json", true, 4, null);`);
    await execAsync(`/usr/bin/osascript -l JavaScript "${scriptFile}" 2>/dev/null`);
    const map: Record<string, string> = JSON.parse(fs.readFileSync(path.join(tmpDir, 'map.json'), 'utf-8'));
    for (const [bundlePath, png] of Object.entries(map)) {
      const icon = await pngDataUrl(png, false);
      if (!icon) continue;
      result.set(bundlePath, icon);
      setCachedIcon(bundlePath, icon);
    }
  } catch (error) {
    console.warn('Batch icon extraction via NSWorkspace failed:', error);
  } finally {
    for (const file of [tmpDir, pathsFile, scriptFile]) try { fs.rmSync(file, { recursive: true, force: true }); } catch {}
  }
  return result;
}

// ─── Localized names ─────────────────────────────────────────────────

function localeCandidates(): string[] {
  const set = new Set<string>();
  const add = (raw: string | undefined) => {
    const value = String(raw || '').trim().replace(/-/g, '_');
    if (!value) return;
    const lower = value.toLowerCase();
    const extra = ['zh_hans', 'zh_cn', 'zh_sg'].includes(lower) ? ['zh_Hans', 'zh_CN', 'zh']
      : ['zh_hant', 'zh_tw', 'zh_hk', 'zh_mo'].includes(lower) ? ['zh_Hant', 'zh_TW', 'zh_HK', 'zh'] : lower === 'en' ? ['en_US', 'en_GB'] : [];
    for (const candidate of [value, value.split('_')[0], ...extra]) if (candidate) set.add(candidate);
  };
  const language = loadSettings().appLanguage;
  if (language && language !== 'system') add(language);
  add(Intl.DateTimeFormat().resolvedOptions().locale);
  add(String(process.env.LANG || '').split('.')[0]);
  ['en_US', 'en_GB', 'en'].forEach(add);
  return [...set];
}

/** NSBundle's localized value for the first key present. */
async function localizedViaSystem(bundlePath: string, keys: string[]): Promise<string | undefined> {
  const script = `ObjC.import("Foundation");
const keys = ${JSON.stringify(keys)};
const text = (v) => { try { const u = ObjC.unwrap(v); return u == null ? "" : String(u).trim(); } catch (e) { return ""; } };
let resolved = "";
const bundle = $.NSBundle.bundleWithPath($(${JSON.stringify(bundlePath)}));
if (bundle) {
  for (const key of keys) { resolved = text(bundle.objectForInfoDictionaryKey($(key))); if (resolved) break; }
  if (!resolved) {
    for (const key of keys) {
      const raw = bundle.infoDictionary ? text(bundle.infoDictionary.objectForKey($(key))) : "";
      if (!raw) continue;
      for (const table of ["InfoPlist", "Localizable"]) {
        const localized = text(bundle.localizedStringForKeyValueTable($(raw), $(raw), $(table)));
        if (localized && localized !== raw) { resolved = localized; break; }
      }
      resolved = resolved || raw;
      break;
    }
  }
}
resolved;`;
  try {
    return String((await execFileAsync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script])).stdout || '').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** The display name: NSBundle first, then .loctable/.strings tables (root, then per locale). */
async function localizedBundleName(bundlePath: string): Promise<string | undefined> {
  const resources = path.join(bundlePath, 'Contents', 'Resources');
  if (!fs.existsSync(resources)) return undefined;
  const keys = ['CFBundleDisplayName', 'CFBundleName'];
  const fromSystem = await localizedViaSystem(bundlePath, keys);
  if (fromSystem) return fromSystem;
  const locales = localeCandidates();
  const pick = (record: any) => (record && typeof record === 'object' ? keys.map((key) => record[key]).find((v) => typeof v === 'string' && v.trim())?.trim() : undefined);
  const fromTable = (table: any) => pick(table) || locales.map((locale) => pick(table?.[locale])).find(Boolean);
  for (const table of ['InfoPlist', 'Localizable']) {
    const files = [path.join(resources, `${table}.loctable`), path.join(resources, `${table}.strings`), ...locales.map((locale) => path.join(resources, `${locale}.lproj`, `${table}.strings`))];
    for (const file of files) {
      const value = fromTable(await readPlist(file));
      if (value) return value;
    }
  }
  return undefined;
}

// ─── Applications ────────────────────────────────────────────────────

const searchText = (value: string) => String(value || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();

function appKeywords(displayName: string, rawName: string, bundleId?: string): string[] {
  const set = new Set([displayName, rawName, bundleId || ''].map(searchText).filter(Boolean));
  const compact = rawName.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  if (compact) set.add(compact);
  for (const value of [...set]) for (const token of value.split(/\s+/g)) if (token.length >= 2) set.add(token);
  return [...set];
}

/** .app bundles under rootDir (breadth-first, not descending into bundles). */
function collectAppBundles(rootDir: string, maxDepth = 4): string[] {
  const results: string[] = [];
  const queue = fs.existsSync(rootDir) ? [{ dir: rootDir, depth: 0 }] : [];
  const visited = new Set<string>();
  while (queue.length) {
    const { dir, depth } = queue.shift()!;
    let key = dir;
    try { key = fs.realpathSync(dir); } catch {}
    if (visited.has(key)) continue;
    visited.add(key);
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      let isDir = entry.isDirectory();
      if (!isDir && entry.isSymbolicLink()) try { isDir = fs.statSync(full).isDirectory(); } catch {}
      if (!isDir) continue;
      if (entry.name.endsWith('.app')) results.push(full);
      else if (!/\.(appex|prefPane|bundle|plugin)$/.test(entry.name) && depth < maxDepth) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return results;
}

async function spotlightAppBundles(roots: string[]): Promise<string[]> {
  const inside = (target: string) => roots.some((root) => path.resolve(target) === path.resolve(root) || path.resolve(target).startsWith(`${path.resolve(root)}${path.sep}`));
  try {
    const { stdout } = await execAsync(`/usr/bin/mdfind "kMDItemContentTypeTree == 'com.apple.application-bundle'" 2>/dev/null`);
    return stdout.split('\n').map((line) => line.trim()).filter((p) => p.endsWith('.app') && !p.includes('.app/') && fs.existsSync(p) && inside(p));
  } catch {
    return [];
  }
}

/** Map in small batches: many parallel plist/icon processes destabilize Electron at startup. */
async function inBatches<T, R>(items: T[], run: (item: T) => Promise<R | null>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += 6) {
    for (const item of await Promise.all(items.slice(i, i + 6).map(run))) if (item) results.push(item);
  }
  return results;
}

const FINDER = '/System/Library/CoreServices/Finder.app';

async function discoverApplications(): Promise<CommandInfo[]> {
  const roots = getSearchApplicationsScope();
  const paths = new Set(await spotlightAppBundles(roots));
  for (const dir of roots) for (const appPath of collectAppBundles(dir)) paths.add(appPath);
  if (fs.existsSync(FINDER)) paths.add(FINDER);
  const usedIds = new Set<string>();
  const apps = await inBatches([...paths].sort((a, b) => a.localeCompare(b)), async (appPath) => {
    const info = await readInfoPlist(appPath);
    if (info) {
      const type = String(info.CFBundlePackageType || '').trim();
      if (type && !['APPL', 'XPC!', 'AAPL'].includes(type) && appPath !== FINDER) return null;
      if (info.LSBackgroundOnly === true) return null;
    }
    const rawName = path.basename(appPath, '.app');
    const shown = rawName || (await localizedBundleName(appPath)) || String(info?.CFBundleDisplayName || info?.CFBundleName || '').trim();
    const name = shown.toLowerCase().replace(/[^a-z0-9]+/g, '') === 'griff' ? APP_NAME : shown;
    const bundleId = typeof info?.CFBundleIdentifier === 'string' ? info.CFBundleIdentifier : undefined;
    const baseId = `app-${name.toLowerCase().replace(/\s+/g, ' ').trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'app'}`;
    const id = usedIds.has(baseId) ? `${baseId}-${crypto.createHash('md5').update(appPath).digest('hex').slice(0, 8)}` : baseId;
    usedIds.add(id);
    return { id, title: name, keywords: appKeywords(name, rawName, bundleId), iconDataUrl: await getIconDataUrl(appPath), category: 'app' as const, path: appPath, _bundlePath: appPath };
  });
  // Show the folder for apps that share a name.
  const counts = new Map<string, number>();
  for (const app of apps) counts.set(app.title.toLowerCase(), (counts.get(app.title.toLowerCase()) || 0) + 1);
  for (const app of apps) if ((counts.get(app.title.toLowerCase()) || 0) > 1) (app as CommandInfo).subtitle = path.dirname(app.path);
  return apps;
}

// ─── System Settings ─────────────────────────────────────────────────

/** "DateAndTimePref" → "Date And Time". */
const cleanPaneName = (raw: string) => raw.replace(/Pref$/, '').replace(/\.prefPane$/, '').replace(/SettingsExtension$/, '').replace(/Settings$/, '')
  .replace(/Extension$/, '').replace(/Intents$/, '').replace(/IntentsExtension$/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  .replace(/\s+/g, ' ').trim();

const settingsKeywords = (title: string, ...extra: Array<string | undefined>) =>
  [...new Set(['system settings', 'preferences', title.toLowerCase(), ...extra.map((v) => String(v || '').trim()).filter(Boolean)])];

async function discoverSystemSettings(): Promise<CommandInfo[]> {
  const seen = new Set<string>();
  const pane = async (bundlePath: string, title: string, openId: string, keywords: string[]): Promise<CommandInfo | null> => {
    const key = title.toLowerCase();
    if (seen.has(key)) return null;
    seen.add(key);
    return { id: `settings-${key.replace(/[^a-z0-9]+/g, '-')}`, title, keywords, iconDataUrl: await getIconDataUrl(bundlePath), category: 'settings', path: openId, _bundlePath: bundlePath };
  };
  const list = (dir: string, ext: string) => {
    try { return fs.readdirSync(dir).filter((f) => f.endsWith(ext)).map((f) => path.join(dir, f)); } catch { return []; }
  };

  // macOS Ventura+ settings extensions.
  const extensions = await inBatches(list('/System/Library/ExtensionKit/Extensions', '.appex'), async (extPath) => {
    const info = await readInfoPlist(extPath);
    const attrs = info?.EXAppExtensionAttributes || {};
    if (attrs.EXExtensionPointIdentifier !== 'com.apple.Settings.extension.ui') return null;
    const fallback = String(info!.CFBundleDisplayName || info!.CFBundleName || '').trim();
    const shown = (await localizedBundleName(extPath)) || fallback;
    const bundleId: string = info!.CFBundleIdentifier || '';
    const legacyId = typeof attrs.SettingsExtensionAttributes?.legacyBundleIdentifier === 'string' ? attrs.SettingsExtensionAttributes.legacyBundleIdentifier : undefined;
    if (!shown || /Intents|Widget/.test(shown) || shown.endsWith('DeviceExpert') || /intents|widget/.test(bundleId) || !(legacyId || bundleId)) return null;
    const title = cleanPaneName(shown);
    return title.length < 2 ? null : pane(extPath, title, legacyId || bundleId, settingsKeywords(title, bundleId, legacyId, fallback.toLowerCase()));
  });
  // Legacy .prefPane bundles.
  const prefDirs = ['/System/Library/PreferencePanes', '/Library/PreferencePanes', path.join(process.env.HOME || '', 'Library', 'PreferencePanes')];
  const prefPanes: CommandInfo[] = [];
  for (const dir of prefDirs) {
    prefPanes.push(...await inBatches(list(dir, '.prefPane'), async (panePath) => {
      const rawName = path.basename(panePath, '.prefPane');
      const info = await readInfoPlist(panePath);
      const bundleId = typeof info?.CFBundleIdentifier === 'string' ? info.CFBundleIdentifier : undefined;
      const title = cleanPaneName((await localizedBundleName(panePath)) || rawName);
      return pane(panePath, title, bundleId || rawName, settingsKeywords(title, bundleId, rawName.toLowerCase()));
    }));
  }
  return [...extensions, ...prefPanes];
}

// ─── Catalog ─────────────────────────────────────────────────────────

const LEGACY_QUICK_LINK_ICONS: Record<string, string> = { link: 'Link', globe: 'Globe', search: 'Search', bolt: 'Bolt' };

async function quickLinkCommands(): Promise<CommandInfo[]> {
  return Promise.all(getAllQuickLinks().map(async (quickLink) => {
    const raw = String(quickLink.icon || '').trim();
    const iconName = !raw || raw.toLowerCase() === 'default' ? undefined : LEGACY_QUICK_LINK_ICONS[raw.toLowerCase()] || raw.slice(0, 80);
    // A default icon shows the target app's current icon.
    const iconDataUrl = iconName ? undefined : (quickLink.applicationPath && await getIconDataUrl(quickLink.applicationPath)) || quickLink.appIconDataUrl;
    let host = '';
    try { host = new URL(quickLink.urlTemplate.replace(/\{[^}]+\}/g, 'placeholder')).hostname.trim(); } catch {}
    const keywords = [...new Set(['quick link', 'quicklink', quickLink.name, quickLink.applicationName, quickLink.urlTemplate, host].map((v) => String(v || '').trim()).filter(Boolean))];
    return {
      id: getQuickLinkCommandId(quickLink.id), title: quickLink.name, subtitle: quickLink.applicationName || 'Quick Link',
      keywords, iconDataUrl, iconName: iconDataUrl ? undefined : iconName, category: 'system' as const,
    };
  }));
}

async function discoverAndBuildCommands(): Promise<CommandInfo[]> {
  const started = Date.now();
  console.log('Discovering applications and settings…');
  // Sequential on purpose (see inBatches).
  const apps = (await discoverApplications()).sort((a, b) => a.title.localeCompare(b.title));
  const settings = (await discoverSystemSettings()).sort((a, b) => a.title.localeCompare(b.title));
  let scripts: CommandInfo[] = [];
  try {
    scripts = discoverScriptCommands().map((script) => ({
      id: script.id, title: script.title, subtitle: script.packageName, iconDataUrl: script.iconDataUrl, iconEmoji: script.iconEmoji,
      category: 'script' as const, path: script.scriptPath, mode: script.mode, interval: script.interval, needsConfirmation: script.needsConfirmation,
      commandArgumentDefinitions: script.arguments.map(({ name, required, type, placeholder, data }) => ({ name, required, type, placeholder, title: placeholder, data })),
      deeplink: script.slug ? buildAppDeepLink('script-commands', script.slug) : undefined,
    }));
  } catch (error) {
    console.error('Failed to discover script commands:', error);
  }
  let quickLinks: CommandInfo[] = [];
  try { quickLinks = await quickLinkCommands(); } catch (error) { console.error('Failed to discover quick links:', error); }
  const all = [...apps, ...settings, ...scripts, ...quickLinks, ...systemCommands()];

  const needIcon = all.filter((c) => !c.iconDataUrl && c._bundlePath && (c.category === 'app' || c.category === 'settings'));
  if (needIcon.length) {
    console.log(`Extracting ${needIcon.length} app/settings icons via NSWorkspace…`);
    const icons = await batchIconsViaWorkspace([...new Set(needIcon.map((c) => c._bundlePath!))]);
    for (const cmd of needIcon) cmd.iconDataUrl = icons.get(cmd._bundlePath!) || cmd.iconDataUrl;
  }
  // A settings icon shared by 5+ panes is the generic document icon: use the UI fallback.
  const shared = new Map<string, number>();
  const paneIcon = (c: CommandInfo) => (c.category === 'settings' && !c.subtitle ? c.iconDataUrl : undefined);
  for (const cmd of all) if (paneIcon(cmd)) shared.set(cmd.iconDataUrl!, (shared.get(cmd.iconDataUrl!) || 0) + 1);
  const { commandMetadata = {}, commandAliases = {} } = loadSettings();
  for (const cmd of all) {
    if (paneIcon(cmd) && shared.get(cmd.iconDataUrl!)! >= 5) cmd.iconDataUrl = undefined;
    delete cmd._bundlePath;
    cmd.deeplink ||= buildAppDeepLink('commands', cmd.id);
    // Subtitles from inline scripts and metadata; aliases are searchable.
    const subtitle = cmd.category === 'script' && cmd.mode !== 'inline' ? '' : String(commandMetadata[cmd.id]?.subtitle || '').trim();
    if (subtitle) cmd.subtitle = subtitle;
    const alias = String(commandAliases[cmd.id] || '').trim();
    if (alias) cmd.keywords = [...new Set([...(cmd.keywords || []), alias])];
  }
  console.log(`Discovered ${apps.length} apps, ${settings.length} settings panes, ${scripts.length} script commands, ${quickLinks.length} quick links in ${Date.now() - started}ms`);
  return all;
}

// ─── Running ─────────────────────────────────────────────────────────

/**
 * Fire-and-forget: open(1) can block 1-3 s on first launch (Gatekeeper), and
 * macOS opens System Settings to its default pane for unknown pane URLs.
 */
function open(target: string): void {
  const child = spawn('/usr/bin/open', [target], { detached: true, stdio: 'ignore' });
  child.on('error', (error) => console.error(`Failed to open: ${target}`, error));
  child.unref();
}

export async function executeCommand(id: string): Promise<boolean> {
  if (isRetiredSystemCommand(id)) return false;
  if (id === 'system-quit-launcher') {
    app.quit();
    return true;
  }
  if (id === 'system-empty-trash') {
    try {
      await execAsync(`osascript -e 'tell application "Finder" to empty trash'`);
      return true;
    } catch (error) {
      console.error('Failed to empty trash:', error);
      return false;
    }
  }
  // A stale catalog is fine here; it avoids waiting on a rebuild.
  const command = (await getAvailableCommands()).find((c) => c.id === id);
  if (!command?.path) return void console.error(`Command not found: ${id}`), false;
  if (command.category === 'app') open(command.path);
  else if (command.category === 'settings') open(`x-apple.systempreferences:${command.path.startsWith('com.apple.') ? '' : 'com.apple.settings.'}${command.path}`);
  return true;
}
