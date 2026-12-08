/** The launcher's notes search: a list with a preview; opening a note hands off to the notes window. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileText, Pin } from 'lucide-react';
import type { Note } from '../types/electron';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import ConfirmDeleteDialog from './components/ConfirmDeleteDialog';
import { useActionPanel } from './components/ActionPanel';
import { DetailRows, formatDate, ListPane, ManagerHeader } from './components/ManagerKit';
import { noteActions, previewHtml, THEME_ACCENT } from './utils/notes';

const NotesSearchInline: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [notes, setNotes] = useState<Note[]>([]);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try { setNotes(await (query.trim() ? window.electron.noteSearch(query) : window.electron.noteGetAll())); } catch (e) { console.error('Failed to load notes:', e); }
  }, [query]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => setSelectedIndex(0), [query]);
  const selected = notes[selectedIndex] || null;

  /** Hide the launcher first (no flash), then open the notes window. */
  const openWindow = (note?: Note | null) => {
    void window.electron.hideWindow();
    void (note ? window.electron.openNotesWindow('edit', JSON.stringify(note)) : window.electron.openNotesWindow('create'));
    onClose();
  };

  const panel = useActionPanel(noteActions(selected, {
    newNote: () => openWindow(),
    open: () => openWindow(selected),
    duplicate: async () => { if (!selected) return; const dup = await window.electron.noteDuplicate(selected.id); void load(); if (dup) openWindow(dup); },
    togglePin: async () => { if (selected) { await window.electron.noteTogglePin(selected.id); void load(); } },
    exportNote: () => selected && window.electron.noteExportToFile(selected.id, 'markdown'),
    requestDelete: () => selected && setConfirmDelete(true),
    reload: () => void load(),
  }), { searchable: true });

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (confirmDelete || panel.handleKey(e)) return;
    if (e.key === 'Escape' || (e.key === 'Backspace' && !query)) { e.preventDefault(); onClose(); }
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(notes.length - 1, 0))); }
    else if (e.key === 'Enter' && selected) { e.preventDefault(); openWindow(selected); }
  };

  return (
    <div className="snippet-view flex flex-col h-full" onKeyDown={onKeyDown} tabIndex={-1}>
      <ManagerHeader inputRef={inputRef} query={query} setQuery={setQuery} placeholder="Search notes..." onBack={onClose} onCreate={() => openWindow()} createTitle="Create Note" />
      <div className="flex-1 flex min-h-0">
        <ListPane items={notes} selectedIndex={selectedIndex} setSelectedIndex={setSelectedIndex} onOpen={openWindow} loading={false} noun="note" searching={Boolean(query)} onCreate={() => openWindow()}
          renderItem={(note) => (
            <div className="flex items-center gap-2">
              <FileText className="w-3.5 h-3.5 text-white/40 flex-shrink-0" />
              <span className="text-white/80 text-[13px] truncate font-medium leading-tight">{note.title || 'Untitled'}</span>
              {note.pinned && <Pin className="w-3 h-3 text-amber-300/80 flex-shrink-0" />}
            </div>
          )} />
        <div className="flex-1 flex flex-col min-h-0">
          {selected ? (
            <>
              <div className="flex-1 overflow-y-auto custom-scrollbar p-5">
                <div className="leading-relaxed" dangerouslySetInnerHTML={{ __html: previewHtml(selected.content, THEME_ACCENT[selected.theme]) }} />
              </div>
              <div className="flex-shrink-0 px-5 py-3 border-t border-[var(--snippet-divider)] space-y-1.5">
                <DetailRows rows={[['Name', selected.title || '-'], ['Characters', selected.content.length.toLocaleString()], ['Date', formatDate(selected.updatedAt || selected.createdAt)]]} />
              </div>
            </>
          ) : <div className="flex items-center justify-center h-full text-white/50"><p className="text-sm">Select a note to preview</p></div>}
        </div>
      </div>
      <ExtensionActionFooter leftContent={<span className="truncate">{notes.length} notes</span>}
        primaryAction={selected ? { label: 'Open Note', onClick: () => openWindow(selected), shortcut: ['↩'] } : undefined}
        actionsButton={{ label: 'Actions', onClick: () => panel.setOpen(true), shortcut: ['⌘', 'K'] }} />
      {panel.panel}
      {confirmDelete && selected && (
        <ConfirmDeleteDialog title="Delete Note" target={selected.title || 'Untitled'} onCancel={() => setConfirmDelete(false)} onConfirm={async () => {
          await window.electron.noteDelete(selected.id);
          setSelectedIndex((i) => Math.max(0, i - 1));
          setConfirmDelete(false);
          void load();
        }} />
      )}
    </div>
  );
};

export default NotesSearchInline;
