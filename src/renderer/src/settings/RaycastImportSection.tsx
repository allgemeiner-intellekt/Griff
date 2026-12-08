import React, { useEffect, useState } from 'react';
import { BrainCircuit, Command, Download, FileArchive, FolderTree, Link2, ShieldAlert, Sparkles, StickyNote, Type, Wand2, X } from 'lucide-react';
import type { RaycastImportPreview, RaycastImportProgress, RaycastImportResult, RaycastImportSelections } from '../../types/electron';
import { BUTTON, fileName, SettingsRow } from './ui';

const CATEGORIES: Array<[keyof RaycastImportSelections, string, string, React.ReactNode]> = [
  ['settings', 'App settings', 'Launcher mode, global hotkey, navigation style, and core mapped preferences.', <Wand2 className="w-4 h-4" />],
  ['disabledCommands', 'Disabled commands', 'Script command disabled state.', <ShieldAlert className="w-4 h-4" />],
  ['scriptCommandFolders', 'Script folders', 'Imported Raycast script-command directories.', <FolderTree className="w-4 h-4" />],
  ['commandHotkeys', 'Command hotkeys', 'Per-command hotkeys mapped onto Griff commands.', <Command className="w-4 h-4" />],
  ['commandAliases', 'Aliases', 'Best-effort alias migration from exported search terms.', <Command className="w-4 h-4" />],
  ['pinnedCommands', 'Favorites', 'Pinned commands and favorites when Raycast exports them.', <Sparkles className="w-4 h-4" />],
  ['aiChats', 'AI chats', 'Conversation history mapped into the existing Griff chat UI.', <BrainCircuit className="w-4 h-4" />],
  ['quicklinks', 'Quicklinks', 'Saved links and templates.', <Link2 className="w-4 h-4" />],
  ['snippets', 'Snippets', 'Text expansions and snippet content.', <Type className="w-4 h-4" />],
  ['notes', 'Notes', 'Raycast notes imported into Griff notes.', <StickyNote className="w-4 h-4" />],
];

const emptyBucket = { found: 0, imported: 0, skipped: 0, failed: 0 };
const failure = (error: unknown): RaycastImportResult => ({
  canceled: false, settingsImported: false, disabledCommandsImported: 0, scriptCommandFoldersImported: 0, commandHotkeysImported: 0,
  commandAliasesImported: 0, pinnedCommandsImported: 0, aiChats: emptyBucket, quicklinks: { ...emptyBucket, failed: 1 }, snippets: emptyBucket,
  notes: emptyBucket, unsupported: [], warnings: [String((error as any)?.message || error || 'Raycast import failed.')],
});
const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const SUBTLE = 'text-[0.75rem] text-[var(--text-subtle)]';

