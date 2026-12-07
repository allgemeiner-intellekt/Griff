/**
 * Raycast-compatible script commands: found in Griff's own folder, the usual
 * Raycast folders and any the user adds, described by `@raycast.*` comments,
 * and run with their shebang interpreter.
 */
import { app } from 'electron';
import { spawn } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { loadSettings } from './settings-store';

export type ScriptCommandMode = 'fullOutput' | 'compact' | 'silent' | 'inline';
export type ScriptArgumentType = 'text' | 'password' | 'dropdown';

export interface ScriptArgumentDefinition {
  name: string;
  index: number;
  type: ScriptArgumentType;
  placeholder: string;
  required: boolean;
  percentEncoded?: boolean;
  data?: Array<{ title?: string; value?: string }>;
}

export interface ScriptCommandInfo {
  id: string;
  title: string;
  mode: ScriptCommandMode;
  description?: string;
  packageName?: string;
  iconDataUrl?: string;
  iconEmoji?: string;
  scriptPath: string;
  scriptDir: string;
  slug: string;
  refreshTime?: string;
  interval?: string;
  currentDirectoryPath?: string;
  needsConfirmation: boolean;
  arguments: ScriptArgumentDefinition[];
  keywords: string[];
}

export interface ScriptExecutionResult {
  commandId: string;
  title: string;
  mode: ScriptCommandMode;
  exitCode: number;
  stdout: string;
  stderr: string;
  output: string;
  firstLine: string;
  lastLine: string;
  message: string;
  packageName?: string;
}

const CACHE_TTL_MS = 12_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 60_000;
const MODES: ScriptCommandMode[] = ['fullOutput', 'compact', 'silent', 'inline'];
const IMAGE_TYPES: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml' };

let cache: { fetchedAt: number; commands: ScriptCommandInfo[] } | null = null;

function scriptsDir(): string {
  const dir = path.join(app.getPath('userData'), 'script-commands');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const expandHome = (value: string) => {
  const raw = String(value || '').trim();
  return raw.startsWith('~/') ? path.join(os.homedir(), raw.slice(2)) : raw;
};
const truthy = (value: unknown) => (typeof value === 'boolean' ? value : ['1', 'true', 'yes'].includes(String(value || '').trim().toLowerCase()));
const words = (value: string) => String(value || '').toLowerCase().split(/[^a-z0-9]+/g).filter(Boolean);
const outputLines = (value: string) => String(value || '').split(/\r?\n/).map((line) => line.replace(/\u001b\[[0-9;]*m/g, '').trim()).filter(Boolean);
const slugOf = (file: string) => path.basename(file, path.extname(file)).trim().toLowerCase()
  .replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');

/** Griff's folder, the usual Raycast folders, the user's, and SUPERCMD_SCRIPT_COMMAND_PATHS. */
function scriptDirectories(): string[] {
  const home = os.homedir();
  const dirs = [
    scriptsDir(),
    ...['raycast/script-commands', 'raycast/scripts', '.raycast/script-commands', '.config/raycast/script-commands'].map((d) => path.join(home, d)),
    ...(loadSettings().scriptCommandFolders || []).map(expandHome).filter(Boolean),
    ...String(process.env.SUPERCMD_SCRIPT_COMMAND_PATHS || '').split(path.delimiter).map(expandHome).filter(Boolean),
  ];
  return [...new Set(dirs.map((dir) => path.resolve(expandHome(dir))))];
}

/** An emoji, a remote image, or a local image file read into a data URL. */
function resolveIcon(rawIcon: string, scriptDir: string): { iconDataUrl?: string; iconEmoji?: string } {
  const icon = String(rawIcon || '').trim();
  if (!icon) return {};
  if (!/[/\\]/.test(icon) && !/^https?:\/\//i.test(icon) && !/^\w+(\.\w+)?$/.test(icon)) return { iconEmoji: icon };
  if (/^https:\/\/.+/i.test(icon)) return { iconDataUrl: icon };
  const file = path.isAbsolute(expandHome(icon)) ? expandHome(icon) : path.resolve(scriptDir, expandHome(icon));
  const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
  if (!type || !fs.existsSync(file)) return {};
  try { return { iconDataUrl: `data:${type};base64,${fs.readFileSync(file).toString('base64')}` }; } catch { return {}; }
}

function parseArgument(raw: string, index: number): ScriptArgumentDefinition | null {
  let parsed: any;
  try { parsed = JSON.parse(String(raw || '').trim()); } catch { return null; }
  const typeRaw = String(parsed?.type || 'text').trim().toLowerCase();
  const type: ScriptArgumentType = typeRaw === 'password' || typeRaw === 'dropdown' ? typeRaw : 'text';
  const data = type === 'dropdown' && Array.isArray(parsed?.data)
    ? parsed.data.map((entry: any) => ({
      title: entry?.title !== undefined ? String(entry.title) : undefined,
      value: entry?.value !== undefined ? String(entry.value) : undefined,
    })).filter((entry: { title?: string; value?: string }) => entry.title || entry.value)
    : undefined;
  return {
    name: `argument${index}`,
    index,
    type,
    placeholder: String(parsed?.placeholder || `Argument ${index}`).trim() || `Argument ${index}`,
    required: parsed?.required !== undefined ? truthy(parsed.required) : !truthy(parsed?.optional),
    percentEncoded: truthy(parsed?.percentEncoded) ? true : undefined,
    data,
  };
}

/** Files under a folder, skipping hidden entries, templates, node_modules and .git. */
function scriptFiles(rootDir: string): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const out: string[] = [];
  const stack = [rootDir];
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.includes('.template.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') stack.push(full); } else if (entry.isFile()) out.push(full);
    }
  }
  return out;
}

