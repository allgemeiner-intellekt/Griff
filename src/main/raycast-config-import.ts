/**
 * Raycast backup import (.rayconfig, optionally password-encrypted): preview a
 * backup, then import the categories Griff can map — settings, script command
 * state, hotkeys, aliases, favorites, AI chats, quick links, snippets, notes.
 */
import { dialog, type BrowserWindow } from 'electron';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as zlib from 'zlib';
import { getAiChatSnapshot, mergeAiChatSnapshot } from './ai-chat-store';
import { getAvailableCommands, invalidateCache } from './commands';
import { createNote, getAllNotes, updateNote } from './notes-store';
import { createQuickLink, getAllQuickLinks } from './quicklink-store';
import { discoverScriptCommands, invalidateScriptCommandsCache } from './script-command-runner';
import { loadSettings, saveSettings, type AppSettings } from './settings-store';
import { createSnippet, getAllSnippets, updateSnippet } from './snippet-store';

type CommandRef = { key?: string; id?: string; path?: string; hotkey?: string; searchTerms?: string };
type Backup = {
  raycast_version?: string;
  builtin_package_quicklinks?: { quicklinks?: Array<{ name?: string; url?: string }> };
  builtin_package_snippets?: { snippets?: Array<{ name?: string; text?: string; keyword?: string; pinned?: boolean }> };
  builtin_package_raycastNotes?: { notes?: Array<{ title?: string; text?: string; pinned?: boolean }> };
  builtin_package_raycastExtensions?: { extensions?: unknown[] };
  builtin_package_raycastPreferences?: {
    preferencesGeneral?: { raycastGlobalHotkey?: string };
    preferencesAppearance?: { raycastPreferredWindowMode?: string };
    preferencesAdvanced?: { navigationCommandStyleIdentifierKey?: string; popToRootTimeout?: number };
  };
  builtin_package_rootSearch?: { rootSearch?: CommandRef[] };
  builtin_package_navigation?: { pinnedMenuItems?: Array<string | CommandRef> };
  'builtin_package_open-ai'?: { aiChats?: unknown[] };
  builtin_package_clipboardHistory?: { clipboardHistoryRecords?: unknown[] };
  builtin_package_scriptCommands?: { scriptCommandsDirectories?: string[]; disabledCommands?: string[] };
  builtin_package_mcp?: { mcpServers?: unknown[] };
};

const CATEGORIES = ['settings', 'disabledCommands', 'scriptCommandFolders', 'commandHotkeys', 'commandAliases', 'pinnedCommands', 'aiChats', 'quicklinks', 'snippets', 'notes'] as const;
type Category = typeof CATEGORIES[number];
export type RaycastImportSelections = Record<Category, boolean>;
type Bucket = { found: number; imported: number; skipped: number; failed: number };
type ConflictMode = 'skip' | 'overwrite';
export type RaycastImportProgress = {
  sessionId: string; stage: 'starting' | 'category' | 'done'; category?: Category; message: string; completedSteps: number; totalSteps: number;
};

const SCRIPT_PREFIX = 'raycastScript_';
const BAD_PASSWORD = 'Failed to read import data; password is not valid.';
const sessions = new Map<string, { filePath: string; backup: Backup }>();
const list = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);
const bucket = (found = 0): Bucket => ({ found, imported: 0, skipped: 0, failed: 0 });
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const expandHome = (p: string) => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
const resolvePath = (p: unknown) => { const raw = String(p || '').trim(); return raw ? path.resolve(expandHome(raw)) : ''; };
const firstLine = (text: string) => text.split('\n').map((l) => l.trim()).find(Boolean) || 'Untitled';

const BUILTIN_COMMANDS: Record<string, string> = {
  builtin_command_clipboardHistory: 'system-clipboard-manager',
  builtin_command_createScriptCommand: 'system-create-script-command',
  builtin_command_developer_manageExtensions: 'system-open-extensions-settings',
  builtin_command_lockScreen: 'system-lock-screen',
  builtin_command_openCamera: 'system-camera',
  builtin_command_raycastNotes_ask: 'system-search-notes',
  builtin_command_searchEmoji: 'system-emoji-picker',
};

