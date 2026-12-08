/** Snippet manager: search with list/preview split, create/edit form, and actions. */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { FileText, Pin, PinOff, Pencil, Copy, Clipboard, Trash2, Files, TextCursorInput, Variable, Hash, Clock, Calendar, CalendarClock, Plus } from 'lucide-react';
import type { Snippet } from '../types/electron';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { useActionPanel, type PanelAction } from './components/ActionPanel';
import { useI18n } from './i18n';
import { MenuList, Popover, type MenuOption } from './components/Menu';
import {
  DetailRows, FIELD, FillValuesDialog, FormRow, FormView, formatDate, Hint, ListPane, ManagerHeader, MAX_INLINE_ARGS, withDefaults, type ArgField,
} from './components/ManagerKit';

const INVALID_KEYWORD_CHARS = /["'`]/;

/** `{argument name="X" default="Y"}` or `{argument:X}` → field. */
function parseArgument(token: string): ArgField | null {
  if (!token.trim().startsWith('argument')) return null;
  const name = (token.match(/name\s*=\s*"([^"]+)"/i)?.[1] || token.trim().match(/^argument(?::|\s+)(.+)$/i)?.[1] || '').trim();
  return name ? { key: name.toLowerCase(), name, defaultValue: token.match(/default\s*=\s*"([^"]*)"/i)?.[1] } : null;
}

function argumentFields(content: string): ArgField[] {
  const fields = new Map<string, ArgField>();
  for (const [, token] of content.matchAll(/\{([^}]+)\}/g)) {
    const field = parseArgument(token);
    if (field && !fields.has(field.key)) fields.set(field.key, field);
  }
  return [...fields.values()];
}

/** The content with argument placeholders replaced by (highlighted) values. */
function renderPreview(content: string, values: Record<string, string>): React.ReactNode {
  return content.split(/(\{[^}]+\})/g).map((part, i) => {
    const arg = parseArgument(part.match(/^\{([^}]+)\}$/)?.[1] || '');
    return arg
      ? <span key={i} className="text-emerald-300 font-medium">{values[arg.key] || values[arg.name] || arg.defaultValue || ''}</span>
      : <span key={i}>{part}</span>;
  });
}

const PLACEHOLDERS: MenuOption[] = [
  { group: 'Snippets', label: 'Cursor Position', value: '{cursor-position}', icon: <TextCursorInput className="w-3.5 h-3.5 text-white/45" /> },
  { group: 'Snippets', label: 'Clipboard Text', value: '{clipboard}', icon: <Clipboard className="w-3.5 h-3.5 text-white/45" /> },
  { group: 'Snippets', label: 'Argument', value: '{argument name="Argument"}', icon: <Variable className="w-3.5 h-3.5 text-white/45" /> },
  { group: 'Snippets', label: 'UUID', value: '{random:UUID}', icon: <Hash className="w-3.5 h-3.5 text-white/45" /> },
  { group: 'Date & Time', label: 'Time', value: '{time}', icon: <Clock className="w-3.5 h-3.5 text-white/45" /> },
  { group: 'Date & Time', label: 'Date', value: '{date}', icon: <Calendar className="w-3.5 h-3.5 text-white/45" /> },
  { group: 'Date & Time', label: 'Date & Time', value: '{date:YYYY-MM-DD} {time:HH:mm}', icon: <CalendarClock className="w-3.5 h-3.5 text-white/45" /> },
  { group: 'Date & Time', label: 'Custom Date', value: '{date:YYYY-MM-DD}', icon: <Calendar className="w-3.5 h-3.5 text-white/45" /> },
].map((option) => ({ ...option, searchText: option.value }));

type SnippetData = { name: string; content: string; keyword?: string };

