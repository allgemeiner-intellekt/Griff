/**
 * Clipboard history storage.
 *
 * Sole owner of history.json and the files in images/: loading, durable
 * replacement, eviction, and the lifetime of each entry together with its
 * image. It has no Electron dependency so tests can drive it in a temp dir.
 *
 * Rules:
 * - Only a genuinely missing history file is an empty history. A file that
 *   cannot be read or understood is never written over; captures then live in
 *   memory and `getStatus()` reports `unreadable`.
 * - Captures survive a failed save in memory and go out with the next one.
 *   Edits (delete, pin, move, prune, clear) apply only once they are durable.
 * - An image file is deleted only after a durable history stopped referencing
 *   it, and only if it is directly inside the images directory.
 */

import { randomUUID } from 'crypto';
import * as nodeFs from 'fs';
import * as path from 'path';

export interface ClipboardItem {
  id: string;
  type: 'text' | 'image' | 'url' | 'file';
  content: string; // For text/url/file: exactly what was copied. For images: file path
  preview?: string; // Short preview for display
  timestamp: number;
  pinned?: boolean;
  /** Explicit ordering for pinned items (ascending). Independent of recency so
   * using a pinned item doesn't reorder the pinned group. */
  pinnedOrder?: number;
  source?: string; // Application name that copied
  metadata?: {
    // For images
    width?: number;
    height?: number;
    size?: number; // bytes
    format?: string;
    // For files
    filename?: string;
    // Original file path at the moment of copy — used as a fallback preview
    // source when our saved copy is missing or fails to decode.
    sourcePath?: string;
  };
}

export const MAX_ITEMS = 1000;
export const MAX_TEXT_LENGTH = 100_000; // Don't store huge text items
export const MAX_IMAGE_SIZE = 10 * 1024 * 1024; // 10MB max per image
const INTERNAL_CLIPBOARD_PROBE_REGEX = /^__supercmd_[a-z0-9_]+_probe__\d+_[a-z0-9]+$/i;
const STALE_TEMP_REGEX = /^history\.json\.\d+\.[0-9a-f-]{36}\.tmp$/;

export interface ClipboardStoreStatus {
  /** `unreadable`: the file on disk is preserved and this session is memory-only. */
  state: 'ready' | 'unreadable';
  reason?: 'read-failed' | 'invalid-format';
  /** Memory holds captures that are not on disk. */
  unsaved: boolean;
}

export interface OrphanImage {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface ClipboardHistoryStore {
  /** Load, or retry an unreadable file / unsaved captures. Never drops memory. */
  load(): void;
  list(): readonly ClipboardItem[];
  getById(id: string): ClipboardItem | null;
  search(query: string): readonly ClipboardItem[];
  getStatus(): ClipboardStoreStatus;
  /** Called after items or status change. Returns an unsubscribe function. */
  onChange(listener: () => void): () => void;

  /** Both return null when nothing was recorded; `saved` is false for a capture held only in memory. */
  addText(input: { type: 'text' | 'url' | 'file'; content: string; metadata?: ClipboardItem['metadata'] }): { saved: boolean } | null;
  addImage(input: { data: Buffer; format: string; metadata?: ClipboardItem['metadata'] }): { saved: boolean } | null;
  touch(id: string): boolean;

  delete(id: string): boolean;
  /** Returns the updated item, or null if not found or not saved. */
  togglePin(id: string): ClipboardItem | null;
  movePinned(id: string, direction: 'up' | 'down'): boolean;
  /** Returns how many unpinned entries older than `cutoff` (ms) were removed. */
  pruneOlderThan(cutoff: number): number;
  clear(): boolean;

