/** The actions offered for a launcher row: in the ⌘K panel, the context menu, and the footer. */
import React from 'react';
import {
  ArrowDown, ArrowRight, ArrowUp, Copy, CornerDownLeft, ExternalLink, EyeOff, Files, FolderOpen, Info, Link, Pencil, Pin, Play, Plus, Timer, Trash2, XCircle,
} from 'lucide-react';
import type { CommandInfo } from '../../types/electron';
import type { LauncherAction } from './command-helpers';
import { getFileResultPathFromCommand } from './launcher-file-results';
import { getQuickLinkIdFromCommandId } from './launcher-misc';
import { BROWSER_SEARCH_SHOW_ALL_RESULTS_ID, isBrowserSearchCommand } from './browser-search-commands';

type T = (key: string, params?: Record<string, string | number>) => string;

export type LauncherActionHandlers = {
  t: T;
  pinnedCommands: string[];
  pinnedFiles: string[];
  fileIsDirectoryMap: Record<string, boolean>;
  autoQuitAppPaths: Set<string>;
  execute: (command: CommandInfo) => unknown;
  focusExistingTab: (command: CommandInfo) => unknown;
  openFile: (path: string) => unknown;
  showFileDetails: (path: string) => unknown;
  revealFile: (path: string) => unknown;
  copyText: (text: string) => unknown;
  togglePinFile: (path: string) => unknown;
  togglePinCommand: (command: CommandInfo) => unknown;
  disableCommand: (command: CommandInfo) => unknown;
  movePinnedCommand: (command: CommandInfo, direction: 'up' | 'down') => unknown;
  toggleAutoQuit: (appPath: string, appName: string) => unknown;
  openAppUninstall: (appPath: string) => void;
  openQuickLinkManager: (mode: 'search' | 'create', editId?: string) => void;
  refreshCommands: () => unknown;
  clearSearch: () => void;
};

const icon = (Icon: React.ComponentType<{ className?: string }>) => <Icon className="w-4 h-4" />;

/** Quit, force quit, and auto-quit actions for an app bundle. */
function appActions(appPath: string, appName: string, h: LauncherActionHandlers): LauncherAction[] {
  const quit = async (force: boolean) => {
    if (force && !window.confirm(h.t('launcher.actions.forceQuitConfirm', { appName }))) return;
    const ok = await window.electron.quitApp(appPath, force || undefined);
    window.electron.hideWindow();
    const key = ok ? (force ? 'launcher.actions.forceQuitApp' : 'launcher.actions.quitApp') : 'launcher.actions.failedQuitting';
    window.electron.reportNoViewStatus(ok ? 'success' : 'error', h.t(key, { appName }));
  };
  return [
    { id: 'quit-app', title: h.t('launcher.actions.quit'), shortcut: 'Ctrl+Shift+Q', separatorBefore: true, icon: icon(XCircle), execute: () => quit(false) },
    { id: 'force-quit-app', title: h.t('launcher.actions.forceQuit'), shortcut: 'Ctrl+Alt+Shift+Q', icon: icon(XCircle), execute: () => quit(true) },
  ];
}

const autoQuitAction = (appPath: string, appName: string, h: LauncherActionHandlers): LauncherAction => ({
  id: 'toggle-auto-quit',
  title: h.t(h.autoQuitAppPaths.has(appPath) ? 'launcher.actions.disableAutoQuit' : 'launcher.actions.enableAutoQuit'),
  icon: icon(Timer),
  execute: () => h.toggleAutoQuit(appPath, appName),
});

const uninstallAction = (appPath: string, h: LauncherActionHandlers): LauncherAction => ({
  id: 'uninstall-app', title: h.t('launcher.actions.uninstallApplication'), shortcut: 'Ctrl+X', style: 'destructive', icon: icon(Trash2), execute: () => h.openAppUninstall(appPath),
});

