/** Settings window: General, AI, Extensions, and Advanced tabs. */
import React, { useEffect, useState } from 'react';
import { Settings, Puzzle, Brain, SlidersHorizontal } from 'lucide-react';
import { GriffMark } from './brand/GriffMark';
import GeneralTab from './settings/GeneralTab';
import AITab from './settings/AITab';
import ExtensionsTab from './settings/ExtensionsTab';
import AdvancedTab from './settings/AdvancedTab';
import type { AppSettings } from '../types/electron';
import { applyAppFontSize, getDefaultAppFontSize } from './utils/font-size';
import { applyBaseColor } from './utils/base-color';
import { applyUiStyle } from './utils/ui-style';
import { useI18n } from './i18n';

const TABS = [
  { id: 'general', icon: <Settings className="w-4 h-4" />, Body: GeneralTab },
  { id: 'ai', icon: <Brain className="w-4 h-4" />, Body: AITab },
  { id: 'extensions', icon: <Puzzle className="w-4 h-4" />, Body: ExtensionsTab },
  { id: 'advanced', icon: <SlidersHorizontal className="w-4 h-4" />, Body: AdvancedTab },
] as const;
type Tab = typeof TABS[number]['id'];
const toTab = (value: unknown): Tab | undefined => TABS.find((tab) => tab.id === value)?.id;

const applyAppearance = (settings: Partial<AppSettings>) => {
  applyAppFontSize(settings.fontSize || getDefaultAppFontSize());
  applyUiStyle(settings.uiStyle || 'default');
  if (settings.baseColor !== undefined) applyBaseColor(settings.baseColor || '#101113');
};

const SettingsApp: React.FC = () => {
  const { t } = useI18n();
  // Opened as #/settings?tab=<id>; later navigation arrives as { tab }.
  const [activeTab, setActiveTab] = useState<Tab>(() => toTab(new URLSearchParams(window.location.hash.split('?')[1] || '').get('tab')) || 'general');
  useEffect(() => {
    const offTab = window.electron.onSettingsTabChanged((payload) => {
      const tab = toTab(typeof payload === 'string' ? payload : payload?.tab);
      if (tab) setActiveTab(tab);
    });
    window.electron.getSettings().then(applyAppearance, () => applyAppearance({}));
    const offSettings = window.electron.onSettingsUpdated(applyAppearance);
    return () => { offTab(); offSettings(); };
  }, []);
  const Body = TABS.find((tab) => tab.id === activeTab)!.Body;

  return (
    <div className="h-screen glass-effect text-white select-none flex flex-col">
      <div className="h-10 drag-region" />
      <div className="px-5 pb-2.5 border-b border-[var(--ui-divider)]">
        <div className="relative flex items-center justify-center">
          <div className="absolute left-0 text-[12px] font-semibold text-[var(--text-primary)] flex items-center gap-1.5">
            <GriffMark className="w-3.5 h-3.5 object-contain" />
            {t('settings.title')}
          </div>
          <div className="inline-flex items-stretch overflow-hidden rounded-md border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)]">
            {TABS.map((tab, index) => (
              <button key={tab.id} onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] transition-colors ${index ? 'border-l border-[var(--ui-divider)]' : ''} ${activeTab === tab.id
                  ? 'bg-[var(--ui-segment-active-bg)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--ui-segment-hover-bg)]'}`}>
                {tab.icon}
                <span>{t(`settings.tabs.${tab.id}`)}</span>
              </button>
            ))}
          </div>
        </div>
      </div>
      {activeTab === 'extensions' ? (
        <div className="flex-1 min-h-0 overflow-hidden"><div className="h-full min-h-0 flex flex-col"><Body /></div></div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar"><div className="p-5"><Body /></div></div>
      )}
    </div>
  );
};

export default SettingsApp;
