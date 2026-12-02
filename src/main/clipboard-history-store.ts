/**
 * Clipboard history storage.
 *
 * Sole owner of history.json and the files in images/: loading, durable
 * replacement, eviction, and the lifetime of each entry together with its
 * image. It has no Electron dependency so tests can drive it in a temp dir.
 *
 * Supported environment (the owner's decision): one SuperCmd instance runs at a
 * time; the history directory and its files are created by the app itself; no
 * other program rewrites them while the app runs. Nothing outside that is
 * guaranteed.
 *
 * Rules:
 * - Only a genuinely missing history file is an empty history. A file that
 *   cannot be read or understood is never written over; text captures then live
 *   in memory, images are not recorded, and `getStatus()` reports `unreadable`.
 * - Captures survive a failed save in memory and go out with the next one.
 *   Edits (delete, pin, move, touch, prune, clear) succeed exactly when they are
 *   applied, to memory and the file alike. Either may then still be unsaved: not
 *   yet safe from a power loss.
 * - The file is read successfully once per session; after that memory is the
 *   only truth. A file that something else changed is never adopted and never
 *   written over: the store reports `conflict` until restart, as `unreadable`.
 *   (A change between that check and the rename is not detected.)
 * - history.json must be a regular file, and the directories holding it and the
 *   images real directories. Anything else is neither written to nor deleted from.
 * - Images are deleted only if directly inside the images directory. Delete,
 *   clear and prune remove an image before saving the history without it (the
 *   owner's decision): a crash in between can leave an entry without its image,
 *   never the image of a removed entry. Eviction removes it only after a durable
 *   save. An image no history file ever referred to goes with its entry in any
 *   state; others only while the history is `ready`.
 *   Eviction leaves a file that could not be examined when its entry was dropped.
 *   Nothing is deleted while a remaining entry's file there is not a regular one.
 */

import { createHash, randomUUID } from 'crypto';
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
const TEMP_REGEX = /^history\.json\.\d+\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$/;
const MAX_TIMESTAMP = 253_402_300_799_999; // End of the year 9999

export interface ClipboardStoreStatus {
  /**
   * In both other states the file on disk is preserved and captures are held in
   * memory only. `unreadable`: it could not be loaded. `conflict`: it changed, or
   * became unreadable, after it was loaded; only a restart loads it again.
   */
  state: 'ready' | 'unreadable' | 'conflict';
  reason?: 'read-failed' | 'invalid-format';
  /** Memory holds changes that are not on disk, or might not survive a power loss. */
  unsaved: boolean;
}

export interface ClipboardHistoryStore {
  /** Load, or retry a failed first read, unsaved changes, and image cleanup. */
  load(): void;
  list(): readonly ClipboardItem[];
  getById(id: string): ClipboardItem | null;
  search(query: string): readonly ClipboardItem[];
  getStatus(): ClipboardStoreStatus;
  /** Called after items or status change. Returns an unsubscribe function. */
  onChange(listener: () => void): () => void;

  /**
   * Both return null when nothing was recorded; `saved` is false for a capture held
   * only in memory. Images are recorded only in `ready`: elsewhere their bytes would
   * stay on disk with no history to remove them.
   */
  addText(input: { type: 'text' | 'url' | 'file'; content: string; metadata?: ClipboardItem['metadata'] }): { saved: boolean } | null;
  addImage(input: { data: Buffer; format: string; metadata?: ClipboardItem['metadata'] }): { saved: boolean } | null;
  /** Bump recency after use. Like every edit below: true if applied, else nothing changed. */
  touch(id: string): boolean;

