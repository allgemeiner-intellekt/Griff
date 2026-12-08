/**
 * command-helpers.tsx
 *
 * Pure utility functions and types for the launcher command list.
 * - rankCommands: commands matching a query, best first
 * - Icon renderers: renderCommandIcon, renderGriffMarkIcon, getSystemCommandFallbackIcon
 * - Display helpers: getCommandDisplayTitle, getCategoryLabel, getCommandAccessoryLabel, formatShortcutLabel, getShortcutDisplayParts
 * - parseIntervalToMs: converts interval strings like "1m", "12h" to milliseconds
 * - Types: LauncherAction, MemoryFeedback (the footer status line)
 *
 * No side-effects; all functions are stateless and safe to import anywhere.
 */
import { WINDOW_COMMAND_PREFIX, WINDOW_PRESETS } from '../../../shared/window-layouts';
import { WindowLayoutIcon } from '../components/WindowLayoutIcon';

import React from 'react';
import { Search, Power, Settings, TerminalSquare, RefreshCw, LayoutGrid, Lock, Trash2, Globe, PanelTop, Bookmark, Clock, Menu } from 'lucide-react';
import type { CommandInfo } from '../../types/electron';
import { GriffMark } from '../brand/GriffMark';
import IconCalendar from '../icons/Calendar';
import IconCamera from '../icons/Camera';
import IconClipboard from '../icons/Clipboard';
import IconMagnifier from '../icons/FileSearch';
import IconLink from '../icons/QuickLinks';
import IconCodeEditor from '../icons/Snippet';
import IconNotes from '../icons/Notes';
import IconPen from '../icons/Pen';
import IconMagicWand from '../icons/MagicWand';
import { formatShortcutForDisplay } from './hyper-key';
import { renderQuickLinkIconGlyph } from './quicklink-icons';
import { scoreRootSearchFields } from './root-search-ranking';
import { APP_NAME } from '../../../shared/app-identity';

export interface LauncherAction {
  id: string;
  title: string;
  shortcut?: string;
  style?: 'default' | 'destructive';
  enabled?: boolean;
  icon?: React.ReactNode;
  separatorBefore?: boolean;
  execute: () => unknown;
}

export type MemoryFeedback = {
  type: 'success' | 'error';
  text: string;
} | null;

type Translator = (key: string, params?: Record<string, string | number>) => string;

const normalizeSearchText = (value: string) => String(value || '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export type RankedCommand = {
  command: CommandInfo;
  score: number;
};

export function rankCommands(
  commands: CommandInfo[],
  query: string,
  aliasLookup: Record<string, string> = {}
): RankedCommand[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) {
    return commands.map((command) => ({ command, score: command.alwaysOnTop ? Number.MAX_SAFE_INTEGER : 0 }));
  }

  return commands
    .map((command): RankedCommand | null => {
      const alias = aliasLookup[command.id] || '';
      const scored = scoreRootSearchFields(query, [
        { value: command.title, kind: 'label', weight: 1 },
        { value: alias, kind: 'alias', weight: 1.06 },
        { value: command.subtitle, kind: 'description', weight: 0.74 },
        ...(command.keywords || []).map((keyword) => ({ value: keyword, kind: 'description' as const, weight: 0.7 })),
      ]);
      if (!scored.matched) return null;
      return { command, score: scored.matchScore };
    })
    .filter((entry): entry is RankedCommand => entry !== null)
    .sort((a, b) => {
      const aAlias = normalizeSearchText(aliasLookup[a.command.id] || '') === normalizedQuery;
      const bAlias = normalizeSearchText(aliasLookup[b.command.id] || '') === normalizedQuery;
      if (aAlias !== bAlias) return Number(bAlias) - Number(aAlias);
      if (a.command.alwaysOnTop !== b.command.alwaysOnTop) return a.command.alwaysOnTop ? -1 : 1;
      if (b.score !== a.score) return b.score - a.score;
      return a.command.title.localeCompare(b.command.title);
    });
}

/**
 * Get category display label
 */
