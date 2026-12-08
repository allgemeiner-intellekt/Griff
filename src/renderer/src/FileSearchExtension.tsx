/** Search Files: indexed home files with a preview and metadata, or a details page. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, ChevronDown, FolderOpen, Search } from 'lucide-react';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { useActionPanel, type PanelAction } from './components/ActionPanel';
import type { FileSearchIndexStatus } from '../types/electron';
import {
  asTildePath, getFileBasename as basename, getFileDirname as dirname, getLauncherFileSearchTerms, isPathLikeLauncherFileQuery,
  matchesLauncherFileNameTerms, matchesLauncherPathQuery,
} from './utils/launcher-file-results';

const CANDIDATE_LIMIT = 5000;
const IMAGE = /\.(png|jpe?g|webp|gif|svg|bmp|tiff?|heic|avif)$/i;

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '-';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(3, Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024)));
  return i === 0 ? `${bytes} B` : `${(bytes / 1024 ** i).toFixed(1)} ${units[i]}`;
}

function fileType(filePath: string): string {
  const name = basename(filePath);
  const lower = name.toLowerCase();
  if (lower.endsWith('.app')) return 'Application';
  if (lower.endsWith('.dmg')) return 'Disk Image';
  if (lower.endsWith('.pdf')) return 'PDF Document';
  if (IMAGE.test(lower)) return 'Image';
  const dot = name.lastIndexOf('.');
  return dot <= 0 || dot === name.length - 1 ? 'File' : `${name.slice(dot + 1).toUpperCase()} File`;
}

/** Path queries (with / or ~) match anywhere in the path; others match name tokens by prefix. */
function matches(filePath: string, query: string, home: string): boolean {
  if (isPathLikeLauncherFileQuery(query)) return matchesLauncherPathQuery(filePath, query, home);
  return matchesLauncherFileNameTerms(basename(filePath), getLauncherFileSearchTerms(query));
}

