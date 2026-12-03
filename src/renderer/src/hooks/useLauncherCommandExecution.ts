import { useCallback } from 'react';
import type React from 'react';
import type { CommandInfo, QuickLinkDynamicField } from '../../types/electron';
import { getScriptCmdArgsKey, readJsonObject } from '../utils/script-command-arguments';
import {
  MAX_INLINE_QUICK_LINK_ARGUMENTS,
  getQuickLinkIdFromCommandId,
} from '../utils/launcher-misc';
import type { ScriptCommandOutput, ScriptCommandSetup } from './useAppViewManager';
import type { LauncherContextMenuState } from '../components/LauncherContextMenuOverlay';
import type { QuickLinkDynamicPromptState } from '../components/QuickLinkDynamicPromptOverlay';

export type RunScriptCommandOptions = {
  background?: boolean;
  skipRecent?: boolean;
};

export type ExecuteQuickLinkCommandOptions = {
  skipPrompt?: boolean;
  dynamicValues?: Record<string, string>;
};

type UseLauncherCommandExecutionOptions = {
  fetchCommands: () => void | Promise<void>;
  updateRecentCommands: (commandId: string) => void | Promise<void>;

  setShowFileSearch: React.Dispatch<React.SetStateAction<boolean>>;
  setShowActions: React.Dispatch<React.SetStateAction<boolean>>;
  setContextMenu: React.Dispatch<React.SetStateAction<LauncherContextMenuState | null>>;

  setScriptCommandSetup: React.Dispatch<React.SetStateAction<ScriptCommandSetup | null>>;
  setScriptCommandOutput: React.Dispatch<React.SetStateAction<ScriptCommandOutput | null>>;

  inputRef: React.RefObject<HTMLInputElement>;

  getDynamicFieldsForQuickLink: (
    quickLinkId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<QuickLinkDynamicField[]>;

  inlineQuickLinkDynamicValuesById: Record<string, Record<string, string>>;
  selectedQuickLinkId: string | null;
  selectedInlineQuickLinkDynamicFields: QuickLinkDynamicField[];
  inlineQuickLinkInputRefs: React.MutableRefObject<(HTMLInputElement | null)[]>;

  clearInlineQuickLinkDynamicValuesForId: (quickLinkId: string) => void;
  setQuickLinkDynamicPrompt: React.Dispatch<React.SetStateAction<QuickLinkDynamicPromptState | null>>;
};

export function useLauncherCommandExecution(
  options: UseLauncherCommandExecutionOptions
): {
  runScriptCommand: (
    command: CommandInfo,
    values?: Record<string, any>,
    options?: RunScriptCommandOptions
  ) => Promise<boolean>;

  executeQuickLinkCommand: (
    command: CommandInfo,
    options?: ExecuteQuickLinkCommandOptions
  ) => Promise<boolean>;
} {
  const {
    fetchCommands,
    updateRecentCommands,
    setShowFileSearch,
    setShowActions,
    setContextMenu,
    setScriptCommandSetup,
    setScriptCommandOutput,
    inputRef,
    getDynamicFieldsForQuickLink,
    inlineQuickLinkDynamicValuesById,
    selectedQuickLinkId,
    selectedInlineQuickLinkDynamicFields,
    inlineQuickLinkInputRefs,
    clearInlineQuickLinkDynamicValuesForId,
    setQuickLinkDynamicPrompt,
  } = options;

  const runScriptCommand = useCallback(
    async (
      command: CommandInfo,
      values?: Record<string, any>,
      options?: RunScriptCommandOptions
    ) => {
      const payload = {
        commandId: command.id,
        arguments: values || {},
        background: Boolean(options?.background),
      };
      const result = await window.electron.runScriptCommand(payload);

      if (!result) return false;

      if (result.needsArguments) {
        if (!options?.background) {
          setShowFileSearch(false);
          setScriptCommandSetup({
            command,
            values: {
              ...readJsonObject(getScriptCmdArgsKey(command.id)),
              ...(values || {}),
            },
          });
        }
        return false;
      }

      if (result.mode === 'fullOutput') {
        setShowFileSearch(false);
        setScriptCommandOutput({
          command,
          output: String(result.output || result.stdout || result.stderr || '').trim(),
          exitCode: Number(result.exitCode || 0),
        });
      } else if (result.mode === 'inline') {
        await fetchCommands();
      } else if (!options?.background) {
        await window.electron.hideWindow();
      }

      if (!options?.background && !options?.skipRecent) {
        await updateRecentCommands(command.id);
      }

      return Boolean(result.success);
    },
    [fetchCommands, setScriptCommandOutput, setScriptCommandSetup, setShowFileSearch, updateRecentCommands]
  );

  const executeQuickLinkCommand = useCallback(
    async (
      command: CommandInfo,
      options?: ExecuteQuickLinkCommandOptions
    ): Promise<boolean> => {
      const quickLinkId = getQuickLinkIdFromCommandId(command.id);
      if (!quickLinkId) return false;

      const fields = await getDynamicFieldsForQuickLink(quickLinkId, { forceRefresh: true });
      const inlineValues = { ...(inlineQuickLinkDynamicValuesById[quickLinkId] || {}) };
      if (selectedQuickLinkId === quickLinkId && selectedInlineQuickLinkDynamicFields.length > 0) {
        selectedInlineQuickLinkDynamicFields.forEach((field, index) => {
          const liveValue = inlineQuickLinkInputRefs.current[index]?.value;
          if (liveValue !== undefined) {
            inlineValues[field.key] = liveValue;
          }
        });
      }
      const resolvedValuesFromInline = fields.reduce((acc, field) => {
        const key = String(field.key || '').trim();
        if (!key) return acc;
        acc[key] = String(options?.dynamicValues?.[key] ?? inlineValues[key] ?? field.defaultValue ?? '');
        return acc;
      }, {} as Record<string, string>);

      if (!options?.skipPrompt) {
        if (fields.length > 0) {
          if (fields.length <= MAX_INLINE_QUICK_LINK_ARGUMENTS) {
            const openedInline = await window.electron.quickLinkOpen(quickLinkId, resolvedValuesFromInline);
            if (!openedInline) return false;
            clearInlineQuickLinkDynamicValuesForId(quickLinkId);
            setQuickLinkDynamicPrompt(null);
            await updateRecentCommands(command.id);
            await window.electron.hideWindow();
            return true;
          }
          setShowActions(false);
          setContextMenu(null);
          inputRef.current?.blur();
          setQuickLinkDynamicPrompt({
            command,
            quickLinkId,
            fields,
            values: resolvedValuesFromInline,
          });
          return true;
        }
      }

      const dynamicValues =
        options?.dynamicValues !== undefined
          ? options.dynamicValues
          : fields.length > 0
            ? resolvedValuesFromInline
            : undefined;
      const opened = await window.electron.quickLinkOpen(quickLinkId, dynamicValues);
      if (!opened) return false;

      clearInlineQuickLinkDynamicValuesForId(quickLinkId);
      setQuickLinkDynamicPrompt(null);
      await updateRecentCommands(command.id);
      await window.electron.hideWindow();
      return true;
    },
    [
      clearInlineQuickLinkDynamicValuesForId,
      getDynamicFieldsForQuickLink,
      inlineQuickLinkDynamicValuesById,
      selectedQuickLinkId,
      selectedInlineQuickLinkDynamicFields,
      updateRecentCommands,
      setShowActions,
      setContextMenu,
      inputRef,
      setQuickLinkDynamicPrompt,
      inlineQuickLinkInputRefs,
    ]
  );

  return {
    runScriptCommand,
    executeQuickLinkCommand,
  };
}
