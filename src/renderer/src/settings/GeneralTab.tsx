import React, { useEffect, useState } from 'react';
import { Keyboard, Info, Type, Sun, Moon, SunMoon, Sparkles, Image, Trash2, SlidersHorizontal, ChevronDown, ChevronUp, Power, PanelTop } from 'lucide-react';
import HotkeyRecorder from './HotkeyRecorder';
import type { AppSettings } from '../../types/electron';
import { applyAppFontSize, getDefaultAppFontSize } from '../utils/font-size';
import { getThemePreference, onThemeChange, setThemePreference as applyThemePreference, type ThemePreference } from '../utils/theme';
import { applyUiStyle, normalizeUiStyle } from '../utils/ui-style';
import { useI18n } from '../i18n';
import { BUTTON, BUTTON_QUIET, Checkbox, fileName, Panel, Segmented, SettingsRow, useSettings } from './ui';

type BackgroundPercentField = 'launcherBackgroundImageBlurPercent' | 'launcherBackgroundImageOpacityPercent';
const BACKGROUND_DEFAULTS: Record<BackgroundPercentField, number> = { launcherBackgroundImageBlurPercent: 25, launcherBackgroundImageOpacityPercent: 45 };
const FONT_SIZES: Array<NonNullable<AppSettings['fontSize']>> = ['extra-small', 'small', 'medium', 'large', 'extra-large'];
const percent = (value: number, fallback: number) => (Number.isFinite(Number(value)) ? Math.max(0, Math.min(100, Math.round(Number(value)))) : fallback);

