// Small process helpers shared by the main-process modules.
import { execFile, execFileSync, spawn, type ChildProcess } from 'child_process';
import { promisify } from 'util';

export const execFileAsync = promisify(execFile);
export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Run an AppleScript (or JXA) and return trimmed stdout. Rejects on failure. */
export async function osascript(script: string, options: { js?: boolean; timeout?: number } = {}): Promise<string> {
  const args = [...(options.js ? ['-l', 'JavaScript'] : []), '-e', script];
  const { stdout } = await execFileAsync('/usr/bin/osascript', args, { encoding: 'utf8', timeout: options.timeout });
  return String(stdout || '').trim();
}

/** Synchronous osascript; returns '' on any failure. */
export function osascriptSync(script: string, options: { js?: boolean; timeout?: number } = {}): string {
  try {
    const args = [...(options.js ? ['-l', 'JavaScript'] : []), '-e', script];
    return String(execFileSync('/usr/bin/osascript', args, { encoding: 'utf8', timeout: options.timeout }) || '').trim();
  } catch {
    return '';
  }
}

/** Keystrokes through System Events (key code 51 = delete, 123 = left arrow). */
export const systemEventsScript = (body: string) => `tell application "System Events"\n${body}\nend tell`;
export const repeatKey = (code: number, times: number) => (times > 0 ? `repeat ${times} times\nkey code ${code}\nend repeat` : '');

/** Parse "x,y,w,h" into a rounded rect. */
export function parseRect(text: string): { x: number; y: number; width: number; height: number } | null {
  const [x, y, w, h] = String(text || '').split(',').map((part) => Number(part.trim()));
  if (![x, y, w, h].every(Number.isFinite)) return null;
  return { x: Math.round(x), y: Math.round(y), width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
}

/** The last line of helper output that parses as a JSON object. */
export function lastJsonLine(output: string): any {
  const lines = String(output || '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean).reverse();
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try { return JSON.parse(line); } catch {}
  }
  return null;
}

/** Spawn a helper, write `input` to stdin, and resolve with its stdout. */
export function runHelper(binary: string, args: string[], options: { input?: string; timeout?: number } = {}) {
  return new Promise<{ stdout: string; stderr: string }>((resolve) => {
    let stdout = '';
    let stderr = '';
    let done = false;
    const proc = spawn(binary, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const finish = () => { if (!done) { done = true; clearTimeout(timer); resolve({ stdout, stderr }); } };
    const timer = options.timeout ? setTimeout(() => { try { proc.kill('SIGTERM'); } catch {} finish(); }, options.timeout) : undefined;
    proc.stdout.on('data', (chunk) => { stdout += chunk; });
    proc.stderr.on('data', (chunk) => { stderr += chunk; });
    proc.on('error', (error) => { stderr ||= error.message; finish(); });
    proc.on('close', finish);
    proc.stdin.on('error', () => {});
    proc.stdin.end(options.input ?? '');
  });
}

/**
 * A long-running helper that prints one JSON message per line. Listeners are
 * detached before kill() so a lingering process can never emit again.
 */
export function spawnJsonLines(
  binary: string,
  args: string[],
  tag: string,
  onMessage: (message: any, raw: string) => void,
  options: { stdin?: boolean; env?: NodeJS.ProcessEnv } = {},
): ChildProcess {
  const proc = spawn(binary, args, { stdio: [options.stdin ? 'pipe' : 'ignore', 'pipe', 'pipe'], env: options.env });
  let buffer = '';
  proc.stdout!.on('data', (chunk) => {
    buffer += chunk;
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      let message: any = null;
      try { message = JSON.parse(line); } catch {}
      onMessage(message, line);
    }
  });
  proc.stderr!.on('data', (chunk) => {
    const text = String(chunk).trim();
    if (text) console.warn(`[${tag}]`, text);
  });
  return proc;
}

export function stopProcess(proc: ChildProcess | null | undefined, hardKillAfterMs = 0): void {
  if (!proc) return;
  try {
    proc.removeAllListeners();
    proc.stdout?.removeAllListeners();
    proc.stderr?.removeAllListeners();
    proc.kill('SIGTERM');
  } catch {}
  if (hardKillAfterMs > 0) setTimeout(() => { try { if (proc.exitCode === null) proc.kill('SIGKILL'); } catch {} }, hardKillAfterMs);
}
