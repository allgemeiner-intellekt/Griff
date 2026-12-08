/** LLM provider, credentials and model configuration. */
import React, { useState } from 'react';
import { Brain, Eye, EyeOff } from 'lucide-react';
import { OPENAI_MODELS, DEFAULT_OPENAI_MODEL } from '../../../shared/ai-models';
import type { AISettings } from '../../types/electron';
import { useI18n } from '../i18n';
import { Checkbox, Panel, SettingsRow, Switch, useSettings } from './ui';

const LABEL = 'text-[0.75rem] text-[var(--text-muted)] mb-1 block';
const NOTE = 'text-[0.625rem] text-[var(--text-subtle)] mt-1';
const dimmed = (off: boolean) => (off ? 'opacity-65 pointer-events-none select-none' : '');

const SecretInput: React.FC<{ value: string; placeholder: string; onChange: (value: string) => void; iconClass: string }> = ({ value, placeholder, onChange, iconClass }) => {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input type={shown ? 'text' : 'password'} value={value} onChange={(e) => onChange(e.target.value.trim())} placeholder={placeholder} className="sc-input pr-9" />
      <button onClick={() => setShown(!shown)} className={`absolute right-2 top-1/2 -translate-y-1/2 ${iconClass}`}>
        {shown ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
      </button>
    </div>
  );
};

