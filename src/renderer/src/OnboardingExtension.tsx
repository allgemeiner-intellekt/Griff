/** First-run setup: welcome, features, launcher hotkey, permissions, and a final hotkey check. */
import React, { useEffect, useRef, useState } from 'react';
import { ArrowLeft, Bot, Calculator, Check, Clipboard, FileText, FolderOpen, Keyboard, Shield } from 'lucide-react';
import HotkeyRecorder from './settings/HotkeyRecorder';
import { useI18n } from './i18n';
import { GriffMark } from './brand/GriffMark';

type PermissionId = 'accessibility' | 'input-monitoring' | 'home-folder';
const STEP_KEYS = ['welcome', 'coreFeatures', 'hotkeySetup', 'permissions', 'finalCheck'];
const LAST = STEP_KEYS.length - 1;
const PRIVACY = 'x-apple.systempreferences:com.apple.preference.security?Privacy_';

const FEATURES = [
  { title: 'Clipboard', description: 'Search and paste history instantly.', icon: Clipboard },
  { title: 'Snippet', description: 'Store reusable text with quick triggers.', icon: FileText },
  { title: 'Global AI Prompt', description: 'Transform text from anywhere.', icon: Bot },
  { title: 'Unit Conversion', description: 'Convert values directly in launcher.', icon: Calculator },
];

const CAPS: Record<string, string> = { Command: '⌘', Control: '⌃', Alt: '⌥', Shift: '⇧', Space: 'Space', Return: 'Enter', Fn: 'fn' };
const toCaps = (shortcut: string) => String(shortcut || '').split('+').map((t) => t.trim()).filter(Boolean).map((t) => CAPS[t] || (t.length === 1 ? t.toUpperCase() : t));

const KeyCaps: React.FC<{ shortcut: string; inset?: boolean }> = ({ shortcut, inset }) => (
  <>
    {toCaps(shortcut || 'Alt+Space').map((cap) => (
      <span key={`${cap}-${shortcut}`} className={`inline-flex min-w-[38px] h-9 px-3 items-center justify-center rounded-lg border border-white/[0.14] bg-white/[0.12] text-white/95 text-sm font-medium${inset ? ' shadow-[inset_0_1px_0_rgba(255,255,255,0.20)]' : ''}`}>{cap}</span>
    ))}
  </>
);

