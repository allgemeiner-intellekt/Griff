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

/** Load the index and remove scene and thumbnail files no canvas owns. */
export function initCanvasStore(): void {
  const ids = new Set(store.init().map((c) => c.id));
  // Only an index read whole says which scenes are orphans; a missing, unreadable
  // or repaired one would make real drawings look orphaned.
  if (!store.intact()) return;
  try {
    let cleaned = 0;
    for (const file of fs.readdirSync(dataDir())) {
      const id = file.match(/^(.+?)\.(?:excalidraw|thumb\.svg)$/)?.[1];
      if (id && !ids.has(id)) { fs.unlinkSync(path.join(dataDir(), file)); cleaned++; }
    }
    if (cleaned) console.log(`[Canvas] Cleaned up ${cleaned} orphaned file(s)`);
  } catch (error) {
    console.error('Failed to cleanup orphaned canvas files:', error);
  }
}

export const getAllCanvases = store.all;
export const togglePinCanvas = store.togglePin;

export function createCanvas(data: { title?: string; icon?: string }): Canvas {
  const now = Date.now();
  const canvas = store.add({ id: newId(), title: data.title || 'Untitled Canvas', icon: data.icon || '🎨', pinned: false, createdAt: now, updatedAt: now });
  fsp.writeFile(scenePath(canvas.id), EMPTY_SCENE, 'utf-8').catch((error) => console.error('Failed to create empty scene file:', error));
  return canvas;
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

export function duplicateCanvas(id: string): Canvas | null {
  const original = store.get(id);
  if (!original) return null;
  const copy = store.add(copyOf(original, 'title'));
  fsp.copyFile(scenePath(id), scenePath(copy.id)).catch((error) => {
    console.error('Failed to duplicate scene file:', error);
    fsp.writeFile(scenePath(copy.id), EMPTY_SCENE, 'utf-8').catch(() => {});
  });
  fsp.copyFile(thumbPath(id), thumbPath(copy.id)).catch(() => {});
  return copy;
}

export function getScene(id: string): CanvasScene {
  try {
    const parsed = JSON.parse(fs.readFileSync(scenePath(id), 'utf-8'));
    return { elements: Array.isArray(parsed.elements) ? parsed.elements : [], appState: parsed.appState || {}, files: parsed.files || {} };
  } catch (error: any) {
    if (error?.code !== 'ENOENT') console.error(`Failed to load scene for canvas ${id}:`, error);
    return JSON.parse(EMPTY_SCENE);
  }
}

/** Saving a scene also marks the canvas as updated. */
export async function saveScene(id: string, scene: CanvasScene): Promise<void> {
  try {
    await fsp.writeFile(scenePath(id), JSON.stringify(scene), 'utf-8');
    store.change(id, () => {});
  } catch (error) {
    console.error(`Failed to save scene for canvas ${id}:`, error);
    throw error;
  }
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
  const file = await saveDialog(parent, { title: 'Export Canvas', defaultPath: `${fileSafe(canvas.title)}.json`, filters: [{ name: 'Excalidraw JSON', extensions: ['json'] }] });
  if (!file) return false;
  const { elements, appState, files } = getScene(id);
  fs.writeFileSync(file, JSON.stringify({ type: 'excalidraw', version: 2, source: 'https://github.com/allgemeiner-intellekt/Griff', elements, appState, files }, null, 2), 'utf-8');
  return true;
}

export const getCanvasLibDir = () => path.join(app.getPath('userData'), 'canvas-lib');
export const isCanvasLibInstalled = () => fs.existsSync(path.join(getCanvasLibDir(), 'excalidraw-bundle.js'));
