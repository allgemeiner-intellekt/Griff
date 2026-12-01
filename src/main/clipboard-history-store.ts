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
 *   Edits (delete, pin, move, touch, prune, clear) apply only once they are written,
 *   and report success only once they are durable.
 * - The file on disk is the truth: if something else replaced it since we last
 *   read or wrote it, it is read again before the next write.
 * - An image file is deleted only after a durable history stopped referencing
 *   it, and only if it is directly inside the images directory.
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
const STALE_TEMP_REGEX = /^history\.json\.\d+\.[0-9a-f-]{36}\.tmp$/;

export interface ClipboardStoreStatus {
  /** `unreadable`: the file on disk is preserved and this session is memory-only. */
  state: 'ready' | 'unreadable';
  reason?: 'read-failed' | 'invalid-format';
  /** Memory holds changes that are not known to be durable. */
  unsaved: boolean;
}

export interface OrphanImage {
  path: string;
  size: number;
  mtimeMs: number;
}

export interface ClipboardHistoryStore {
  /** Load, or retry an unreadable file / unsaved changes. Never drops unsaved captures. */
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
  /** Bump recency after use. An edit: nothing changes when it cannot be saved. */
  touch(id: string): boolean;

  delete(id: string): boolean;
  /** Returns the updated item, or null if not found or not saved. */
  togglePin(id: string): ClipboardItem | null;
  movePinned(id: string, direction: 'up' | 'down'): boolean;
  /** Returns how many unpinned entries older than `cutoff` (ms) were removed. */
  pruneOlderThan(cutoff: number): number;
  clear(): boolean;
  // In the `unreadable` state every edit is refused, except deleting a capture
  // that exists only in memory.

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

/** Accepts entries this module and the history view can handle; unknown fields are kept. */
function isValidItem(item: any): item is ClipboardItem {
  const optional = (value: unknown, type: string) =>
    value === undefined || value === null || typeof value === type;
  if (!item || typeof item !== 'object') return false;
  if (typeof item.id !== 'string' || !item.id) return false;
  if (!['text', 'image', 'url', 'file'].includes(item.type) || typeof item.content !== 'string') return false;
  if (typeof item.timestamp !== 'number') return false;
  if (!optional(item.preview, 'string') || !optional(item.source, 'string')) return false;
  if (!optional(item.pinned, 'boolean') || !optional(item.pinnedOrder, 'number')) return false;
  if (!optional(item.metadata, 'object')) return false;
  const metadata = item.metadata ?? {};
  return !Array.isArray(metadata)
    && ['width', 'height', 'size'].every((key) => optional(metadata[key], 'number'))
    && ['format', 'filename', 'sourcePath'].every((key) => optional(metadata[key], 'string'));
}

/** Pinned entries do not compete for recency, so they do not count. */
function latestTimestamp(items: readonly ClipboardItem[]): number {
  return items.reduce((latest, item) => (item.pinned ? latest : Math.max(latest, item.timestamp)), 0);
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
  // Every image any history file referenced this session.
  const everStoredImages = new Set<string>();
  let durableIds = new Set<string>();
  // Captured or touched since the last durable save.
  const unsavedIds = new Set<string>();
  // Hash of the file as last read or written; null when missing or unread.
  let diskIdentity: string | null = null;
  // The current file may be a replacement whose rename was never flushed.
  let needsFlush = false;
  // Directories that gained a subdirectory which has not been flushed yet.
  const unflushedParents = new Set<string>();
  // Images of removed entries, waiting for a durable history without them. The
  // identity keeps a file that later takes the same path from being deleted.
  const pendingImageDeletes = new Map<string, string | null>();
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
    | { ok: true; missing: boolean; identity: string | null; items: ClipboardItem[]; images: string[] }
    | { ok: false; identity: string | null; reason: 'read-failed' | 'invalid-format' } {
    let bytes: Buffer;
    try {
      const contents = readContents();
      if (contents === null) return { ok: true, missing: true, identity: null, items: [], images: [] };
      bytes = contents;
    } catch (e) {
      console.error(`[Clipboard] History unreadable (${errorCode(e) || 'unknown error'}); refusing writes.`);
      return { ok: false, identity: null, reason: 'read-failed' };
    }
    const identity = hash(bytes);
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
      return {
        ok: true,
        missing: false,
        identity,
        items: dedupe(kept).map((item) => ({ ...item, pinned: Boolean(item.pinned) })),
        images: imagePaths(all),
      };
    } catch {
      // Parse errors can quote clipboard contents, so do not log the exception.
      console.error('[Clipboard] History malformed; refusing writes.');
      return { ok: false, identity, reason: 'invalid-format' };
    }
  }

