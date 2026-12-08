/** Notes: the markdown block model, preview rendering, and the actions both notes views offer. */
import React from 'react';
import { Copy, Download, Files, Link2, Pin, PinOff, Plus, Trash2, Upload } from 'lucide-react';
import type { Note, NoteTheme } from '../../types/electron';
import type { PanelAction } from '../components/ActionPanel';
import { buildAppDeepLink } from '../../../shared/app-identity';

export const THEME_ACCENT: Record<NoteTheme, string> = {
  default: '#a0a0a0', rose: '#fb7185', orange: '#fb923c', amber: '#fbbf24', emerald: '#34d399',
  cyan: '#22d3ee', blue: '#60a5fa', violet: '#a78bfa', fuchsia: '#e879f9', slate: '#94a3b8',
};

export type BlockType = 'paragraph' | 'h1' | 'h2' | 'h3' | 'bullet' | 'ordered' | 'checkbox' | 'code' | 'blockquote' | 'divider';
export interface Block { id: string; type: BlockType; content: string; checked?: boolean }

let blockCounter = 0;
export const newBlock = (type: BlockType = 'paragraph', content = '', checked?: boolean): Block =>
  ({ id: `blk-${++blockCounter}-${Date.now().toString(36)}`, type, content, checked: type === 'checkbox' ? Boolean(checked) : undefined });

