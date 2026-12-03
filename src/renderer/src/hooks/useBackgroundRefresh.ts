/**
 * useBackgroundRefresh.ts
 *
 * Registers interval timers for inline script commands (category: "script",
 * mode: "inline") that declare an `interval` field (e.g. "1m", "12h"). Each run
 * executes the script and calls fetchCommands() to refresh the subtitle shown
 * in the launcher.
 *
 * Equivalent command snapshots keep their due times. Removed/replaced commands
 * cannot publish late results, and pending IPC/script work does not overlap.
 */

import { useRef, useEffect } from 'react';
import type { CommandInfo } from '../../types/electron';
import { parseIntervalToMs } from '../utils/command-helpers';
import { createBackgroundScheduler, type BackgroundTask } from '../utils/background-scheduler';
import {
  readJsonObject,
  getScriptCmdArgsKey,
  getMissingRequiredScriptArguments,
} from '../utils/script-command-arguments';

export interface UseBackgroundRefreshOptions {
  commands: CommandInfo[];
  fetchCommands: () => Promise<void>;
}

export function useBackgroundRefresh({ commands, fetchCommands }: UseBackgroundRefreshOptions): void {
  const schedulerRef = useRef<ReturnType<typeof createBackgroundScheduler> | null>(null);
  const fetchCommandsRef = useRef(fetchCommands);
  fetchCommandsRef.current = fetchCommands;

  useEffect(() => {
    const scheduler = createBackgroundScheduler((error, id) => {
      console.error('[BackgroundRefresh] Failed to run command:', id, error);
    });
    schedulerRef.current = scheduler;
    return () => {
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, []);

  useEffect(() => {
    const tasks: BackgroundTask[] = [];

    const inlineScriptCommands = commands.filter(
      (cmd) =>
        cmd.category === 'script' &&
        cmd.mode === 'inline' &&
        typeof cmd.interval === 'string'
    );
    for (const cmd of inlineScriptCommands) {
      const ms = parseIntervalToMs(cmd.interval);
      if (!ms) continue;

      tasks.push({
        id: cmd.id,
        intervalMs: ms,
        revision: JSON.stringify([cmd.category, cmd.mode, cmd.path]),
        run: async (isCurrent) => {
          const storedArgs = readJsonObject(getScriptCmdArgsKey(cmd.id));
          const missingArgs = getMissingRequiredScriptArguments(cmd, storedArgs);
          if (missingArgs.length > 0) return;
          const result = await window.electron.runScriptCommand({
            commandId: cmd.id,
            arguments: storedArgs,
            background: true,
          });
          if (isCurrent() && result?.mode === 'inline') {
            await fetchCommandsRef.current();
          }
        },
      });
    }

    schedulerRef.current?.reconcile(tasks);
  }, [commands]);
}