const RaycastImportSection: React.FC = () => {
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<RaycastImportPreview | null>(null);
  const [selections, setSelections] = useState<RaycastImportSelections | null>(null);
  const [conflictMode, setConflictMode] = useState<'skip' | 'overwrite'>('skip');
  const [progress, setProgress] = useState<RaycastImportProgress | null>(null);
  const [log, setLog] = useState<RaycastImportProgress[]>([]);
  const [result, setResult] = useState<RaycastImportResult | null>(null);
  useEffect(() => window.electron.onRaycastImportProgress((payload) => {
    setProgress(payload);
    setLog((prev) => [...prev.slice(-11), payload]);
  }), []);

  const close = () => { setPreview(null); setSelections(null); };
  const run = async (task: () => Promise<void>) => {
    setBusy(true);
    setProgress(null);
    setLog([]);
    try {
      await task();
    } catch (error) {
      close();
      setResult(failure(error));
    } finally {
      setBusy(false);
    }
  };
  const choose = () => !busy && run(async () => {
    const next = await window.electron.previewRaycastConfigImport();
    setPreview(next);
    setSelections(next.canceled ? null : next.selections);
  });
  const apply = () => !busy && preview?.sessionId && selections && run(async () => {
    setResult(await window.electron.applyRaycastConfigImport({ sessionId: preview.sessionId!, conflictMode, selections }));
    close();
  });

  const selectedCategories = selections ? Object.values(selections).filter(Boolean).length : 0;
  const selectedItems = selections && preview ? CATEGORIES.reduce((sum, [key]) => sum + (selections[key] ? preview.counts[key] || 0 : 0), 0) : 0;
  const percent = progress?.totalSteps ? Math.max(0, Math.min(100, (progress.completedSteps / progress.totalSteps) * 100)) : 0;
  const imported = result && !result.canceled ? [
    [result.disabledCommandsImported, plural(result.disabledCommandsImported, 'disabled command mapping')],
    [result.commandHotkeysImported, plural(result.commandHotkeysImported, 'command hotkey')],
    [result.commandAliasesImported, plural(result.commandAliasesImported, 'alias', 'aliases')],
    [result.pinnedCommandsImported, `${plural(result.pinnedCommandsImported, 'favorite')} into pinned commands`],
    [result.scriptCommandFoldersImported, plural(result.scriptCommandFoldersImported, 'script command folder path')],
  ] as Array<[number, string]> : [];

  return (
    <>
      <SettingsRow icon={<Download className="w-4 h-4" />} title="Import Raycast Backup" withBorder={false}
        description="Import settings and supported data from an encrypted Raycast .rayconfig backup.">
        <div className="w-full space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => void choose()} disabled={busy} className={BUTTON}>
              <Download className={`w-3.5 h-3.5 ${busy ? 'animate-pulse' : ''}`} />
              {busy ? 'Importing...' : 'Choose Backup'}
            </button>
            {result?.filePath && <span className={`${SUBTLE} truncate`}>{fileName(result.filePath)}</span>}
          </div>
          {result?.canceled && <p className={SUBTLE}>Import canceled.</p>}
          {result && !result.canceled && (
            <div className="space-y-1">
              <p className="text-[0.75rem] text-[var(--text-secondary)]">
                {[
                  result.settingsImported ? 'settings imported' : null,
                  ...(['aiChats', 'quicklinks', 'snippets', 'notes'] as const).map((key) => `${result[key].imported}/${result[key].found} ${key === 'aiChats' ? 'AI chats' : key}`),
                ].filter(Boolean).join(' · ')}
              </p>
              {imported.filter(([count]) => count > 0).map(([, text]) => <p key={text} className={SUBTLE}>Imported {text}.</p>)}
              {result.unsupported.length > 0 && <p className={SUBTLE}>Skipped: {result.unsupported.join(', ')}.</p>}
              {result.warnings.length > 0 && <p className="text-[0.75rem] text-amber-300">{result.warnings[0]}</p>}
            </div>
          )}
        </div>
      </SettingsRow>

      {preview && !preview.canceled && selections && (
        <div className="fixed inset-0 z-[120] flex items-center justify-center px-5 py-8">
          <button type="button" aria-label="Close import preview" className="absolute inset-0 bg-[rgba(5,8,12,0.62)] backdrop-blur-md" onClick={() => { if (!busy) close(); }} />
          <div className={`relative w-full overflow-hidden border shadow-[0_18px_60px_rgba(0,0,0,0.28)] ${busy
            ? 'max-w-[430px] rounded-[18px] border-[rgba(255,255,255,0.12)] bg-[linear-gradient(180deg,rgba(18,22,30,0.98),rgba(10,12,18,0.98))]'
            : 'max-w-[460px] rounded-[18px] border-[var(--ui-panel-border)] bg-[var(--settings-panel-bg)]'}`}>
            {!busy ? (
              <>
                <div className="border-b border-[var(--ui-divider)] px-4 py-3.5">
                  <div className="flex items-start justify-between gap-4">
                    <div className="min-w-0">
                      <div className="inline-flex items-center gap-2 rounded-full border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                        <FileArchive className="w-3 h-3" />
                        Raycast Import
                      </div>
                      <h3 className="mt-2.5 text-[0.95rem] font-semibold text-[var(--text-primary)]">Choose what to import</h3>
                      <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[0.7rem] text-[var(--text-subtle)]">
                        {preview.filePath && <span>{fileName(preview.filePath)}</span>}
                        {preview.raycastVersion && <span>Raycast {preview.raycastVersion}</span>}
                      </div>
                    </div>
                    <button type="button" onClick={close} className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] text-[var(--text-secondary)] hover:bg-[var(--ui-segment-hover-bg)]">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <div className="px-4 py-3.5">
                  <div className="max-h-[320px] space-y-2 overflow-y-auto pr-1">
                    {CATEGORIES.map(([key, title, description, icon]) => {
                      const count = preview.counts[key] || 0;
                      const selected = selections[key];
                      const tone = selected ? 'bg-cyan-400/18 text-cyan-200' : 'bg-[var(--ui-segment-active-bg)] text-[var(--text-secondary)]';
                      return (
                        <button key={key} type="button" disabled={!count} onClick={() => setSelections((prev) => prev && { ...prev, [key]: !prev[key] })}
                          className={`flex items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition-colors ${!count
                            ? 'cursor-not-allowed border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] opacity-45'
                            : selected ? 'border-cyan-400/40 bg-cyan-400/10'
                              : 'border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] hover:border-[var(--ui-segment-border)] hover:bg-[var(--ui-segment-hover-bg)]'}`}>
                          <div className={`inline-flex h-7 w-7 items-center justify-center rounded-lg ${tone}`}>{icon}</div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[0.77rem] font-medium text-[var(--text-primary)]">{title}</div>
                            <div className="mt-0.5 text-[0.68rem] text-[var(--text-muted)]">{description}</div>
                          </div>
                          <div className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${tone.replace('/18', '/16')}`}>{count}</div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="mt-3 rounded-xl border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] p-2">
                    <div className="text-[0.7rem] font-medium text-[var(--text-primary)]">If something already exists</div>
                    <div className="mt-2 inline-flex w-full rounded-lg border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] p-0.5">
                      {([['skip', 'Keep existing', 'Merge safely'], ['overwrite', 'Overwrite', 'Use backup values']] as const).map(([id, label, description]) => (
                        <button key={id} type="button" onClick={() => setConflictMode(id)}
                          className={`flex-1 rounded-md px-3 py-2 text-left transition-colors ${conflictMode === id
                            ? 'bg-[var(--ui-segment-active-bg)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--ui-segment-hover-bg)]'}`}>
                          <div className="text-[0.72rem] font-medium">{label}</div>
                          <div className="text-[0.66rem] opacity-80">{description}</div>
                        </button>
                      ))}
                    </div>
                  </div>

                  {preview.unsupported.length > 0 && (
                    <div className="mt-3 rounded-xl border border-amber-300/18 bg-amber-300/10 px-3 py-2.5">
                      <div className="text-[0.68rem] font-medium text-amber-100">Not imported yet</div>
                      <p className="mt-1 text-[0.69rem] leading-relaxed text-amber-100/85">{preview.unsupported.join(', ')}</p>
                    </div>
                  )}
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-[var(--ui-divider)] px-4 py-3.5">
                  <div className="text-[0.72rem] text-[var(--text-muted)]">
                    <span className="font-semibold text-[var(--text-primary)]">{selectedItems}</span> items across{' '}
                    <span className="font-semibold text-[var(--text-primary)]">{selectedCategories}</span> categories
                  </div>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={close} className="inline-flex items-center justify-center rounded-lg border border-[var(--ui-divider)] px-3 py-2 text-[0.73rem] font-medium text-[var(--text-secondary)] hover:bg-[var(--ui-segment-hover-bg)]">Cancel</button>
                    <button type="button" onClick={() => void apply()} disabled={!selectedCategories}
                      className="inline-flex items-center justify-center gap-2 rounded-lg bg-[var(--ui-segment-active-bg)] px-3 py-2 text-[0.73rem] font-medium text-[var(--text-primary)] shadow-sm disabled:cursor-not-allowed disabled:opacity-60">
                      <Download className="w-3.5 h-3.5" />
                      Import
                    </button>
                  </div>
                </div>
              </>
            ) : (
              <div className="px-4 py-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="inline-flex items-center gap-2 rounded-full border border-cyan-400/20 bg-cyan-400/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.12em] text-cyan-200">
                      <Download className="w-3 h-3" />
                      Importing
                    </div>
                    <h3 className="mt-2.5 text-[0.96rem] font-semibold text-white">Bringing data over</h3>
                    <p className="mt-1 text-[0.72rem] leading-relaxed text-[rgba(214,224,237,0.72)]">{progress?.message || 'Preparing import...'}</p>
                  </div>
                  <div className="text-right">
                    <div className="text-[0.65rem] uppercase tracking-[0.12em] text-[rgba(214,224,237,0.52)]">Progress</div>
                    <div className="mt-1 text-[1.2rem] font-semibold text-white">{Math.round(percent)}%</div>
                  </div>
                </div>
                <div className="mt-3 rounded-[16px] border border-[rgba(255,255,255,0.09)] bg-[rgba(255,255,255,0.04)] p-3">
                  <div className="flex items-center justify-between gap-3 text-[0.69rem] text-[rgba(214,224,237,0.74)]">
                    <span>Step {Math.min(progress?.completedSteps || 0, progress?.totalSteps || 0)} / {progress?.totalSteps || 0}</span>
                  </div>
                  <div className="mt-2.5 h-2 overflow-hidden rounded-full bg-[rgba(255,255,255,0.08)]">
                    <div className="h-full rounded-full bg-[linear-gradient(90deg,#5edfff,#238bff)] transition-all" style={{ width: `${percent}%` }} />
                  </div>
                </div>
                {log.length > 0 && (
                  <div className="mt-3 rounded-[16px] border border-[rgba(255,255,255,0.08)] bg-[rgba(255,255,255,0.03)] px-3 py-2.5">
                    <div className="text-[0.66rem] font-semibold uppercase tracking-[0.12em] text-[rgba(214,224,237,0.55)]">Live activity</div>
                    <div className="mt-2 max-h-[120px] space-y-1.5 overflow-y-auto">
                      {log.slice().reverse().map((entry, index) => (
                        <div key={`${entry.message}-${index}`} className="flex items-start justify-between gap-3 text-[0.69rem] leading-relaxed text-[rgba(214,224,237,0.76)]">
                          <span className="min-w-0 flex-1">{entry.message}</span>
                          {entry.currentItem && entry.totalItems ? <span className="shrink-0 text-[rgba(214,224,237,0.48)]">{entry.currentItem}/{entry.totalItems}</span> : null}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
};

export default RaycastImportSection;