const GeneralTab: React.FC = () => {
  const { t } = useI18n();
  const [settings, patch, setSettings] = useSettings((loaded) => applyAppFontSize(loaded.fontSize || getDefaultAppFontSize()));
  const [shortcutStatus, setShortcutStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [theme, setTheme] = useState<ThemePreference>(() => getThemePreference());
  const [backgroundBusy, setBackgroundBusy] = useState(false);
  const [backgroundControlsOpen, setBackgroundControlsOpen] = useState(false);
  useEffect(() => onThemeChange(({ preference }) => setTheme(preference)), []);

  if (!settings) return <div className="p-6 text-[var(--text-muted)] text-[0.75rem]">{t('settings.general.loading')}</div>;

  const changeShortcut = async (shortcut: string) => {
    if (!shortcut) return;
    setShortcutStatus('idle');
    const ok = await window.electron.updateGlobalShortcut(shortcut);
    if (ok) setSettings((prev) => prev && { ...prev, globalShortcut: shortcut });
    setShortcutStatus(ok ? 'success' : 'error');
    setTimeout(() => setShortcutStatus('idle'), ok ? 2000 : 3000);
  };
  const setOpenAtLogin = async (enabled: boolean) => {
    if ((settings.openAtLogin ?? false) === enabled) return;
    const ok = await window.electron.setOpenAtLogin(enabled).catch(() => false);
    if (ok) setSettings((prev) => prev && { ...prev, openAtLogin: enabled });
  };
  const setFontSize = (fontSize: NonNullable<AppSettings['fontSize']>) => {
    applyAppFontSize(fontSize);
    void patch({ fontSize }).then((saved) => { if (!saved) applyAppFontSize(settings.fontSize || getDefaultAppFontSize()); });
  };
  const setUiStyle = (uiStyle: AppSettings['uiStyle']) => {
    applyUiStyle(uiStyle);
    void patch({ uiStyle }).then((saved) => { if (!saved) applyUiStyle(normalizeUiStyle(settings.uiStyle)); });
  };
  const withBackgroundBusy = async (run: () => Promise<unknown>) => {
    if (backgroundBusy) return;
    setBackgroundBusy(true);
    try { await run(); } finally { setBackgroundBusy(false); }
  };

  const backgroundName = fileName(settings.launcherBackgroundImagePath);
  const blur = percent(settings.launcherBackgroundImageBlurPercent, BACKGROUND_DEFAULTS.launcherBackgroundImageBlurPercent);
  const opacity = percent(settings.launcherBackgroundImageOpacityPercent, BACKGROUND_DEFAULTS.launcherBackgroundImageOpacityPercent);
  const slider = (field: BackgroundPercentField, label: string, value: number) => (
    <div className="grid grid-cols-[56px_minmax(0,1fr)_42px] items-center gap-2">
      <span className="text-[0.72rem] font-medium text-[var(--text-secondary)]">{label}</span>
      <input type="range" min="0" max="100" step="1" value={value} className="w-full" style={{ accentColor: 'var(--accent-color)' }}
        onChange={(e) => { const next = percent(Number(e.target.value), BACKGROUND_DEFAULTS[field]); if (next !== value) void patch({ [field]: next }); }} />
      <span className="text-right text-[0.72rem] font-semibold text-[var(--text-muted)]">{value}%</span>
    </div>
  );

  return (
    <Panel title={t('settings.general.title')}>
      <SettingsRow icon={<Keyboard className="w-4 h-4" />} title={t('settings.general.launcherShortcut.title')} description={t('settings.general.launcherShortcut.description')}>
        <div className="flex flex-wrap items-center gap-4">
          <HotkeyRecorder value={settings.globalShortcut} onChange={changeShortcut} large />
          {shortcutStatus === 'success' && <span className="text-[0.75rem] text-green-400">{t('settings.general.launcherShortcut.updated')}</span>}
          {shortcutStatus === 'error' && <span className="text-[0.75rem] text-red-400">{t('settings.general.launcherShortcut.failed')}</span>}
        </div>
      </SettingsRow>

      <SettingsRow icon={<Power className="w-4 h-4" />} title={t('settings.general.startAtLogin.title')} description={t('settings.general.startAtLogin.description')}>
        <Checkbox checked={settings.openAtLogin ?? false} onChange={(on) => void setOpenAtLogin(on)} className="inline-flex items-center gap-2.5 cursor-pointer">
          <span className="text-[0.75rem] text-[var(--text-secondary)]">{t(`settings.general.startAtLogin.${settings.openAtLogin ? 'enabled' : 'disabled'}`)}</span>
        </Checkbox>
      </SettingsRow>

      <SettingsRow icon={<Type className="w-4 h-4" />} title={t('settings.general.fontSize.title')} description={t('settings.general.fontSize.description')}>
        <Segmented value={settings.fontSize || getDefaultAppFontSize()} onChange={setFontSize}
          options={FONT_SIZES.map((id) => ({ id, label: t(`settings.general.fontSize.${id}`) }))} />
      </SettingsRow>

      <SettingsRow icon={<SunMoon className="w-4 h-4" />} title={t('settings.general.appearance.title')} description={t('settings.general.appearance.description')}>
        <Segmented<ThemePreference> value={theme} onChange={(next) => { setTheme(next); applyThemePreference(next); }} options={[
          { id: 'light', label: t('settings.general.appearance.light'), icon: <Sun className="w-3.5 h-3.5" /> },
          { id: 'system', label: t('settings.general.appearance.system'), icon: <SunMoon className="w-3.5 h-3.5" /> },
          { id: 'dark', label: t('settings.general.appearance.dark'), icon: <Moon className="w-3.5 h-3.5" /> },
        ]} />
      </SettingsRow>

      <SettingsRow icon={<Sparkles className="w-4 h-4" />} title={t('settings.general.visualStyle.title')} description={t('settings.general.visualStyle.description')}>
        <Segmented value={normalizeUiStyle(settings.uiStyle)} onChange={setUiStyle}
          options={(['default', 'glassy'] as const).map((id) => ({ id, label: t(`settings.general.visualStyle.${id}`) }))} />
      </SettingsRow>

      <SettingsRow icon={<PanelTop className="w-4 h-4" />} title={t('settings.general.launcherMode.title')} description={t('settings.general.launcherMode.description')}>
        <Segmented value={settings.launcherViewMode || 'expanded'} onChange={(launcherViewMode) => void patch({ launcherViewMode })}
          options={(['expanded', 'compact'] as const).map((id) => ({ id, label: t(`settings.general.launcherMode.${id}`) }))} />
      </SettingsRow>

      <SettingsRow icon={<Image className="w-4 h-4" />} title={t('settings.general.background.title')} description={t('settings.general.background.description')}>
        <div className="w-full flex flex-col items-start gap-3">
          {!backgroundName && <p className="text-[0.75rem] text-[var(--text-subtle)]">{t('settings.general.background.empty')}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={backgroundBusy} className={BUTTON} onClick={() => void withBackgroundBusy(async () => {
              const picked = await window.electron.pickLauncherBackgroundImage();
              if (picked) await patch({ launcherBackgroundImagePath: picked });
            })}>
              <Image className="w-3.5 h-3.5" />
              {t(`settings.general.background.${backgroundName ? 'change' : 'choose'}`)}
            </button>
            {backgroundName && (
              <button type="button" disabled={backgroundBusy} className={BUTTON_QUIET} onClick={() => void withBackgroundBusy(async () => {
                await patch({ launcherBackgroundImagePath: '' });
                setBackgroundControlsOpen(false);
              })}>
                <Trash2 className="w-3.5 h-3.5" />
                {t('settings.general.background.remove')}
              </button>
            )}
          </div>
          {backgroundName && (
            <>
              <p className="max-w-full truncate text-[0.75rem] font-semibold text-[var(--text-muted)]">{backgroundName}</p>
              <div className="w-full max-w-[420px]">
                <button type="button" onClick={() => setBackgroundControlsOpen((open) => !open)}
                  className="inline-flex items-center gap-1.5 text-[0.75rem] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors">
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  {t('settings.general.background.appearance')}
                  <span className="text-[var(--text-subtle)]">{t('settings.general.background.summary', { blur, opacity })}</span>
                  {backgroundControlsOpen ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
                {backgroundControlsOpen && (
                  <div className="mt-2 space-y-2 rounded-lg border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] px-3 py-2.5">
                    {slider('launcherBackgroundImageBlurPercent', t('settings.general.background.blur'), blur)}
                    {slider('launcherBackgroundImageOpacityPercent', t('settings.general.background.opacity'), opacity)}
                  </div>
                )}
              </div>
            </>
          )}
          <Checkbox checked={settings.launcherBackgroundImageEverywhere ?? false} disabled={!backgroundName}
            onChange={(launcherBackgroundImageEverywhere) => void patch({ launcherBackgroundImageEverywhere })}
            className="inline-flex items-center gap-2.5 text-[0.75rem] text-[var(--text-secondary)] cursor-pointer">
            {t('settings.general.background.useEverywhere')}
          </Checkbox>
        </div>
      </SettingsRow>

      <SettingsRow icon={<Info className="w-4 h-4" />} title={t('settings.general.about.title')} description={t('settings.general.about.description')} withBorder={false}>
        <p className="text-[0.8125rem] font-semibold text-[var(--text-primary)] leading-snug">{t('settings.general.about.version', { version: __APP_VERSION__ })}</p>
      </SettingsRow>
    </Panel>
  );
};

export default GeneralTab;
