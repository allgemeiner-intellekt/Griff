/**
 * A JSON-file collection with an in-memory cache, used by the snippet, note,
 * quick link, and canvas stores. Only a missing file is an empty collection: a
 * file that cannot be read or understood is never written over, and every
 * change is refused (it throws) until a restart reads it. Writes are
 * synchronous and log on failure.
 */
import { app, dialog, type BrowserWindow, type OpenDialogOptions, type SaveDialogOptions } from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

export type Item = { id: string; pinned?: boolean; createdAt: number; updatedAt: number };

export const newId = () => crypto.randomUUID();
export const timestamp = (value: unknown, fallback = Date.now()) => (typeof value === 'number' ? value : fallback);
export const trimmed = (value: unknown) => String(value || '').trim() || undefined;

/** Pinned first, then most recently updated. */
export const pinnedThenRecent = <T extends Item>(a: T, b: T) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)) || b.updatedAt - a.updatedAt;

export function collection<T extends Item>(options: {
  /** Folder under userData and file name. */
  dir: string;
  file: string;
  label: string;
  /** Stored JSON → item, or null to drop it. */
  normalize: (raw: any) => T | null;
  order?: (a: T, b: T) => number;
}) {
  let cache: T[] | null = null;
  /** missing: no file yet; repaired: read, but some entries were dropped or given new ids. */
  let state: 'missing' | 'intact' | 'repaired' | 'unreadable' = 'missing';
  const dir = () => {
    const folder = path.join(app.getPath('userData'), options.dir);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  };
  const filePath = () => path.join(dir(), options.file);
  const load = (): T[] => {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath(), 'utf-8'));
      if (!Array.isArray(parsed)) throw new Error('not a list');
      const loaded = parsed.map(options.normalize);
      state = loaded.every((item, i) => item && typeof parsed[i]?.id === 'string' && item.id === parsed[i].id) ? 'intact' : 'repaired';
      return loaded.filter(Boolean) as T[];
    } catch (error: any) {
      state = error?.code === 'ENOENT' ? 'missing' : 'unreadable';
      if (state === 'unreadable') console.error(`Failed to load ${options.label} from disk; it will not be changed:`, error);
      return [];
    }
  };
  const items = () => (cache ??= load());
  /** Called before any change: an unreadable file must not be replaced by memory. */
  const writable = () => {
    items();
    if (state === 'unreadable') throw new Error(`${options.label} cannot be changed: its file could not be read.`);
  };
  const save = () => {
    try {
      fs.writeFileSync(filePath(), JSON.stringify(items(), null, 2), 'utf-8');
    } catch (error) {
      console.error(`Failed to save ${options.label} to disk:`, error);
    }
  };
  const find = (id: string) => items().find((item) => item.id === String(id || '').trim());
  /** Apply a change to an item, stamp it, and save; a copy of the result. */
  const change = (id: string, apply: (item: T) => void): T | null => {
    writable();
    const item = find(id);
    if (!item) return null;
    apply(item);
    item.updatedAt = Date.now();
    save();
    return { ...item };
  };

  return {
    dir,
    /** True only when the file was read and every entry kept its own id. */
    intact: () => (items(), state === 'intact'),
    init() {
      cache = load();
      console.log(`[${options.label}] Loaded ${cache.length}`);
      return cache;
    },
    all: () => [...items()].sort(options.order || pinnedThenRecent),
    get: (id: string) => find(id) || null,
    add(item: T): T {
      writable();
      items().push(item);
      save();
      return item;
    },
    change,
    togglePin: (id: string) => change(id, (item) => { item.pinned = !item.pinned; }),
    remove(id: string): boolean {
      writable();
      const list = items();
      const index = list.findIndex((item) => item.id === String(id || '').trim());
      if (index < 0) return false;
      list.splice(index, 1);
      save();
      return true;
    },
    removeAll(): number {
      writable();
      const count = items().length;
      cache = [];
      save();
      return count;
    },
    /** Insert many at once (an import); saves only if any were added. */
    addMany(added: T[]) {
      if (!added.length) return;
      writable();
      items().push(...added);
      save();
    },
  };
}

/** A copy with a new id, " Copy" appended to the name field, unpinned, and fresh timestamps. */
export function copyOf<T extends Item>(item: T, nameField: keyof T): T {
  const now = Date.now();
  return { ...item, id: newId(), [nameField]: `${item[nameField]} Copy`, pinned: false, createdAt: now, updatedAt: now };
}

export async function saveDialog(parent: BrowserWindow | undefined, options: SaveDialogOptions): Promise<string | null> {
  const result = parent ? await dialog.showSaveDialog(parent, options) : await dialog.showSaveDialog(options);
  return result.canceled || !result.filePath ? null : result.filePath;
}

export async function openDialog(parent: BrowserWindow | undefined, options: OpenDialogOptions): Promise<string[]> {
  const result = parent ? await dialog.showOpenDialog(parent, options) : await dialog.showOpenDialog(options);
  return result.canceled ? [] : result.filePaths;
}

/** A file-name-safe version of a title. */
export const fileSafe = (title: string) => title.replace(/[/\\?%*:|"<>]/g, '-');
