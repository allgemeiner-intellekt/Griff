/** Notes: markdown with an emoji icon, a color theme, and pinning; copy and export as markdown, text, or HTML. */
import { clipboard, type BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
import { collection, copyOf, fileSafe, newId, openDialog, saveDialog, timestamp } from './collection-store';

export type NoteTheme = 'default' | 'rose' | 'orange' | 'amber' | 'emerald' | 'cyan' | 'blue' | 'violet' | 'fuchsia' | 'slate';
export type NoteExportFormat = 'markdown' | 'plaintext' | 'html';
export interface Note {
  id: string;
  title: string;
  icon: string;
  content: string;
  theme: NoteTheme;
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

const THEMES = new Set(['default', 'rose', 'orange', 'amber', 'emerald', 'cyan', 'blue', 'violet', 'fuchsia', 'slate']);
const isTheme = (value: unknown): value is NoteTheme => typeof value === 'string' && THEMES.has(value);

/** A note from stored or imported JSON. */
const toNote = (item: any, title = String(item.title || '')): Note => ({
  id: String(item.id || newId()), title, icon: typeof item.icon === 'string' ? item.icon : '', content: String(item.content || ''),
  theme: isTheme(item.theme) ? item.theme : 'default', pinned: Boolean(item.pinned), createdAt: timestamp(item.createdAt), updatedAt: timestamp(item.updatedAt),
});

const store = collection<Note>({ dir: 'notes', file: 'notes.json', label: 'Notes', normalize: (item) => toNote(item) });

export const initNoteStore = () => void store.init();
export const getAllNotes = store.all;
export const getNoteById = store.get;
export const deleteNote = store.remove;
export const togglePinNote = store.togglePin;
export const duplicateNote = (id: string) => { const n = store.get(id); return n ? store.add(copyOf(n, 'title')) : null; };

export function searchNotes(query: string): Note[] {
  const q = query.toLowerCase();
  return getAllNotes().filter((n) => !query.trim() || n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q));
}

export function createNote(data: { title: string; icon?: string; content?: string; theme?: NoteTheme }): Note {
  const now = Date.now();
  return store.add({ id: newId(), title: data.title || 'Untitled', icon: data.icon || '', content: data.content || '', theme: isTheme(data.theme) ? data.theme : 'default', pinned: false, createdAt: now, updatedAt: now });
}

export function updateNote(id: string, data: Partial<Pick<Note, 'title' | 'icon' | 'content' | 'theme' | 'pinned'>>): Note | null {
  return store.change(id, (n) => {
    if (data.title !== undefined) n.title = data.title;
    if (data.icon !== undefined) n.icon = data.icon;
    if (data.content !== undefined) n.content = data.content;
    if (isTheme(data.theme)) n.theme = data.theme;
    if (data.pinned !== undefined) n.pinned = Boolean(data.pinned);
  });
}

const stripMarkdown = (md: string) => md
  .replace(/^#{1,6}\s+/gm, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/\*(.+?)\*/g, '$1').replace(/__(.+?)__/g, '$1').replace(/_(.+?)_/g, '$1')
  .replace(/~~(.+?)~~/g, '$1').replace(/`(.+?)`/g, '$1').replace(/```[\s\S]*?```/g, '').replace(/!\[.*?\]\(.*?\)/g, '').replace(/\[(.+?)\]\(.*?\)/g, '$1')
  .replace(/^[-*+]\s+/gm, '• ').replace(/^\d+\.\s+/gm, '').replace(/^>\s+/gm, '').replace(/^---$/gm, '').replace(/- \[[ x]\]\s*/gm, '').trim();

function toHtml(title: string, md: string): string {
  const body = md.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/^### (.+)$/gm, '<h3>$1</h3>').replace(/^## (.+)$/gm, '<h2>$1</h2>').replace(/^# (.+)$/gm, '<h1>$1</h1>')
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\*(.+?)\*/g, '<em>$1</em>').replace(/~~(.+?)~~/g, '<del>$1</del>').replace(/`(.+?)`/g, '<code>$1</code>')
    .replace(/- \[x\]\s*(.+)/gm, '<li style="list-style:none"><input type="checkbox" checked disabled> $1</li>')
    .replace(/- \[ \]\s*(.+)/gm, '<li style="list-style:none"><input type="checkbox" disabled> $1</li>')
    .replace(/^[-*+]\s+(.+)$/gm, '<li>$1</li>').replace(/\n/g, '<br>\n');
  return `<!DOCTYPE html>\n<html>\n<head><meta charset="utf-8"><title>${title}</title></head>\n<body>\n<h1>${title}</h1>\n${body}\n</body>\n</html>`;
}

const formatted = (note: Note, format: NoteExportFormat) => (format === 'plaintext' ? stripMarkdown(note.content) : format === 'html' ? toHtml(note.title, note.content) : note.content);

export function copyNoteToClipboard(id: string, format: NoteExportFormat = 'markdown'): boolean {
  const note = getNoteById(id);
  if (note) clipboard.writeText(formatted(note, format));
  return Boolean(note);
}

export async function exportNoteToFile(id: string, format: NoteExportFormat, parent?: BrowserWindow): Promise<boolean> {
  const note = getNoteById(id);
  if (!note) return false;
  const [ext, name] = format === 'html' ? ['html', 'HTML'] : format === 'plaintext' ? ['txt', 'Text'] : ['md', 'Markdown'];
  const file = await saveDialog(parent, { title: 'Export Note', defaultPath: `${fileSafe(note.title)}.${ext}`, filters: [{ name, extensions: [ext] }] });
  if (file) fs.writeFileSync(file, formatted(note, format), 'utf-8');
  return Boolean(file);
}

export async function exportNotesToFile(parent?: BrowserWindow): Promise<boolean> {
  // Read first: an unreadable collection must not become an empty backup.
  const all = store.allReadable();
  const file = await saveDialog(parent, { title: 'Export Notes', defaultPath: 'notes.json', filters: [{ name: 'Griff Notes', extensions: ['json'] }] });
  if (!file) return false;
  const notes = all.map(({ title, icon, content, theme, pinned }) => ({ title, icon, content, theme, pinned }));
  fs.writeFileSync(file, JSON.stringify({ version: 1, app: 'Griff', type: 'notes', exportedAt: new Date().toISOString(), notes }, null, 2), 'utf-8');
  return true;
}

/** Our JSON export (or a plain array), or .md/.txt files as one note each; identical notes are skipped. */
export async function importNotesFromFile(parent?: BrowserWindow): Promise<{ imported: number; skipped: number }> {
  const files = await openDialog(parent, { title: 'Import Notes', filters: [{ name: 'Notes Files', extensions: ['json', 'md', 'txt'] }], properties: ['openFile', 'multiSelections'] });
  const existing = getAllNotes();
  const added: Note[] = [];
  let skipped = 0;
  const add = (title: string, content: string, item: any = {}) => {
    if ([...existing, ...added].some((n) => n.title.toLowerCase() === title.toLowerCase() && n.content === content)) return void skipped++;
    added.push(toNote({ ...item, id: undefined, content, createdAt: undefined, updatedAt: undefined }, title));
  };
  for (const file of files) {
    try {
      const ext = path.extname(file).toLowerCase();
      const data = fs.readFileSync(file, 'utf-8');
      if (ext !== '.json') { add(path.basename(file, ext), data); continue; }
      const parsed = JSON.parse(data);
      for (const item of parsed.type === 'notes' && Array.isArray(parsed.notes) ? parsed.notes : Array.isArray(parsed) ? parsed : []) {
        if (!item.title && !item.content) { skipped++; continue; }
        // Duplicates are matched on the title as stored before defaulting.
        if ([...existing, ...added].some((n) => n.title.toLowerCase() === String(item.title || '').toLowerCase() && n.content === String(item.content || ''))) { skipped++; continue; }
        added.push(toNote({ ...item, id: undefined, createdAt: undefined, updatedAt: undefined }, String(item.title || 'Untitled')));
      }
    } catch (error) {
      console.error(`Failed to import note from ${file}:`, error);
      skipped++;
    }
  }
  store.addMany(added);
  return { imported: added.length, skipped };
}
