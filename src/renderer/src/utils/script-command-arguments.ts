/**
 * script-command-arguments.ts
 *
 * localStorage helpers for script command arguments.
 * - readJsonObject / writeJsonObject: safe JSON read/write to localStorage
 * - getScriptCmdArgsKey: storage key for a script command's last arguments
 * - getMissingRequiredScriptArguments / toScriptArgumentMapFromArray
 */

import type { CommandInfo } from '../../types/electron';
import { SCRIPT_CMD_ARGS_KEY_PREFIX } from './constants';

export type ScriptArgumentDefinition = NonNullable<CommandInfo['commandArgumentDefinitions']>[number];

export function readJsonObject(key: string): Record<string, any> {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function writeJsonObject(key: string, value: Record<string, any>) {
  localStorage.setItem(key, JSON.stringify(value));
}

export function getScriptCmdArgsKey(commandId: string): string {
  return `${SCRIPT_CMD_ARGS_KEY_PREFIX}${commandId}`;
}

export function getMissingRequiredScriptArguments(
  command: CommandInfo,
  values?: Record<string, any>
): ScriptArgumentDefinition[] {
  const defs = command.commandArgumentDefinitions || [];
  const current = values || {};
  return defs.filter((def) => {
    if (!def?.required) return false;
    const value = current[def.name];
    if (typeof value === 'string') return value.trim() === '';
    return value === undefined || value === null;
  });
}

export function toScriptArgumentMapFromArray(
  command: CommandInfo,
  args: string[]
): Record<string, any> {
  const defs = (command.commandArgumentDefinitions || []).slice().sort((a, b) => {
    const ai = Number(String(a.name || '').replace(/[^\d]/g, '')) || 0;
    const bi = Number(String(b.name || '').replace(/[^\d]/g, '')) || 0;
    return ai - bi;
  });
  const out: Record<string, any> = {};
  defs.forEach((def, idx) => {
    out[def.name] = String(args[idx] ?? '');
  });
  return out;
}