export function launcherActionsFor(command: CommandInfo | null, h: LauncherActionHandlers): LauncherAction[] {
  if (!command) return [];
  const { t } = h;

  if (isBrowserSearchCommand(command)) {
    if (command.id === BROWSER_SEARCH_SHOW_ALL_RESULTS_ID) {
      return [{ id: 'show-all-browser-results', title: t('launcher.browserSearch.showAll'), shortcut: 'Enter', icon: icon(ArrowRight), execute: () => h.execute(command) }];
    }
    return [
      { id: 'open-browser-result', title: t('launcher.actions.open'), shortcut: 'Enter', icon: icon(ExternalLink), execute: () => h.execute(command) },
      ...(command.browserFocusAvailable === true
        ? [{ id: 'focus-existing-tab', title: t('launcher.actions.focusExistingTab'), shortcut: 'Command+Enter', icon: icon(CornerDownLeft), execute: () => h.focusExistingTab(command) }]
        : []),
    ];
  }

  const filePath = getFileResultPathFromCommand(command);
  if (filePath) {
    const pinned = h.pinnedFiles.includes(filePath);
    const kind = h.fileIsDirectoryMap[filePath] ? 'Folder' : 'File';
    const isApp = filePath.endsWith('.app');
    const appName = filePath.split('/').pop()?.replace('.app', '') || '';
    return [
      { id: 'open-file', title: t('launcher.actions.openFile'), shortcut: 'Enter', icon: icon(CornerDownLeft), execute: () => h.openFile(filePath) },
      { id: 'show-file-details', title: t('launcher.actions.showDetails'), shortcut: 'Cmd+D', icon: icon(Info), execute: () => h.showFileDetails(filePath) },
      { id: 'reveal-file', title: t('launcher.actions.revealInFinder'), shortcut: 'Cmd+Enter', icon: icon(FolderOpen), execute: () => h.revealFile(filePath) },
      { id: 'copy-file-path', title: t('launcher.actions.copyPath'), shortcut: 'Cmd+Shift+C', icon: icon(Copy), execute: () => h.copyText(filePath) },
      { id: 'pin-file', title: `${pinned ? 'Unpin' : 'Pin'} ${kind}`, shortcut: 'Cmd+Shift+P', icon: icon(Pin), execute: () => h.togglePinFile(filePath) },
      ...(isApp ? [autoQuitAction(filePath, command.title, h), ...appActions(filePath, appName, h), uninstallAction(filePath, h)] : []),
    ];
  }

  const quickLinkId = getQuickLinkIdFromCommandId(command.id);
  if (quickLinkId) {
    return [
      { id: 'open-quick-link', title: 'Open Quick Link', shortcut: 'Enter', icon: icon(ExternalLink), execute: () => h.execute(command) },
      { id: 'create-quick-link', title: 'Create Quick Link', shortcut: 'Cmd+N', icon: icon(Plus), execute: () => h.openQuickLinkManager('create') },
      { id: 'edit-quick-link', title: 'Edit Quick Link', shortcut: 'Cmd+E', icon: icon(Pencil), execute: () => h.openQuickLinkManager('search', quickLinkId) },
      {
        id: 'duplicate-quick-link', title: 'Duplicate Quick Link', shortcut: 'Cmd+D', icon: icon(Files),
        execute: async () => { await window.electron.quickLinkDuplicate(quickLinkId); await h.refreshCommands(); },
      },
      {
        id: 'delete-quick-link', title: 'Delete Quick Link', shortcut: 'Ctrl+X', style: 'destructive', icon: icon(Trash2),
        execute: async () => { await window.electron.quickLinkDelete(quickLinkId); h.clearSearch(); await h.refreshCommands(); },
      },
    ];
  }

  const pinnedIndex = h.pinnedCommands.indexOf(command.id);
  const appPath = command.category === 'app' && command.path?.endsWith('.app') ? command.path : null;
  const actions: Array<LauncherAction | false> = [
    { id: 'open', title: t('launcher.actions.openCommand'), shortcut: 'Enter', icon: icon(Play), execute: () => h.execute(command) },
    Boolean(String(command.deeplink || '').trim()) && {
      id: 'copy-deeplink', title: t('launcher.actions.copyDeeplink'), shortcut: 'Cmd+Shift+L', icon: icon(Link), execute: () => h.copyText(String(command.deeplink).trim()),
    },
    { id: 'pin', title: t(pinnedIndex >= 0 ? 'launcher.actions.unpinCommand' : 'launcher.actions.pinCommand'), shortcut: 'Cmd+Shift+P', icon: icon(Pin), execute: () => h.togglePinCommand(command) },
    ...(appPath ? [...appActions(appPath, command.title, h), autoQuitAction(appPath, command.title, h)] : []),
    {
      id: 'disable', title: t(command.category === 'app' ? 'launcher.actions.disableApplication' : 'launcher.actions.disableCommand'), shortcut: 'Cmd+Shift+D',
      separatorBefore: true, style: 'destructive', icon: icon(EyeOff), execute: () => h.disableCommand(command),
    },
    Boolean(appPath) && uninstallAction(appPath!, h),
    pinnedIndex > 0 && { id: 'move-up', title: t('launcher.actions.moveUp'), shortcut: 'Cmd+Alt+Up', icon: icon(ArrowUp), execute: () => h.movePinnedCommand(command, 'up') },
    pinnedIndex >= 0 && pinnedIndex < h.pinnedCommands.length - 1 && {
      id: 'move-down', title: t('launcher.actions.moveDown'), shortcut: 'Cmd+Alt+Down', icon: icon(ArrowDown), execute: () => h.movePinnedCommand(command, 'down'),
    },
  ];
  return actions.filter((action): action is LauncherAction => Boolean(action));
}