// macOS virtual key codes → accelerator keys, as "code:key" pairs.
const KEYCODES = new Map(`0:A 1:S 2:D 3:F 4:H 5:G 6:Z 7:X 8:C 9:V 11:B 12:Q 13:W 14:E 15:R 16:Y 17:T 18:1 19:2 20:3 21:4 22:6 23:5
24:= 25:9 26:7 27:- 28:8 29:0 30:] 31:O 32:U 33:[ 34:I 35:P 36:Return 37:L 38:J 39:' 40:K 41:; 42:\\ 43:, 44:/ 45:N 46:M 47:.
48:Tab 49:Space 50:\` 51:Backspace 53:Escape 71:Clear 76:Enter 96:F5 97:F6 98:F7 99:F3 100:F8 101:F9 103:F11 105:F13 106:F16
107:F14 109:F10 111:F12 113:F15 114:Insert 115:Home 116:PageUp 117:Delete 118:F4 119:End 120:F2 121:PageDown 122:F1 123:Left
124:Right 125:Down 126:Up`.split(/\s+/).map((pair) => { const i = pair.indexOf(':'); return [Number(pair.slice(0, i)), pair.slice(i + 1)] as const; }));
const MODIFIERS: Record<string, string> = { command: 'Command', cmd: 'Command', control: 'Control', ctrl: 'Control', option: 'Alt', alt: 'Alt', shift: 'Shift', fn: 'Fn', function: 'Fn' };

/** "command-shift-49" → "Command+Shift+Space". */
function decodeHotkey(value: unknown): string | null {
  const parts = String(value || '').trim().split('-').map((p) => p.trim()).filter(Boolean);
  const key = KEYCODES.get(Number(parts.pop()));
  if (!key) return null;
  return [...parts.map((m) => MODIFIERS[m.toLowerCase()]).filter(Boolean), key].join('+');
}

/** The most frequent clean search term, if it is distinctive enough to be an alias. */
function aliasFrom(searchTerms: unknown): string | null {
  const tokens = String(searchTerms || '').trim().toLowerCase().split(',').map((t) => t.trim()).filter((t) => /^[a-z0-9][a-z0-9 -]*$/.test(t));
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) || 0) + 1);
  const [best] = [...counts].sort((a, b) => b[1] - a[1] || b[0].length - a[0].length || a[0].localeCompare(b[0]));
  if (!best) return null;
  return best[0].length >= 4 || (best[0].length >= 3 && best[1] >= 2) ? best[0] : null;
}

function mappedSettings(backup: Backup): Partial<AppSettings> {
  const prefs = backup.builtin_package_raycastPreferences;
  const patch: Partial<AppSettings> = {};
  const shortcut = decodeHotkey(prefs?.preferencesGeneral?.raycastGlobalHotkey);
  if (shortcut) patch.globalShortcut = shortcut;
  const nav = String(prefs?.preferencesAdvanced?.navigationCommandStyleIdentifierKey || '').trim().toLowerCase();
  if (nav === 'macos' || nav === 'vim') patch.navigationStyle = nav;
  const mode = String(prefs?.preferencesAppearance?.raycastPreferredWindowMode || '').trim().toLowerCase();
  if (mode === 'compact') patch.launcherViewMode = 'compact';
  else if (mode === 'default' || mode === 'expanded') patch.launcherViewMode = 'expanded';
  const timeout = Number(prefs?.preferencesAdvanced?.popToRootTimeout);
  if (Number.isFinite(timeout) && timeout >= 0) patch.popToRootSearchTimeoutSeconds = timeout;
  return patch;
}

function counts(backup: Backup): Record<Category, number> {
  const roots = list(backup.builtin_package_rootSearch?.rootSearch);
  return {
    settings: Object.keys(mappedSettings(backup)).length,
    disabledCommands: list(backup.builtin_package_scriptCommands?.disabledCommands).length,
    scriptCommandFolders: list(backup.builtin_package_scriptCommands?.scriptCommandsDirectories).length,
    commandHotkeys: roots.filter((r) => String(r?.hotkey || '').trim()).length,
    commandAliases: roots.filter((r) => aliasFrom(r?.searchTerms)).length,
    pinnedCommands: list(backup.builtin_package_navigation?.pinnedMenuItems).length,
    aiChats: list(backup['builtin_package_open-ai']?.aiChats).length,
    quicklinks: list(backup.builtin_package_quicklinks?.quicklinks).length,
    snippets: list(backup.builtin_package_snippets?.snippets).length,
    notes: list(backup.builtin_package_raycastNotes?.notes).length,
  };
}