const FENCE = /^(```|~~~)/;
const DIVIDER = /^(---+|___+|\*\*\*+)$/;
/** Markdown line prefixes, in match order. */
const LINE_PATTERNS: Array<[RegExp, BlockType]> = [
  [/^### (.+)/, 'h3'], [/^## (.+)/, 'h2'], [/^# (.+)/, 'h1'], [/^- \[([ x])\]\s*(.*)/, 'checkbox'],
  [/^[-*+]\s+(.*)/, 'bullet'], [/^\d+\.\s+(.*)/, 'ordered'], [/^>\s*(.*)/, 'blockquote'],
];

export function parseBlocks(md: string): Block[] {
  if (!md.trim()) return [newBlock()];
  const lines = md.split('\n');
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(FENCE)?.[1];
    if (fence) {
      const end = lines.findIndex((l, j) => j > i && l.startsWith(fence));
      blocks.push(newBlock('code', lines.slice(i + 1, end < 0 ? lines.length : end).join('\n')));
      i = end < 0 ? lines.length : end;
      continue;
    }
    if (DIVIDER.test(line.trim())) { blocks.push(newBlock('divider')); continue; }
    const hit = LINE_PATTERNS.map(([re, type]) => [line.match(re), type] as const).find(([m]) => m);
    if (!hit) { blocks.push(newBlock('paragraph', line.trim() ? line : '')); continue; }
    const [m, type] = hit;
    blocks.push(type === 'checkbox' ? newBlock(type, m![2], m![1] === 'x') : newBlock(type, m![1]));
  }
  return blocks.length ? blocks : [newBlock()];
}

/** Number of an ordered item within its run of ordered items. */
export const orderedNumber = (blocks: Block[], index: number) => {
  let n = 1;
  for (let j = index - 1; j >= 0 && blocks[j].type === 'ordered'; j--) n++;
  return n;
};

const PREFIX: Partial<Record<BlockType, string>> = { h1: '# ', h2: '## ', h3: '### ', bullet: '- ', blockquote: '> ' };
export const serializeBlocks = (blocks: Block[]) => blocks.map((b, i) => {
  if (b.type === 'ordered') return `${orderedNumber(blocks, i)}. ${b.content}`;
  if (b.type === 'checkbox') return `- [${b.checked ? 'x' : ' '}] ${b.content}`;
  if (b.type === 'code') return '```\n' + b.content + '\n```';
  if (b.type === 'divider') return '---';
  return (PREFIX[b.type] || '') + b.content;
}).join('\n');

/** Markdown typed at the start of a paragraph converts the block. */
export function detectPrefix(text: string): { type: BlockType; content: string; checked?: boolean } | null {
  const table: Array<[string | RegExp, BlockType, boolean?]> = [
    ['### ', 'h3'], ['## ', 'h2'], ['# ', 'h1'], ['- [x] ', 'checkbox', true], ['- [ ] ', 'checkbox', false], ['[] ', 'checkbox', false],
    [/^[-*+] /, 'bullet'], [/^\d+\. /, 'ordered'], ['> ', 'blockquote'],
  ];
  for (const [prefix, type, checked] of table) {
    const match = typeof prefix === 'string' ? (text.startsWith(prefix) ? prefix : null) : text.match(prefix)?.[0];
    if (match) return { type, content: text.slice(match.length), checked };
  }
  return ['---', '***', '___'].includes(text) ? { type: 'divider', content: '' } : null;
}

export function noteTitle(content: string): string {
  const line = content.split('\n').map((l) => l.trim()).find(Boolean);
  if (!line) return 'Untitled';
  return line.replace(/^#{1,6}\s+/, '').replace(/^[-*+]\s+/, '').replace(/^- \[[ x]\]\s+/, '').replace(/^>\s+/, '').replace(/^\d+\.\s+/, '') || 'Untitled';
}

export const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Inline markdown (code, bold, italic, strikethrough, underline, links) as HTML; input must be escaped. */
export function inlineHtml(escaped: string, accent = 'var(--accent, #60a5fa)', clickableLinks = false): string {
  return escaped
    .replace(/`([^`]+?)`/g, '<code style="background:var(--input-bg);padding:1px 4px;border-radius:3px;font-size:0.9em;font-family:monospace">$1</code>')
    .replace(/\*\*(.+?)\*\*/g, '<strong style="font-weight:600">$1</strong>')
    .replace(/(?<!\*)\*([^*]+?)\*(?!\*)/g, '<em>$1</em>')
    .replace(/~~(.+?)~~/g, '<del style="text-decoration:line-through">$1</del>')
    .replace(/&lt;u&gt;(.+?)&lt;\/u&gt;/g, '<span style="text-decoration:underline">$1</span>')
    .replace(/\[(.+?)\]\((.+?)\)/g, clickableLinks
      ? `<a href="$2" style="color:${accent};text-decoration:underline;cursor:pointer" data-href="$2">$1</a>`
      : `<span style="color:${accent};text-decoration:underline">$1</span>`);
}

export const hasInlineFormatting = (text: string) => /\*\*.+?\*\*|(?<!\*)\*[^*]+?\*(?!\*)|~~.+?~~|<u>.+?<\/u>|`.+?`|\[.+?\]\(.+?\)/.test(text);

/** Read-only note rendering. Checkboxes carry `data-checkbox-line` so a preview can toggle them. */
export function previewHtml(md: string, accent: string, size: 12 | 13 = 13): string {
  if (!md.trim()) return '<span style="color:var(--text-disabled);font-style:italic">No content</span>';
  const text = (s: string, style = 'color:var(--text-secondary)') => `<span style="font-size:${size}px;${style}">${inlineHtml(escapeHtml(s), accent)}</span>`;
  const row = (marker: string, body: string, pad = '1px 0') => `<div style="display:flex;align-items:flex-start;gap:6px;padding:${pad}">${marker}${body}</div>`;
  const headings = size === 13 ? [22, 17, 14] : [18, 15, 13];
  const lines = md.split('\n');
  const parts: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(FENCE)?.[1];
    if (fence) {
      const end = lines.findIndex((l, j) => j > i && l.startsWith(fence));
      const code = lines.slice(i + 1, end < 0 ? lines.length : end).map(escapeHtml).join('\n');
      parts.push(`<pre style="background:var(--input-bg);border-radius:6px;padding:8px;margin:4px 0;font-size:11px;font-family:monospace;color:var(--text-secondary);white-space:pre;overflow-x:auto">${code}</pre>`);
      i = end < 0 ? lines.length : end;
      continue;
    }
    if (DIVIDER.test(line.trim())) { parts.push('<hr style="border:none;border-top:1px solid var(--ui-divider);margin:8px 0" />'); continue; }
    const heading = line.match(/^(#{1,3}) (.+)/);
    if (heading) {
      const level = heading[1].length;
      parts.push(`<div style="font-size:${headings[level - 1]}px;font-weight:${level === 1 ? 700 : 600};color:var(--text-primary);margin:${level === 1 ? '6px 0 4px' : '8px 0 2px'}">${inlineHtml(escapeHtml(heading[2]), accent)}</div>`);
      continue;
    }
    const check = line.match(/^- \[([ x])\]\s*(.*)/);
    if (check) {
      const done = check[1] === 'x';
      const box = `<span data-checkbox-line="${i}" style="border:2px solid ${done ? accent : accent + '60'};${done ? `background:${accent}30;` : ''}border-radius:3px;width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;font-size:9px;flex-shrink:0;margin-top:2px;cursor:pointer;color:${accent}">${done ? '✓' : ''}</span>`;
      parts.push(row(box, text(check[2], done ? 'color:var(--text-subtle);text-decoration:line-through' : undefined), '2px 0').replace('gap:6px', 'gap:8px'));
      continue;
    }
    const bullet = line.match(/^[-*+]\s+(.+)/);
    if (bullet) { parts.push(row(`<span style="margin-top:7px;width:5px;height:5px;border-radius:50%;background:${accent};flex-shrink:0"></span>`, text(bullet[1]), '1px 0 1px 3px')); continue; }
    const ordered = line.match(/^(\d+)\.\s+(.+)/);
    if (ordered) { parts.push(row(`<span style="color:var(--text-subtle);font-size:${size}px;min-width:14px;text-align:right">${ordered[1]}.</span>`, text(ordered[2]), '1px 0 1px 2px')); continue; }
    const quote = line.match(/^>\s*(.*)/);
    if (quote) { parts.push(`<div style="border-left:3px solid ${accent}50;padding:2px 0 2px 10px;margin:2px 0">${text(quote[1], 'color:var(--text-muted);font-style:italic')}</div>`); continue; }
    parts.push(line.trim() ? `<p style="font-size:${size}px;color:var(--text-secondary);line-height:1.6;margin:0">${inlineHtml(escapeHtml(line), accent)}</p>` : '<div style="height:8px"></div>');
  }
  return parts.join('');
}

/** Flip the checkbox on a markdown line; null when the line is not a checkbox. */
export function toggleCheckboxLine(content: string, lineIndex: number): string | null {
  const lines = content.split('\n');
  const line = lines[lineIndex];
  if (line === undefined) return null;
  if (/^- \[ \]/.test(line)) lines[lineIndex] = line.replace('- [ ]', '- [x]');
  else if (/^- \[x\]/.test(line)) lines[lineIndex] = line.replace('- [x]', '- [ ]');
  else return null;
  return lines.join('\n');
}

export const formatRelativeTime = (ts: number) => {
  const minutes = Math.floor((Date.now() - ts) / 60000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

/** Actions shared by the notes window and the launcher's notes search. */
export function noteActions(note: Note | null, h: {
  newNote: () => void; duplicate: () => void; togglePin: () => void; exportNote: () => void; requestDelete: () => void; reload: () => void; open?: () => void;
}, extra: PanelAction[] = []): PanelAction[] {
  const icon = (Icon: typeof Copy) => <Icon size={14} />;
  const copyAs = (format: 'markdown' | 'html' | 'plaintext', title: string, shortcut?: string[]): PanelAction =>
    ({ title, icon: icon(Copy), shortcut, section: 'copy', execute: () => note && window.electron.noteCopyToClipboard(note.id, format) });
  return [
    { title: 'New Note', icon: icon(Plus), shortcut: ['⌘', 'N'], section: 'actions', execute: h.newNote },
    ...(note && h.open ? [{ title: 'Open Note', icon: icon(Files), shortcut: ['↩'], section: 'actions', execute: h.open }] : []),
    ...(note ? [{ title: 'Duplicate Note', icon: icon(Files), shortcut: ['⌘', 'D'], section: 'actions', execute: h.duplicate }] : []),
    ...extra,
    ...(note ? [
      copyAs('markdown', 'Copy as Markdown', ['⇧', '⌘', 'C']), copyAs('html', 'Copy as HTML'), copyAs('plaintext', 'Copy as Plain Text'),
      { title: 'Copy Deeplink', icon: icon(Link2), shortcut: ['⇧', '⌘', 'D'], section: 'copy', execute: () => navigator.clipboard.writeText(buildAppDeepLink('notes', note.id)) },
      { title: 'Export...', icon: icon(Upload), shortcut: ['⇧', '⌘', 'E'], section: 'copy', execute: h.exportNote },
      { title: note.pinned ? 'Unpin Note' : 'Pin Note', icon: icon(note.pinned ? PinOff : Pin), shortcut: ['⇧', '⌘', 'P'], section: 'manage', execute: h.togglePin },
    ] : []),
    { title: 'Import Notes', icon: icon(Download), section: 'manage', execute: async () => { await window.electron.noteImport(); h.reload(); } },
    { title: 'Export All Notes', icon: icon(Upload), section: 'manage', execute: () => window.electron.noteExport() },
    ...(note ? [{ title: 'Delete Note', icon: icon(Trash2), shortcut: ['⌃', 'X'], style: 'destructive' as const, section: 'danger', execute: h.requestDelete }] : []),
  ];
}
