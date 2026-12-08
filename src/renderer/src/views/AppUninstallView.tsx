/** Uninstall an app: its bundle and the support files found for it, checked for removal. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, Circle, Copy, File, Folder, FolderOpen, Info, Trash2 } from 'lucide-react';
import { useI18n } from '../i18n';
import type { AppUninstallScanResult } from '../../types/electron';
import ExtensionActionFooter from '../components/ExtensionActionFooter';
import { useActionPanel, type PanelAction } from '../components/ActionPanel';

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  const i = Math.floor(Math.log(bytes) / Math.log(1024)) - 1;
  const value = bytes / Math.pow(1024, i + 1);
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${['KB', 'MB', 'GB', 'TB'][i]}`;
}

type SortMode = 'path' | 'size';
type Remnant = AppUninstallScanResult['remnants'][number];
/** Files (rather than folders) by name and location. */
const looksLikeFile = (r: Remnant) => r.label.includes('.') && !r.isAppBundle
  && (r.label.endsWith('.plist') || r.label.endsWith('.savedState') || ['Preferences', 'LaunchAgents', 'LaunchDaemons'].some((l) => r.location.includes(l)));

export default function AppUninstallView({ appPath, onClose }: { appPath: string; onClose: () => void }) {
  const { t } = useI18n();
  const [scan, setScan] = useState<AppUninstallScanResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [query, setQuery] = useState('');
  const [sortMode, setSortMode] = useState<SortMode>('path');
  const [showSort, setShowSort] = useState(false);
  const [uninstalling, setUninstalling] = useState(false);
  const [appIcon, setAppIcon] = useState<string | null>(null);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    window.electron.appUninstallScan(appPath).then((result) => {
      if (cancelled) return;
      setScan(result);
      setChecked(new Set(result.remnants.map((r) => r.path)));
      setLoading(false);
      void Promise.all(result.remnants.map(async (r) => [r.path, await window.electron.getFileIconDataUrl(r.path, 32).catch(() => null)] as const))
        .then((pairs) => { if (!cancelled) setIcons(Object.fromEntries(pairs.filter(([, icon]) => icon)) as Record<string, string>); });
    }, () => { if (!cancelled) setLoading(false); });
    window.electron.getAppIconDataUrl(appPath, 32).then((icon) => { if (!cancelled && icon) setAppIcon(icon); }, () => {});
    return () => { cancelled = true; };
  }, [appPath]);

  const remnants = useMemo(() => {
    const q = query.toLowerCase();
    const list = (scan?.remnants || []).filter((r) => !q || r.label.toLowerCase().includes(q) || r.location.toLowerCase().includes(q));
    return sortMode === 'size' ? [...list].sort((a, b) => b.sizeBytes - a.sizeBytes) : list;
  }, [scan, query, sortMode]);
  const checkedSize = (scan?.remnants || []).filter((r) => checked.has(r.path)).reduce((sum, r) => sum + r.sizeBytes, 0);
  const current = remnants[selectedIndex];
  const toggle = (p: string) => setChecked((prev) => { const next = new Set(prev); if (!next.delete(p)) next.add(p); return next; });
  const reveal = () => { if (current) void window.electron.execCommand('open', ['-R', current.path]); };

  const uninstall = async () => {
    if (!scan || !checked.size || uninstalling) return;
    const paths = scan.remnants.filter((r) => checked.has(r.path)).map((r) => r.path);
    if (!window.confirm(t('appUninstall.confirmMessage', { count: String(paths.length), size: formatSize(checkedSize) }))) return;
    setUninstalling(true);
    try {
      const result = await window.electron.appUninstallExecute(paths);
      if (result?.errors?.length) {
        window.alert(t('appUninstall.trashErrors', { errors: result.errors.join('\n') }) || 'Some files could not be moved to Trash:\n' + result.errors.join('\n'));
        void window.electron.reportNoViewStatus('error', t('appUninstall.uninstallError', { appName: scan.appName }));
      } else {
        void window.electron.reportNoViewStatus('success', t('appUninstall.uninstallSuccess', { appName: scan.appName }));
      }
      onClose();
      void window.electron.hideWindow();
    } catch {
      setUninstalling(false);
    }
  };

  const actions: PanelAction[] = [
    { title: t('appUninstall.uninstallButton'), shortcut: ['↩'], icon: <Trash2 className="w-4 h-4" />, style: 'destructive', execute: uninstall },
    { title: current && checked.has(current.path) ? t('appUninstall.markKeep') : t('appUninstall.markRemove'), shortcut: ['⌘', '↩'], icon: <Circle className="w-4 h-4" />, separatorBefore: true, execute: () => current && toggle(current.path) },
    { title: t('launcher.actions.copyPath'), shortcut: ['⌘', '.'], icon: <Copy className="w-4 h-4" />, execute: () => current && navigator.clipboard.writeText(current.path) },
    { title: t('launcher.actions.showInFinder'), shortcut: ['⇧', '⌘', 'O'], icon: <FolderOpen className="w-4 h-4" />, execute: reveal },
    { title: t('appUninstall.showInfo'), shortcut: ['⌘', 'I'], icon: <Info className="w-4 h-4" />, execute: reveal },
  ];
  const panel = useActionPanel(actions, { wide: true });

  // Window capture: this view takes its keys before the launcher's own handlers.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (panel.handleKey(e)) return;
      if (panel.open) return void e.stopPropagation();
      const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
      if (!step && e.key !== 'Escape' && e.key !== 'Enter') return;
      e.preventDefault();
      e.stopPropagation();
      if (step) setSelectedIndex((i) => Math.min(Math.max(i + step, 0), Math.max(remnants.length - 1, 0)));
      else if (e.key === 'Escape') onClose();
      // ⌘ with Enter (whatever else is held) toggles the row; Enter alone uninstalls.
      else if (e.metaKey) { if (current) toggle(current.path); }
      else void uninstall();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });
  useEffect(() => { (listRef.current?.children[selectedIndex] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' }); }, [selectedIndex]);

  if (loading || !scan?.remnants.length) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-3 text-[var(--text-secondary)]">
        {loading && <div className="animate-spin w-5 h-5 border-2 border-current border-t-transparent rounded-full" />}
        <span className="text-sm">{t(loading ? 'appUninstall.scanning' : 'appUninstall.noRemnants')}</span>
      </div>
    );
  }

  const sortLabel = (mode: SortMode) => t(mode === 'path' ? 'appUninstall.sortByPath' : 'appUninstall.sortBySize');
  return (
    <div className="flex flex-col h-full overflow-hidden">
      <div className="drag-region flex h-[60px] items-center gap-2 px-4 border-b border-[var(--ui-divider)]">
        <button onClick={onClose} className="p-1.5 -ml-1 rounded-md hover:bg-[var(--hover-bg)] text-[var(--text-muted)] transition-colors no-drag"><ArrowLeft className="w-4 h-4" /></button>
        <input autoFocus type="text" value={query} onChange={(e) => { setQuery(e.target.value); setSelectedIndex(0); }} placeholder={t('appUninstall.filterPlaceholder')}
          className="flex-1 bg-transparent text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none py-2 no-drag" />
        <div className="relative no-drag">
          <button onClick={() => setShowSort(!showSort)} className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-[var(--border-primary)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors">
            {sortLabel(sortMode)}<ChevronDown className="w-3 h-3" />
          </button>
          {showSort && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setShowSort(false)} />
              <div className="absolute right-0 top-full mt-1 z-50 w-36 rounded-lg border p-1" style={{ background: 'var(--card-bg)', borderColor: 'var(--border-primary)', backdropFilter: 'blur(40px)' }}>
                {(['path', 'size'] as SortMode[]).map((mode) => (
                  <button key={mode} onClick={() => { setSortMode(mode); setShowSort(false); }}
                    className={`w-full px-2.5 py-1.5 rounded-md text-left text-[13px] transition-colors ${sortMode === mode ? 'bg-[var(--action-menu-selected-bg)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--hover-bg)]'}`}>
                    {sortLabel(mode)}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
      <div className="px-4 py-1.5 text-[11px] font-medium text-[var(--text-muted)] tracking-wide uppercase border-b border-[var(--ui-divider)]">
        {t('appUninstall.filesCount', { count: String(remnants.length) })} &nbsp;&nbsp; {formatSize(checkedSize)}
      </div>
      <div ref={listRef} className="flex-1 overflow-y-auto custom-scrollbar px-1.5">
        {remnants.map((r, index) => {
          const selected = index === selectedIndex;
          const select = () => { setSelectedIndex(index); toggle(r.path); };
          return (
            <div key={r.path} onClick={select} className={`flex items-center gap-3 px-3 h-[44px] rounded-lg cursor-pointer transition-colors ${selected ? 'bg-[var(--action-menu-selected-bg)]' : 'hover:bg-[var(--hover-bg)]'}`}
              style={selected ? { borderColor: 'var(--action-menu-selected-border)', boxShadow: 'var(--action-menu-selected-shadow)' } : undefined}>
              <input type="checkbox" className="settings-checkbox flex-shrink-0" checked={checked.has(r.path)} onChange={() => {}} onClick={(e) => { e.stopPropagation(); select(); }} />
              {r.isAppBundle && appIcon ? <img src={appIcon} alt="" className="w-6 h-6 flex-shrink-0 object-contain" />
                : icons[r.path] ? <img src={icons[r.path]} alt="" className="w-5 h-5 flex-shrink-0 object-contain" />
                  : React.createElement(looksLikeFile(r) ? File : Folder, { className: 'w-5 h-5 text-[var(--text-muted)] flex-shrink-0' })}
              <div className="flex items-baseline gap-2.5 flex-1 min-w-0">
                <span className="text-[13px] font-medium text-[var(--text-primary)] truncate flex-shrink-0">{r.label}</span>
                <span className="text-[13px] text-[var(--text-muted)] truncate">{r.location}</span>
              </div>
              <span className="text-[13px] text-[var(--text-muted)] flex-shrink-0">{formatSize(r.sizeBytes)}</span>
            </div>
          );
        })}
      </div>
      <ExtensionActionFooter
        leftContent={<span className="flex items-center gap-2 min-w-0">{appIcon && <img src={appIcon} alt="" className="w-5 h-5 flex-shrink-0" />}<span className="truncate">{t('appUninstall.title', { appName: scan.appName })}</span></span>}
        primaryAction={{ label: t('appUninstall.uninstallButton'), onClick: uninstall, disabled: uninstalling || !checked.size }}
        actionsButton={{ label: t('appUninstall.actions'), onClick: () => panel.setOpen(!panel.open) }} />
      {panel.panel}
    </div>
  );
}