  delete(id: string): boolean;
  /** Returns the updated item, or null if not found or not applied. */
  togglePin(id: string): ClipboardItem | null;
  movePinned(id: string, direction: 'up' | 'down'): boolean;
  /** Returns how many unpinned entries older than `cutoff` (ms) were removed. */
  pruneOlderThan(cutoff: number): number;
  clear(): boolean;
  // Unless the state is `ready` every edit is refused, except deleting a capture
  // that exists only in memory.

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
    return b.timestamp - a.timestamp;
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
    const newest = item.timestamp > current.timestamp ? item : current;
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

/** Accepts entries this module and the history view can handle; unknown fields are kept. */
function isValidItem(item: any): item is ClipboardItem {
  const optional = (value: unknown, type: string) =>
    value === undefined || value === null || typeof value === type;
  if (!item || typeof item !== 'object') return false;
  if (typeof item.id !== 'string' || !item.id) return false;
  if (!['text', 'image', 'url', 'file'].includes(item.type) || typeof item.content !== 'string') return false;
  if (typeof item.timestamp !== 'number' || !(item.timestamp >= 0 && item.timestamp <= MAX_TIMESTAMP)) return false;
  if (!optional(item.preview, 'string') || !optional(item.source, 'string')) return false;
  if (!optional(item.pinned, 'boolean') || !optional(item.pinnedOrder, 'number')) return false;
  if (!optional(item.metadata, 'object')) return false;
  const metadata = item.metadata ?? {};
  return !Array.isArray(metadata)
    && ['width', 'height', 'size'].every((key) => optional(metadata[key], 'number'))
    && ['format', 'filename', 'sourcePath'].every((key) => optional(metadata[key], 'string'));
}

function latestTimestamp(items: readonly ClipboardItem[]): number {
  return items.reduce((latest, item) => Math.max(latest, item.timestamp), 0);
}

/** Put a capture first. An equal text entry keeps its identity and takes the new original. */
function withCapture(items: readonly ClipboardItem[], capture: ClipboardItem): ClipboardItem[] {
  const key = comparisonKey(capture.type, capture.content);
  const existing = isTextLike(capture)
    ? items.find((item) => isTextLike(item) && comparisonKey(item.type, item.content) === key)
    : undefined;
  const item = existing ? { ...existing, ...capture, id: existing.id } : capture;
  if (existing?.metadata && capture.metadata) item.metadata = { ...existing.metadata, ...capture.metadata };
  return [item, ...items.filter((other) => other !== existing)];
}

function errorCode(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException | null)?.code;
}