const SnippetForm: React.FC<{ snippet?: Snippet; onSave: (data: SnippetData) => Promise<void>; onCancel: () => void }> = ({ snippet, onSave, onCancel }) => {
  const [name, setName] = useState(snippet?.name || '');
  const [content, setContent] = useState(snippet?.content || '');
  const [keyword, setKeyword] = useState(snippet?.keyword || '');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [menuOpen, setMenuOpen] = useState(false);
  const contentRef = useRef<HTMLTextAreaElement>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  const insert = (placeholder: string) => {
    setMenuOpen(false);
    const textarea = contentRef.current;
    if (!textarea) return;
    const { selectionStart: start, selectionEnd: end } = textarea;
    setContent(content.slice(0, start) + placeholder + content.slice(end));
    requestAnimationFrame(() => {
      textarea.focus();
      textarea.setSelectionRange(start + placeholder.length, start + placeholder.length);
    });
  };

  const save = () => {
    const next: Record<string, string> = {};
    if (!name.trim()) next.name = 'Name is required';
    if (!content.trim()) next.content = 'Snippet content is required';
    if (INVALID_KEYWORD_CHARS.test(keyword.trim())) next.keyword = 'Keyword cannot include ", \', or `';
    if (Object.keys(next).length) return setErrors(next);
    onSave({ name: name.trim(), content, keyword: keyword.trim() || undefined })
      .catch((error: any) => setErrors({ form: String(error?.message || '').trim() || 'Failed to save snippet.' }));
  };
  const edit = (setter: (value: string) => void, key: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    setter(e.target.value);
    setErrors((prev) => ({ ...prev, [key]: '' }));
  };

  return (
    <FormView title={snippet ? 'Edit Snippet' : 'Create Snippet'} status={errors.form} saveLabel="Save Snippet" onSave={save} onCancel={onCancel}>
      <FormRow label="Name" error={errors.name}>
        <input autoFocus type="text" value={name} onChange={edit(setName, 'name')} placeholder="Snippet name" className={FIELD} />
      </FormRow>
      <FormRow label="Snippet" error={errors.content}>
        <textarea ref={contentRef} value={content} onChange={edit(setContent, 'content')} rows={6}
          placeholder={'Type your snippet content here...\nUse {clipboard}, {date}, {time} for dynamic values'}
          className={`${FIELD} font-mono resize-y leading-relaxed`} />
        <div className="relative mt-2">
          <button ref={menuButtonRef} type="button" onClick={() => setMenuOpen(!menuOpen)}
            className="px-2.5 py-1.5 text-[11px] rounded-md border border-[rgba(124,136,154,0.24)] bg-white/[0.04] text-[var(--text-secondary)] hover:bg-white/[0.08] transition-colors">
            Insert Dynamic Value
          </button>
        </div>
        <Hint>Include <strong className="text-white/40">{'{Dynamic Placeholders}'}</strong> for context like the copied text or the current date</Hint>
      </FormRow>
      <FormRow label="Keyword" error={errors.keyword}>
        <input type="text" value={keyword} onChange={edit(setKeyword, 'keyword')} placeholder="Optional keyword" className={FIELD} />
        <Hint>Typing this keyword in the snippet search instantly targets this snippet for replacement.<br />Disallowed characters: ", ', `</Hint>
      </FormRow>
      {menuOpen && (
        <Popover anchorRef={menuButtonRef} width={260} onClose={() => setMenuOpen(false)}>
          {(maxHeight) => <MenuList options={PLACEHOLDERS} maxHeight={maxHeight} noResultsText="No dynamic values" onPick={(o) => insert(o.value)} onClose={() => { setMenuOpen(false); contentRef.current?.focus(); }} />}
        </Popover>
      )}
    </FormView>
  );
};

type Prompt = { snippet: Snippet; mode: 'paste' | 'copy'; fields: ArgField[]; values: Record<string, string> };

