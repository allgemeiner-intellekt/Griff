/**
 * A JSON-file collection with an in-memory cache, used by the snippet, note,
 * quick link, and canvas stores. Only a missing file is an empty collection: a
 * file that cannot be read or understood is never written over, and changes
 * then live in memory only. Writes are synchronous and log on failure.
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
  let unreadable = false;
  const dir = () => {
    const folder = path.join(app.getPath('userData'), options.dir);
    fs.mkdirSync(folder, { recursive: true });
    return folder;
  };
  const filePath = () => path.join(dir(), options.file);
  const load = (): T[] => {
    unreadable = false;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath(), 'utf-8'));
      if (!Array.isArray(parsed)) throw new Error('not a list');
      return parsed.map(options.normalize).filter(Boolean) as T[];
    } catch (error: any) {
      if (error?.code === 'ENOENT') return [];
      console.error(`Failed to load ${options.label} from disk; it will not be written over:`, error);
      unreadable = true;
      return [];
    }
  };
  const items = () => (cache ??= load());
  const save = () => {
    if (unreadable) return console.error(`Not saving ${options.label}: its file could not be read at load.`);
    try {
      fs.writeFileSync(filePath(), JSON.stringify(items(), null, 2), 'utf-8');
    } catch (error) {
      console.error(`Failed to save ${options.label} to disk:`, error);
    }
  };
  const find = (id: string) => items().find((item) => item.id === String(id || '').trim());
  /** Apply a change to an item, stamp it, and save; a copy of the result. */
  const change = (id: string, apply: (item: T) => void): T | null => {
    const item = find(id);
    if (!item) return null;
    apply(item);
    item.updatedAt = Date.now();
    save();
    return { ...item };
  };

  return {
    dir,
    /** False when the file exists but could not be read; nothing is saved then. */
    readable: () => (items(), !unreadable),
    init() {
      cache = load();
      console.log(`[${options.label}] Loaded ${cache.length}`);
      return cache;
    },
    all: () => [...items()].sort(options.order || pinnedThenRecent),
    get: (id: string) => find(id) || null,
    add(item: T): T {
      items().push(item);
      save();
      return item;
    },
    change,
    togglePin: (id: string) => change(id, (item) => { item.pinned = !item.pinned; }),
    remove(id: string): boolean {
      const list = items();
      const index = list.findIndex((item) => item.id === String(id || '').trim());
      if (index < 0) return false;
      list.splice(index, 1);
      save();
      return true;
    },
    removeAll(): number {
      const count = items().length;
      cache = [];
      save();
      return count;
    },
    /** Insert many at once (an import); saves only if any were added. */
    addMany(added: T[]) {
      if (!added.length) return;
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