  /** Contents of the current file, or null if it is genuinely missing. Throws otherwise. */
  function readContents(): Buffer | null {
    try {
      return fs.readFileSync(historyPath);
    } catch (e) {
      // A dangling symlink also reads as ENOENT, but its target is merely
      // unavailable (e.g. an unmounted volume), not a missing history.
      if (errorCode(e) === 'ENOENT' && isAbsent(historyPath)) return null;
      throw e;
    }
  }

  function hash(contents: string | Buffer): string {
    return createHash('sha256').update(contents).digest('hex');
  }

  /** Reads the file: metadata cannot tell that its contents became unreadable. */
  function changedOnDisk(): boolean {
    try {
      const contents = readContents();
      // A file that vanished leaves nothing to lose; memory is written back.
      if (contents === null) return state === 'unreadable';
      return hash(contents) !== diskIdentity;
    } catch {
      return true;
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

  /** Make the file's contents current, carrying over captures it does not have. */
  function readFromDisk(): void {
    const result = readHistoryFile();
    diskIdentity = result.identity;
    if (!result.ok) {
      const changed = state !== 'unreadable' || reason !== result.reason;
      state = 'unreadable';
      reason = result.reason;
      if (changed) emitChange();
      return;
    }
    state = 'ready';
    reason = undefined;
    durableImages = result.images;
    for (const image of result.images) everStoredImages.add(image);
    durableIds = new Set(result.items.map((item) => item.id));
    const carried = items.filter((item) => result.missing || unsavedIds.has(item.id));
    const captured = new Map(carried.map((item) => [item.id, item]));
    // A capture is newer than anything on disk, even if the clock moved back.
    const floor = latestTimestamp(result.items);
    for (const [id, item] of captured) {
      const key = comparisonKey(item.type, item.content);
      const matches = result.items.filter((other) => comparisonKey(other.type, other.content) === key);
      const timestamp = Math.max(item.timestamp, floor, ...matches.map((other) => other.timestamp));
      captured.set(id, { ...item, timestamp });
    }
    const onDisk = result.items.map((item) => {
      const capture = captured.get(item.id);
      captured.delete(item.id);
      return capture ? { ...capture, pinned: item.pinned, pinnedOrder: item.pinnedOrder } : item;
    });
    items = withPinnedOrder(dedupe([...captured.values(), ...onDisk]));
    // Merging may have folded a capture into an entry with another id.
    const carriedKeys = new Set(carried.filter(isTextLike).map((item) => comparisonKey(item.type, item.content)));
    for (const item of items) {
      if (isTextLike(item) && carriedKeys.has(comparisonKey(item.type, item.content))) unsavedIds.add(item.id);
    }
    if (carried.length > 0 || needsFlush) {
      commitCapture(items);
      return;
    }
    unsaved = false;
    console.log(`Loaded ${items.length} clipboard items from disk`);
    emitChange();
  }

  function load(): void {
    if (state !== 'ready' || changedOnDisk()) {
      readFromDisk();
    } else if (unsaved || hasVanished()) {
      unsaved = save(items) !== 'durable';
      emitChange();
    } else {
      deletePendingImages(items);
    }
  }

  /** Entries exist but the file holding them was removed while running. */
  function hasVanished(): boolean {
    return items.length > 0 && isAbsent(historyPath);
  }

  function ensureLoaded(): void {
    if (state === 'new') load();
  }

  /** Mutations first catch up with the disk: a failed read may have been transient. */
  function ensureWritable(): void {
    if (state === 'new' || (state === 'unreadable' && reason === 'read-failed') || changedOnDisk()) readFromDisk();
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

  /** Create `dir` if needed and remember which directories must be flushed for it. */
  function ensureDirectory(dir: string): void {
    const created = fs.mkdirSync(dir, { recursive: true });
    if (!created) return;
    for (let parent = path.dirname(dir); ; parent = path.dirname(parent)) {
      unflushedParents.add(parent);
      if (parent === path.dirname(created) || parent === path.dirname(parent)) return;
    }
  }

  /** Flush `dir`, and any directory above it that this store created. */
  function flushDirectories(dir: string): boolean {
    for (const parent of unflushedParents) {
      if (fsyncDirectory(parent)) unflushedParents.delete(parent);
    }
    return fsyncDirectory(dir) && unflushedParents.size === 0;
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

  function removeStaleTemps(dir: string, target: string): void {
    if (staleTempsRemoved) return;
    staleTempsRemoved = true;
    try {
      for (const name of fs.readdirSync(dir)) {
        if (STALE_TEMP_REGEX.test(name) && name !== path.basename(target)) fs.unlinkSync(path.join(dir, name));
      }
    } catch { /* best-effort cleanup */ }
  }

  /**
   * Replace history.json with `next`. Only call when the state is `ready`.
   * `written` means the new file is in place but a power loss may undo that.
   */
  function save(next: readonly ClipboardItem[]): 'durable' | 'written' | 'failed' {
    let tempPath: string | undefined;
    let contents: string;
    let targetDir: string;
    try {
      ensureDirectory(options.directory);
      const target = resolveHistoryTarget();
      targetDir = path.dirname(target);
      const candidate = path.join(targetDir, `history.json.${process.pid}.${randomUUID()}.tmp`);
      // First, so a leftover cannot hold the space this write needs.
      removeStaleTemps(targetDir, target);
      contents = JSON.stringify(next, null, 2);
      writeNewFile(candidate, contents);
      tempPath = candidate;
      fs.renameSync(candidate, target);
      tempPath = undefined;
    } catch (e) {
      console.error(`[Clipboard] Failed to save history (${errorCode(e) || 'unknown error'}).`);
      return 'failed';
    } finally {
      if (tempPath !== undefined) {
        try { fs.unlinkSync(tempPath); } catch { /* best-effort cleanup */ }
      }
    }
    diskIdentity = hash(contents);
    // Until the rename itself is flushed, a power loss may bring back the old
    // history, so its images must stay and the change is not durable.
    for (const image of imagePaths(next)) everStoredImages.add(image);
    needsFlush = !flushDirectories(targetDir);
    if (needsFlush) {
      // Either version may be the one that survives.
      durableImages = [...durableImages, ...imagePaths(next)];
      for (const item of next) durableIds.add(item.id);
      return 'written';
    }
    durableImages = imagePaths(next);
    durableIds = new Set(next.map((item) => item.id));
    unsavedIds.clear();
    deletePendingImages(next);
    return 'durable';
  }

  // ─── Image lifetime ─────────────────────────────────────────────

  function imagePaths(list: readonly ClipboardItem[]): string[] {
    return list.filter((item) => item.type === 'image').map((item) => item.content);
  }

  /** `target` if it is directly inside the images directory, else null. */
  function managedImagePath(target: string): string | null {
    // Compare literally, in the one form the store writes. Normalizing could
    // name a different file (`..` after a symlink, a trailing slash), and
    // resolving links could claim a directory the entry never mentioned.
    if (target !== path.join(imagesDir, path.basename(target))) return null;
    try {
      // A linked images directory holds files that may be someone else's.
      return fs.lstatSync(imagesDir).isDirectory() ? target : null;
    } catch (e) {
      if (errorCode(e) === 'ENOENT') return null;
      throw e; // Unknown for now: the caller keeps the candidate for later.
    }
  }

  /**
   * Names claimed by these entries. Managed files share one directory, so a
   * name identifies them however an entry spells its path; a symlink also
   * claims its target. Case-folded for case-insensitive volumes. Throws when a
   * path cannot be resolved, as it might then claim anything.
   */
  function imageKeys(paths: readonly string[]): Set<string> {
    const keys = new Set<string>();
    for (const target of paths) {
      keys.add(imageKey(target));
      try {
        keys.add(imageKey(fs.realpathSync(target)));
      } catch (e) {
        if (errorCode(e) !== 'ENOENT' && errorCode(e) !== 'ENOTDIR') throw e;
      }
    }
    return keys;
  }

  function imageKey(target: string): string {
    return path.basename(target).toLowerCase();
  }

  /** The only place that deletes images. `keep` are the paths still referenced. */
  function deletePendingImages(remaining: readonly ClipboardItem[], keep: readonly string[] = []): void {
    if (pendingImageDeletes.size === 0) return;
    try {
      const referenced = imageKeys([...imagePaths(remaining), ...keep]);
      for (const [candidate, identity] of [...pendingImageDeletes]) {
        const managed = managedImagePath(candidate);
        // Still claimed by another entry: it goes when the last claim does.
        if (managed && referenced.has(imageKey(managed))) continue;
        if (managed && !removeImageFile(managed, identity)) continue;
        pendingImageDeletes.delete(candidate);
      }
    } catch (e) {
      console.error(`[Clipboard] Deferred image cleanup (${errorCode(e) || 'unknown error'}).`);
    }
  }

  /** Identifies a regular file; null for anything the store would not have written. */
  function imageIdentity(target: string): string | null {
    const stat = fs.lstatSync(target);
    if (!stat.isFile()) return null;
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

  /** Make `next` current and queue the images it drops from `previous`. */
  function adopt(next: ClipboardItem[], previous: readonly ClipboardItem[]): void {
    const keptImages = new Set(imagePaths(next));
    for (const image of imagePaths(previous)) {
      if (keptImages.has(image)) continue;
      let identity: string | null = null;
      try { identity = imageIdentity(image); } catch { /* unidentified files are kept */ }
      pendingImageDeletes.set(image, identity);
    }
    items = next;
  }

  /** Captures stay in memory even when they cannot be saved. */
  function commitCapture(candidate: readonly ClipboardItem[], capturedId?: string): boolean {
    if (capturedId !== undefined) unsavedIds.add(capturedId);
    const all = sorted(candidate);
    const next = all.slice(0, MAX_ITEMS);
    // Evicted entries may come from `all` without ever having been in `items`.
    adopt(next, [...items, ...all]);
    const kept = new Set(next.map((item) => item.id));
    for (const id of [...unsavedIds]) if (!kept.has(id)) unsavedIds.delete(id);
    unsaved = true;
    if (state === 'ready') unsaved = save(next) !== 'durable';
    else settleMemoryOnly();
    emitChange();
    // With only pinned entries left to evict, the capture itself is dropped.
    return !unsaved && (capturedId === undefined || next.some((item) => item.id === capturedId));
  }

  /** While unreadable, only images no history file ever referenced may go. */
  function settleMemoryOnly(): void {
    unsaved = unsavedIds.size > 0 || needsFlush;
    deletePendingImages(items, [...everStoredImages]);
  }

  /** `false` unless the edit is durable. A failed write leaves everything as it was. */
  function commitEdit(next: ClipboardItem[]): boolean {
    if (state !== 'ready') return false;
    const previous = items;
    const previousPending = new Map(pendingImageDeletes);
    adopt(next, previous);
    const outcome = save(next);
    if (outcome === 'failed') {
      items = previous;
      pendingImageDeletes.clear();
      for (const [image, identity] of previousPending) pendingImageDeletes.set(image, identity);
    } else {
      // Once the file is replaced, memory follows it; `load` retries the flush.
      unsaved = outcome !== 'durable';
    }
    emitChange();
    return outcome === 'durable';
  }

  /** Now, but never older than the newest entry: a clock set back must not get a new capture evicted. */
  function stamp(): number {
    return Math.max(now(), latestTimestamp(items));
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
        timestamp: stamp(),
      };
      if (metadata) item.metadata = { ...existing?.metadata, ...metadata };
      return { saved: commitCapture([item, ...items.filter((other) => other !== existing)], item.id) };
    },

    addImage({ data, format, metadata }) {
      if (data.length === 0 || data.length > MAX_IMAGE_SIZE) return null;
      if (!/^[a-z0-9]+$/.test(format)) return null;
      ensureWritable();
      const id = randomUUID();
      const imagePath = path.join(imagesDir, `${id}.${format}`);
      try {
        ensureDirectory(imagesDir);
        // A crash leftover must not hold the space the image needs either.
        if (state === 'ready') {
          const target = resolveHistoryTarget();
          removeStaleTemps(path.dirname(target), target);
        }
        writeNewFile(imagePath, data);
        // A history must never become durable before the image it refers to.
        if (!flushDirectories(imagesDir)) {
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
        timestamp: stamp(),
        metadata: { ...metadata, size: data.length, format },
      };
      return { saved: commitCapture([item, ...items], id) };
    },

    touch(id) {
      ensureWritable();
      const item = find(id);
      if (!item) return false;
      return commitEdit(sorted([{ ...item, timestamp: stamp() }, ...items.filter((other) => other !== item)]));
    },

    delete(id) {
      ensureWritable();
      const item = find(id);
      if (!item) return false;
      const next = items.filter((other) => other !== item);
      if (state === 'ready') return commitEdit(next);
      if (durableIds.has(id)) return false;
      adopt(next, items);
      unsavedIds.delete(id);
      settleMemoryOnly();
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
      const kept = items.filter((item) =>
        item.pinned || typeof item.timestamp !== 'number' || item.timestamp >= cutoff);
      const removed = items.length - kept.length;
      return removed > 0 && commitEdit(kept) ? removed : 0;
    },

    clear() {
      ensureWritable();
      return commitEdit([]);
    },

    listOrphanImages() {
      // Classify against the file as it is now, without adopting or writing it.
      const current = readHistoryFile();
      ensureLoaded();
      if (!current.ok || state !== 'ready') throw new Error('Clipboard history is unreadable; orphan images cannot be determined.');
      let names: string[];
      try {
        names = fs.readdirSync(imagesDir);
      } catch (e) {
        if (errorCode(e) === 'ENOENT' && isAbsent(imagesDir)) return [];
        throw e;
      }
      const realImagesDir = fs.realpathSync(imagesDir);
      const referenced = imageKeys([...current.images, ...durableImages, ...imagePaths(items), ...pendingImageDeletes.keys()]);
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
