/**
 * Snippets: stored text with placeholders ({clipboard}, {date}, {time},
 * {date:FORMAT}, {random:UUID}, {cursor-position}, {argument name="…"},
 * {link text="…" url="…"}), keyword expansion, and JSON import/export.
 */
import { clipboard, type BrowserWindow } from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import { collection, copyOf, newId, openDialog, saveDialog, timestamp } from './collection-store';

export interface Snippet {
  id: string;
  name: string;
  content: string;
  keyword?: string;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
}
export interface SnippetDynamicField { key: string; name: string; defaultValue?: string }

const INVALID_KEYWORD = /["'`]/;
/** Stored keywords with forbidden characters are dropped; typed ones are rejected. */
const storedKeyword = (value: unknown) => { const k = typeof value === 'string' ? value.trim() : ''; return k && !INVALID_KEYWORD.test(k) ? k : undefined; };
function inputKeyword(value: unknown): string | undefined {
  const keyword = typeof value === 'string' ? value.trim() : '';
  if (INVALID_KEYWORD.test(keyword)) throw new Error('Snippet keyword cannot include ", \', or ` characters.');
  return keyword || undefined;
}

const store = collection<Snippet>({
  dir: 'snippets', file: 'snippets.json', label: 'Snippets',
  normalize: (item) => ({
    id: String(item.id || newId()), name: String(item.name || ''), content: String(item.content || ''), keyword: storedKeyword(item.keyword),
    pinned: Boolean(item.pinned), createdAt: timestamp(item.createdAt), updatedAt: timestamp(item.updatedAt),
  }),
});

export const initSnippetStore = () => void store.init();
export const getAllSnippets = store.all;
export const getSnippetById = store.get;
export const deleteSnippet = store.remove;
export const deleteAllSnippets = store.removeAll;
export const togglePinSnippet = store.togglePin;
export const duplicateSnippet = (id: string) => { const s = store.get(id); return s ? store.add(copyOf(s, 'name')) : null; };

export function createSnippet(data: { name: string; content: string; keyword?: string }): Snippet {
  const now = Date.now();
  return store.add({ id: newId(), name: data.name, content: data.content, keyword: inputKeyword(data.keyword), pinned: false, createdAt: now, updatedAt: now });
}

export function updateSnippet(id: string, data: Partial<Pick<Snippet, 'name' | 'content' | 'keyword' | 'pinned'>>): Snippet | null {
  return store.change(id, (s) => {
    if (data.name !== undefined) s.name = data.name;
    if (data.content !== undefined) s.content = data.content;
    if (data.keyword !== undefined) s.keyword = inputKeyword(data.keyword);
    if (data.pinned !== undefined) s.pinned = Boolean(data.pinned);
  });
}

export function getSnippetByKeyword(keyword: string): Snippet | null {
  const k = keyword.trim().toLowerCase();
  return (k && getAllSnippets().find((s) => (s.keyword || '').trim().toLowerCase() === k)) || null;
}

// ─── Placeholders ────────────────────────────────────────────────────

function parseArgument(token: string): SnippetDynamicField | null {
  token = token.trim();
  if (!token.startsWith('argument')) return null;
  const name = (token.match(/name\s*=\s*"([^"]+)"/i)?.[1] || token.match(/^argument(?::|\s+)(.+)$/i)?.[1] || '').trim();
  return name ? { key: name.toLowerCase(), name, defaultValue: token.match(/default\s*=\s*"([^"]*)"/i)?.[1] } : null;
}

export function extractSnippetDynamicFields(content: string): SnippetDynamicField[] {
  const fields = new Map<string, SnippetDynamicField>();
  for (const [, token] of content.matchAll(/\{([^}]+)\}/g)) {
    const field = parseArgument(token);
    if (field && !fields.has(field.key)) fields.set(field.key, field);
  }
  return [...fields.values()];
}

// Stands in for {cursor-position} during resolution; NUL cannot occur in a template.
const CURSOR_MARKER = '\x00CURSOR\x00';

const pad = (n: number) => String(n).padStart(2, '0');
const formatDate = (d: Date, format: string) => format.replace('YYYY', String(d.getFullYear())).replace('MM', pad(d.getMonth() + 1))
  .replace('DD', pad(d.getDate())).replace('HH', pad(d.getHours())).replace('mm', pad(d.getMinutes())).replace('ss', pad(d.getSeconds()));

/**
 * The text with placeholders filled in, and how far from the end the cursor
 * belongs (the first {cursor-position}), or null without one.
 */