export function getCategoryLabel(category: string, t?: Translator): string {
  switch (category) {
    case 'settings':
      return t ? t('launcher.badges.settings') : 'System Settings';
    case 'system':
      return t ? t('common.system') : 'System';
    case 'script':
      return t ? t('launcher.badges.script') : 'Script';
    case 'app':
    default:
      return t ? t('launcher.badges.application') : 'Application';
  }
}

export function getCommandAccessoryLabel(command: CommandInfo): string {
  if (command.category === 'script') {
    const subtitle = String(command.subtitle || '').trim();
    if (subtitle) return subtitle;
  }

  const subtitle = String(command.subtitle || '').trim();
  if (subtitle) return subtitle;

  return '';
}

export function getCommandTypeBadgeLabel(command: CommandInfo, t?: Translator): string {
  if (command.browserResultKind === 'open-tab') {
    return t ? t('launcher.badges.openTab') : 'Open Tab';
  }
  if (command.browserResultKind === 'bookmark') {
    return t ? t('launcher.badges.bookmark') : 'Bookmark';
  }
  if (command.browserResultKind === 'history') {
    return t ? t('launcher.badges.history') : 'History';
  }
  const commandId = String(command.id || '').trim();
  if (commandId.startsWith('quicklink-')) {
    return t ? t('launcher.badges.quickLink') : 'Quick Link';
  }
  return '';
}

export function formatShortcutLabel(shortcut: string): string {
  return formatShortcutForDisplay(shortcut).replace(/ \+ /g, ' ');
}