  /** Read-only. Throws when orphans cannot be determined reliably. */
  listOrphanImages(): OrphanImage[];
}

/** For comparison only; never store the result as content. */
export function normalizeTextForComparison(text: string): string {
  return String(text || '').replace(/\r\n/g, '\n').trim();
}

function isTextLike(item: ClipboardItem): boolean {
  return item.type === 'text' || item.type === 'url' || item.type === 'file';
}

/** The one comparison rule, at capture time and at load time. Case-sensitive. */
function comparisonKey(type: ClipboardItem['type'], content: string): string {
  return `${type}:${normalizeTextForComparison(content)}`;
}

function isRecordableText(content: string): boolean {
  const normalized = normalizeTextForComparison(content);
  return Boolean(normalized) && !INTERNAL_CLIPBOARD_PROBE_REGEX.test(normalized);
}

function buildPreview(content: string): string {
  const normalized = normalizeTextForComparison(content);
  return normalized.length > 200 ? normalized.substring(0, 200) + '...' : normalized;
}

function recency(item: ClipboardItem): number {
  return Number.isFinite(item.timestamp) ? item.timestamp : 0;
}

function sorted(items: readonly ClipboardItem[]): ClipboardItem[] {
  return [...items].sort((a, b) => {
    if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
    // Pinned items keep an explicit, recency-independent order so that using a
    // pinned item never rearranges the pinned group.
    if (a.pinned && b.pinned) {
      const ao = Number.isFinite(a.pinnedOrder) ? (a.pinnedOrder as number) : Number.MAX_SAFE_INTEGER;
      const bo = Number.isFinite(b.pinnedOrder) ? (b.pinnedOrder as number) : Number.MAX_SAFE_INTEGER;
      if (ao !== bo) return ao - bo;
    }
    return recency(b) - recency(a);
  });
}

/** Sort, then number the pinned group 0..n-1 (legacy data may lack an order). */
function withPinnedOrder(items: readonly ClipboardItem[]): ClipboardItem[] {
  let next = 0;
  return sorted(items).map((item) => {
    const { pinnedOrder: _previous, ...rest } = item;
    return item.pinned ? { ...rest, pinnedOrder: next++ } : rest;
  });
}

/** Collapse equal text entries: the newest original wins and a pin survives. */
function dedupe(items: readonly ClipboardItem[]): ClipboardItem[] {
  const indexByKey = new Map<string, number>();
  const out: ClipboardItem[] = [];
  for (const item of items) {
    const key = isTextLike(item) ? comparisonKey(item.type, item.content) : null;
    const index = key === null ? undefined : indexByKey.get(key);
    if (index === undefined) {
      if (key !== null) indexByKey.set(key, out.length);
      out.push(item);
      continue;
    }
    const current = out[index];
    const newest = recency(item) > recency(current) ? item : current;
    const identity = current.pinned ? current : item.pinned ? item : newest;
    const { metadata: _previous, ...rest } = identity;
    out[index] = {
      ...rest,
      content: newest.content,
      preview: newest.preview ?? buildPreview(newest.content),
      timestamp: newest.timestamp,
      ...(newest.metadata ? { metadata: newest.metadata } : {}),
    };
  }
  return out;
}

function errorCode(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException | null)?.code;
}