const AITab: React.FC = () => {
  const { t } = useI18n();
  const [settings, patch] = useSettings();
  const [saved, setSaved] = useState(false);
  if (!settings) return <div className="p-5">{t('settings.ai.loading')}</div>;
  const ai = settings.ai;
  const updateAI = async (changes: Partial<AISettings>) => {
    await patch({ ai: { ...ai, ...changes } });
    setSaved(true);
    setTimeout(() => setSaved(false), 1600);
  };
  const models = ai.provider === 'openai-compatible'
    ? (ai.openaiCompatibleModel ? [{ id: `openai-compatible-${ai.openaiCompatibleModel}`, label: ai.openaiCompatibleModel }] : [])
    : [...OPENAI_MODELS, ...(OPENAI_MODELS.some((m) => m.id === ai.defaultModel) ? [] : [{ id: ai.defaultModel, label: ai.defaultModel.replace(/^openai-/, '') }])];
  const providers = [
    { id: 'openai' as const, key: 'openai' },
    { id: 'openai-compatible' as const, key: 'openaiCompatible' },
  ];

  return (
    <Panel>
      <SettingsRow icon={<Brain className="w-4 h-4" />} title={t('settings.ai.enableAI.title')} description={t('settings.ai.enableAI.description')}>
        <div className="flex items-center gap-2">
          <Switch on={ai.enabled} onToggle={() => updateAI({ enabled: !ai.enabled })} />
          {saved && <span className="text-[0.75rem] text-green-400">{t('settings.ai.saved')}</span>}
        </div>
      </SettingsRow>

      <div className={dimmed(!ai.enabled)}>
        <div className="grid grid-cols-1">
          <div className="px-4 py-3.5 md:px-5 space-y-3 self-start ">
            <div className="flex items-center justify-between gap-3 pb-1">
              <div>
                <h3 className="text-[0.8125rem] font-semibold text-[var(--text-primary)]">{t('settings.ai.llm.enableLLM.title')}</h3>
                <p className="text-[0.75rem] text-[var(--text-muted)] mt-0.5 leading-snug">{t('settings.ai.llm.enableLLM.description')}</p>
              </div>
              <Switch on={ai.llmEnabled !== false} onToggle={() => updateAI({ llmEnabled: ai.llmEnabled === false })} label={t('settings.ai.llm.enableLLM.title')} />
            </div>

            <div className={dimmed(ai.llmEnabled === false)}>
              <div>
                <h3 className="text-[0.8125rem] font-semibold text-[var(--text-primary)]">{t('settings.ai.llm.modelSelection.title')}</h3>
                <p className="text-[0.75rem] text-[var(--text-muted)] mt-0.5 leading-snug">{t('settings.ai.llm.modelSelection.description')}</p>
              </div>

              {ai.provider === 'openai' && (
                <div>
                  <label className="text-[0.75rem] text-[var(--text-secondary)] mb-1 block">{t('settings.ai.apiKeys.openai.label')}</label>
                  <SecretInput value={ai.openaiApiKey} placeholder={t('settings.ai.apiKeys.openai.placeholder')} onChange={(openaiApiKey) => updateAI({ openaiApiKey })}
                    iconClass="text-[var(--text-muted)] hover:text-[var(--text-secondary)]" />
                </div>
              )}
              <div>
                <label className="text-[0.75rem] text-[var(--text-secondary)] mb-1 block">{t('settings.ai.llm.provider.label')}</label>
                <div className="grid grid-cols-2 gap-2">
                  {providers.map((p) => (
                    <button key={p.id}
                      onClick={() => updateAI({ provider: p.id, defaultModel: p.id === 'openai' ? DEFAULT_OPENAI_MODEL : (ai.openaiCompatibleModel ? `openai-compatible-${ai.openaiCompatibleModel}` : '') })}
                      className={`rounded-md border px-2 py-2 text-left transition-colors ${ai.provider === p.id
                        ? 'bg-[var(--launcher-card-selected-bg)] border-[var(--launcher-card-selected-border)] text-[var(--text-primary)]'
                        : 'bg-[var(--ui-segment-bg)] border-[var(--ui-divider)] text-[var(--text-muted)] hover:bg-[var(--ui-segment-bg)]'}`}>
                      <div className="text-xs font-medium leading-tight">{t(`settings.ai.llm.provider.${p.key}`)}</div>
                      <div className="text-[0.625rem] text-[var(--text-subtle)] mt-0.5 leading-tight">{t(`settings.ai.llm.providerDescriptions.${p.key}`)}</div>
                    </button>
                  ))}
                </div>
              </div>

              {ai.provider === 'openai-compatible' && (
                <div className="space-y-3">
                  <div>
                    <label className={LABEL}>{t('settings.ai.llm.openaiCompatible.baseUrl.label')}</label>
                    <input type="text" value={ai.openaiCompatibleBaseUrl} onChange={(e) => updateAI({ openaiCompatibleBaseUrl: e.target.value.trim() })}
                      placeholder="https://api.openrouter.ai/v1" className="sc-input" />
                    <p className={NOTE}>{t('settings.ai.llm.openaiCompatible.baseUrl.hint')}</p>
                    <Checkbox checked={ai.openaiCompatibleAppendV1 !== false} onChange={(openaiCompatibleAppendV1) => updateAI({ openaiCompatibleAppendV1 })}
                      className="inline-flex items-center gap-2 text-[0.6875rem] text-[var(--text-muted)] mt-1.5">
                      <span>{t('settings.ai.llm.openaiCompatible.baseUrl.appendV1')}</span>
                    </Checkbox>
                  </div>
                  <div>
                    <label className={LABEL}>{t('settings.ai.llm.openaiCompatible.apiKey.label')}</label>
                    <SecretInput value={ai.openaiCompatibleApiKey} placeholder="sk-..." onChange={(openaiCompatibleApiKey) => updateAI({ openaiCompatibleApiKey })}
                      iconClass="text-[var(--text-subtle)] hover:text-[var(--text-muted)]" />
                  </div>
                  <div>
                    <label className={LABEL}>{t('settings.ai.llm.openaiCompatible.modelName.label')}</label>
                    <input type="text" value={ai.openaiCompatibleModel} placeholder="anthropic/claude-3.5-sonnet" className="sc-input" onChange={(e) => {
                      const name = e.target.value.trim();
                      void updateAI({ openaiCompatibleModel: name, defaultModel: name ? `openai-compatible-${name}` : '' });
                    }} />
                    <p className={NOTE}>{t('settings.ai.llm.openaiCompatible.modelName.hint')}</p>
                  </div>
                </div>
              )}

              <div className="mt-2">
                <label className={LABEL}>{t('settings.ai.llm.defaultModel.label')}</label>
                <select value={ai.defaultModel} onChange={(e) => updateAI({ defaultModel: e.target.value })} className="sc-select">
                  {ai.provider !== 'openai' && <option value="">{t('settings.ai.llm.defaultModel.auto')}</option>}
                  {models.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
                </select>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Panel>
  );
};

export default AITab;
