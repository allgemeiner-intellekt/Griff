/**
 * Excalidraw canvases: an index in canvas.json, and per canvas a scene
 * (data/{id}.excalidraw) and a thumbnail (data/{id}.thumb.svg).
 */
import { app, type BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as fsp from 'fs/promises';
import * as path from 'path';
import { collection, copyOf, fileSafe, newId, saveDialog, timestamp } from './collection-store';

export interface Canvas { id: string; title: string; icon: string; pinned: boolean; createdAt: number; updatedAt: number }
export interface CanvasScene { elements: any[]; appState: Record<string, any>; files: Record<string, any> }

const EMPTY_SCENE = JSON.stringify({ elements: [], appState: {}, files: {} });
const store = collection<Canvas>({
  dir: 'canvas', file: 'canvas.json', label: 'Canvas',
  normalize: (item) => ({
    id: String(item.id || newId()), title: String(item.title || ''), icon: typeof item.icon === 'string' ? item.icon : '🎨',
    pinned: Boolean(item.pinned), createdAt: timestamp(item.createdAt), updatedAt: timestamp(item.updatedAt),
  }),
});
const dataDir = () => { const dir = path.join(store.dir(), 'data'); fs.mkdirSync(dir, { recursive: true }); return dir; };
const scenePath = (id: string) => path.join(dataDir(), `${id}.excalidraw`);
const thumbPath = (id: string) => path.join(dataDir(), `${id}.thumb.svg`);
/** A staging file next to `file`, unique to one write. */
const tempBeside = (file: string) => `${file}.${newId()}.tmp`;

/**
 * Load the index. Scene files no canvas lists are left alone: an index that was
 * lost, repaired or rewritten would make real drawings look orphaned.
 */
export function initCanvasStore(): void {
  store.init();
}

export const getAllCanvases = store.all;
export const togglePinCanvas = store.togglePin;

export function createCanvas(data: { title?: string; icon?: string }): Canvas {
  const now = Date.now();
  // No scene file until the first save: a missing scene opens empty, and a half-written one would not open.
  return store.add({ id: newId(), title: data.title || 'Untitled Canvas', icon: data.icon || '🎨', pinned: false, createdAt: now, updatedAt: now });
}

export function updateCanvas(id: string, data: Partial<Pick<Canvas, 'title' | 'icon' | 'pinned'>>): Canvas | null {
  return store.change(id, (c) => {
    if (data.title !== undefined) c.title = data.title;
    if (data.icon !== undefined) c.icon = data.icon;
    if (data.pinned !== undefined) c.pinned = Boolean(data.pinned);
  });
}

export function deleteCanvas(id: string): boolean {
  if (!store.remove(id)) return false;
  fsp.unlink(scenePath(id)).catch(() => {});
  fsp.unlink(thumbPath(id)).catch(() => {});
  return true;
}

/** Copies the scene (and thumbnail) first, then lists the copy: it never opens blank or half-written. */
export async function duplicateCanvas(id: string): Promise<Canvas | null> {
  const original = store.get(id);
  if (!original) return null;
  const copy = copyOf(original, 'title');
  const temp = tempBeside(scenePath(copy.id));
  try {
    await fsp.copyFile(scenePath(id), temp);
    await fsp.rename(temp, scenePath(copy.id));
  } catch (error: any) {
    await fsp.unlink(temp).catch(() => {});
    // No scene yet is an empty drawing; any other failure must not become a blank copy.
    if (error?.code !== 'ENOENT') throw error;
  }
  await fsp.copyFile(thumbPath(id), thumbPath(copy.id)).catch(() => {});
  try {
    return store.add(copy);
  } catch (error) {
    // Not listed (the index refused the change): its files would only look orphaned.
    await Promise.all([fsp.unlink(scenePath(copy.id)), fsp.unlink(thumbPath(copy.id))].map((p) => p.catch(() => {})));
    throw error;
  }
}

/** A canvas's scene; empty only when it has none yet. A scene that cannot be read throws rather than open as blank and be saved over. */
export function getScene(id: string): CanvasScene {
  let raw: string;
  try {
    raw = fs.readFileSync(scenePath(id), 'utf-8');
  } catch (error: any) {
    if (error?.code === 'ENOENT') return JSON.parse(EMPTY_SCENE);
    console.error(`Failed to load scene for canvas ${id}:`, error);
    throw error;
  }
  const parsed = JSON.parse(raw);
  // Anything without an element list is not a scene we understand: opening it blank would let it be saved over.
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.elements)) throw new Error(`Scene for canvas ${id} is not a drawing`);
  const object = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {});
  return { elements: parsed.elements, appState: object(parsed.appState), files: object(parsed.files) };
}

// One write at a time per canvas, in call order: a late autosave must not land after the final save.
const sceneWrites = new Map<string, Promise<unknown>>();

/** The scene once writes already asked for have landed: reopening right after a save shows that save. */
export async function readScene(id: string): Promise<CanvasScene> {
  await sceneWrites.get(id)?.catch(() => {});
  return getScene(id);
}

/** Saving a scene also marks the canvas as updated. */
export function saveScene(id: string, scene: CanvasScene): Promise<void> {
  const previous = sceneWrites.get(id) || Promise.resolve();
  const write = previous.catch(() => {}).then(async () => {
    // Index first: a scene is written only for a canvas the index records.
    if (!store.change(id, () => {})) throw new Error(`Canvas not found: ${id}`);
    // Written whole beside the scene, then renamed over it: a failed write leaves the last good drawing.
    const file = scenePath(id);
    const temp = tempBeside(file);
    try {
      await fsp.writeFile(temp, JSON.stringify(scene), 'utf-8');
      await fsp.rename(temp, file);
    } catch (error) {
      await fsp.unlink(temp).catch(() => {});
      throw error;
    }
  }).catch((error) => {
    console.error(`Failed to save scene for canvas ${id}:`, error);
    throw error;
  });
  sceneWrites.set(id, write);
  void write.finally(() => { if (sceneWrites.get(id) === write) sceneWrites.delete(id); }).catch(() => {});
  return write;
}

export async function saveThumbnail(id: string, svg: string): Promise<void> {
  try { await fsp.writeFile(thumbPath(id), svg, 'utf-8'); } catch (error) { console.error(`Failed to save thumbnail for canvas ${id}:`, error); }
}

export function getThumbnail(id: string): string | null {
  try { return fs.readFileSync(thumbPath(id), 'utf-8'); } catch { return null; }
}

/** Export in Excalidraw's file format (with its type/version/source header) so excalidraw.com opens it. */
export async function exportCanvas(id: string, _format: 'json', parent?: BrowserWindow): Promise<boolean> {
  const canvas = store.get(id);
  if (!canvas) return false;
  const { elements, appState, files } = await readScene(id);
  const file = await saveDialog(parent, { title: 'Export Canvas', defaultPath: `${fileSafe(canvas.title)}.json`, filters: [{ name: 'Excalidraw JSON', extensions: ['json'] }] });
  if (!file) return false;
  fs.writeFileSync(file, JSON.stringify({ type: 'excalidraw', version: 2, source: 'https://github.com/allgemeiner-intellekt/Griff', elements, appState, files }, null, 2), 'utf-8');
  return true;
}

export const getCanvasLibDir = () => path.join(app.getPath('userData'), 'canvas-lib');
export const isCanvasLibInstalled = () => fs.existsSync(path.join(getCanvasLibDir(), 'excalidraw-bundle.js'));
