/**
 * Menu bar (tray) icon.
 *
 * The icon is a dedicated template image drawn on the 18 pt grid and generated
 * by scripts/generate-brand-assets.mjs. It is loaded from exactly one place:
 * the app's Resources directory when packaged, brand/generated/ in a
 * development checkout. electron-builder copies it there via extraResources.
 * The "Template" suffix makes macOS tint it for light and dark menu bars and
 * pick up the @2x sibling.
 *
 * A missing or unreadable image is an error: no tray is created and nothing
 * else is substituted for it.
 */

import * as path from 'path';
import type { MenuItemConstructorOptions, NativeImage } from 'electron';

export const TRAY_TEMPLATE_FILE = 'griffTrayTemplate.png';

export interface AppIconElectron {
  app: { isPackaged: boolean; getAppPath(): string };
  nativeImage: { createFromPath(file: string): NativeImage };
  Tray: new (image: NativeImage) => AppTray;
  Menu: { buildFromTemplate(template: MenuItemConstructorOptions[]): unknown };
}

export interface AppTray {
  setToolTip(text: string): void;
  setContextMenu(menu: any): void;
  destroy(): void;
}

export function trayTemplatePath(app: AppIconElectron['app'], resourcesPath: string): string {
  return app.isPackaged
    ? path.join(resourcesPath, TRAY_TEMPLATE_FILE)
    : path.join(app.getAppPath(), 'brand', 'generated', TRAY_TEMPLATE_FILE);
}

export function loadTrayTemplate(electron: AppIconElectron, resourcesPath: string): NativeImage {
  const file = trayTemplatePath(electron.app, resourcesPath);
  const image = electron.nativeImage.createFromPath(file);
  // Electron loads the @2x sibling into the same image; require both scales so
  // a missing file is an error rather than a silently upscaled or downscaled icon.
  const scales = image.isEmpty() ? [] : image.getScaleFactors();
  if (!scales.includes(1) || !scales.includes(2)) {
    throw new Error(`Menu bar icon is missing or unreadable: ${file} (loaded scales: ${scales.join(', ') || 'none'})`);
  }
  image.setTemplateImage(true);
  return image;
}

export interface CreateAppTrayOptions {
  electron: AppIconElectron;
  resourcesPath: string;
  platform: NodeJS.Platform;
  /** The "Show menu bar icon" setting; only macOS offers the toggle. */
  showMenuBarIcon: boolean;
  onOpen(): void;
  onQuit(): void;
}

/**
 * Create the menu bar icon, or return null when the user turned it off.
 * Throws when the icon image cannot be loaded.
 */
export function createAppTray(options: CreateAppTrayOptions): AppTray | null {
  const { electron } = options;
  if (options.platform === 'darwin' && !options.showMenuBarIcon) return null;
  const tray = new electron.Tray(loadTrayTemplate(electron, options.resourcesPath));
  tray.setToolTip('Griff');
  tray.setContextMenu(
    electron.Menu.buildFromTemplate([
      { label: 'Open Griff', click: () => options.onOpen() },
      { type: 'separator' },
      { label: 'Quit Griff', click: () => options.onQuit() },
    ])
  );
  return tray;
}