/** Image path to the identity of its file; null if there is no regular file. */
type DroppedImages = Map<string, string | null>;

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
  let state: 'new' | ClipboardStoreStatus['state'] = 'new';
  let reason: ClipboardStoreStatus['reason'];
  // Entries of the history file as last read or written.
  let stored = new Set<ClipboardItem>();
  // Hash of the file as last read or written; null when missing or unread.
  let diskIdentity: string | null = null;
  // The current file may be a replacement whose rename was never flushed.
  let needsFlush = false;
  // Directories whose entry in their parent is known to be flushed.
  const settled = new Set<string>();
  // Names of images some history file referred to in this session.
  const persistedImages = new Set<string>();
  // Images of removed entries, waiting for a durable history without them. The
  // identity keeps a file that later takes the same path from being deleted.
  const pendingImageDeletes: DroppedImages = new Map();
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
    | { ok: true; identity: string | null; items: ClipboardItem[]; images: string[] }
    | { ok: false; reason: 'read-failed' | 'invalid-format' } {
    let bytes: Buffer;
    try {
      const contents = readContents();
      if (contents === null) return { ok: true, identity: null, items: [], images: [] };
      bytes = contents;
    } catch (e) {
      console.error(`[Clipboard] History unreadable (${errorCode(e) || 'unknown error'}); refusing writes.`);
      return { ok: false, reason: 'read-failed' };
    }
    try {
      // Decode strictly: replacement characters would be written back later.
      const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes), (_key, value) => {
        // JSON such as 1e309 would be written back as null.
        if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('Number out of range');
        return value;
      });
      if (!Array.isArray(parsed) || !parsed.every(isValidItem)) throw new Error('Invalid history format');
      const all: ClipboardItem[] = parsed;
      const kept = all.filter((item) => {
        if (item.type === 'image') return !isImageGone(item.content);
        return !isTextLike(item) || isRecordableText(item.content);
      });
      // Ids must name one entry; later duplicates get a new one.
      const seen = new Set<string>();
      return {
        ok: true,
        identity: hash(bytes),
        items: dedupe(kept).map((item) => {
          const id = seen.has(item.id) ? randomUUID() : item.id;
          seen.add(id);
          return { ...item, id, pinned: Boolean(item.pinned) };
        }),
        images: imagePaths(all),
      };
    } catch {
      // Parse errors can quote clipboard contents, so do not log the exception.
      console.error('[Clipboard] History malformed; refusing writes.');
      return { ok: false, reason: 'invalid-format' };
    }
  }

  /** Contents of the current file, or null if it is genuinely missing. Throws otherwise. */
  function readContents(): Buffer | null {
    return hasHistoryFile() ? fs.readFileSync(historyPath) : null;
  }

  /** Whether the file exists. Throws unless everything is of the kind the app creates. */
  function hasHistoryFile(): boolean {
    for (const dir of [options.directory, imagesDir]) {
      if (inspect(dir)?.isDirectory() === false) throw new Error('Unsupported directory');
    }
    const file = inspect(historyPath);
    if (file && !file.isFile()) throw new Error('Unsupported history file');
    return file !== null;
  }

  /** Null only if genuinely missing: ENOENT below a dangling link is not absence. */
  function inspect(target: string): nodeFs.Stats | null {
    try {
      return fs.lstatSync(target);
    } catch (e) {
      if (errorCode(e) !== 'ENOENT') throw e;
    }
    const parent = path.dirname(target);
    if (parent !== target && inspect(parent)) fs.statSync(parent);
    return null;
  }

  function hash(contents: string | Buffer): string {
    return createHash('sha256').update(contents).digest('hex');
  }

  /** Reads the file: metadata cannot tell that its contents became unreadable. */
  function changedOnDisk(): boolean {
    try {
      const contents = readContents();
      // A file that vanished leaves nothing to lose; memory is written back.
      return contents !== null && hash(contents) !== diskIdentity;
    } catch {
      return true;
    }
  }

  /** True only when the file itself is missing from a directory we can see. */
  function isImageGone(target: string): boolean {
    try {
      return inspect(target) === null && fs.statSync(path.dirname(target)).isDirectory();
    } catch {
      return false;
    }
  }

  /** The first successful read. Captures made while it failed go on top. */
  function readFromDisk(): void {
    const result = readHistoryFile();
    if (!result.ok) {
      const changed = state !== 'unreadable' || reason !== result.reason;
      state = 'unreadable';
      reason = result.reason;
      if (changed) emitChange();
      return;
    }
    state = 'ready';
    reason = undefined;
    diskIdentity = result.identity;
    for (const image of result.images) persistedImages.add(imageKey(image));
    const loaded = withPinnedOrder(result.items);
    stored = new Set(loaded);
    removeLeftovers();
    if (items.length > 0) {
      commitCapture([...items].reverse().reduce((list, capture) => {
        const timestamp = Math.max(capture.timestamp, latestTimestamp(list) + 1);
        return timestamp > MAX_TIMESTAMP ? list : withCapture(list, { ...capture, timestamp });
      }, loaded));
      return;
    }
    items = loaded;
    console.log(`Loaded ${items.length} clipboard items from disk`);
    emitChange();
  }

  /** A failed first read may have been transient; a malformed file is final. */
  function mayRead(): boolean {
    return state === 'new' || (state === 'unreadable' && reason === 'read-failed');
  }

  function load(): void {
    if (mayRead()) {
      readFromDisk();
    } else if (state === 'ready') {
      if (changedOnDisk()) enterConflict();
      // Also when the file holding the entries was removed while running.
      else if (items.some((item) => !stored.has(item)) || (items.length > 0 && !fs.existsSync(historyPath))) save(items);
      // A failed flush needs only the flush again, not another copy of the file.
      else if (needsFlush) settle();
      else return deletePendingImages(items);
      emitChange();
    }
  }

  function enterConflict(): void {
    state = 'conflict';
    console.error('[Clipboard] History changed outside the app; refusing writes until restart.');
  }

  function hasUnsaved(): boolean {
    return needsFlush || items.some((item) => !stored.has(item));
  }

  function ensureLoaded(): void {
    if (state === 'new') readFromDisk();
  }

  /** Mutations first retry a failed first read. */
  function ensureWritable(): void {
    if (mayRead()) readFromDisk();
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

  function ensureDirectory(dir: string): void {
    if (inspect(dir)) return;
    settled.delete(dir);
    fs.mkdirSync(dir);
  }

  /** Flush `dir`, and its own entry in the directory above. */
  function flushDirectory(dir: string): boolean {
    if (!settled.has(dir) && fsyncDirectory(path.dirname(dir))) settled.add(dir);
    return settled.has(dir) && fsyncDirectory(dir);
  }

  /** Write a new private file and flush it. Removes a partial file on failure. */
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

  /** Temp files a crash left behind. One may hold what the user deleted since. */
  function removeLeftovers(): void {
    try {
      for (const name of fs.readdirSync(options.directory)) {
        const leftover = path.join(options.directory, name);
        if (TEMP_REGEX.test(name) && fs.lstatSync(leftover).isFile()) fs.unlinkSync(leftover);
      }
    } catch { /* best-effort cleanup, retried by the next start */ }
  }

  /**
   * Replace history.json, and then `items`, with `next`; `dropped` are the images
   * it no longer contains. Only call when the state is `ready`.
   * `written` means the new file is in place but a power loss may undo that.
   */
  function save(next: ClipboardItem[], dropped: DroppedImages = new Map()): 'durable' | 'written' | 'failed' {
    if (changedOnDisk()) {
      enterConflict();
      return 'failed';
    }
    const contents = JSON.stringify(next, null, 2);
    try {
      ensureDirectory(options.directory);
      // Never shared: an instance can only publish what it wrote itself.
      const tempPath = path.join(options.directory, `history.json.${process.pid}.${randomUUID()}.tmp`);
      writeNewFile(tempPath, contents);
      try {
        fs.renameSync(tempPath, historyPath);
      } catch (e) {
        try { fs.unlinkSync(tempPath); } catch { /* removed by the next start */ }
        throw e;
      }
    } catch (e) {
      console.error(`[Clipboard] Failed to save history (${errorCode(e) || 'unknown error'}).`);
      return 'failed';
    }
    diskIdentity = hash(contents);
    for (const image of imagePaths(next)) persistedImages.add(imageKey(image));
    items = next;
    for (const [image, identity] of dropped) pendingImageDeletes.set(image, identity);
    needsFlush = true;
    return settle() ? 'durable' : 'written';
  }

  /**
   * Until the rename itself is flushed, a power loss may bring back the old
   * history, so its images must stay. `items` is what the file holds now.
   */
  function settle(): boolean {
    if (!flushDirectory(options.directory)) {
      // Either version may be the one that survives.
      stored = new Set([...stored, ...items]);
      return false;
    }
    needsFlush = false;
    stored = new Set(items);
    deletePendingImages(items);
    return true;
  }

  // ─── Image lifetime ─────────────────────────────────────────────

  function imagePaths(list: readonly ClipboardItem[]): string[] {
    return list.filter((item) => item.type === 'image').map((item) => item.content);
  }

  /** Compare literally, in the one form the store writes; normalizing could name another file. */
  function isManagedImage(target: string): boolean {
    return target === path.join(imagesDir, path.basename(target));
  }

  /**
   * Managed files share one directory, so the name identifies them however an
   * entry spells its path. Case-folded for case-insensitive volumes.
   */
  function imageKey(target: string): string {
    return path.basename(target).toLowerCase();
  }

  /** The only place that deletes images, and only while the file on disk is still ours. */
  function deletePendingImages(remaining: readonly ClipboardItem[]): void {
    if (pendingImageDeletes.size === 0 || changedOnDisk() || !areRegular(remaining)) return;
    const referenced = new Set(imagePaths(remaining).map(imageKey));
    for (const [candidate, identity] of [...pendingImageDeletes]) {
      // Still claimed by another entry: it goes when the last claim does.
      if (referenced.has(imageKey(candidate))) continue;
      if (removeImageFile(candidate, identity)) pendingImageDeletes.delete(candidate);
    }
  }

  /** Whether the entries' files in the images directory are all regular, or gone. */
  function areRegular(list: readonly ClipboardItem[]): boolean {
    try {
      const directory = inspect(imagesDir);
      return imagePaths(list).every((image) => {
        const parent = path.dirname(image);
        // By identity: an entry may spell the directory through another ancestor.
        if (!directory || inspect(parent) === null) return true;
        const { dev, ino } = fs.statSync(parent);
        if (dev !== directory.dev || ino !== directory.ino) return true;
        return inspect(path.join(parent, path.basename(image)))?.isFile() !== false;
      });
    } catch {
      return false;
    }
  }

  /** Identifies a regular file; null for anything the store would not have written. */
  function imageIdentity(target: string): string | null {
    const stat = inspect(target);
    if (!stat?.isFile()) return null;
    return [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.birthtimeMs].join(':');
  }

  /** False when the file could not be removed and should be retried later. */
  function removeImageFile(target: string, expected: string | null): boolean {
    try {
      if (expected !== null && imageIdentity(target) === expected) fs.unlinkSync(target);
      return true;
    } catch (e) {
      return errorCode(e) === 'ENOENT';
    }
  }

  // ─── Commits ────────────────────────────────────────────────────

  /** The images `next` drops from `previous`, and whether their files can be deleted with them. */
  function dropImages(next: readonly ClipboardItem[], previous: readonly ClipboardItem[]): { dropped: DroppedImages; complete: boolean } {
    const kept = new Set(imagePaths(next));
    const gone = imagePaths(previous).filter((image) => !kept.has(image));
    const result = { dropped: new Map() as DroppedImages, complete: gone.length === 0 || areRegular(next) };
    for (const image of gone.filter(isManagedImage)) {
      try {
        result.dropped.set(image, imageIdentity(image));
      } catch {
        result.complete = false;
      }
    }
    return result;
  }

  /** Captures stay in memory even when they cannot be saved. */
  function commitCapture(candidate: readonly ClipboardItem[], capturedId?: string): boolean {
    const all = sorted(candidate);
    const next = all.slice(0, MAX_ITEMS);
    // Evicted entries may come from `all` without ever having been in `items`.
    const { dropped } = dropImages(next, [...items, ...all]);
    for (const [image, identity] of dropped) pendingImageDeletes.set(image, identity);
    items = next;
    const saved = state === 'ready' && save(next) === 'durable';
    emitChange();
    // With only pinned entries left to evict, the capture itself is dropped.
    return saved && (capturedId === undefined || next.some((item) => item.id === capturedId));
  }

  /**
   * Whether the edit was applied. A failed write leaves the entries as they were;
   * with `removeImagesFirst`, the images it drops are already gone by then.
   */
  function commitEdit(next: ClipboardItem[], removeImagesFirst = false): boolean {
    if (state !== 'ready') return false;
    const { dropped, complete } = dropImages(next, items);
    let outcome: 'durable' | 'written' | 'failed' = 'failed';
    if (changedOnDisk()) {
      enterConflict();
    } else if (!complete) {
      // An image that cannot be examined could not be deleted with its entry.
    } else if (removeImagesFirst) {
      removeImagesNow(dropped, next);
      outcome = save(next);
    } else {
      outcome = save(next, dropped);
    }
    emitChange();
    return outcome !== 'failed';
  }

  /** Delete the dropped images `remaining` does not refer to; a failure is retried later. */
  function removeImagesNow(dropped: DroppedImages, remaining: readonly ClipboardItem[]): void {
    const kept = new Set(imagePaths(remaining).map(imageKey));
    for (const [image, identity] of dropped) {
      if (!kept.has(imageKey(image)) && !removeImageFile(image, identity)) pendingImageDeletes.set(image, identity);
    }
  }

  /** Now, but always newer than every entry. Null when no valid timestamp is left. */
  function stamp(): number | null {
    const timestamp = Math.max(now(), latestTimestamp(items) + 1);
    return timestamp <= MAX_TIMESTAMP ? timestamp : null;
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
        state: state === 'new' ? 'ready' : state,
        ...(reason ? { reason } : {}),
        unsaved: hasUnsaved(),
      };
    },

    onChange(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    addText({ type, content, metadata }) {
      if (!isRecordableText(content) || content.length > MAX_TEXT_LENGTH) return null;
      ensureWritable();
      const timestamp = stamp();
      if (timestamp === null) return null;
      const capture: ClipboardItem = {
        id: randomUUID(),
        type,
        content,
        preview: buildPreview(content),
        timestamp,
        ...(metadata ? { metadata } : {}),
      };
      const next = withCapture(items, capture);
      return { saved: commitCapture(next, next[0].id) };
    },

    addImage({ data, format, metadata }) {
      if (data.length === 0 || data.length > MAX_IMAGE_SIZE) return null;
      if (!/^[a-z0-9]+$/.test(format)) return null;
      ensureWritable();
      const timestamp = stamp();
      if (timestamp === null) return null;
      const id = randomUUID();
      const imagePath = path.join(imagesDir, `${id}.${format}`);
      if (state !== 'ready') return null;
      // Its bytes would stay on disk if the history turned out not to be ours.
      if (changedOnDisk()) {
        enterConflict();
        emitChange();
        return null;
      }
      try {
        ensureDirectory(options.directory);
        ensureDirectory(imagesDir);
        writeNewFile(imagePath, data);
        // A history must never become durable before the image it refers to.
        if (!flushDirectory(imagesDir)) {
          fs.unlinkSync(imagePath);
          throw new Error('images directory could not be flushed');
        }
      } catch (e) {
        console.error(`[Clipboard] Failed to write image (${errorCode(e) || 'unknown error'}).`);
        return null;
      }
      const item: ClipboardItem = {
        id,
        type: 'image',
        content: imagePath,
        timestamp,
        metadata: { ...metadata, size: data.length, format },
      };
      return { saved: commitCapture([item, ...items], id) };
    },

    touch(id) {
      ensureWritable();
      const item = find(id);
      const timestamp = stamp();
      if (!item || timestamp === null) return false;
      return commitEdit(sorted([{ ...item, timestamp }, ...items.filter((other) => other !== item)]));
    },

    delete(id) {
      ensureWritable();
      const item = find(id);
      if (!item) return false;
      const next = items.filter((other) => other !== item);
      if (state === 'ready' && commitEdit(next, true)) return true;
      if (state === 'ready' || [...stored].some((other) => other.id === id)) return false;
      const { dropped, complete } = dropImages(next, items);
      if (!complete) return false;
      items = next;
      // An image no history file ever referred to cannot be needed by one.
      removeImagesNow(new Map([...dropped].filter(([image]) => !persistedImages.has(imageKey(image)))), next);
      emitChange();
      return true;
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
      const kept = items.filter((item) => item.pinned || item.timestamp >= cutoff);
      const removed = items.length - kept.length;
      return removed > 0 && commitEdit(kept, true) ? removed : 0;
    },

    clear() {
      ensureWritable();
      return commitEdit([], true);
    },

  };
}
