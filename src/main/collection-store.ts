/**
 * A JSON-file collection with an in-memory cache, used by the snippet, note,
 * quick link, and canvas stores. Only a missing file is an empty collection: a
 * file that cannot be read or understood is never written over, and every
 * change and export is refused (it throws) until a restart reads it. A change
 * takes effect in memory only once it is on disk (written whole, then renamed
 * into place); a failed write throws and changes nothing.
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
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath(), 'utf-8'));
      if (!Array.isArray(parsed)) throw new Error('not a list');
      return parsed.map(options.normalize).filter(Boolean) as T[];
    } catch (error: any) {
      if (error?.code === 'ENOENT') return [];
      console.error(`Failed to load ${options.label} from disk; it will not be changed:`, error);
      unreadable = true;
      return [];
    }
  };
  const items = () => (cache ??= load());
  /** Called before any change or export: an unreadable file must not be replaced, nor exported as empty. */
  const readable = (what = 'changed') => {
    items();
    if (unreadable) throw new Error(`${options.label} cannot be ${what}: the file could not be read.`);
  };
  /** Writes the next list, then adopts it; on failure nothing changes. */
  const persist = (next: T[]) => {
    readable();
    const file = filePath();
    const temp = `${file}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temp, JSON.stringify(next, null, 2), 'utf-8');
      fs.renameSync(temp, file);
    } catch (error) {
      try { fs.unlinkSync(temp); } catch {}
      console.error(`Failed to save ${options.label} to disk:`, error);
      throw error;
    }
    cache = next;
  };
  const indexOf = (id: string) => items().findIndex((item) => item.id === String(id || '').trim());
  /** Apply a change to a copy of an item, stamp it, and save; the saved copy. */
  const change = (id: string, apply: (item: T) => void): T | null => {
    readable();
    const index = indexOf(id);
    if (index < 0) return null;
    const updated = { ...items()[index] };
    apply(updated);
    updated.updatedAt = Date.now();
    persist(items().map((item, i) => (i === index ? updated : item)));
    return { ...updated };
  };

  return {
    dir,
    init() {
      cache = load();
      console.log(`[${options.label}] Loaded ${cache.length}`);
      return cache;
    },
    all: () => [...items()].sort(options.order || pinnedThenRecent),
    /** Like all(), but throws when the file could not be read (for exports). */
    allReadable: () => (readable('exported'), [...items()].sort(options.order || pinnedThenRecent)),
    get: (id: string) => items()[indexOf(id)] || null,
    add(item: T): T {
      persist([...items(), item]);
      return item;
    },
    change,
    togglePin: (id: string) => change(id, (item) => { item.pinned = !item.pinned; }),
    remove(id: string): boolean {
      readable();
      const index = indexOf(id);
      if (index < 0) return false;
      persist(items().filter((_, i) => i !== index));
      return true;
    },
    removeAll(): number {
      const count = items().length;
      persist([]);
      return count;
    },
    /** Insert many at once (an import); saves only if any were added. */
    addMany(added: T[]) {
      if (added.length) persist([...items(), ...added]);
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