export function resolveSnippetPlaceholdersWithCursor(content: string, values: Record<string, string> = {}): { text: string; cursorOffsetFromEnd: number | null } {
  const now = new Date();
  const resolved = content.replace(/\{([^}]+)\}/g, (match, token: string) => {
    const t = token.trim();
    const arg = parseArgument(t);
    if (arg) return String((values[arg.key] ?? values[arg.name] ?? '') || arg.defaultValue || '');
    if (t === 'clipboard') return clipboard.readText() || '';
    if (t === 'cursor-position') return CURSOR_MARKER;
    if (t === 'date') return now.toLocaleDateString();
    if (t === 'time') return now.toLocaleTimeString();
    if (t.startsWith('date:') || t.startsWith('time:')) return formatDate(now, t.slice(5));
    if (t === 'random:UUID') return crypto.randomUUID();
    if (t.toLowerCase().startsWith('link')) {
      const text = t.match(/text\s*=\s*"([^"]*)"/i)?.[1];
      const url = t.match(/url\s*=\s*"([^"]*)"/i)?.[1];
      if (text !== undefined && url !== undefined) return `__SUPERCMD_LINK__${text}__SUPERCMD_HREF__${url}__SUPERCMD_ENDLINK__`;
    }
    return match;
  });
  const first = resolved.indexOf(CURSOR_MARKER);
  if (first < 0) return { text: resolved, cursorOffsetFromEnd: null };
  const text = resolved.split(CURSOR_MARKER).join('');
  return { text, cursorOffsetFromEnd: text.length - first };
}

export const resolveSnippetPlaceholders = (content: string, values?: Record<string, string>) => resolveSnippetPlaceholdersWithCursor(content, values).text;

const LINK_TOKEN = /__SUPERCMD_LINK__(.*?)__SUPERCMD_HREF__(.*?)__SUPERCMD_ENDLINK__/g;
export const snippetHasRichContent = (text: string) => new RegExp(LINK_TOKEN.source).test(text);

const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Link tokens as HTML anchors, and a plain-text fallback ("Text (url)"). */
export function snippetToHTML(text: string): { html: string; plainText: string } {
  let html = '';
  let plainText = '';
  let last = 0;
  for (const match of text.matchAll(LINK_TOKEN)) {
    const [whole, display, href] = match;
    const before = text.slice(last, match.index);
    html += `${escapeHtml(before)}<a href="${href.replace(/"/g, '&quot;').replace(/'/g, '&#39;')}">${escapeHtml(display)}</a>`;
    plainText += `${before}${display} (${href})`;
    last = match.index! + whole.length;
  }
  return { html: `<html><body>${html}${escapeHtml(text.slice(last))}</body></html>`, plainText: plainText + text.slice(last) };
}

/** Copy a snippet, resolved; links go out as rich text with a plain fallback. */
export function copySnippetToClipboardResolved(id: string, values?: Record<string, string>): boolean {
  const snippet = getSnippetById(id);
  if (!snippet) return false;
  const text = resolveSnippetPlaceholders(snippet.content, values);
  if (snippetHasRichContent(text)) {
    const { html, plainText } = snippetToHTML(text);
    clipboard.write({ html, text: plainText });
  } else {
    clipboard.writeText(text);
  }
  return true;
}
export const copySnippetToClipboard = (id: string) => copySnippetToClipboardResolved(id);
export const renderSnippetById = (id: string, values?: Record<string, string>) => { const s = getSnippetById(id); return s ? resolveSnippetPlaceholders(s.content, values) : null; };

// ─── Import / export ─────────────────────────────────────────────────

const FILTERS = [{ name: 'SuperCmd Snippets', extensions: ['json'] }];

export async function exportSnippetsToFile(parent?: BrowserWindow): Promise<boolean> {
  // Read first: an unreadable collection must not become an empty backup.
  const all = store.allReadable();
  const file = await saveDialog(parent, { title: 'Export Snippets', defaultPath: 'snippets.json', filters: FILTERS });
  if (!file) return false;
  const snippets = all.map(({ name, content, keyword, pinned }) => ({ name, content, keyword, pinned }));
  fs.writeFileSync(file, JSON.stringify({ version: 1, app: 'SuperCmd', type: 'snippets', exportedAt: new Date().toISOString(), snippets }, null, 2), 'utf-8');
  return true;
}

/** Our export ({ type: 'snippets' }) or a plain array (ours or Raycast's, which says "text"). Skips names or keywords already present. */
export async function importSnippetsFromFile(parent?: BrowserWindow): Promise<{ imported: number; skipped: number; error?: string }> {
  const [file] = await openDialog(parent, { title: 'Import Snippets', filters: FILTERS, properties: ['openFile'] });
  if (!file) return { imported: 0, skipped: 0 };
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf-8'));
    const raw: any[] = parsed.type === 'snippets' && Array.isArray(parsed.snippets) ? parsed.snippets : Array.isArray(parsed) ? parsed : [];
    const existing = getAllSnippets();
    const added: Snippet[] = [];
    let skipped = 0;
    for (const item of raw) {
      const content = item.content ?? item.text ?? '';
      if (!item.name || !content) continue;
      const keyword = storedKeyword(item.keyword);
      const taken = [...existing, ...added].some((s) => s.name.toLowerCase() === item.name.toLowerCase() || (keyword && s.keyword?.toLowerCase() === keyword.toLowerCase()));
      if (taken) { skipped++; continue; }
      const now = Date.now();
      added.push({ id: newId(), name: item.name, content, keyword, pinned: Boolean(item.pinned), createdAt: now, updatedAt: now });
    }
    store.addMany(added);
    return { imported: added.length, skipped };
  } catch (error: any) {
    console.error('Failed to import snippets:', error);
    return { imported: 0, skipped: 0, error: String(error?.message || error) };
  }
}
