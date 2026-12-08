/** Font size, UI style and base color from settings, kept in sync in every window. */
import { useEffect } from 'react';
import type { AppSettings } from '../../types/electron';
import { applyAppFontSize } from './font-size';
import { applyBaseColor } from './base-color';
import { applyUiStyle } from './ui-style';

export function applyAppearance(settings: Partial<AppSettings>): void {
  applyAppFontSize(settings.fontSize);
  applyUiStyle(settings.uiStyle || 'default');
  // Unknown (settings unreadable): keep the stylesheet's default.
  if (settings.baseColor !== undefined) applyBaseColor(settings.baseColor || '#101113');
}

export function useAppearance(): void {
  useEffect(() => {
    let disposed = false;
    window.electron.getSettings().then((s) => !disposed && applyAppearance(s), () => !disposed && applyAppearance({}));
    const off = window.electron.onSettingsUpdated?.(applyAppearance);
    return () => { disposed = true; off?.(); };
  }, []);
}