function unsupported(backup: Backup): string[] {
  return ([
    ['clipboard history', backup.builtin_package_clipboardHistory?.clipboardHistoryRecords],
    ['Raycast extensions', backup.builtin_package_raycastExtensions?.extensions],
    ['MCP servers', backup.builtin_package_mcp?.mcpServers],
  ] as const).filter(([, items]) => list(items as unknown[]).length).map(([name]) => name);
}

// ─── Reading the backup ──────────────────────────────────────────────

function promptForPassword(message: string): string | null {
  try {
    const script = `set userInput to text returned of (display dialog "${message}" with title "Import Raycast Backup" default answer "" with hidden answer buttons {"Cancel", "Import"} default button "Import")`;
    return String(execFileSync('/usr/bin/osascript', ['-e', script, '-e', 'return userInput'], { encoding: 'utf8' })).trim() || null;
  } catch (error: any) {
    if (/user canceled|\(-128\)/i.test(`${error?.message}\n${error?.stderr}`)) return null;
    throw error;
  }
}

/** AES-256-CBC (no salt, key from the password) around a gzip stream. */
function decrypt(raw: Buffer, password: string): Buffer {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supercmd-rayconfig-'));
  const input = path.join(dir, 'backup.rayconfig');
  const output = path.join(dir, 'backup.decrypted');
  try {
    fs.writeFileSync(input, raw);
    // Output to a file: large backups overflow spawnSync's stdout buffer.
    execFileSync('openssl', ['enc', '-d', '-aes-256-cbc', '-nosalt', '-in', input, '-out', output, '-k', password], { stdio: ['ignore', 'ignore', 'pipe'] });
    const data = fs.readFileSync(output);
    const offset = data.subarray(0, 66).findIndex((byte, i) => byte === 0x1f && data[i + 1] === 0x8b && data[i + 2] === 0x08);
    if (offset < 0) throw new Error(BAD_PASSWORD);
    return zlib.gunzipSync(data.subarray(offset));
  } catch (error: any) {
    if (/bad decrypt|BAD_DECRYPT|error:1C800064|error:1e000065/.test(`${error?.message || error}\n${error?.stderr || ''}`)) throw new Error(BAD_PASSWORD);
    throw error;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function readBackup(filePath: string, password: string | null): Backup {
  const raw = fs.readFileSync(filePath);
  const text = raw.toString('utf8').trim();
  if (text.startsWith('{')) return JSON.parse(text);
  if (!password) throw new Error('A password is required to import this Raycast backup.');
  return JSON.parse(decrypt(raw, password).toString('utf8'));
}

export async function previewRaycastConfigImport(parent?: BrowserWindow) {
  const empty = { canceled: true, selections: Object.fromEntries(CATEGORIES.map((c) => [c, true])) as RaycastImportSelections, counts: Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>, unsupported: [] as string[], warnings: [] as string[] };
  const options = { title: 'Import Raycast Backup', filters: [{ name: 'Raycast Backup', extensions: ['rayconfig', 'json'] }], properties: ['openFile' as const] };
  const picked = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  if (picked.canceled || !picked.filePaths.length) return empty;
  const filePath = path.resolve(picked.filePaths[0]);
  let password: string | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const backup = readBackup(filePath, password);
      const sessionId = `ray-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      sessions.set(sessionId, { filePath, backup });
      return { ...empty, canceled: false, sessionId, filePath, raycastVersion: backup.raycast_version, counts: counts(backup), unsupported: unsupported(backup) };
    } catch (error: any) {
      if (!/password is (not valid|required)/.test(String(error?.message))) throw error;
      password = promptForPassword(attempt ? 'Password was not valid. Try again.' : 'Enter the password for the Raycast backup.');
      if (!password) return { ...empty, filePath };
    }
  }
  throw new Error(BAD_PASSWORD);
}

// ─── AI chats ────────────────────────────────────────────────────────

type Message = { role: 'user' | 'assistant'; content: string; createdAt: number };
const asRecord = (value: unknown): Record<string, any> | null => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : null);

/** Milliseconds from epoch ms, epoch seconds, Apple reference-date seconds, or a date string. */
function timestamp(value: unknown, fallback: number): number {
  const n = typeof value === 'string' && value.trim() && Number.isFinite(Number(value)) ? Number(value) : value;
  if (typeof n === 'number' && Number.isFinite(n)) {
    if (n > 1e11) return Math.round(n);
    if (n > 1e9) return Math.round(n * 1000);
    if (n > 5e8) return Math.round((n + 978307200) * 1000);
  }
  const parsed = typeof n === 'string' ? Date.parse(n.trim()) : NaN;
  return Number.isFinite(parsed) ? parsed : fallback;
}

const TEXT_KEYS = ['content', 'text', 'body', 'message', 'prompt', 'response', 'answer', 'question', 'markdown', 'output', 'summary', 'transcript', 'completion', 'value'];
const META_KEY = /^(id|uuid|title|name|createdAt|updatedAt|timestamp|date|role|type|model|metadata)$/i;

/** Text found in a message-like value: known text fields first, else any non-metadata field. */
function textChunks(value: unknown, depth = 0): string[] {
  if (depth > 4 || value == null) return [];
  if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
  if (Array.isArray(value)) return value.flatMap((v) => textChunks(v, depth + 1));
  const record = asRecord(value);
  if (!record) return [];
  const known = TEXT_KEYS.filter((k) => k in record).flatMap((k) => textChunks(record[k], depth + 1));
  return known.length ? known : Object.entries(record).filter(([k]) => !META_KEY.test(k)).flatMap(([, v]) => textChunks(v, depth + 1));
}
const textOf = (value: unknown) => [...new Set(textChunks(value).map((c) => c.trim()).filter(Boolean))].join('\n\n').trim();

function messagesOf(entry: unknown, index: number): Message[] {
  const fallback = Date.now() + index;
  if (typeof entry === 'string') return entry.trim() ? [{ role: 'assistant', content: entry.trim(), createdAt: fallback }] : [];
  const record = asRecord(entry);
  if (!record) return [];
  for (const [userKey, assistantKey] of [['prompt', 'response'], ['question', 'answer'], ['input', 'output'], ['userMessage', 'assistantMessage'], ['request', 'response']]) {
    const user = textOf(record[userKey]);
    const assistant = textOf(record[assistantKey]);
    if (!user && !assistant) continue;
    const createdAt = timestamp(record.createdAt ?? record.timestamp ?? record.date, fallback);
    return [...(user ? [{ role: 'user' as const, content: user, createdAt }] : []), ...(assistant ? [{ role: 'assistant' as const, content: assistant, createdAt: createdAt + 1 }] : [])];
  }
  const content = textOf(record);
  if (!content) return [];
  const role = String(record.role ?? record.type ?? record.authorRole ?? record.senderRole ?? record.author?.role ?? record.sender?.role ?? '').trim().toLowerCase();
  return [{
    role: ['user', 'human', 'prompt', 'question', 'input'].includes(role) ? 'user' : 'assistant',
    content,
    createdAt: timestamp(record.createdAt ?? record.updatedAt ?? record.timestamp ?? record.date, fallback),
  }];
}

function conversationOf(chat: unknown, index: number): Record<string, any> | null {
  const record = asRecord(chat);
  if (!record) return null;
  const entries = ['messages', 'turns', 'entries', 'items', 'chatMessages', 'conversationMessages', 'conversation', 'history', 'nodes'].map((k) => record[k]).find(Array.isArray)
    || Object.values(record).find((v) => Array.isArray(v) && v.some(asRecord)) || [];
  const messages = (entries as unknown[]).flatMap(messagesOf);
  if (!messages.length) {
    const preview = textOf(record.preview ?? record.lastMessage ?? record.summary);
    if (preview) messages.push({ role: 'assistant', content: preview, createdAt: timestamp(record.updatedAt ?? record.createdAt, Date.now() + index) });
  }
  if (!messages.length) return null;
  const sourceId = String(record.id ?? record.uuid ?? record.chatId ?? record.conversationId ?? record.identifier ?? '').trim();
  const createdAt = timestamp(record.createdAt ?? record.timestamp ?? messages[0].createdAt, messages[0].createdAt);
  const last = messages[messages.length - 1].createdAt;
  const metadata = Object.fromEntries(['model', 'modelName', 'provider', 'temperature'].filter((k) => record[k] !== undefined).map((k) => [k, record[k]]));
  const firstUser = messages.find((m) => m.role === 'user')?.content;
  return {
    id: sourceId ? `raycast-${sourceId}` : undefined,
    title: String(record.title || record.name || '').trim() || firstLine(firstUser || ''),
    createdAt,
    updatedAt: timestamp(record.updatedAt ?? record.lastUpdatedAt ?? record.modifiedAt ?? last, last || createdAt),
    source: 'raycast',
    ...(sourceId ? { sourceConversationId: sourceId } : {}),
    ...(Object.keys(metadata).length ? { metadata } : {}),
    messages: messages.map((m, i) => ({ id: `${sourceId || `chat-${index}`}-msg-${i}`, ...m })),
  };
}

function importAiChats(backup: Backup, warnings: string[]): Bucket {
  const source = list(backup['builtin_package_open-ai']?.aiChats);
  const result = bucket(source.length);
  const conversations = source.map(conversationOf).filter(Boolean) as Array<Record<string, any>>;
  result.failed = source.length - conversations.length;
  if (result.failed) warnings.push(`Skipped ${plural(result.failed, 'Raycast AI chat')} that could not be mapped cleanly.`);
  if (!conversations.length) return result;
  const existing = new Set(getAiChatSnapshot().conversations.map((c) => c.id));
  for (const c of conversations) c.id && existing.has(c.id) ? result.skipped++ : result.imported++;
  mergeAiChatSnapshot({ version: 1, conversations: conversations as any });
  return result;
}

// ─── Items ───────────────────────────────────────────────────────────

function importQuicklinks(backup: Backup): Bucket {
  const source = list(backup.builtin_package_quicklinks?.quicklinks);
  const result = bucket(source.length);
  const key = (name: string, url: string) => `${name.trim().toLowerCase()}::${url.trim().toLowerCase()}`;
  const existing = new Set(getAllQuickLinks().map((q) => key(q.name, q.urlTemplate)));
  for (const item of source) {
    const name = String(item?.name || '').trim();
    const url = String(item?.url || '').trim();
    if (!name || !url) { result.failed++; continue; }
    // Identical quick links are skipped in either conflict mode.
    if (existing.has(key(name, url))) { result.skipped++; continue; }
    createQuickLink({ name, urlTemplate: url, icon: url.includes('{argument}') ? 'Search' : 'Globe' });
    existing.add(key(name, url));
    result.imported++;
  }
  return result;
}

function importSnippets(backup: Backup, mode: ConflictMode): Bucket {
  const source = list(backup.builtin_package_snippets?.snippets);
  const result = bucket(source.length);
  const existing = getAllSnippets();
  for (const item of source) {
    const name = String(item?.name || '').trim();
    const content = typeof item?.text === 'string' ? item.text : '';
    const keyword = typeof item?.keyword === 'string' ? item.keyword.trim() : undefined;
    const pinned = Boolean(item?.pinned);
    if (!name || !content) { result.failed++; continue; }
    const duplicate = existing.find((s) => s.name.trim().toLowerCase() === name.toLowerCase() || (keyword && s.keyword?.trim().toLowerCase() === keyword.toLowerCase()));
    if (duplicate) {
      if (mode === 'overwrite') { updateSnippet(duplicate.id, { name, content, keyword, pinned }); result.imported++; } else result.skipped++;
      continue;
    }
    const created = createSnippet({ name, content, keyword });
    if (pinned) updateSnippet(created.id, { pinned });
    existing.push({ ...created, pinned });
    result.imported++;
  }
  return result;
}

function importNotes(backup: Backup, mode: ConflictMode): Bucket {
  const source = list(backup.builtin_package_raycastNotes?.notes);
  const result = bucket(source.length);
  const existing = getAllNotes();
  for (const item of source) {
    const content = String(item?.text || '').trim();
    const title = String(item?.title || '').trim() || firstLine(content);
    const pinned = Boolean(item?.pinned);
    const duplicate = existing.find((n) => n.title.trim().toLowerCase() === title.toLowerCase() && n.content.trim() === content);
    if (duplicate) {
      if (mode === 'overwrite') { updateNote(duplicate.id, { title, content, pinned }); result.imported++; } else result.skipped++;
      continue;
    }
    const created = createNote({ title, content });
    if (pinned) updateNote(created.id, { pinned });
    existing.push({ ...created, title, content, pinned });
    result.imported++;
  }
  return result;
}

// ─── Settings and commands ───────────────────────────────────────────

function importSettings(backup: Backup, s: RaycastImportSelections) {
  const patch: Partial<AppSettings> = s.settings ? mappedSettings(backup) : {};
  const folders = list(backup.builtin_package_scriptCommands?.scriptCommandsDirectories).map((d) => String(d || '').trim()).filter(Boolean).map(expandHome);
  if (s.scriptCommandFolders && folders.length) {
    patch.scriptCommandFolders = [...new Set([...(loadSettings().scriptCommandFolders || []), ...folders])];
    // Save now so the disabled script commands below are discovered in the new folders.
    saveSettings(patch);
  }
  let disabledCommandsImported = 0;
  const disabled = s.disabledCommands ? list(backup.builtin_package_scriptCommands?.disabledCommands) : [];
  if (disabled.length) {
    invalidateScriptCommandsCache();
    const byPath = new Map(discoverScriptCommands().map((c) => [path.resolve(c.scriptPath), c.id]));
    const ids = disabled.map((raw) => String(raw || '').trim()).filter((raw) => raw.startsWith(SCRIPT_PREFIX))
      .map((raw) => byPath.get(resolvePath(raw.slice(SCRIPT_PREFIX.length)))).filter(Boolean) as string[];
    if (ids.length) {
      const existing = new Set(loadSettings().disabledCommands || []);
      const before = existing.size;
      ids.forEach((id) => existing.add(id));
      patch.disabledCommands = [...existing];
      disabledCommandsImported = existing.size - before;
    }
  }
  const settingsImported = Object.keys(patch).length > 0;
  if (settingsImported) saveSettings(patch);
  return { settingsImported, disabledCommandsImported, scriptCommandFoldersImported: folders.length };
}

async function importCommandCustomizations(backup: Backup, s: RaycastImportSelections, mode: ConflictMode, warnings: string[]) {
  const roots = list(backup.builtin_package_rootSearch?.rootSearch);
  const pins = s.pinnedCommands ? list(backup.builtin_package_navigation?.pinnedMenuItems) : [];
  const counts = { commandHotkeysImported: 0, commandAliasesImported: 0, pinnedCommandsImported: 0 };
  if (!roots.length && !pins.length) return counts;

  invalidateScriptCommandsCache();
  invalidateCache();
  const commands = await getAvailableCommands();
  const known = new Set(commands.map((c) => c.id));
  const byPath = new Map<string, string>([
    ...commands.filter((c) => c.category === 'app' && c.path).map((c) => [path.resolve(c.path!), c.id] as [string, string]),
    ...discoverScriptCommands().map((c) => [path.resolve(c.scriptPath), c.id] as [string, string]),
  ]);
  const commandIdOf = (item: CommandRef): string | null => {
    const key = String(item?.key || item?.id || '').trim();
    if (BUILTIN_COMMANDS[key]) return BUILTIN_COMMANDS[key];
    const scriptPath = key.startsWith(SCRIPT_PREFIX) ? resolvePath(key.slice(SCRIPT_PREFIX.length)) : '';
    return (scriptPath && byPath.get(scriptPath)) || byPath.get(resolvePath(item?.path)) || null;
  };

  const settings = loadSettings();
  const hotkeys = { ...(settings.commandHotkeys || {}) };
  const aliases = { ...(settings.commandAliases || {}) };
  const pinned = new Set((settings.pinnedCommands || []).map((p) => String(p || '').trim()).filter(Boolean));
  const skipped = { hotkeyConflict: 0, hotkeyUnmapped: 0, aliasConflict: 0, aliasUnmapped: 0, favoriteUnmapped: 0 };

  /** Set a value unless a different one exists (overwrite mode replaces it). */
  const assign = (table: Record<string, string>, id: string, value: string) => {
    const current = String(table[id] || '').trim();
    if (current && current !== value && mode !== 'overwrite') return 'conflict';
    if (current === value) return 'same';
    table[id] = value;
    return 'set';
  };

  for (const item of roots) {
    const hasHotkey = s.commandHotkeys && Boolean(String(item?.hotkey || '').trim());
    const hasTerms = s.commandAliases && Boolean(String(item?.searchTerms || '').trim());
    if (!hasHotkey && !hasTerms) continue;
    const id = commandIdOf(item);
    if (!id) {
      if (hasHotkey) skipped.hotkeyUnmapped++;
      if (hasTerms) skipped.aliasUnmapped++;
      continue;
    }
    const hotkey = hasHotkey ? decodeHotkey(item.hotkey) : null;
    if (hotkey) {
      const outcome = assign(hotkeys, id, hotkey);
      if (outcome === 'set') counts.commandHotkeysImported++;
      else if (outcome === 'conflict') skipped.hotkeyConflict++;
    }
    const alias = hasTerms ? aliasFrom(item.searchTerms) : null;
    if (alias) {
      const outcome = assign(aliases, id, alias);
      if (outcome === 'set') counts.commandAliasesImported++;
      else if (outcome === 'conflict') skipped.aliasConflict++;
    }
  }

  for (const raw of pins) {
    const id = commandIdOf(typeof raw === 'string' ? { key: raw } : raw);
    if (!id || !known.has(id)) skipped.favoriteUnmapped++;
    else if (!pinned.has(id)) { pinned.add(id); counts.pinnedCommandsImported++; }
  }

  const patch: Partial<AppSettings> = {};
  if (counts.commandHotkeysImported) patch.commandHotkeys = hotkeys;
  if (counts.commandAliasesImported) patch.commandAliases = aliases;
  if (counts.pinnedCommandsImported) patch.pinnedCommands = [...pinned];
  if (Object.keys(patch).length) saveSettings(patch);

  const note = (n: number, what: string, why: string) => { if (n) warnings.push(`Skipped ${plural(n, what)} ${why}.`); };
  note(skipped.hotkeyConflict, 'Raycast command hotkey', 'because Griff already has a different shortcut');
  note(skipped.hotkeyUnmapped, 'Raycast command hotkey', 'that could not be mapped to a Griff command');
  note(skipped.aliasConflict, 'Raycast alias candidate', 'because Griff already has a different alias');
  note(skipped.aliasUnmapped, 'Raycast search alias candidate', 'that could not be mapped to a Griff command');
  note(skipped.favoriteUnmapped, 'Raycast favorite', 'that could not be mapped to a Griff command');
  return counts;
}

// ─── Import ──────────────────────────────────────────────────────────

export async function executeRaycastConfigImport(
  options: { sessionId: string; conflictMode: ConflictMode; selections: RaycastImportSelections },
  report?: (payload: Omit<RaycastImportProgress, 'sessionId'>) => void,
) {
  const session = sessions.get(String(options.sessionId || '').trim());
  if (!session) throw new Error('Raycast import session expired. Choose the backup again.');
  const { backup, filePath } = session;
  const s = options.selections;
  const warnings: string[] = [];
  const found = counts(backup);
  const settingsStep = s.settings || s.disabledCommands || s.scriptCommandFolders;
  const steps: Category[] = (['aiChats', 'quicklinks', 'snippets', 'notes', 'commandHotkeys', 'commandAliases', 'pinnedCommands'] as Category[]).filter((c) => s[c]);
  const totalSteps = Math.max(1, steps.length + Number(settingsStep));
  let completedSteps = 0;
  const progress = (category: Category, message: string) => report?.({ stage: 'category', category, message, completedSteps: ++completedSteps, totalSteps });
  report?.({ stage: 'starting', message: 'Starting Raycast import…', completedSteps, totalSteps });

  const settings = importSettings(backup, s);
  if (settingsStep) progress('settings', 'Applied mapped settings and command state');
  const run = <T extends Bucket>(category: Category, label: string, fn: () => T): Bucket => {
    if (!s[category]) return bucket(found[category]);
    const result = fn();
    progress(category, `Imported ${result.imported} ${label}`);
    return result;
  };
  const aiChats = run('aiChats', 'AI chats', () => importAiChats(backup, warnings));
  const quicklinks = run('quicklinks', 'quicklinks', () => importQuicklinks(backup));
  const snippets = run('snippets', 'snippets', () => importSnippets(backup, options.conflictMode));
  const notes = run('notes', 'notes', () => importNotes(backup, options.conflictMode));
  const commands = await importCommandCustomizations(backup, s, options.conflictMode, warnings);
  if (s.commandHotkeys) progress('commandHotkeys', `Imported ${commands.commandHotkeysImported} command hotkeys`);
  if (s.commandAliases) progress('commandAliases', `Imported ${commands.commandAliasesImported} aliases`);
  if (s.pinnedCommands) progress('pinnedCommands', `Imported ${commands.pinnedCommandsImported} favorites`);

  sessions.delete(options.sessionId);
  report?.({ stage: 'done', message: 'Raycast import complete', completedSteps: totalSteps, totalSteps });
  return {
    canceled: false, filePath, raycastVersion: backup.raycast_version, ...settings, ...commands,
    aiChats, quicklinks, snippets, notes, unsupported: unsupported(backup), warnings,
  };
}