const FileSearchExtension: React.FC<{
  onClose: () => void;
  initialDetailPath?: string | null;
  pinnedFiles?: string[];
  onTogglePinFile?: (filePath: string) => void | Promise<void>;
}> = ({ onClose, initialDetailPath, pinnedFiles, onTogglePinFile }) => {
  const home = String((window.electron as any).homeDir || '');
  const scopeLabel = `User (${home ? basename(home) || 'User' : 'User'})`;
  const scopePath = home || '/';
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<string[]>([]);
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(false);
  // A file opened from the launcher's "Show Details" stays first until the query moves on.
  const [seeded, setSeeded] = useState<string | null>(null);
  const [showDetails, setShowDetails] = useState(false);
  const [icons, setIcons] = useState<Record<string, string>>({});
  const [brokenPreview, setBrokenPreview] = useState<Record<string, true>>({});
  const [metadata, setMetadata] = useState<Array<[string, string]>>([]);
  const [opening, setOpening] = useState(false);
  const [indexStatus, setIndexStatus] = useState<FileSearchIndexStatus | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef(0);

  useEffect(() => {
    const path = String(initialDetailPath || '').trim();
    if (!path) return;
    setSeeded(path);
    setQuery(basename(path));
    setResults((prev) => [path, ...prev.filter((p) => p !== path)]);
    setSelectedIndex(0);
    setShowDetails(true);
    setLoading(false);
  }, [initialDetailPath]);

  useEffect(() => {
    let cancelled = false;
    const sync = () => window.electron.getFileSearchIndexStatus().then((s) => !cancelled && setIndexStatus(s), () => !cancelled && setIndexStatus(null));
    void sync();
    const timer = window.setInterval(sync, 5000);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);

  const visible = useMemo(() => (query.trim() ? results.filter((p) => matches(p, query.trim(), scopePath)) : results), [results, query, scopePath]);
  const selected = visible[selectedIndex] || null;
  useEffect(() => setSelectedIndex((i) => (visible.length ? Math.min(i, visible.length - 1) : 0)), [visible.length]);
  useEffect(() => { if (!selected) setShowDetails(false); }, [selected]);
  useEffect(() => { if (!showDetails) inputRef.current?.focus(); }, [showDetails]);
  useEffect(() => { if (seeded && !showDetails && query.trim() && query.trim() !== basename(seeded)) setSeeded(null); }, [query, seeded, showDetails]);
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`);
    const box = listRef.current?.getBoundingClientRect();
    const rect = el?.getBoundingClientRect();
    if (!el || !box || !rect) return;
    if (rect.top < box.top) el.scrollIntoView({ block: 'start', behavior: 'smooth' });
    else if (rect.bottom > box.bottom) el.scrollIntoView({ block: 'end', behavior: 'smooth' });
  }, [selectedIndex]);

  // Debounced index search; a cold or busy index is refreshed and asked again.
  useEffect(() => {
    const trimmed = query.trim();
    const request = ++requestRef.current;
    const live = () => requestRef.current === request;
    if (!trimmed) {
      setResults(seeded && showDetails ? [seeded] : []);
      setSelectedIndex(0);
      setLoading(false);
      return;
    }
    const timer = window.setTimeout(async () => {
      setLoading(true);
      try {
        let indexed = await window.electron.searchIndexedFiles(trimmed, { limit: CANDIDATE_LIMIT });
        if (!live()) return;
        if (!indexed.length) {
          const status = await window.electron.getFileSearchIndexStatus().catch(() => null);
          if (!live()) return;
          if (status && !status.ready && !status.indexing) await window.electron.refreshFileSearchIndex('file-search-query').catch(() => null);
          if (status && (!status.ready || status.indexing)) {
            await new Promise((resolve) => window.setTimeout(resolve, 220));
            if (!live()) return;
            indexed = await window.electron.searchIndexedFiles(trimmed, { limit: CANDIDATE_LIMIT });
            if (!live()) return;
          }
        }
        const prefix = `${scopePath.replace(/\/$/, '')}/`;
        let found = [...new Set(indexed.map((e) => e.path).filter((p) => (p.startsWith(prefix) || p === scopePath) && matches(p, trimmed, scopePath)))];
        if (seeded && (showDetails || trimmed === basename(seeded))) found = [seeded, ...found.filter((p) => p !== seeded)];
        setResults(found);
        setSelectedIndex(0);
        const pairs = await Promise.all(found.slice(0, 36).map(async (p) => [p, await window.electron.getFileIconDataUrl(p, 20).catch(() => '')] as const));
        if (live()) setIcons((prev) => ({ ...prev, ...(Object.fromEntries(pairs.filter(([, icon]) => icon)) as Record<string, string>) }));
      } catch (error) {
        console.error('File search failed:', error);
        if (live()) { setResults([]); setSelectedIndex(0); }
      } finally {
        if (live()) setLoading(false);
      }
    }, 140);
    return () => window.clearTimeout(timer);
  }, [query, seeded, showDetails, scopePath]);

  useEffect(() => {
    if (!selected) return setMetadata([]);
    let cancelled = false;
    const rows = (size: string, created: string, modified: string, where: string): Array<[string, string]> =>
      [['Name', basename(selected)], ['Where', where], ['Type', fileType(selected)], ['Size', size], ['Created', created || '-'], ['Modified', modified || '-']];
    window.electron.execCommand('stat', ['-f', '%z|%SB|%Sm', '-t', '%b %e, %Y at %I:%M:%S %p', selected]).then((result) => {
      if (cancelled) return;
      const [bytes, created = '-', modified = '-'] = result.stdout.trim().split('|');
      setMetadata(rows(formatSize(Number(bytes)), created, modified, asTildePath(dirname(selected), scopePath)));
    }, (error) => {
      console.error('Failed to load file metadata:', error);
      if (!cancelled) setMetadata(rows('-', '-', '-', dirname(selected)));
    });
    return () => { cancelled = true; };
  }, [selected, scopePath]);

  const open = async () => {
    if (!selected || opening) return;
    setOpening(true);
    try { await window.electron.execCommand('open', [selected]); await window.electron.hideWindow(); } catch (error) { console.error('Failed to open file:', error); } finally { setOpening(false); }
  };
  const reveal = async () => {
    if (!selected) return;
    try { await window.electron.execCommand('open', ['-R', selected]); await window.electron.hideWindow(); } catch (error) { console.error('Failed to reveal file:', error); }
  };
  const copy = async () => {
    if (selected && !(await window.electron.clipboardWrite({ file: selected }).catch(() => false))) await window.electron.clipboardWrite({ text: selected }).catch(() => {});
  };
  const isDirectory = useMemo(() => { try { return Boolean(selected && window.electron.statSync(selected)?.isDirectory); } catch { return false; } }, [selected]);
  const pinned = Boolean(selected && pinnedFiles?.includes(selected));

  const actions: PanelAction[] = selected ? [
    { title: 'Open', shortcut: ['↩'], execute: open },
    { title: 'Show Details', shortcut: ['⌘', 'D'], execute: () => setShowDetails(true) },
    { title: 'Copy File', shortcut: ['⌘', '⇧', 'C'], execute: copy },
    { title: 'Reveal in Finder', shortcut: ['⌘', '↩'], execute: reveal },
    ...(onTogglePinFile ? [{ title: `${pinned ? 'Unpin' : 'Pin'} ${isDirectory ? 'Folder' : 'File'}`, shortcut: ['⌘', '⇧', 'P'], execute: () => onTogglePinFile(selected) }] : []),
  ] : [];
  const panel = useActionPanel(actions, { wide: true });

  const onKeyDown = (e: React.KeyboardEvent) => {
    // An open panel takes every key, in details too.
    if (panel.open) return void panel.handleKey(e);
    // In details, only open, reveal, copy, and back apply.
    if (showDetails && e.key !== 'Enter' && e.key !== 'Escape' && !(e.key.toLowerCase() === 'c' && e.metaKey && e.shiftKey) && !(e.key.toLowerCase() === 'k' && e.metaKey)) return;
    if (panel.handleKey(e)) return;
    if (e.key === 'Enter') { e.preventDefault(); void (e.metaKey ? reveal() : open()); }
    else if (e.key === 'Escape' || (e.key === 'Backspace' && !query && !showDetails)) { e.preventDefault(); if (showDetails) setShowDetails(false); else onClose(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(visible.length - 1, 0))); }
  };

  const preview = (large: boolean) => {
    if (!selected) return null;
    if (IMAGE.test(selected) && !brokenPreview[selected]) {
      return (
        <div className={large ? 'w-full max-w-[520px] h-[220px] rounded-xl bg-[var(--launcher-card-bg)] border border-[var(--ui-divider)] overflow-hidden flex items-center justify-center p-2.5'
          : 'w-full h-full rounded-xl bg-[var(--launcher-card-bg)] border border-[var(--ui-divider)] overflow-hidden flex items-center justify-center p-2'}>
          <img src={`file://${encodeURI(selected)}`} alt={basename(selected)} draggable={false} className={large ? 'max-w-full max-h-full object-contain' : 'w-full h-full object-contain'}
            onError={() => setBrokenPreview((prev) => ({ ...prev, [selected]: true }))} />
        </div>
      );
    }
    if (icons[selected]) return <img src={icons[selected]} alt="" className={`${large ? 'w-20 h-20' : 'w-14 h-14'} object-contain`} draggable={false} />;
    return <div className={`${large ? 'w-20 h-20' : 'w-14 h-14'} rounded-xl bg-[var(--launcher-card-bg)] border border-[var(--ui-divider)] flex items-center justify-center`}><FolderOpen className={`${large ? 'w-5 h-5' : 'w-[18px] h-[18px]'} text-white/30`} /></div>;
  };
  const metaTable = (large: boolean) => (
    <div className="space-y-1">
      {metadata.map(([label, value]) => (
        <div key={label} className={`grid ${large ? 'grid-cols-[100px_1fr] pb-1.5' : 'grid-cols-[84px_1fr] pb-1'} items-center gap-2 border-b border-[var(--ui-divider)]`}>
          <div className={`text-white/55 ${large ? 'text-[11px]' : 'text-[10px]'} font-semibold`}>{label}</div>
          <div className={`${large ? 'text-white/92 text-[12px]' : 'text-white/90 text-[11px]'} font-semibold text-right truncate`}>{value}</div>
        </div>
      ))}
    </div>
  );
  const message = (text: string, className = 'text-white/35 text-[13px]') => <div className={`h-full flex items-center justify-center ${className}`}>{text}</div>;

  return (
    <div className="w-full h-full flex flex-col relative" onKeyDown={onKeyDown} tabIndex={-1}>
      <div className="drag-region flex items-center gap-2 px-3.5 py-2 border-b border-[var(--ui-divider)]">
        <button onClick={() => (showDetails ? setShowDetails(false) : onClose())} aria-label={showDetails ? 'Back to search' : 'Back'}
          className="text-white/35 hover:text-white/70 transition-colors flex-shrink-0 focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0"><ArrowLeft className="w-4 h-4" /></button>
        {showDetails ? (
          <div className="min-w-0">
            <div className="text-[13px] font-semibold text-white/90">File Details</div>
            <div className="text-[11px] text-white/45 truncate">{selected ? basename(selected) : 'No file selected'}</div>
          </div>
        ) : (
          <>
            <input ref={inputRef} type="text" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Files" autoFocus
              className="flex-1 bg-transparent border-none outline-none text-white/90 placeholder-white/35 text-[13px] font-medium tracking-wide min-w-0" />
            <div className="flex items-center gap-1 px-2 py-1 rounded-lg border border-[var(--ui-divider)] bg-[var(--ui-segment-bg)] text-[var(--text-secondary)] min-w-[160px] justify-between">
              <span className="text-[10px] uppercase tracking-wide text-white/45">Scope</span>
              <select value="home" onChange={() => {}} className="bg-transparent border-none outline-none focus:outline-none text-[11px] font-medium text-[var(--text-primary)] pr-4 appearance-none">
                <option value="home" className="bg-[var(--bg-overlay)]">{scopeLabel}</option>
              </select>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </div>
          </>
        )}
      </div>
      {showDetails ? (
        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar p-3.5">
          {selected ? (
            <>
              <div className="flex justify-center mb-3">{preview(true)}</div>
              <div className="text-[15px] font-semibold text-white/90 mb-2">Metadata</div>
              {metaTable(true)}
            </>
          ) : message('Select a file to view details', 'text-white/35 text-sm')}
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex">
          <div ref={listRef} className="w-[40%] border-r border-[var(--ui-divider)] overflow-y-auto custom-scrollbar">
            {loading ? message('Searching files…', 'text-white/45 text-[13px]')
              : !query.trim() ? message(indexStatus?.indexing ? 'Indexing home files…' : 'Type to search files')
                : !visible.length ? message(indexStatus?.indexing ? 'Indexing in progress. Results will improve shortly.' : 'No files found') : (
                  <div className="p-1.5 space-y-0.5">
                    <div className="px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-white/45 font-semibold">Files</div>
                    <div className="space-y-0.5">
                      {visible.map((filePath, index) => (
                        <div key={`${filePath}-${index}`} data-index={index} role="button" tabIndex={-1} onClick={() => setSelectedIndex(index)} onMouseEnter={() => setSelectedIndex(index)}
                          onMouseMove={() => setSelectedIndex(index)} onDoubleClick={() => void open()}
                          className={`w-full text-left px-2 py-1.5 rounded-md border cursor-pointer select-none transition-colors ${index === selectedIndex
                            ? 'bg-[var(--launcher-card-selected-bg)] border-[var(--launcher-card-border)]' : 'bg-transparent border-transparent hover:bg-[var(--launcher-card-hover-bg)] hover:border-[var(--launcher-card-border)]'}`}>
                          <div className="flex items-center gap-2 min-w-0">
                            {icons[filePath] ? <img src={icons[filePath]} alt="" className="w-[18px] h-[18px] object-contain flex-shrink-0" draggable={false} />
                              : <div className="w-[18px] h-[18px] rounded-md bg-[var(--launcher-card-bg)] flex items-center justify-center flex-shrink-0"><Search className="w-3 h-3 text-white/35" /></div>}
                            <div className="min-w-0 flex-1">
                              <div className="text-white/90 text-[12px] leading-tight font-medium truncate">{basename(filePath)}</div>
                              <div className="text-white/35 text-[10px] leading-tight truncate">{asTildePath(dirname(filePath), scopePath)}</div>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
          </div>
          <div className="flex-1 min-h-0 p-3.5 flex flex-col">
            {selected ? (
              <>
                <div className="flex-1 min-h-0 flex items-center justify-center">{preview(false)}</div>
                <div className="shrink-0 pt-2.5 mt-2 border-t border-[var(--ui-divider)]">
                  <div className="text-[14px] font-semibold text-white/90 mb-2">Metadata</div>
                  {metaTable(false)}
                </div>
              </>
            ) : message('Select a file to view details', 'text-white/35 text-sm')}
          </div>
        </div>
      )}
      <ExtensionActionFooter
        leftContent={<div className="flex items-center gap-2 text-white/55 min-w-0"><Search className="w-4 h-4 text-white/45" /><span className="truncate">{showDetails ? 'File Details' : 'Search Files'}</span></div>}
        primaryAction={{ label: 'Open', onClick: () => void open(), disabled: !selected || opening, shortcut: ['↩'] }}
        actionsButton={{ label: 'Actions', onClick: () => panel.setOpen(!panel.open), shortcut: ['⌘', 'K'] }} />
      {panel.panel}
    </div>
  );
};

export default FileSearchExtension;