export function createClipboardHistoryStore(options: {
  directory: string;
  fs?: typeof nodeFs;
  now?: () => number;
}): ClipboardHistoryStore {
  const fs = options.fs ?? nodeFs;
  const now = options.now ?? Date.now;
  const historyPath = path.join(options.directory, 'history.json');
  const imagesDir = path.join(options.directory, 'images');

  let items: ClipboardItem[] = [];
  let state: 'new' | 'ready' | 'unreadable' = 'new';
  let reason: ClipboardStoreStatus['reason'];
  let unsaved = false;
  let staleTempsRemoved = false;
  // Image paths referenced by the history file as last read or written.
  let durableImages: string[] = [];
  // Images of removed entries, waiting for a durable history without them.
  const pendingImageDeletes = new Set<string>();
  const listeners = new Set<() => void>();

  function emitChange(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (e) {
        console.error('[Clipboard] History change listener failed:', e);
      }
    }
  }

  // ─── Reading ────────────────────────────────────────────────────

  function readHistoryFile():
    | { ok: true; items: ClipboardItem[]; images: string[] }
    | { ok: false; reason: 'read-failed' | 'invalid-format' } {
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(historyPath);
    } catch (e) {
      // A dangling symlink also reads as ENOENT, but its target is merely
      // unavailable (e.g. an unmounted volume), not a missing history.
      if (errorCode(e) === 'ENOENT' && isAbsent(historyPath)) return { ok: true, items: [], images: [] };
      console.error(`[Clipboard] History unreadable (${errorCode(e) || 'unknown error'}); refusing writes.`);
      return { ok: false, reason: 'read-failed' };
    }
    try {
      // Decode strictly: replacement characters would be written back later.
      const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      const valid = Array.isArray(parsed) && parsed.every((item) =>
        item && typeof item === 'object' && typeof item.type === 'string' && typeof item.content === 'string');
      if (!valid) throw new Error('Invalid history format');
      const all = parsed as ClipboardItem[];
      const kept = all.filter((item) => {
        if (item.type === 'image') return !isImageGone(item.content);
        return !isTextLike(item) || isRecordableText(item.content);
      });
      return {
        ok: true,
        items: dedupe(kept).map((item) => ({ ...item, pinned: Boolean(item.pinned) })),
        images: imagePaths(all),
      };
    } catch {
      // Parse errors can quote clipboard contents, so do not log the exception.
      console.error('[Clipboard] History malformed; refusing writes.');
      return { ok: false, reason: 'invalid-format' };
    }
  }

  function isAbsent(target: string): boolean {
    try {
      fs.lstatSync(target);
      return false;
    } catch (e) {
      return errorCode(e) === 'ENOENT';
    }
  }

  /** True only when the file itself is missing from a directory we can see. */
  function isImageGone(target: string): boolean {
    if (!isAbsent(target)) return false;
    try {
      return fs.statSync(path.dirname(target)).isDirectory();
    } catch {
      return false;
    }
  }

  function load(): void {
    if (state !== 'ready') {
      const result = readHistoryFile();
      if (!result.ok) {
        const changed = state !== 'unreadable' || reason !== result.reason;
        state = 'unreadable';
        reason = result.reason;
        if (changed) emitChange();
        return;
      }
      const captured = items;
      state = 'ready';
      reason = undefined;
      durableImages = result.images;
      if (captured.length === 0) {
        items = withPinnedOrder(result.items);
        console.log(`Loaded ${items.length} clipboard items from disk`);
        emitChange();
        return;
      }
      // The file became readable again: fold this session's captures into it.
      commitCapture(withPinnedOrder(dedupe([...captured, ...result.items])));
      return;
    }
    if (unsaved) {
      save(items);
      emitChange();
    }
  }

  function ensureLoaded(): void {
    if (state === 'new') load();
  }

  /** Mutations retry a failed read (it may have been transient) before acting. */
  function ensureWritable(): void {
    if (state === 'new' || (state === 'unreadable' && reason === 'read-failed')) load();
  }

  // ─── Durable replacement ────────────────────────────────────────

  function fsyncDirectory(dir: string): boolean {
    let fd: number | undefined;
    try {
      fd = fs.openSync(dir, 'r');
      fs.fsyncSync(fd);
      return true;
    } catch {
      return false;
    } finally {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* best-effort cleanup */ }
      }
    }
  }

  /** Write a new private file and flush it. Removes its own partial file on failure. */
  function writeNewFile(target: string, data: string | Buffer): void {
    let fd: number | undefined = fs.openSync(target, 'wx', 0o600);
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
      const closing = fd;
      fd = undefined;
      fs.closeSync(closing);
    } catch (e) {
      if (fd !== undefined) {
        try { fs.closeSync(fd); } catch { /* best-effort cleanup */ }
      }
      try { fs.unlinkSync(target); } catch { /* best-effort cleanup */ }
      throw e;
    }
  }

  /** Follow a symlinked history file instead of replacing the link. */
  function resolveHistoryTarget(): string {
    try {
      return fs.realpathSync(historyPath);
    } catch (e) {
      if (errorCode(e) === 'ENOENT' && isAbsent(historyPath)) return historyPath;
      throw e;
    }
  }

  function removeStaleTemps(dir: string): void {
    if (staleTempsRemoved) return;
    staleTempsRemoved = true;
    try {
      for (const name of fs.readdirSync(dir)) {
        if (STALE_TEMP_REGEX.test(name)) fs.unlinkSync(path.join(dir, name));
      }
    } catch { /* best-effort cleanup */ }
  }

  /** Replace history.json with `next`. Only call when the state is `ready`. */
  function save(next: readonly ClipboardItem[]): boolean {
    let tempPath: string | undefined;
    let targetDir: string;
    try {
      fs.mkdirSync(options.directory, { recursive: true });
      const target = resolveHistoryTarget();
      targetDir = path.dirname(target);
      const candidate = path.join(targetDir, `history.json.${process.pid}.${randomUUID()}.tmp`);
      writeNewFile(candidate, JSON.stringify(next, null, 2));
      tempPath = candidate;
      fs.renameSync(candidate, target);
      tempPath = undefined;
    } catch (e) {
      console.error(`[Clipboard] Failed to save history (${errorCode(e) || 'unknown error'}).`);
      return false;
    } finally {
      if (tempPath !== undefined) {
        try { fs.unlinkSync(tempPath); } catch { /* best-effort cleanup */ }
      }
    }
    unsaved = false;
    durableImages = imagePaths(next);
    // Until the rename itself is flushed, a power loss may bring back the old
    // history, so its images must stay.
    if (fsyncDirectory(targetDir)) deletePendingImages(next);
    removeStaleTemps(targetDir);
    return true;
  }

  // ─── Image lifetime ─────────────────────────────────────────────

  function imagePaths(list: readonly ClipboardItem[]): string[] {
    return list.filter((item) => item.type === 'image').map((item) => item.content);
  }

  /** Canonical path if `target` is directly inside the images directory, else null. */
  function managedImagePath(target: string): string | null {
    const resolved = path.resolve(target);
    try {
      const realImagesDir = fs.realpathSync(imagesDir);
      if (fs.realpathSync(path.dirname(resolved)) !== realImagesDir) return null;
      return path.join(realImagesDir, path.basename(resolved));
    } catch {
      return null;
    }
  }

  /**
   * Compare managed files by name: they share one directory, and an entry may
   * spell its path differently. Case-folded for case-insensitive volumes.
   */
  function imageKeys(paths: readonly string[]): Set<string> {
    return new Set(paths.map(imageKey));
  }

  function imageKey(target: string): string {
    return path.basename(target).toLowerCase();
  }

  function deletePendingImages(remaining: readonly ClipboardItem[]): void {
    if (pendingImageDeletes.size === 0) return;
    const referenced = imageKeys(imagePaths(remaining));
    for (const candidate of [...pendingImageDeletes]) {
      const managed = managedImagePath(candidate);
      if (managed && !referenced.has(imageKey(managed))) {
        try {
          fs.unlinkSync(managed);
        } catch (e) {
          if (errorCode(e) !== 'ENOENT') continue; // Retry after the next save.
        }
      }
      pendingImageDeletes.delete(candidate);
    }
  }

  // ─── Commits ────────────────────────────────────────────────────

  /** Make `next` current and queue the images it drops from `previous`. */
  function adopt(next: ClipboardItem[], previous: readonly ClipboardItem[]): void {
    const keptImages = new Set(imagePaths(next));
    for (const image of imagePaths(previous)) {
      if (!keptImages.has(image)) pendingImageDeletes.add(image);
    }
    items = next;
  }

  /** Captures stay in memory even when they cannot be saved. */
  function commitCapture(candidate: readonly ClipboardItem[]): boolean {
    const all = sorted(candidate);
    const next = all.slice(0, MAX_ITEMS);
    // Evicted entries may come from `all` without ever having been in `items`.
    adopt(next, [...items, ...all]);
    let saved = false;
    if (state === 'ready') {
      saved = save(next);
      unsaved = !saved;
    } else {
      unsaved = next.length > 0;
      // No history file has ever referenced a memory-only capture.
      deletePendingImages(next);
    }
    emitChange();
    return saved;
  }

  /** Edits apply only when durable. `false` leaves everything as it was. */
  function commitEdit(next: ClipboardItem[]): boolean {
    if (state !== 'ready') return false;
    const previous = items;
    const previousPending = new Set(pendingImageDeletes);
    adopt(next, previous);
    const saved = save(next);
    if (!saved) {
      items = previous;
      pendingImageDeletes.clear();
      for (const image of previousPending) pendingImageDeletes.add(image);
    }
    emitChange();
    return saved;
  }

  /** Removal also works for memory-only captures, which have nothing on disk. */
  function commitRemoval(next: ClipboardItem[]): boolean {
    if (state === 'ready') return commitEdit(next);
    commitCapture(next);
    return true;
  }

  function find(id: string): ClipboardItem | undefined {
    return items.find((item) => item.id === id);
  }

  // ─── Interface ──────────────────────────────────────────────────

  return {
    load,

    list() {
      ensureLoaded();
      return items;
    },

    getById(id) {
      ensureLoaded();
      const item = find(id);
      return item ? { ...item } : null;
    },

    search(query) {
      ensureLoaded();
      if (!query) return items;
      const lowerQuery = query.toLowerCase();
      return items.filter((item) => isTextLike(item) && item.content.toLowerCase().includes(lowerQuery));
    },

    getStatus() {
      ensureLoaded();
      return {
        state: state === 'unreadable' ? 'unreadable' : 'ready',
        ...(reason ? { reason } : {}),
        unsaved,
      };
    },

    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    addText({ type, content, metadata }) {
      if (!isRecordableText(content) || content.length > MAX_TEXT_LENGTH) return null;
      ensureWritable();
      const key = comparisonKey(type, content);
      const existing = items.find((item) => isTextLike(item) && comparisonKey(item.type, item.content) === key);
      const item: ClipboardItem = {
        ...(existing ?? { id: randomUUID() }),
        type,
        content,
        preview: buildPreview(content),
        timestamp: now(),
      };
      if (metadata) item.metadata = { ...existing?.metadata, ...metadata };
      return { saved: commitCapture([item, ...items.filter((other) => other !== existing)]) };
    },

    addImage({ data, format, metadata }) {
      if (data.length === 0 || data.length > MAX_IMAGE_SIZE) return null;
      if (!/^[a-z0-9]+$/.test(format)) return null;
      ensureWritable();
      const id = randomUUID();
      const imagePath = path.join(imagesDir, `${id}.${format}`);
      try {
        fs.mkdirSync(imagesDir, { recursive: true });
        writeNewFile(imagePath, data);
        fsyncDirectory(imagesDir);
      } catch (e) {
        console.error(`[Clipboard] Failed to write image (${errorCode(e) || 'unknown error'}).`);
        return null;
      }
      const item: ClipboardItem = {
        id,
        type: 'image',
        content: imagePath,
        timestamp: now(),
        metadata: { ...metadata, size: data.length, format },
      };
      return { saved: commitCapture([item, ...items]) };
    },

    touch(id) {
      ensureWritable();
      const item = find(id);
      if (!item) return false;
      return commitCapture(items.map((other) => (other === item ? { ...item, timestamp: now() } : other)));
    },

    delete(id) {
      ensureWritable();
      const item = find(id);
      if (!item) return false;
      return commitRemoval(items.filter((other) => other !== item));
    },

    togglePin(id) {
      ensureWritable();
      const item = find(id);
      if (!item) return null;
      const { pinnedOrder: _previous, ...rest } = item;
      const updated: ClipboardItem = { ...rest, pinned: !item.pinned };
      if (updated.pinned) {
        // Newly pinned items go to the bottom of the pinned group.
        const orders = items.filter((i) => i.pinned && Number.isFinite(i.pinnedOrder)).map((i) => i.pinnedOrder as number);
        updated.pinnedOrder = Math.max(-1, ...orders) + 1;
      }
      const saved = commitEdit(sorted(items.map((other) => (other === item ? updated : other))));
      return saved ? { ...updated } : null;
    },

    movePinned(id, direction) {
      ensureWritable();
      const next = withPinnedOrder(items);
      const pinned = next.filter((item) => item.pinned);
      const index = pinned.findIndex((item) => item.id === id);
      const target = direction === 'up' ? index - 1 : index + 1;
      if (index === -1 || target < 0 || target >= pinned.length) return false;
      pinned[index].pinnedOrder = target;
      pinned[target].pinnedOrder = index;
      return commitEdit(sorted(next));
    },

    pruneOlderThan(cutoff) {
      ensureWritable();
      const kept = items.filter((item) =>
        item.pinned || typeof item.timestamp !== 'number' || item.timestamp >= cutoff);
      const removed = items.length - kept.length;
      return removed > 0 && commitRemoval(kept) ? removed : 0;
    },

    clear() {
      ensureWritable();
      const removed = commitRemoval([]);
      // An unreadable file still holds its entries, so that was not a clear.
      return removed && state === 'ready';
    },

    listOrphanImages() {
      ensureLoaded();
      if (state !== 'ready') throw new Error('Clipboard history is unreadable; orphan images cannot be determined.');
      let names: string[];
      try {
        names = fs.readdirSync(imagesDir);
      } catch (e) {
        if (errorCode(e) === 'ENOENT' && isAbsent(imagesDir)) return [];
        throw e;
      }
      const realImagesDir = fs.realpathSync(imagesDir);
      const referenced = imageKeys([...durableImages, ...imagePaths(items), ...pendingImageDeletes]);
      const orphans: OrphanImage[] = [];
      for (const name of names) {
        const file = path.join(realImagesDir, name);
        if (referenced.has(imageKey(name))) continue;
        const stat = fs.lstatSync(file);
        if (stat.isFile()) orphans.push({ path: file, size: stat.size, mtimeMs: stat.mtimeMs });
      }
      return orphans;
    },
  };
}