function parseScriptFile(filePath: string): ScriptCommandInfo | null {
  const scriptPath = path.resolve(filePath);
  const scriptDir = path.dirname(scriptPath);
  let source: string;
  try { source = fs.readFileSync(scriptPath, 'utf-8'); } catch { return null; }
  if (!source.trim()) return null;

  const meta: Record<string, string> = {};
  const args = new Map<number, ScriptArgumentDefinition>();
  for (const line of source.split(/\r?\n/).slice(0, 120)) {
    const match = line.match(/^\s*(#|\/\/|--)\s*@raycast\.([A-Za-z0-9]+)\s*(.*)$/);
    const key = String(match?.[2] || '').trim();
    if (!key) continue;
    const value = String(match![3] || '').trim();
    const argIndex = key.match(/^argument([1-3])$/)?.[1];
    if (!argIndex) { meta[key] = value; continue; }
    const arg = value ? parseArgument(value, Number(argIndex)) : null;
    if (arg) args.set(arg.index, arg);
  }

  const title = String(meta.title || '').trim();
  const declaredMode = MODES.find((mode) => mode === String(meta.mode || '').trim());
  const slug = slugOf(scriptPath);
  if (String(meta.schemaVersion || '').trim() !== '1' || !title || !declaredMode || !slug) return null;
  // Refresh intervals: at least 10 seconds; inline output needs one, else it is compact.
  const interval = String(meta.refreshTime || '').trim().match(/^(\d+)\s*([smhd])$/i);
  const refreshTime = interval && Number(interval[1]) > 0
    ? (interval[2].toLowerCase() === 's' && Number(interval[1]) < 10 ? '10s' : `${Number(interval[1])}${interval[2].toLowerCase()}`) : undefined;
  const mode = declaredMode === 'inline' && !refreshTime ? 'compact' : declaredMode;
  const cwd = String(meta.currentDirectoryPath || '').trim();
  const packageName = String(meta.packageName || '').trim() || path.basename(scriptDir);
  const description = String(meta.description || '').trim() || undefined;

  return {
    id: `script-${crypto.createHash('sha1').update(scriptPath).digest('hex').slice(0, 16)}`,
    title,
    mode,
    description,
    packageName,
    ...resolveIcon(String(meta.iconDark || meta.icon || '').trim(), scriptDir),
    scriptPath,
    scriptDir,
    slug,
    refreshTime,
    interval: mode === 'inline' ? refreshTime : undefined,
    currentDirectoryPath: cwd ? (path.isAbsolute(expandHome(cwd)) ? path.resolve(expandHome(cwd)) : path.resolve(scriptDir, cwd)) : undefined,
    needsConfirmation: truthy(meta.needsConfirmation),
    arguments: [...args.values()].sort((a, b) => a.index - b.index),
    keywords: [...new Set([...words(title), ...words(description || ''), ...words(packageName), ...words(path.basename(scriptPath)), 'script', 'command'])],
  };
}

export function invalidateScriptCommandsCache(): void {
  cache = null;
}

export function discoverScriptCommands(): ScriptCommandInfo[] {
  const now = Date.now();
  if (cache && now - cache.fetchedAt < CACHE_TTL_MS) return cache.commands;
  const commands = scriptDirectories().flatMap((dir) => scriptFiles(dir).map(parseScriptFile).filter((c): c is ScriptCommandInfo => Boolean(c)));
  commands.sort((a, b) => a.title.localeCompare(b.title));
  cache = { fetchedAt: now, commands };
  return commands;
}

export function getScriptCommandBySlug(slug: string): ScriptCommandInfo | null {
  const wanted = String(slug || '').trim().toLowerCase();
  return (wanted && discoverScriptCommands().find((cmd) => cmd.slug === wanted)) || null;
}

/** Runs a command with its arguments; returns what was missing instead when a required one is empty. */
export async function executeScriptCommand(
  commandId: string,
  argumentValues?: Record<string, any> | null,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<ScriptExecutionResult | { missingArguments: ScriptArgumentDefinition[]; command: ScriptCommandInfo }> {
  const cmd = discoverScriptCommands().find((c) => c.id === commandId);
  if (!cmd) throw new Error(`Script command not found: ${commandId}`);
  const values = cmd.arguments.map((def) => String(argumentValues?.[def.name] ?? ''));
  const missing = cmd.arguments.filter((def, i) => def.required && !values[i].trim());
  if (missing.length) return { missingArguments: missing, command: cmd };
  const args = cmd.arguments.map((def, i) => (!values[i].trim() ? '' : def.percentEncoded ? encodeURIComponent(values[i]) : values[i]));

  const firstLine = fs.readFileSync(cmd.scriptPath, 'utf-8').split(/\r?\n/)[0] || '';
  const shebang = firstLine.trim().startsWith('#!') ? firstLine.trim().slice(2).trim().split(/\s+/g).filter(Boolean) : [];
  const [program, ...programArgs] = shebang.length ? shebang : ['/bin/bash'];

  const run = await new Promise<{ stdout: string; stderr: string; exitCode: number }>((resolve) => {
    const out = { stdout: '', stderr: '', bytes: { stdout: 0, stderr: 0 } };
    let settled = false;
    const finish = (exitCode: number, note = '') => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout: out.stdout, stderr: note ? `${out.stderr}\n${note}` : out.stderr, exitCode });
    };
    const proc = spawn(program, [...programArgs, cmd.scriptPath, ...args], {
      cwd: cmd.currentDirectoryPath || cmd.scriptDir,
      shell: false,
      env: {
        ...process.env,
        PATH: `${process.env.PATH || ''}:/usr/local/bin`,
        RAYCAST_TITLE: cmd.title,
        RAYCAST_MODE: cmd.mode,
        RAYCAST_COMMAND_ID: cmd.id,
        RAYCAST_SCRIPT_PATH: cmd.scriptPath,
        RAYCAST_PACKAGE_NAME: cmd.packageName || '',
      },
    });
    for (const stream of ['stdout', 'stderr'] as const) {
      proc[stream].on('data', (chunk: Buffer | string) => {
        const text = String(chunk || '');
        out.bytes[stream] += Buffer.byteLength(text, 'utf-8');
        if (out.bytes[stream] <= MAX_OUTPUT_BYTES) out[stream] += text;
        else if (!settled) {
          try { proc.kill(); } catch {}
          finish(1, `${stream === 'stdout' ? 'Output' : 'Error output'} exceeded 2MB limit.`);
        }
      });
    }
    const timer = setTimeout(() => {
      try { proc.kill(); } catch {}
      finish(124, `Script timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }, timeoutMs);
    proc.on('close', (code: number | null) => finish(typeof code === 'number' ? code : 1));
    proc.on('error', (error: Error) => finish(1, error.message));
  });

  const output = [run.stdout, run.stderr].filter(Boolean).join('\n').trim();
  const lastLine = outputLines(output).pop() || '';
  return {
    commandId: cmd.id,
    title: cmd.title,
    mode: cmd.mode,
    exitCode: run.exitCode,
    stdout: run.stdout,
    stderr: run.stderr,
    output,
    firstLine: outputLines(run.stdout || output)[0] || '',
    lastLine,
    message: run.exitCode === 0 ? lastLine : lastLine || 'Script failed',
    packageName: cmd.packageName,
  };
}

const template = (title: string) => {
  const escaped = title.replace(/"/g, '\\"');
  return `#!/bin/bash

# Required parameters:
# @raycast.schemaVersion 1
# @raycast.title ${escaped}
# @raycast.mode fullOutput

# Optional parameters:
# @raycast.packageName Griff
# @raycast.icon 💡

# Documentation:
# @raycast.description Describe what this command does

echo "Hello from ${escaped}"
`;
};

/** Writes a new executable script under the first free name `base.sh`, `base-2.sh`... titled after the file unless given a title. */
function writeScript(dir: string, base: string, title?: string): string {
  let target = path.join(dir, `${base}.sh`);
  for (let n = 2; fs.existsSync(target); n++) target = path.join(dir, `${base}-${n}.sh`);
  fs.writeFileSync(target, template(title ?? path.basename(target, '.sh').replace(/[-_]+/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase())), { mode: 0o755 });
  try { fs.chmodSync(target, 0o755); } catch {}
  invalidateScriptCommandsCache();
  return target;
}

export function createScriptCommandTemplate(): { scriptPath: string; scriptsDir: string } {
  const dir = scriptsDir();
  return { scriptPath: writeScript(dir, 'custom-script-command'), scriptsDir: dir };
}

/** Puts a sample in Griff's script folder when it has no script command yet. */
export function ensureSampleScriptCommand(): { scriptsDir: string; scriptPath?: string; created: boolean } {
  const dir = scriptsDir();
  if (scriptFiles(dir).some((file) => parseScriptFile(file))) return { scriptsDir: dir, created: false };
  return { scriptsDir: dir, scriptPath: writeScript(dir, 'sample-script-command', 'Sample Script Command'), created: true };
}

export function getSuperCmdScriptCommandsDirectory(): string {
  return scriptsDir();
}