const Badge: React.FC<{ tone: string; children: React.ReactNode }> = ({ tone, children }) => (
  <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] border ${tone}`}>{children}</span>
);

const OnboardingExtension: React.FC<{
  initialShortcut: string;
  requireWorkingShortcut?: boolean;
  onboardingHotkeyPresses?: number;
  onComplete: () => void;
  onClose: () => void;
}> = ({ initialShortcut, requireWorkingShortcut = false, onboardingHotkeyPresses = 0, onComplete, onClose }) => {
  const { t } = useI18n();
  const [step, setStep] = useState(0);
  const [shortcut, setShortcut] = useState(initialShortcut || 'Alt+Space');
  const [shortcutStatus, setShortcutStatus] = useState<'idle' | 'success' | 'error'>('idle');
  const [hasValidShortcut, setHasValidShortcut] = useState(!requireWorkingShortcut);
  // Per permission: granted, requested, loading, and a note to show.
  const [granted, setGranted] = useState<Record<string, boolean>>({});
  const [requested, setRequested] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [openAtLogin, setOpenAtLogin] = useState(true);
  const touched = useRef({ granted, requested });
  touched.current = { granted, requested };
  const hotkeyBaseline = useRef(0);

  const permissions: Array<{ id: PermissionId; title: string; description: string; url: string; icon: typeof Shield; tone: string; bg: string }> = [
    { id: 'home-folder', title: 'Home Folder', description: 'Required for file search.', url: `${PRIVACY}FilesAndFolders`, icon: FolderOpen, tone: 'text-blue-100', bg: 'bg-blue-500/22 border-blue-100/30' },
    { id: 'accessibility', title: 'Accessibility', description: 'Required for text selection, keyboard automation, and reliable typing into other apps.', url: `${PRIVACY}Accessibility`, icon: Shield, tone: 'text-rose-100', bg: 'bg-rose-500/22 border-rose-100/30' },
    { id: 'input-monitoring', title: t('onboarding.setup.permissions.inputMonitoringTitle'), description: t('onboarding.setup.permissions.inputMonitoringDescription'), url: `${PRIVACY}ListenEvent`, icon: Keyboard, tone: 'text-amber-100', bg: 'bg-amber-500/22 border-amber-100/30' },
  ];

  useEffect(() => setHasValidShortcut(!requireWorkingShortcut), [requireWorkingShortcut]);
  // Apply the default open-at-login choice when the hotkey step is first reached.
  useEffect(() => { if (step === 2) void window.electron.setOpenAtLogin(openAtLogin); }, [step === 2]);
  useEffect(() => { try { window.getSelection()?.removeAllRanges(); } catch {} }, [step]);

  // Re-check permissions on the permissions step and whenever the window regains focus (back from System Settings).
  useEffect(() => {
    if (step !== 3) return;
    const check = async () => {
      try {
        const statuses = await window.electron.checkOnboardingPermissions();
        // Input Monitoring only counts once the user has started that row here.
        const ids = Object.entries(statuses).filter(([id, ok]) => ok && (id !== 'input-monitoring' || touched.current.granted[id] || touched.current.requested[id])).map(([id]) => id);
        const mark = (prev: Record<string, boolean>) => ({ ...prev, ...Object.fromEntries(ids.map((id) => [id, true])) });
        setGranted(mark);
        setRequested(mark);
      } catch {}
    };
    void check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [step]);

  // On the last step, pressing the launcher hotkey finishes setup.
  useEffect(() => { if (step === LAST) hotkeyBaseline.current = onboardingHotkeyPresses; }, [step]);
  useEffect(() => { if (step === LAST && onboardingHotkeyPresses > hotkeyBaseline.current) onComplete(); }, [onboardingHotkeyPresses, step, onComplete]);

  const changeShortcut = async (next: string) => {
    setShortcutStatus('idle');
    setShortcut(next);
    const ok = Boolean(next) && await window.electron.updateGlobalShortcut(next);
    setHasValidShortcut(ok);
    if (!next) return;
    setShortcutStatus(ok ? 'success' : 'error');
    setTimeout(() => setShortcutStatus('idle'), ok ? 1600 : 2200);
  };

  const request = async (id: PermissionId, url: string) => {
    const note = (text: string) => setNotes((prev) => ({ ...prev, [id]: text }));
    // Onboarding mode keeps the window up while macOS permission dialogs take focus.
    const keepUp = () => window.electron.setLauncherMode('onboarding').catch(() => {});
    setLoading((prev) => ({ ...prev, [id]: true }));
    note('');
    try {
      await keepUp();
      const result = await window.electron.onboardingRequestPermission(id);
      if (result?.requested) setRequested((prev) => ({ ...prev, [id]: true }));
      if (result?.granted) setGranted((prev) => ({ ...prev, [id]: true }));
      else if (id === 'home-folder') {
        const error = String(result?.error || '').trim();
        if (error) note(error);
        else if (!result?.requested || result?.mode === 'manual' || result?.status === 'not-determined') note(t('onboarding.setup.permissionNotes.homeFolder'));
      }
      // Input Monitoring needs the user to add the app by hand in Privacy & Security.
      if (id === 'input-monitoring') {
        await keepUp();
        let opened = false;
        for (const candidate of [url, 'x-apple.systempreferences:com.apple.settings.PrivacySecurity.extension?Privacy_ListenEvent']) {
          if (!opened) opened = await window.electron.openUrl(candidate);
        }
        if (opened) note(t('onboarding.setup.permissionNotes.inputMonitoring'));
      }
    } finally {
      setLoading((prev) => ({ ...prev, [id]: false }));
      await keepUp();
    }
  };

  const stepTitles = STEP_KEYS.map((key) => t(`onboarding.setup.steps.${key}`));
  const canAdvance = step !== 2 || hasValidShortcut;
  const card = (bgVar: string, className: string, children: React.ReactNode, key?: string) => (
    <div key={key} className={className} style={{ background: `var(--onboarding-${bgVar}-bg)`, boxShadow: `var(--onboarding-${bgVar}-shadow)` }}>{children}</div>
  );

  return (
    <div className="w-full h-full onboarding-flow">
      <div className="glass-effect overflow-hidden h-full flex flex-col" style={{ background: 'var(--onboarding-shell-bg)', WebkitBackdropFilter: 'blur(50px) saturate(165%)', backdropFilter: 'blur(50px) saturate(165%)' }}>
        <div className="flex items-center gap-3 px-6 py-4 border-b border-white/[0.05]">
          <button onClick={onClose} className="text-white/30 hover:text-white/75 transition-colors p-0.5"><ArrowLeft className="w-4 h-4" /></button>
          <div className="flex-1 min-w-0">
            <div className="text-white/92 text-[15px] font-medium truncate">{stepTitles[step]}</div>
            <div className="text-white/38 text-xs">Step {step + 1} of {STEP_KEYS.length}</div>
          </div>
          <div className="w-[74px]" />
        </div>

        <div className="flex-1 overflow-hidden px-6 py-5" style={{ background: step === 0 ? 'var(--onboarding-content-bg-step0)' : 'var(--onboarding-content-bg-default)' }}>
          {step === 0 && (
            <div className="max-w-6xl mx-auto min-h-full flex items-center">
              <div className="grid grid-cols-1 lg:grid-cols-[430px_minmax(0,1fr)] gap-5 w-full items-center">
                {card('mark', 'relative w-full aspect-square rounded-3xl overflow-hidden border border-white/[0.10]', <GriffMark variant="large" alt="Griff logo" className="w-full h-full object-contain" />)}
                {card('panel', 'relative rounded-3xl border border-white/[0.10] p-5 lg:p-6 flex flex-col gap-4 lg:h-[430px] self-center', (
                  <>
                    <span className="inline-flex w-fit px-2.5 py-1 rounded-full border border-white/[0.12] bg-white/[0.06] text-[10px] tracking-[0.14em] uppercase text-white/82">Griff Setup</span>
                    <h2 className="text-white text-[26px] lg:text-[30px] leading-[1.1] font-semibold max-w-xl">{t('onboarding.setup.setupTitle')}</h2>
                    <p className="text-white/72 text-[15px] leading-relaxed max-w-xl">{t('onboarding.setup.setupDescription')}</p>
                    <div className="rounded-2xl border border-white/[0.07] bg-black/24 px-4 py-3">
                      <p className="text-white/88 text-sm mb-2">{t('onboarding.setup.summary.title')}</p>
                      <div className="text-white/72 text-sm space-y-1">
                        <p>{t('onboarding.setup.summary.hotkey')}</p>
                        <p>{t('onboarding.setup.summary.permissions')}</p>
                        <p>3. {t('onboarding.setup.setupSummary')}</p>
                      </div>
                    </div>
                  </>
                ))}
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="max-w-6xl mx-auto h-full">
              <div className="grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] gap-5 min-h-[460px]">
                <div className="p-2 flex items-center justify-center"><GriffMark variant="large" alt="Griff logo" className="w-full max-w-[240px] h-auto object-contain" /></div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {FEATURES.map(({ title, description, icon: Icon }) => card('feature-card', 'group rounded-2xl border border-white/[0.08] p-4 transition-all duration-200 hover:translate-y-[-1px] hover:border-white/[0.14] hover:bg-white/[0.09]', (
                    <>
                      <div className="w-8 h-8 rounded-lg border border-white/[0.14] bg-white/10 flex items-center justify-center mb-2.5"><Icon className="w-4 h-4 text-white/92" /></div>
                      <p className="text-white/92 text-sm font-medium mb-1">{title}</p>
                      <p className="text-white/60 text-xs leading-relaxed">{description}</p>
                    </>
                  ), title))}
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="min-h-full flex items-center justify-center">
              <div className="w-full max-w-3xl">
                {card('shortcut-card', 'rounded-2xl border border-white/[0.10] p-7', (
                  <>
                    <div className="flex items-center gap-2 mb-2">
                      <Keyboard className="w-4 h-4 text-rose-100" />
                      <p className="text-white/90 text-sm font-medium">Current Launcher Hotkey</p>
                    </div>
                    <p className="text-white/62 text-xs mb-5">Configure your launcher key below. You can add AI Prompt and Memory hotkeys later from Settings.</p>
                    <div className="flex flex-wrap items-center gap-2 mb-5"><KeyCaps shortcut={shortcut} inset /></div>
                    <div className="flex items-center gap-3 flex-wrap mb-2">
                      <HotkeyRecorder value={shortcut} onChange={changeShortcut} />
                      {shortcutStatus === 'success' && <span className="text-xs text-emerald-300">Hotkey updated</span>}
                      {shortcutStatus === 'error' && <span className="text-xs text-rose-300">Shortcut unavailable</span>}
                    </div>
                    <p className="text-white/52 text-xs mb-4">Click the hotkey field above to update your launcher shortcut.</p>
                    <label className="flex items-center gap-2.5 mb-4 cursor-pointer">
                      <input type="checkbox" checked={openAtLogin} className="settings-checkbox"
                        onChange={(e) => { setOpenAtLogin(e.target.checked); void window.electron.setOpenAtLogin(e.target.checked); }} />
                      <span className="text-white/86 text-xs font-medium">Start Griff at login</span>
                    </label>
                    <div className="rounded-xl border border-white/[0.07] bg-white/[0.05] p-3.5">
                      <div className="flex items-center justify-between gap-3 mb-1.5"><p className="text-white/86 text-xs font-medium">Replace Spotlight (Cmd + Space)</p></div>
                      <div className="text-white/55 text-xs space-y-1">
                        <p>Manual: System Settings → Keyboard → Keyboard Shortcuts → Spotlight → disable.</p>
                        <p>Then set the launcher hotkey above to Cmd + Space.</p>
                      </div>
                    </div>
                  </>
                ))}
                {requireWorkingShortcut && !hasValidShortcut && <p className="text-xs text-amber-200/92 mt-2">Your current launcher shortcut is unavailable. Set a working shortcut to continue.</p>}
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="min-h-full flex items-center justify-center">
              <div className="w-full max-w-6xl grid grid-cols-1 lg:grid-cols-[320px_minmax(0,1fr)] gap-5">
                {card('permission-side', 'rounded-3xl border border-white/[0.09] p-5', (
                  <>
                    <p className="text-white text-[20px] leading-tight font-semibold mb-2">Grant Access</p>
                    <p className="text-white/72 text-sm leading-relaxed mb-4">We now request each permission first, then jump to the exact Privacy & Security page so Griff appears where needed.</p>
                    <div className="space-y-2 text-xs text-white/70">
                      <p>1. Click each access row once</p>
                      <p>2. Enable Griff in System Settings</p>
                      <p>3. Return and continue setup</p>
                    </div>
                  </>
                ))}
                <div className="rounded-3xl border border-white/[0.09] bg-white/[0.05] p-4 space-y-3">
                  {permissions.map(({ id, title, description, url, icon: Icon, tone, bg }, index) => {
                    const done = Boolean(granted[id]);
                    const state = done ? 'done' : 'pending';
                    const noteLine = (className: string, text: string) => <p className={`mt-1 pl-[60px] text-[11px] ${className}`}>{text}</p>;
                    return (
                      <div key={id} className="rounded-2xl border p-3.5"
                        style={{ borderColor: `var(--onboarding-permission-border-${state})`, background: `var(--onboarding-permission-${state}-bg)`, boxShadow: `var(--onboarding-permission-${state}-shadow)` }}>
                        <div className="flex flex-col gap-3 md:flex-row md:items-start">
                          <div className="flex items-start gap-3 flex-1 min-w-0">
                            <div className="text-white/35 text-[11px] font-semibold mt-1">{String(index + 1).padStart(2, '0')}</div>
                            <div className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 ${bg}`}><Icon className={`w-4 h-4 ${tone}`} /></div>
                            <div className="min-w-0">
                              <div className="flex items-center gap-2 flex-wrap mb-1">
                                <p className="text-white/96 text-sm font-semibold">{title}</p>
                                {done ? <Badge tone="border-emerald-200/35 bg-emerald-500/22 text-emerald-100"><Check className="w-3 h-3" />Granted</Badge>
                                  : requested[id] ? <Badge tone="border-amber-200/30 bg-amber-500/20 text-amber-100">Requested</Badge>
                                    : <Badge tone="border-rose-200/30 bg-rose-500/20 text-rose-100">Required</Badge>}
                              </div>
                              <p className="text-white/68 text-xs leading-relaxed">{description}</p>
                            </div>
                          </div>
                          <button onClick={() => request(id, url)} disabled={Boolean(loading[id])}
                            className="inline-flex justify-center items-center gap-1.5 px-3 py-2 rounded-md border border-white/[0.12] bg-white/[0.10] hover:bg-white/[0.18] text-white text-xs font-medium transition-colors disabled:opacity-60 md:min-w-[190px]">
                            {loading[id] ? 'Requesting...' : 'Request Access'}
                          </button>
                        </div>
                        {!done && requested[id] && noteLine('text-amber-100/85', 'Permission request sent. Enable Griff in System Settings, then return.')}
                        {id === 'input-monitoring' && noteLine('text-amber-700 dark:text-amber-100/85', 'If Griff is not visible here, click + and manually add Griff from the Applications folder.')}
                        {id === 'home-folder' && noteLine('text-white/52', 'Pick your Home folder when prompted. This powers Search Files and launcher file results.')}
                        {!done && notes[id] && noteLine('text-rose-100/85', notes[id])}
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {step === LAST && (
            <div className="min-h-full flex items-center justify-center">
              <div className="w-full max-w-3xl space-y-4">
                <div className="rounded-2xl border border-white/[0.10] bg-white/[0.06] p-6">
                  <p className="text-white text-xl font-semibold mb-2">{t('onboarding.setup.final.title')}</p>
                  <p className="text-white/68 text-sm leading-relaxed mb-4">{t('onboarding.setup.final.description')}</p>
                  <div className="flex flex-wrap gap-2 mb-4"><KeyCaps shortcut={shortcut} /></div>
                  <p className="text-white/46 text-xs leading-relaxed">{t('onboarding.setup.final.nextStep')}</p>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="px-5 py-3.5 border-t border-white/[0.04] flex items-center justify-between" style={{ background: 'var(--onboarding-footer-bg)' }}>
          <button onClick={() => (step === 0 ? hasValidShortcut && onComplete() : setStep((s) => Math.max(s - 1, 0)))} disabled={step === 0 && !hasValidShortcut}
            className="px-3 py-1.5 rounded-md text-xs text-white/62 hover:text-white/90 hover:bg-white/[0.10] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            {step === 0 ? 'Skip Setup' : 'Back'}
          </button>
          <button onClick={() => (step === LAST ? hasValidShortcut && onComplete() : canAdvance && setStep((s) => Math.min(s + 1, LAST)))} disabled={step === LAST ? !hasValidShortcut : !canAdvance}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-white/[0.14] bg-gradient-to-r from-rose-500/70 to-red-500/70 hover:from-rose-500/85 hover:to-red-500/85 text-white text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
            {step === LAST ? t('onboarding.finish') : `${t('onboarding.next')} → ${stepTitles[step + 1]}`}
            {step === LAST && <Check className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>
    </div>
  );
};

export default OnboardingExtension;