export function isOwnAppTitle(title: string): boolean {
  const key = String(title || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  return key === APP_NAME.toLowerCase();
}

const OWN_COMMANDS = new Set(['system-open-settings', 'system-open-ai-settings', 'system-open-extensions-settings', 'system-open-onboarding', 'system-quit-launcher']);

export function renderGriffMarkIcon(): React.ReactNode {
  return <GriffMark className="w-5 h-5 object-contain" />;
}

export function getCommandDisplayTitle(command: CommandInfo, t?: Translator): string {
  if (command.category === 'app' && isOwnAppTitle(command.title)) return APP_NAME;
  if (t && String(command.id || '').trim() === 'system-open-settings') return t('settings.title');
  return command.title;
}

/** A small Lucide glyph on a tinted square. */
const badge = (Icon: React.ComponentType<{ className?: string }>, bg: string, fg: string) => (
  <div className={`w-5 h-5 rounded ${bg} flex items-center justify-center`}><Icon className={`w-3 h-3 ${fg}`} /></div>
);
/** A two-gradient Nucleo icon: [gradient 1 top, bottom, gradient 2 top, bottom]. */
const coreIcon = (Icon: React.ComponentType<any>, [a, b, c, d]: string[]) => (
  <div className="w-5 h-5 flex items-center justify-center">
    <Icon size="16px" aria-hidden="true"
      style={{ '--nc-gradient-1-color-1': a, '--nc-gradient-1-color-2': b, '--nc-gradient-2-color-1': c, '--nc-gradient-2-color-2': d } as React.CSSProperties} />
  </div>
);
const WM_ICON_BG: React.CSSProperties = {
  background: 'linear-gradient(135deg, rgba(99,102,241,0.62) 0%, rgba(67,56,202,0.56) 100%)',
  boxShadow: 'inset 0 0 0 1px rgba(129,140,248,0.45)',
};
const KIND_ICONS: Record<string, () => React.ReactNode> = {
  'open-tab': () => badge(PanelTop, 'bg-cyan-500/20', 'text-cyan-300'),
  bookmark: () => badge(Bookmark, 'bg-amber-500/20', 'text-amber-300'),
  history: () => badge(Clock, 'bg-sky-500/20', 'text-sky-300'),
};
const SNIPPET_COLORS = ['#fcd34d', '#d97706', '#fef3c7b8', '#fcd34d90'];
const SYSTEM_ICONS: Record<string, () => React.ReactNode> = {
  'system-cursor-prompt': () => coreIcon(IconMagicWand, ['#38bdf8', '#0369a1', '#bae6fdb8', '#38bdf890']),
  'browser-search-action-open-url': () => badge(Globe, 'bg-sky-500/20', 'text-sky-300'),
  'browser-search-action-perform-search': () => badge(Search, 'bg-emerald-500/20', 'text-emerald-300'),
  'browser-search-action-show-all': () => badge(Search, 'bg-slate-500/20', 'text-slate-200'),
  'system-search-web': () => badge(Search, 'bg-emerald-500/20', 'text-emerald-300'),
  'system-search-open-tabs': KIND_ICONS['open-tab'],
  'system-search-bookmarks': KIND_ICONS.bookmark,
  'system-search-history': KIND_ICONS.history,
  'system-clipboard-manager': () => coreIcon(IconClipboard, ['#fda4af', '#be123c', '#fff1f2cc', '#fecdd399']),
  ...Object.fromEntries(['create-snippet', 'search-snippets', 'import-snippets', 'export-snippets'].map((id) => [`system-${id}`, () => coreIcon(IconNotes, SNIPPET_COLORS)])),
  ...Object.fromEntries(['search-notes', 'create-note'].map((id) => [`system-${id}`, () => coreIcon(IconPen, ['#c4b5fd', '#7c3aed', '#ede9feb8', '#c4b5fd90'])])),
  ...Object.fromEntries(['search-canvases', 'create-canvas'].map((id) => [`system-${id}`, () => coreIcon(IconCodeEditor, SNIPPET_COLORS)])),
  ...Object.fromEntries(['create-quicklink', 'search-quicklinks'].map((id) => [`system-${id}`, () => coreIcon(IconLink, ['#86efac', '#16a34a', '#dcfce7b8', '#86efac90'])])),
  ...Object.fromEntries(['create-script-command', 'open-script-commands'].map((id) => [`system-${id}`, () => (
    <div className="w-5 h-5 rounded flex items-center justify-center" style={{ background: 'var(--icon-script-bg)', color: 'var(--icon-script-fg)' }}>
      <TerminalSquare className="w-3 h-3" />
    </div>
  )])),
  'system-search-files': () => coreIcon(IconMagnifier, ['#86efac', '#16a34a', '#dcfce7b8', '#86efac90']),
  'system-my-schedule': () => coreIcon(IconCalendar, ['#fecdd3', '#e11d48', '#fff1f2b8', '#fecdd390']),
  'system-menu-item-search': () => badge(Menu, 'bg-teal-500/20', 'text-teal-300'),
  'system-camera': () => coreIcon(IconCamera, ['#a5f3fc', '#0891b2', '#cffafecc', '#a5f3fc99']),
  'system-window-management': () => <div className="w-5 h-5 rounded flex items-center justify-center" style={WM_ICON_BG}><LayoutGrid className="w-3 h-3 text-indigo-200" /></div>,
  'system-check-for-updates': () => badge(RefreshCw, 'bg-amber-500/20', 'text-green-300'),
  'system-lock-screen': () => badge(Lock, 'bg-slate-500/20', 'text-slate-300'),
  'system-empty-trash': () => badge(Trash2, 'bg-orange-500/20', 'text-orange-300'),
};

export function getSystemCommandFallbackIcon(commandId: string): React.ReactNode {
  if (OWN_COMMANDS.has(commandId)) return renderGriffMarkIcon();
  if (commandId.startsWith('quicklink-')) return SYSTEM_ICONS['system-search-quicklinks']();
  const icon = SYSTEM_ICONS[commandId];
  if (icon) return icon();
  const preset = commandId.startsWith(WINDOW_COMMAND_PREFIX) ? commandId.slice(WINDOW_COMMAND_PREFIX.length) : '';
  if (WINDOW_PRESETS.includes(preset)) {
    return <div className="w-5 h-5 rounded flex items-center justify-center text-indigo-200" style={WM_ICON_BG}><WindowLayoutIcon id={preset} /></div>;
  }
  return badge(Power, 'bg-red-500/20', 'text-red-400');
}

export function renderCommandIcon(command: CommandInfo): React.ReactNode {
  if (command.category === 'app' && isOwnAppTitle(command.title)) return renderGriffMarkIcon();
  if (command.iconDataUrl) return <img src={command.iconDataUrl} alt="" className="w-5 h-5 object-contain" draggable={false} />;
  if (command.browserFaviconUrl) {
    // The kind's glyph shows until (or unless) the favicon loads.
    const kind = command.browserResultKind;
    const fallback = kind === 'open-tab' ? <PanelTop className="w-3 h-3 text-cyan-300" /> : kind === 'bookmark' ? <Bookmark className="w-3 h-3 text-amber-300" />
      : kind === 'search' ? <Search className="w-3 h-3 text-emerald-300" /> : <Clock className="w-3 h-3 text-sky-300" />;
    return (
      <div className="relative w-5 h-5 rounded bg-white/[0.06] flex items-center justify-center overflow-hidden">
        <div className="absolute inset-0 flex items-center justify-center">{fallback}</div>
        <img src={command.browserFaviconUrl} alt="" loading="lazy" className="relative z-10 w-4 h-4 rounded-[3px] object-contain" draggable={false} referrerPolicy="no-referrer"
          onError={(event) => { event.currentTarget.style.display = 'none'; }} />
      </div>
    );
  }
  if (command.iconName) {
    return (
      <div className="w-5 h-5 rounded flex items-center justify-center" style={{ background: 'var(--icon-neutral-bg)', color: 'var(--icon-neutral-fg)' }}>
        {renderQuickLinkIconGlyph(command.iconName, 'w-3.5 h-3.5')}
      </div>
    );
  }
  const kindIcon = KIND_ICONS[String(command.browserResultKind)];
  if (kindIcon) return kindIcon();
  if (command.category === 'system') return getSystemCommandFallbackIcon(command.id);
  if (command.category === 'script') {
    return command.iconEmoji ? <span className="text-sm leading-none">{command.iconEmoji}</span> : badge(TerminalSquare, 'bg-emerald-500/20', 'text-emerald-300');
  }
  return (
    <div className="w-5 h-5 rounded flex items-center justify-center" style={{ background: 'var(--icon-neutral-bg)', color: 'var(--icon-neutral-fg)' }}>
      <Settings className="w-3 h-3" />
    </div>
  );
}

export const renderShortcutLabel = (shortcut?: string): string => (shortcut ? formatShortcutLabel(shortcut) : '');

/**
 * Split a hotkey string (e.g. "Command+Shift+L") into individual display symbols
 * (e.g. ["⌘", "⇧", "L"]) so each part can be rendered as a separate kbd badge.
 */
export function getShortcutDisplayParts(shortcut: string): string[] {
  if (!shortcut) return [];
  const parts = String(shortcut).split('+').map((token) => {
    const value = String(token || '').trim();
    if (!value) return '';
    if (/^hyper$/i.test(value) || value === '✦') return '✦';
    if (/^(command|cmd)$/i.test(value)) return '⌘';
    if (/^(control|ctrl)$/i.test(value)) return '⌃';
    if (/^(alt|option)$/i.test(value)) return '⌥';
    if (/^shift$/i.test(value)) return '⇧';
    if (/^(function|fn)$/i.test(value)) return 'fn';
    if (/^arrowup$/i.test(value)) return '↑';
    if (/^arrowdown$/i.test(value)) return '↓';
    if (/^arrowleft$/i.test(value)) return '←';
    if (/^arrowright$/i.test(value)) return '→';
    if (/^(backspace|delete)$/i.test(value)) return '⌫';
    if (/^period$/i.test(value)) return '.';
    if (/^return$/i.test(value)) return '↩';
    if (/^escape$/i.test(value)) return '⎋';
    if (/^space$/i.test(value)) return '␣';
    if (/^tab$/i.test(value)) return '⇥';
    return value.length === 1 ? value.toUpperCase() : value;
  });
  return parts.filter(Boolean);
}

export function parseIntervalToMs(interval?: string): number | null {
  if (!interval) return null;
  const trimmed = interval.trim();
  const match = trimmed.match(/^(\d+)\s*([smhd])$/i);
  if (!match) return null;

  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;

  const unit = match[2].toLowerCase();
  const unitMs =
    unit === 's' ? 1_000 :
    unit === 'm' ? 60_000 :
    unit === 'h' ? 60 * 60_000 :
    24 * 60 * 60_000;
  return value * unitMs;
}
