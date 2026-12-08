// Native liquid glass (electron-liquid-glass) and NSWindow animation tweaks.
import type { BrowserWindow } from 'electron';
import { loadSettings } from './settings-store';
import { getNativeHelpersAddon } from './native-binary';

const isMac = process.platform === 'darwin';
const appliedWindowIds = new Set<number>();
let glassApi: any | null | undefined;

function liquidGlass(): any | null {
  if (glassApi === undefined) {
    try {
      glassApi = isMac ? require('electron-liquid-glass') : null;
    } catch (error) {
      glassApi = null;
      console.warn('[LiquidGlass] Failed to load electron-liquid-glass, using CSS fallback only:', error);
    }
  }
  return glassApi;
}

export function isGlassyUiStyleEnabled(): boolean {
  try {
    return String(loadSettings().uiStyle || '').trim().toLowerCase() === 'glassy';
  } catch {
    return false;
  }
}

export const shouldUseNativeLiquidGlass = () => isMac && isGlassyUiStyleEnabled() && !!liquidGlass();
export const hasLiquidGlassApi = () => !!liquidGlass();

export function syncNativeLiquidGlassClass(win: BrowserWindow, enabled: boolean): void {
  if (win.isDestroyed() || win.webContents.isDestroyed()) return;
  win.webContents.executeJavaScript(
    `for (const el of [document.documentElement, document.body]) el?.classList.toggle('sc-native-liquid-glass', ${enabled});`,
    true,
  ).catch(() => {});
}

/**
 * macOS Tahoe added a fade/scale appear animation for panel-style windows,
 * which makes the launcher feel sluggish; the addon sets animationBehavior to None.
 */
export function disableWindowAnimation(win: BrowserWindow): void {
  if (!isMac || win.isDestroyed()) return;
  try {
    getNativeHelpersAddon()?.setWindowAnimationBehaviorNone?.(win.getNativeWindowHandle());
  } catch (error: any) {
    console.warn('[disableWindowAnimation] failed:', error?.message);
  }
}

function applyVibrancyFallback(win: BrowserWindow): void {
  try { win.setVibrancy('hud'); } catch {}
  try { (win as any).setVisualEffectState?.('active'); } catch {}
}

export interface GlassOptions {
  cornerRadius?: number;
  darkTint?: string;
  lightTint?: string;
  forceDarkTheme?: boolean;
  forceReapply?: boolean;
}

export function applyLiquidGlass(win: BrowserWindow | null, options: GlassOptions = {}): void {
  if (!isMac || !win || win.isDestroyed()) return;
  if (!isGlassyUiStyleEnabled()) return syncNativeLiquidGlassClass(win, false);
  const windowId = win.id;
  if (appliedWindowIds.has(windowId) && !options.forceReapply) return syncNativeLiquidGlassClass(win, true);
  const api = liquidGlass();
  if (typeof api?.addView !== 'function') {
    syncNativeLiquidGlassClass(win, false);
    return applyVibrancyFallback(win);
  }

  const apply = async () => {
    try {
      let dark = options.forceDarkTheme === true;
      if (!dark) {
        dark = await win.webContents.executeJavaScript(`(() => {
          try {
            const pref = String(localStorage.getItem('sc-theme-preference') || '').trim().toLowerCase();
            if (pref === 'dark' || pref === 'light') return pref === 'dark';
          } catch {}
          return document.documentElement.classList.contains('dark') || document.body.classList.contains('dark');
        })()`, true).then(Boolean, () => true);
      }
      const glassId = api.addView(win.getNativeWindowHandle(), {
        cornerRadius: options.cornerRadius ?? 16,
        opaque: false,
        // Follow the app theme, not just the macOS appearance.
        tintColor: dark ? options.darkTint || '#10131a42' : options.lightTint || '#f8fbff26',
      });
      if (typeof glassId === 'number' && glassId >= 0) {
        appliedWindowIds.add(windowId);
        syncNativeLiquidGlassClass(win, true);
        try { api.unstable_setSubdued?.(glassId, 0); } catch {}
      }
    } catch (error) {
      console.warn('[LiquidGlass] Failed to apply liquid glass to window:', error);
      applyVibrancyFallback(win);
    }
  };

  if (win.webContents.isLoadingMainFrame()) win.webContents.once('did-finish-load', () => void apply());
  else void apply();
  win.once('closed', () => appliedWindowIds.delete(windowId));
}