const SnippetManager: React.FC<{ onClose: () => void; initialView: 'search' | 'create' }> = ({ onClose, initialView }) => {
  const { t } = useI18n();
  const [view, setView] = useState<'search' | 'create' | 'edit'>(initialView);
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  const [query, setQuery] = useState('');
  const [argValues, setArgValues] = useState<Record<string, Record<string, string>>>({});
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [importResult, setImportResult] = useState<{ imported: number; skipped: number; error?: string } | null>(null);
  const [editing, setEditing] = useState<Snippet | undefined>();
  const [frontmostAppName, setFrontmostAppName] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    setLoading(true);
    try { setSnippets(await window.electron.snippetGetAll()); } catch (e) { console.error('Failed to load snippets:', e); }
    setLoading(false);
  };
  const refreshFrontmost = () => window.electron.getLastFrontmostApp().then((app) => setFrontmostAppName(app?.name || null), () => {});

  useEffect(() => {
    void load();
    if (view === 'search') inputRef.current?.focus();
    void refreshFrontmost();
    return window.electron.onWindowShown(() => {
      if (view === 'search') inputRef.current?.focus();
      void refreshFrontmost();
    });
  }, [view]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? snippets.filter((s) => [s.name, s.content, s.keyword || ''].some((text) => text.toLowerCase().includes(q))) : snippets;
  }, [snippets, query]);
  useEffect(() => setSelectedIndex(0), [filtered]);

  const selected = filtered[selectedIndex];
  // Typing a snippet's exact keyword targets it, whatever is selected.
  const active = (query.trim() && snippets.find((s) => (s.keyword || '').trim().toLowerCase() === query.trim().toLowerCase())) || selected;
  const activeFields = useMemo(() => (active ? argumentFields(active.content) : []), [active]);
  const activeValues = active ? argValues[active.id] || {} : {};

  const run = async (mode: 'paste' | 'copy', snippet = active) => {
    if (!snippet) return;
    try {
      const fields = argumentFields(snippet.content);
      if (!fields.length) {
        await (mode === 'paste' ? window.electron.snippetPaste(snippet.id) : window.electron.snippetCopyToClipboard(snippet.id));
        return;
      }
      const values = withDefaults(fields, argValues[snippet.id]);
      if (fields.length > MAX_INLINE_ARGS) return setPrompt({ snippet, mode, fields, values });
      await (mode === 'paste' ? window.electron.snippetPasteResolved(snippet.id, values) : window.electron.snippetCopyToClipboardResolved(snippet.id, values));
      setArgValues(({ [snippet.id]: _, ...rest }) => rest);
    } catch (e) {
      console.error(`Failed to ${mode} snippet:`, e);
    }
  };

  const confirmPrompt = async () => {
    if (!prompt) return;
    try {
      const { snippet, mode, values } = prompt;
      await (mode === 'paste' ? window.electron.snippetPasteResolved(snippet.id, values) : window.electron.snippetCopyToClipboardResolved(snippet.id, values));
      setPrompt(null);
    } catch (e) {
      console.error('Failed to resolve snippet dynamic values:', e);
    }
  };

  const mutate = (label: string, fn: () => Promise<unknown>) => async () => {
    try { await fn(); await load(); } catch (e) { console.error(`Failed to ${label}:`, e); }
  };
  const create = () => { setEditing(undefined); setView('create'); };
  const pasteLabel = frontmostAppName ? `Paste in ${frontmostAppName}` : 'Paste';

  const actions: PanelAction[] = [
    { title: pasteLabel, icon: <Clipboard className="w-4 h-4" />, shortcut: ['↩'], execute: () => run('paste') },
    { title: 'Copy to Clipboard', icon: <Copy className="w-4 h-4" />, shortcut: ['⌘', '↩'], execute: () => run('copy') },
    { title: 'Create Snippet', icon: <Plus className="w-4 h-4" />, shortcut: ['⌘', 'N'], execute: create },
    {
      title: active?.pinned ? 'Unpin Snippet' : 'Pin Snippet', icon: active?.pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />,
      shortcut: ['⇧', '⌘', 'P'], execute: mutate('toggle pin', async () => active && window.electron.snippetTogglePin(active.id)),
    },
    { title: 'Edit Snippet', icon: <Pencil className="w-4 h-4" />, shortcut: ['⌘', 'E'], execute: () => { if (active) { setEditing(active); setView('edit'); } } },
    { title: 'Duplicate Snippet', icon: <Files className="w-4 h-4" />, shortcut: ['⌘', 'D'], execute: mutate('duplicate snippet', async () => active && window.electron.snippetDuplicate(active.id)) },
    { title: 'Export Snippets', icon: <Files className="w-4 h-4" />, shortcut: ['⇧', '⌘', 'S'], execute: () => window.electron.snippetExport() },
    {
      title: 'Import Snippets', icon: <Files className="w-4 h-4" />, shortcut: ['⇧', '⌘', 'I'],
      execute: async () => {
        const result = await window.electron.snippetImport();
        await load();
        if (result.imported > 0 || result.skipped > 0 || result.error) {
          setImportResult(result);
          setTimeout(() => setImportResult(null), 4000);
        }
      },
    },
    { title: 'Delete Snippet', icon: <Trash2 className="w-4 h-4" />, shortcut: ['⌃', 'X'], style: 'destructive', execute: mutate('delete snippet', async () => active && window.electron.snippetDelete(active.id)) },
    {
      title: 'Delete All Snippets', icon: <Trash2 className="w-4 h-4" />, shortcut: ['⌃', '⇧', 'X'], style: 'destructive',
      execute: mutate('delete all snippets', async () => { await window.electron.snippetDeleteAll(); setQuery(''); }),
    },
  ];
  const panel = useActionPanel(actions);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (prompt || panel.handleKey(e)) return;
    // ⌘1–⌘9 paste the Nth snippet.
    if (e.metaKey && !e.shiftKey && !e.ctrlKey && !e.altKey && /^[1-9]$/.test(e.key) && Number(e.key) <= filtered.length) {
      e.preventDefault();
      return void run('paste', filtered[Number(e.key) - 1]);
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setSelectedIndex((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), Math.max(filtered.length - 1, 0)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!e.repeat) void run('paste');
    } else if (e.key === 'Escape' || (e.key === 'Backspace' && !query)) {
      e.preventDefault();
      onClose();
    }
  };

  if (view !== 'search') {
    const backToSearch = () => { setEditing(undefined); setView('search'); setTimeout(() => inputRef.current?.focus(), 50); };
    return (
      <SnippetForm snippet={view === 'edit' ? editing : undefined} onCancel={backToSearch}
        onSave={async (data) => {
          // A failure stays in the form, with the reason, so nothing typed is lost.
          await (view === 'edit' && editing ? window.electron.snippetUpdate(editing.id, data) : window.electron.snippetCreate(data));
          backToSearch();
        }} />
    );
  }

  const plural = (n: number, word: string) => `${n} ${word}${n !== 1 ? 's' : ''}`;
  return (
    <div className="snippet-view snippet-search-view w-full h-full flex flex-col" onKeyDown={onKeyDown} tabIndex={-1}>
      <ManagerHeader inputRef={inputRef} query={query} setQuery={setQuery} placeholder="Search snippets..." onBack={onClose} onCreate={create} createTitle="Create Snippet"
        args={active && activeFields.length ? {
          fields: activeFields, values: withDefaults(activeFields, activeValues), idKey: active.id, gap: 'gap-1.5', minStartRatio: 0.26, gapPx: 8, onSubmit: () => void run('paste'),
          onChange: (key, value) => setArgValues((prev) => ({ ...prev, [active.id]: { ...withDefaults(activeFields, prev[active.id]), [key]: value } })),
        } : undefined} />

      {importResult && (
        <div className={`px-5 py-2 text-xs flex items-center gap-2 border-b ${importResult.error ? 'text-rose-300 bg-rose-500/10 border-rose-500/20' : importResult.imported > 0
          ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/20' : 'text-amber-300 bg-amber-500/10 border-amber-500/20'}`}>
          {importResult.error ? t('snippets.importFailed', { error: importResult.error }) : importResult.imported > 0
            ? `✓ Imported ${plural(importResult.imported, 'snippet')}${importResult.skipped > 0 ? ` · ${plural(importResult.skipped, 'duplicate')} skipped` : ''}`
            : `All ${plural(importResult.skipped, 'snippet')} already exist — nothing to import`}
        </div>
      )}

      <div className="flex-1 flex min-h-0">
        <ListPane items={filtered} selectedIndex={selectedIndex} setSelectedIndex={setSelectedIndex} onOpen={(s) => void run('paste', s)}
          loading={loading} noun="snippet" searching={Boolean(query)} onCreate={create}
          renderItem={(snippet, index) => (
            <div className="flex items-start gap-2">
              <div className="text-white/40 flex-shrink-0 mt-0.5"><FileText className="w-3.5 h-3.5" /></div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-white/80 text-[13px] truncate font-medium leading-tight">{snippet.name}</span>
                  {snippet.pinned && <Pin className="w-3 h-3 text-amber-300/80 flex-shrink-0" />}
                  {snippet.keyword && <code className="text-[10px] px-1.5 py-0.5 rounded bg-white/[0.08] text-white/40 flex-shrink-0">{snippet.keyword}</code>}
                </div>
                <div className="text-white/30 text-[11px] truncate mt-0.5 leading-tight">{snippet.content.split('\n')[0]}</div>
              </div>
              {index < 9 && (
                <span className="inline-flex items-center gap-0.5 flex-shrink-0 mt-0.5">
                  {['⌘', index + 1].map((key) => (
                    <kbd key={key} className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--kbd-bg)] text-[10px] font-medium text-[var(--text-muted)]">{key}</kbd>
                  ))}
                </span>
              )}
            </div>
          )} />

        <div className="flex-1 overflow-y-auto custom-scrollbar">
          {selected ? (
            <div className="p-5">
              <pre className="text-white/80 text-sm whitespace-pre-wrap break-words font-mono leading-relaxed">{renderPreview(selected.content, argValues[selected.id] || {})}</pre>
              <div className="mt-4 pt-3 border-t border-[var(--snippet-divider)] space-y-1.5">
                <DetailRows rows={[['Name', selected.name || '-'], ['Tag', selected.keyword || '-'], ['Date', formatDate(selected.updatedAt || selected.createdAt)]]} />
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-center h-full text-white/50"><p className="text-sm">Select a snippet to preview</p></div>
          )}
        </div>
      </div>

      <ExtensionActionFooter leftContent={<span className="truncate">{filtered.length} snippets</span>}
        primaryAction={active ? { label: pasteLabel, onClick: () => run('paste'), shortcut: ['↩'] } : undefined}
        actionsButton={{ label: 'Actions', onClick: () => panel.setOpen(true), shortcut: ['⌘', 'K'] }} />

      {prompt && (
        <FillValuesDialog title="Fill Dynamic Values" fields={prompt.fields} values={prompt.values} onChange={(values) => setPrompt({ ...prompt, values })}
          onCancel={() => setPrompt(null)} onSubmit={() => void confirmPrompt()} submitLabel={prompt.mode === 'paste' ? 'Paste' : 'Copy'}>
          <div className="pt-2">
            <div className="text-[11px] uppercase tracking-wider text-white/35 mb-1.5">Preview</div>
            <div className="rounded-lg border border-[var(--snippet-divider)] bg-white/[0.04] px-3 py-2 text-sm text-white/85 whitespace-pre-wrap break-words font-mono">
              {renderPreview(prompt.snippet.content, prompt.values)}
            </div>
          </div>
        </FillValuesDialog>
      )}
      {panel.panel}
    </div>
  );
};

export default SnippetManager;
