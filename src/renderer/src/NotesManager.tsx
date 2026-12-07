/**
 * The notes window: a block editor (markdown shortcuts, "/" commands, drag
 * to reorder, checkboxes, find), a searchable notes list, and actions.
 */
import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowDown, ArrowUp, Bold, Code, FileText, GripVertical, Italic, LayoutList, Link, List, ListChecks, ListOrdered, Minus, Pin, PinOff, Plus,
  Quote, Search, SquareCode, Strikethrough, Type, Underline, X,
} from 'lucide-react';
import type { Note, NoteTheme } from '../types/electron';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { BrowseOverlay } from './components/BrowseOverlay';
import ConfirmDeleteDialog from './components/ConfirmDeleteDialog';
import { useActionPanel } from './components/ActionPanel';
import { useI18n } from './i18n';
import { isImeComposing } from './utils/keyboard';
import { MenuList, type MenuOption } from './components/Menu';
import {
  detectPrefix, escapeHtml, formatRelativeTime, hasInlineFormatting, inlineHtml, newBlock, noteActions, noteTitle, orderedNumber, parseBlocks,
  previewHtml, serializeBlocks, THEME_ACCENT, toggleCheckboxLine, type Block, type BlockType,
} from './utils/notes';

const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const LIST_TYPES: BlockType[] = ['bullet', 'ordered', 'checkbox'];
const TEXT_CLASS: Record<BlockType, string> = {
  h1: 'text-[22px] font-bold text-[var(--text-primary)]', h2: 'text-[17px] font-semibold text-[var(--text-primary)]', h3: 'text-[14px] font-semibold text-[var(--text-primary)]',
  paragraph: 'text-[13px] text-[var(--text-secondary)]', bullet: 'text-[13px] text-[var(--text-secondary)]', ordered: 'text-[13px] text-[var(--text-secondary)]',
  checkbox: 'text-[13px] text-[var(--text-secondary)]', blockquote: 'text-[13px] text-[var(--text-muted)] italic',
  code: 'text-[12px] font-mono text-[var(--text-secondary)] bg-[var(--input-bg)] rounded px-2 py-1 whitespace-pre', divider: '',
};
const textClass = (b: Block) => (b.type === 'checkbox' && b.checked ? 'text-[13px] text-[var(--text-subtle)] line-through' : TEXT_CLASS[b.type]);
const GRIP_HEIGHT: Partial<Record<BlockType, string>> = { h1: 'h-[36px]', h2: 'h-[28px]', h3: 'h-[23px]' };
const PLACEHOLDER: Partial<Record<BlockType, string>> = { h1: 'Heading 1', h2: 'Heading 2', h3: 'Heading 3', paragraph: "Type '/' for commands..." };

const SLASH_COMMANDS: MenuOption[] = ([
  ['paragraph', 'Text', <Type size={14} />, 'text paragraph plain'], ['h1', 'Heading 1', <span className="text-xs font-bold">H1</span>, 'heading h1 title'],
  ['h2', 'Heading 2', <span className="text-xs font-bold">H2</span>, 'heading h2'], ['h3', 'Heading 3', <span className="text-xs font-bold">H3</span>, 'heading h3'],
  ['bullet', 'Bullet List', <List size={14} />, 'bullet list unordered'], ['ordered', 'Numbered List', <ListOrdered size={14} />, 'numbered ordered list'],
  ['checkbox', 'To-Do', <ListChecks size={14} />, 'todo checkbox task check'], ['blockquote', 'Quote', <Quote size={14} />, 'quote blockquote'],
  ['code', 'Code', <SquareCode size={14} />, 'code snippet'], ['divider', 'Divider', <Minus size={14} />, 'divider line separator hr'],
] as const).map(([value, label, icon, searchText]) => ({ value, label, icon, searchText }));

/** Caret offset within a block's text (blocks are single text nodes). */
function caretOffset(el?: HTMLElement | null): number {
  const sel = window.getSelection();
  if (!el || !sel || !sel.isCollapsed || !sel.rangeCount) return 0;
  const range = sel.getRangeAt(0);
  return el.contains(range.startContainer) ? range.startOffset : 0;
}

function placeCaret(el: HTMLElement, offset: number): void {
  el.focus();
  const range = document.createRange();
  const node = el.firstChild;
  if (node?.nodeType === Node.TEXT_NODE) {
    range.setStart(node, Math.min(offset, node.textContent?.length || 0));
    range.collapse(true);
  } else {
    range.selectNodeContents(el);
    range.collapse(offset <= 0);
  }
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}
const placeCaretSoon = (el: HTMLElement, offset: number) => requestAnimationFrame(() => placeCaret(el, offset));

export interface BlockEditorHandle {
  wrapSelection: (prefix: string, suffix: string) => void;
  insertBlockType: (type: BlockType) => void;
  /** The text as typed so far, including what has not reached onContentChange yet. */
  content: () => string;
}

const BlockEditor = React.forwardRef<BlockEditorHandle, {
  initialContent: string; onContentChange: (content: string) => void; accent: string; findQuery?: string; findActiveIndex: number; onFindCount: (count: number) => void;
}>(({ initialContent, onContentChange, accent, findQuery, findActiveIndex, onFindCount }, handleRef) => {
  const [blocks, setBlocks] = useState<Block[]>(() => parseBlocks(initialContent));
  const blocksRef = useRef(blocks);
  blocksRef.current = blocks;
  const containerRef = useRef<HTMLDivElement>(null);
  const els = useRef(new Map<string, HTMLDivElement>());
  const pendingFocus = useRef<{ id: string; offset: number } | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [slash, setSlash] = useState<{ blockId: string; top: number; left: number } | null>(null);
  const [drag, setDrag] = useState<{ from: number | null; over: number | null }>({ from: null, over: null });

  const update = (id: string, patch: Partial<Block>) => setBlocks((prev) => prev.map((b) => (b.id === id ? { ...b, ...patch } : b)));
  const focusLater = (id: string, offset: number) => { pendingFocus.current = { id, offset }; };

  // Undo history: snapshots with live text, debounced while typing.
  const history = useRef<{ stack: Block[][]; index: number; timer: ReturnType<typeof setTimeout> | null; restoring: boolean }>({ stack: [blocks.map((b) => ({ ...b }))], index: 0, timer: null, restoring: false });
  const snapshot = () => blocksRef.current.map((b) => ({ ...b, content: els.current.get(b.id)?.textContent ?? b.content }));
  const pushHistory = (immediate = false) => {
    const h = history.current;
    if (h.restoring) return;
    if (h.timer) clearTimeout(h.timer);
    const push = () => {
      h.timer = null;
      h.stack = [...h.stack.slice(0, h.index + 1), snapshot()].slice(-100);
      h.index = h.stack.length - 1;
    };
    if (immediate) push(); else h.timer = setTimeout(push, 500);
  };
  const restore = (step: -1 | 1) => {
    const h = history.current;
    if (step < 0 ? h.index <= 0 : h.index >= h.stack.length - 1) return;
    if (step < 0) {
      if (h.timer) { clearTimeout(h.timer); h.timer = null; }
      h.stack[h.index] = snapshot();
    }
    h.index += step;
    const target = h.stack[h.index];
    h.restoring = true;
    setBlocks(target.map((b) => ({ ...b })));
    requestAnimationFrame(() => {
      for (const b of target) { const el = els.current.get(b.id); if (el && el.textContent !== b.content) el.textContent = b.content; }
      h.restoring = false;
    });
  };

  // Open with the caret on a fresh line: the first line of an empty note, else a new line at the end.
  useEffect(() => {
    const hasContent = blocksRef.current.some((b) => b.content.trim() || b.type === 'divider');
    const target = hasContent ? newBlock() : blocksRef.current[0];
    if (hasContent) setBlocks((prev) => [...prev, target]);
    setTimeout(() => { const el = els.current.get(target.id); if (el) placeCaretSoon(el, 0); }, 50);
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => onContentChange(serializeBlocks(blocks)), 300);
    return () => clearTimeout(timer);
  }, [blocks]);

  useEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = null;
    setTimeout(() => { const el = els.current.get(pending.id); if (el) placeCaretSoon(el, pending.offset); }, 0);
  });

  /** Turn a block into a divider with an empty paragraph after it. */
  const makeDivider = (id: string) => {
    const para = newBlock();
    setBlocks((prev) => prev.flatMap((b) => (b.id === id ? [{ ...b, type: 'divider' as const, content: '' }, para] : [b])));
    focusLater(para.id, 0);
  };

  const onInput = (block: Block) => {
    const el = els.current.get(block.id);
    if (!el) return;
    const text = el.textContent || '';
    const prefix = block.type === 'paragraph' ? detectPrefix(text) : null;
    if (prefix) {
      setSlash(null);
      if (prefix.type === 'divider') return makeDivider(block.id);
      el.textContent = prefix.content;
      placeCaretSoon(el, prefix.content.length);
      return update(block.id, { type: prefix.type, content: prefix.content, checked: prefix.checked });
    }
    if (text === '/') {
      const rect = el.getBoundingClientRect();
      el.textContent = '';
      update(block.id, { content: '' });
      return setSlash({ blockId: block.id, top: rect.bottom + 4, left: rect.left });
    }
    update(block.id, { content: text });
    pushHistory();
  };

  const chooseSlash = (type: BlockType) => {
    if (!slash) return;
    const { blockId } = slash;
    setSlash(null);
    if (type === 'divider') return makeDivider(blockId);
    const el = els.current.get(blockId);
    if (el) el.textContent = '';
    update(blockId, { type, content: '', checked: type === 'checkbox' ? false : undefined });
    focusLater(blockId, 0);
  };

  const wrapSelection = (prefix: string, suffix: string) => {
    const sel = window.getSelection();
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
    const selected = range?.toString();
    if (!range || !selected) return;
    // Wrapping a bare URL as a link uses it as the target too.
    const url = prefix === '[' && suffix === '](url)' && /^https?:\/\/\S+$/i.test(selected.trim()) ? selected.trim() : null;
    range.deleteContents();
    range.insertNode(document.createTextNode(url ? `[${url}](${url})` : prefix + selected + suffix));
    const el = range.startContainer.parentElement?.closest<HTMLElement>('[data-block-id]');
    if (el?.dataset.blockId) update(el.dataset.blockId, { content: el.textContent || '' });
  };
  const formatted = (fn: () => void) => { pushHistory(true); fn(); pushHistory(true); };

  /** Move the caret to the nearest editable block before or after this one. */
  const moveTo = (index: number, step: 1 | -1, e: React.KeyboardEvent) => {
    for (let i = index + step; i >= 0 && i < blocksRef.current.length; i += step) {
      const target = blocksRef.current[i];
      if (target.type === 'divider') continue;
      const el = els.current.get(target.id);
      if (el) { e.preventDefault(); placeCaret(el, step > 0 ? 0 : target.content.length); }
      return;
    }
  };

  const FORMAT_KEYS: Record<string, [string, string]> = { b: ['**', '**'], i: ['*', '*'], e: ['`', '`'], u: ['<u>', '</u>'] };
  const onKeyDown = (e: React.KeyboardEvent, block: Block) => {
    // Enter or Backspace that confirms or edits an IME composition belongs to the IME.
    if (isImeComposing(e.nativeEvent, e.keyCode)) return;
    const el = els.current.get(block.id);
    const meta = e.metaKey || e.ctrlKey;
    const index = blocksRef.current.findIndex((b) => b.id === block.id);
    const offset = caretOffset(el);
    const length = el?.textContent?.length || 0;
    const collapsed = window.getSelection()?.isCollapsed;
    if (slash?.blockId === block.id && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape'].includes(e.key)) return;
    if (meta && e.key === 'z') { e.preventDefault(); return restore(e.shiftKey ? 1 : -1); }

    if (e.key === 'Enter' && !e.shiftKey && !meta) {
      e.preventDefault();
      pushHistory(true);
      const text = el?.textContent || '';
      const [before, after] = [text.slice(0, offset), text.slice(offset)];
      // Enter on an empty list item ends the list.
      if (LIST_TYPES.includes(block.type) && !before && !after) { update(block.id, { type: 'paragraph' }); return pushHistory(true); }
      const next = newBlock(LIST_TYPES.includes(block.type) ? block.type : 'paragraph', after);
      if (el) el.textContent = before;
      setBlocks((prev) => prev.flatMap((b) => (b.id === block.id ? [{ ...block, content: before }, next] : [b])));
      focusLater(next.id, 0);
      return pushHistory(true);
    }

    if (e.key === 'Backspace' && !meta && offset === 0 && collapsed) {
      e.preventDefault();
      pushHistory(true);
      const prev = blocksRef.current[index - 1];
      // At the start of a line: a styled block becomes text, else join the previous line.
      if (block.type !== 'paragraph') update(block.id, { type: 'paragraph', checked: undefined });
      else if (prev?.type === 'divider') { setBlocks((p) => p.filter((b) => b.id !== prev.id)); focusLater(block.id, 0); }
      else if (prev) {
        const merged = prev.content + block.content;
        const prevEl = els.current.get(prev.id);
        if (prevEl) prevEl.textContent = merged;
        setBlocks((p) => p.filter((b) => b.id !== block.id).map((b) => (b.id === prev.id ? { ...prev, content: merged } : b)));
        focusLater(prev.id, prev.content.length);
      }
      return pushHistory(true);
    }

    if (!meta && !e.shiftKey) {
      const atEnd = offset >= length;
      if (e.key === 'ArrowDown' && atEnd) return moveTo(index, 1, e);
      if (e.key === 'ArrowUp' && offset === 0) return moveTo(index, -1, e);
      if (!e.altKey && collapsed && e.key === 'ArrowLeft' && offset === 0) return moveTo(index, -1, e);
      if (!e.altKey && collapsed && e.key === 'ArrowRight' && atEnd) return moveTo(index, 1, e);
    }

    const wrap = meta && !e.altKey ? (e.shiftKey ? (e.key === 's' ? ['~~', '~~'] : null) : FORMAT_KEYS[e.key]) : null;
    if (wrap) { e.preventDefault(); return formatted(() => wrapSelection(wrap[0], wrap[1])); }
    if (meta && e.key === 'Enter' && block.type === 'checkbox') { e.preventDefault(); formatted(() => update(block.id, { checked: !block.checked })); }
  };

  useImperativeHandle(handleRef, () => ({
    wrapSelection: (prefix, suffix) => formatted(() => {
      const sel = window.getSelection();
      if (sel?.rangeCount && !sel.isCollapsed) return wrapSelection(prefix, suffix);
      // No selection: insert the markers at the caret of the focused (or last) block.
      const id = focusedId || blocksRef.current[blocksRef.current.length - 1]?.id;
      const el = id ? els.current.get(id) : null;
      if (!id || !el) return;
      el.focus();
      const offset = caretOffset(el);
      const text = el.textContent || '';
      const next = text.slice(0, offset) + prefix + suffix + text.slice(offset);
      el.textContent = next;
      placeCaretSoon(el, offset + prefix.length);
      update(id, { content: next });
    }),
    insertBlockType: (type) => formatted(() => {
      const block = newBlock(type);
      setBlocks((prev) => [...prev, block]);
      focusLater(block.id, 0);
    }),
    content: () => serializeBlocks(snapshot()),
  }));

  // Find: highlight matches with <mark>, the active one stronger.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    container.querySelectorAll('mark[data-find-highlight]').forEach((mark) => {
      const parent = mark.parentNode;
      parent?.replaceChild(document.createTextNode(mark.textContent || ''), mark);
      parent?.normalize();
    });
    const query = findQuery?.trim() ? findQuery.toLowerCase() : '';
    if (!query) return onFindCount(0);
    const hits: Array<{ node: Text; start: number }> = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (!node.parentElement || node.parentElement.tagName === 'STYLE') continue;
      const text = (node.textContent || '').toLowerCase();
      for (let at = text.indexOf(query); at >= 0; at = text.indexOf(query, at + query.length)) hits.push({ node, start: at });
    }
    onFindCount(hits.length);
    for (let i = hits.length - 1; i >= 0; i--) {
      const range = document.createRange();
      range.setStart(hits[i].node, hits[i].start);
      range.setEnd(hits[i].node, hits[i].start + query.length);
      const mark = document.createElement('mark');
      mark.setAttribute('data-find-highlight', '');
      Object.assign(mark.style, { borderRadius: '2px', padding: '0 1px', color: 'inherit', background: i === findActiveIndex ? 'rgba(234, 179, 8, 0.6)' : 'rgba(234, 179, 8, 0.25)' });
      if (i === findActiveIndex) mark.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      range.surroundContents(mark);
    }
  }, [findQuery, findActiveIndex, blocks]);

  const drop = (e: React.DragEvent, to: number) => {
    e.preventDefault();
    const from = drag.from;
    setDrag({ from: null, over: null });
    if (from === null || from === to) return;
    setBlocks((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to > from ? to - 1 : to, 0, moved);
      return next;
    });
  };

  return (
    <div ref={containerRef} className="flex-1 overflow-y-auto custom-scrollbar px-3 py-3 cursor-text" onClick={(e) => {
      if (e.target !== containerRef.current) return;
      // Clicking below the text focuses the trailing empty line, adding one if needed.
      const last = blocksRef.current[blocksRef.current.length - 1];
      if (last?.type === 'paragraph' && !last.content) { const el = els.current.get(last.id); if (el) placeCaretSoon(el, 0); return; }
      const block = newBlock();
      setBlocks((prev) => [...prev, block]);
      focusLater(block.id, 0);
    }}>
      {blocks.map((block, index) => {
        const rendered = focusedId !== block.id && block.type !== 'code' && hasInlineFormatting(block.content);
        return (
          <div key={block.id} className="relative group">
            {drag.over === index && drag.from !== null && drag.from !== index && <div className="absolute top-0 left-6 right-2 h-[2px] rounded-full" style={{ background: accent }} />}
            <div className={`flex items-start gap-1 rounded-md transition-all ${drag.from === index ? 'opacity-40' : ''}`}
              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDrag((d) => ({ ...d, over: index })); }} onDrop={(e) => drop(e, index)}>
              <div draggable onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', String(index)); setDrag({ from: index, over: null }); }}
                onDragEnd={() => setDrag({ from: null, over: null })}
                className={`flex-shrink-0 w-5 flex items-center justify-center cursor-grab opacity-0 group-hover:opacity-30 hover:!opacity-60 transition-opacity ${GRIP_HEIGHT[block.type] || 'h-[21px]'}`}>
                <GripVertical size={12} />
              </div>
              {block.type === 'divider' ? (
                <div className="flex-1 py-3 px-1"><div className="border-t border-[var(--ui-divider)]" /></div>
              ) : (
                <div className="flex-1 flex items-start gap-1.5 min-w-0" data-block-id={block.id}>
                  {block.type === 'checkbox' && (
                    <button onClick={() => update(block.id, { checked: !block.checked })} className="flex-shrink-0 mt-[3px] w-4 h-4 rounded border-2 flex items-center justify-center transition-colors"
                      style={{ borderColor: block.checked ? accent : `${accent}60`, background: block.checked ? `${accent}30` : 'transparent', color: accent }}>
                      {block.checked && <span className="text-[9px] font-bold">✓</span>}
                    </button>
                  )}
                  {block.type === 'bullet' && <span className="flex-shrink-0 mt-[9px] w-[5px] h-[5px] rounded-full" style={{ background: accent }} />}
                  {block.type === 'ordered' && <span className="flex-shrink-0 mt-[2px] text-[12px] text-[var(--text-subtle)] min-w-[16px] text-right font-medium">{orderedNumber(blocks, index)}.</span>}
                  {block.type === 'blockquote' && <div className="flex-shrink-0 w-[3px] self-stretch rounded-full mr-1" style={{ background: `${accent}50` }} />}
                  <div className="flex-1 relative min-w-0">
                    <div ref={(el) => {
                      if (!el) return void els.current.delete(block.id);
                      els.current.set(block.id, el);
                      if (!el.dataset.init) { el.textContent = block.content; el.dataset.init = '1'; }
                    }}
                      contentEditable={'plaintext-only' as any} suppressContentEditableWarning
                      onInput={() => onInput(block)} onKeyDown={(e) => onKeyDown(e, block)}
                      onFocus={() => { setFocusedId(block.id); if (slash && slash.blockId !== block.id) setSlash(null); }}
                      onBlur={() => setFocusedId((id) => (id === block.id ? null : id))}
                      className={`outline-none min-h-[24px] leading-[1.65] ${textClass(block)} ${rendered ? 'opacity-0' : ''}`}
                      data-placeholder={focusedId === block.id ? PLACEHOLDER[block.type] || '' : ''} />
                    {rendered && (
                      // Formatted text shows rendered until the line is focused; links open on click.
                      <div className={`absolute inset-0 cursor-text min-h-[24px] leading-[1.65] ${textClass(block)}`}
                        dangerouslySetInnerHTML={{ __html: inlineHtml(escapeHtml(block.content), 'var(--accent, #60a5fa)', true) }}
                        onClick={(e) => {
                          const href = (e.target as HTMLElement).closest<HTMLElement>('a[data-href]')?.dataset.href;
                          if (href) { e.preventDefault(); e.stopPropagation(); void window.electron.openUrl(href); return; }
                          setFocusedId(block.id);
                          els.current.get(block.id)?.focus();
                        }} />
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        );
      })}
      {slash && createPortal(
        <div className="fixed inset-0 z-[9998]" onClick={() => { setSlash(null); focusLater(slash.blockId, 0); }}>
          <div className="fixed z-[9999] w-[260px] overflow-hidden sc-dropdown-surface" onClick={(e) => e.stopPropagation()}
            style={{ top: Math.max(40, Math.min(slash.top, window.innerHeight - 380)), left: Math.max(8, Math.min(slash.left, window.innerWidth - 268)) }}>
            <MenuList options={SLASH_COMMANDS} maxHeight={320} searchPlaceholder="Filter..." noResultsText="No blocks found" tabPicks
              onPick={(o) => chooseSlash(o.value as BlockType)} onClose={() => { setSlash(null); focusLater(slash.blockId, 0); }} />
          </div>
        </div>,
        document.body,
      )}
      <style>{`[data-placeholder]:empty::before { content: attr(data-placeholder); color: var(--text-disabled, rgba(255,255,255,0.25)); pointer-events: none; position: absolute; }
        [data-placeholder]:empty { position: relative; }`}</style>
    </div>
  );
});

const Tooltip: React.FC<{ label: string; keys?: string[]; below?: boolean }> = ({ label, keys, below }) => (
  <div className={`absolute right-0 ${below ? 'top-full mt-1.5' : 'bottom-full mb-1.5'} pointer-events-none z-50 hidden group-hover/tip:block`}>
    <div className="flex items-center gap-1.5 px-2 py-1 bg-[var(--card-bg)] backdrop-blur-xl border border-[var(--ui-divider)] rounded-md shadow-xl whitespace-nowrap">
      <span className="text-[11px] text-[var(--text-muted)]">{label}</span>
      {keys?.map((k, i) => <kbd key={i} className="inline-flex items-center justify-center min-w-[18px] h-[16px] px-1 rounded bg-[var(--kbd-bg)] text-[10px] text-[var(--text-subtle)] font-medium">{k}</kbd>)}
    </div>
  </div>
);

const ToolButton: React.FC<{ icon: React.FC<any>; label: string; keys?: string[]; onClick: () => void; size?: number; className?: string; below?: boolean }> = ({
  icon: Icon, label, keys, onClick, size = 15, className = 'p-1.5 rounded text-[var(--text-subtle)] hover:text-[var(--text-muted)] hover:bg-[var(--bg-secondary)] transition-colors', below,
}) => (
  <div className="relative group/tip">
    <button onClick={onClick} className={className}><Icon size={size} /></button>
    <Tooltip label={label} keys={keys} below={below} />
  </div>
);

const TITLE_BUTTON = 'p-1.5 rounded-md text-[var(--text-disabled)] hover:text-[var(--text-muted)] hover:bg-[var(--bg-secondary)] transition-all duration-150';
const HEADINGS: Array<[BlockType, string, string]> = [['h1', 'Heading 1', 'text-[16px]'], ['h2', 'Heading 2', 'text-[14px]'], ['h3', 'Heading 3', 'text-[13px]']];
const WRAPS: Array<[React.FC<any>, string, string[], string, string]> = [
  [Bold, 'Bold', ['⌘', 'B'], '**', '**'], [Italic, 'Italic', ['⌘', 'I'], '*', '*'], [Strikethrough, 'Strikethrough', ['⇧', '⌘', 'S'], '~~', '~~'],
  [Underline, 'Underline', ['⌘', 'U'], '<u>', '</u>'], [Code, 'Inline code', ['⌘', 'E'], '`', '`'], [Link, 'Link', ['⌘', 'L'], '[', '](url)'],
];
const INSERTS: Array<[React.FC<any>, string, string[], BlockType]> = [
  [SquareCode, 'Code block', ['⌥', '⌘', 'C'], 'code'], [Quote, 'Blockquote', ['⇧', '⌘', 'B'], 'blockquote'], [ListOrdered, 'Ordered list', ['⇧', '⌘', '7'], 'ordered'],
  [List, 'Bullet list', ['⇧', '⌘', '8'], 'bullet'], [ListChecks, 'Task list', ['⇧', '⌘', '9'], 'checkbox'],
];

type NoteData = { title: string; icon: string; content: string; theme: NoteTheme };
/** Equal but for trailing whitespace (the editor opens with an empty line at the end). */
const sameText = (a: string, b: string) => a.trimEnd() === b.trimEnd();

const EditorView: React.FC<{
  note: Note | null; onSave: (data: NoteData) => Promise<boolean>; saveError: string; flushRef: React.MutableRefObject<(() => Promise<boolean>) | null>; onBrowse: () => void; onNewNote: () => void; onShowActions: () => void;
  showFind: boolean; setShowFind: (v: boolean) => void;
}> = ({ note, onSave, saveError, flushRef, onBrowse, onNewNote, onShowActions, showFind, setShowFind }) => {
  const [content, setContent] = useState(note?.content || '');
  const [showToolbar, setShowToolbar] = useState(false);
  const [showHeadings, setShowHeadings] = useState(false);
  const [find, setFind] = useState({ query: '', index: 0, count: 0 });
  const editorRef = useRef<BlockEditorHandle>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const icon = note?.icon || '';
  const theme = note?.theme || 'default';
  const title = useMemo(() => noteTitle(content), [content]);

  useEffect(() => { if (showFind) setTimeout(() => findRef.current?.focus(), 50); }, [showFind]);
  // Set while Escape's final save runs: a late autosave must not follow it with older text.
  const closing = useRef(false);
  // Autosave (the draft is only created once it has content; see the manager).
  useEffect(() => {
    // Only edits are saved: opening a note writes nothing (a stale copy must not overwrite a newer save).
    if (sameText(content, note?.content || '')) return;
    const timer = setTimeout(() => { if (!closing.current) void onSave({ title, icon, content, theme }); }, 400);
    return () => clearTimeout(timer);
  }, [title, icon, content, theme, note]);

  // Before another note replaces this one: save the text on screen if it has not been saved.
  // Saves until what is on screen is saved (typing can continue during a save);
  // resolves false, with this editor kept, if a save failed.
  flushRef.current = async () => {
    let saved = note?.content || '';
    for (let round = 0; round < 3; round++) {
      const live = editorRef.current?.content() ?? content;
      if (!live.trim() || sameText(live, saved)) return true;
      closing.current = true; // no older autosave after this
      if (!(await onSave({ title: noteTitle(live) || 'Untitled', icon, content: live, theme }))) {
        closing.current = false;
        return false;
      }
      saved = live;
    }
    // Still typing after three saves: keep this editor (autosaving again) rather than drop the newest text.
    if (sameText(editorRef.current?.content() ?? content, saved)) return true;
    closing.current = false;
    return false;
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isImeComposing(e, e.keyCode)) return;
      const meta = e.metaKey || e.ctrlKey;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (showFind) return setShowFind(false);
        if (showToolbar) return setShowToolbar(false);
        if (closing.current) return;
        // Save what is on screen (typing reaches `content` after a pause), then close;
        // an empty note needs no save, and a failed save keeps the window open.
        const live = editorRef.current?.content() ?? content;
        closing.current = true;
        void (live.trim() ? onSave({ title: noteTitle(live) || 'Untitled', icon, content: live, theme }) : Promise.resolve(true))
          .then((saved) => { if (saved) window.close(); else closing.current = false; });
        return;
      }
      if (meta && !e.altKey && e.key === 'f' && !e.shiftKey) { e.preventDefault(); setShowFind(true); setTimeout(() => findRef.current?.focus(), 50); return; }
      // Format toolbar: ⌥⌘, or ⇧⌘, (⇧, is < on macOS).
      if (meta && (e.key === ',' || e.key === '<' || e.code === 'Comma') && (e.altKey || e.shiftKey)) { e.preventDefault(); setShowToolbar((v) => !v); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [showToolbar, showFind, title, icon, content, theme, onSave, setShowFind]);

  const closeFind = () => { setShowFind(false); setFind({ query: '', index: 0, count: 0 }); };
  const stepFind = (step: number) => setFind((f) => ({ ...f, index: (f.index + step + f.count) % f.count }));
  const small = 'p-0.5 rounded hover:bg-[var(--bg-secondary)] text-[var(--text-subtle)]';

  return (
    <div className="flex flex-col h-full relative">
      <div className="flex items-center px-3 py-2 border-b border-[var(--ui-divider)]" style={{ WebkitAppRegion: 'drag' } as any}>
        <div className="flex-shrink-0 w-[68px]" />
        <div className="flex-1 flex items-center justify-center gap-1.5 truncate mx-2">
          {icon && <span className="text-[13px]">{icon}</span>}
          <span className="text-[var(--text-muted)] text-[13px] font-medium truncate">{title}</span>
        </div>
        <div className="flex items-center gap-0.5 flex-shrink-0" style={{ WebkitAppRegion: 'no-drag' } as any}>
          <ToolButton icon={LayoutList} label="Browse Notes" keys={['⌘', 'P']} onClick={onBrowse} size={14} below className={TITLE_BUTTON} />
          <ToolButton icon={Plus} label="New Note" keys={['⌘', 'N']} onClick={onNewNote} size={14} below className={TITLE_BUTTON} />
        </div>
      </div>

      {saveError && <div className="px-4 py-1.5 text-[12px] text-[var(--status-danger-text)] border-b border-[var(--ui-divider)]">{saveError}</div>}

      {showFind && (
        <div className="flex items-center gap-2 px-4 py-2 border-b border-[var(--ui-divider)]">
          <Search size={13} className="text-[var(--text-disabled)] flex-shrink-0" />
          <input ref={findRef} value={find.query} onChange={(e) => setFind((f) => ({ ...f, query: e.target.value, index: 0 }))} placeholder="Find in note..."
            className="flex-1 bg-transparent text-[var(--text-primary)] text-[13px] placeholder:text-[var(--text-disabled)] outline-none"
            onKeyDown={(e) => {
              if (isImeComposing(e.nativeEvent, e.keyCode)) return;
              if (e.key === 'Escape') { closeFind(); e.stopPropagation(); }
              else if (e.key === 'Enter' && find.query && find.count) { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); }
            }} />
          {find.query && (find.count
            ? <>
                <span className="text-[11px] text-[var(--text-muted)] flex-shrink-0 tabular-nums">{find.index + 1}/{find.count}</span>
                <div className="flex items-center gap-0.5 flex-shrink-0">
                  <button onClick={() => stepFind(-1)} className={small} title="Previous"><ArrowUp size={12} /></button>
                  <button onClick={() => stepFind(1)} className={small} title="Next"><ArrowDown size={12} /></button>
                </div>
              </>
            : <span className="text-[11px] text-[var(--text-disabled)] flex-shrink-0">No results</span>)}
          <button onClick={closeFind} className={small}><X size={12} /></button>
        </div>
      )}

      <BlockEditor ref={editorRef} initialContent={note?.content || ''} onContentChange={setContent} accent={THEME_ACCENT[theme]}
        findQuery={showFind ? find.query : undefined} findActiveIndex={find.index} onFindCount={(count) => setFind((f) => (f.count === count ? f : { ...f, count }))} />

      <div className="border-t border-[var(--ui-divider)]">
        {showToolbar && (
          <div className="flex items-center gap-0.5 px-3 py-1.5 border-b border-[var(--ui-divider)]">
            <div className="relative group/tip">
              <button onClick={() => setShowHeadings((v) => !v)} className="flex items-center gap-0.5 px-1.5 py-1 rounded text-[var(--text-subtle)] hover:text-[var(--text-muted)] hover:bg-[var(--bg-secondary)] transition-colors">
                <span className="text-[14px] font-bold">H</span>
                <svg width="8" height="8" viewBox="0 0 8 8" fill="currentColor" className="opacity-50"><path d="M1 3l3 3 3-3z" /></svg>
              </button>
              {!showHeadings && <Tooltip label="Headings" />}
              {showHeadings && (
                <div className="absolute bottom-full left-0 mb-1 bg-[var(--card-bg)] backdrop-blur-xl border border-[var(--ui-divider)] rounded-lg shadow-xl overflow-hidden z-50 min-w-[220px]">
                  {HEADINGS.map(([type, label, size], i) => (
                    <button key={type} onClick={() => { editorRef.current?.insertBlockType(type); setShowHeadings(false); }}
                      className="w-full flex items-center justify-between gap-3 px-3 py-1.5 text-[var(--text-secondary)] hover:bg-[var(--bg-secondary)]">
                      <span className={`font-bold ${size}`}>{label}</span>
                      <span className="flex items-center gap-0.5">
                        {['⌥', '⌘', String(i + 1)].map((k) => <kbd key={k} className="inline-flex items-center justify-center min-w-[18px] h-[16px] px-1 rounded bg-[var(--kbd-bg)] text-[10px] text-[var(--text-subtle)] font-medium">{k}</kbd>)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            {WRAPS.map(([Icon, label, keys, pre, post]) => <ToolButton key={label} icon={Icon} label={label} keys={keys} onClick={() => editorRef.current?.wrapSelection(pre, post)} />)}
            {INSERTS.map(([Icon, label, keys, type]) => <ToolButton key={label} icon={Icon} label={label} keys={keys} onClick={() => editorRef.current?.insertBlockType(type)} />)}
            <div className="flex-1" />
            <ToolButton icon={X} label="Close" onClick={() => setShowToolbar(false)} size={13} className="p-1 rounded text-[var(--text-subtle)] hover:text-[var(--text-muted)] hover:bg-[var(--bg-secondary)] transition-colors" />
          </div>
        )}
        <ExtensionActionFooter
          leftContent={<span className="flex items-center gap-2">{icon && <span className="text-[11px]">{icon}</span>}<span className="truncate text-xs">{content.length} chars</span></span>}
          primaryAction={{ label: showToolbar ? 'Hide Format' : 'Format', onClick: () => setShowToolbar((v) => !v), shortcut: ['⌥', '⌘', ','] }}
          actionsButton={{ label: 'Actions', onClick: onShowActions, shortcut: ['⌘', 'K'] }} />
      </div>
    </div>
  );
};

/** Pinned first, then grouped by last edit: Today, Yesterday, weekday, or date. */
function groupByDate(notes: Note[]): Array<[string, Note[]]> {
  const groups = new Map<string, Note[]>();
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  for (const note of notes) {
    const d = new Date(note.updatedAt);
    const days = Math.floor((now.getTime() - d.getTime()) / 86400000);
    const label = note.pinned ? 'Pinned' : d.toDateString() === now.toDateString() ? 'Today' : d.toDateString() === yesterday.toDateString() ? 'Yesterday'
      : days < 7 ? d.toLocaleDateString(undefined, { weekday: 'long' }) : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: days > 365 ? 'numeric' : undefined });
    groups.set(label, [...(groups.get(label) || []), note]);
  }
  const pinned = groups.get('Pinned');
  groups.delete('Pinned');
  return [...(pinned ? [['Pinned', pinned] as [string, Note[]]] : []), ...groups];
}

const Meta: React.FC<{ label: string; value: React.ReactNode }> = ({ label, value }) => (
  <div className="flex items-center justify-between"><span className="text-[11px] text-[var(--text-subtle)]">{label}</span><span className="text-[11px] text-[var(--text-muted)] text-right">{value}</span></div>
);

const SearchView: React.FC<{
  query: string; setQuery: (q: string) => void; notes: Note[]; selectedIndex: number; setSelectedIndex: (i: number) => void;
  onOpen: (note: Note) => void; onShowActions: () => void; onToggleCheckbox: (note: Note, line: number) => void;
}> = ({ query, setQuery, notes, selectedIndex, setSelectedIndex, onOpen, onShowActions, onToggleCheckbox }) => {
  const listRef = useRef<HTMLDivElement>(null);
  const selected = notes[selectedIndex] || null;
  useEffect(() => { listRef.current?.querySelectorAll('[data-note-item]')[selectedIndex]?.scrollIntoView({ block: 'nearest' }); }, [selectedIndex]);
  // List order follows the groups so arrow keys walk what is shown.
  const groups = useMemo(() => groupByDate(notes), [notes]);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center gap-2 px-3 py-2.5 border-b border-[var(--ui-divider)]" style={{ WebkitAppRegion: 'drag' } as any}>
        <div className="flex-shrink-0 w-[68px]" />
        <div className="flex-1 flex items-center gap-2" style={{ WebkitAppRegion: 'no-drag' } as any}>
          <Search size={14} className="text-[var(--text-disabled)] flex-shrink-0" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Notes..." autoFocus
            className="flex-1 bg-transparent text-[var(--text-primary)] text-[13px] placeholder:text-[var(--text-subtle)] outline-none font-light" />
          {query && <button onClick={() => setQuery('')} className="p-0.5 rounded hover:bg-[var(--bg-secondary)] text-[var(--text-subtle)]"><X size={12} /></button>}
        </div>
      </div>
      {!notes.length ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-3">
          <FileText size={32} className="text-[var(--text-disabled)]" />
          <p className="text-[13px] text-[var(--text-subtle)]">{query ? 'No notes found' : 'No notes yet'}</p>
        </div>
      ) : (
        <div className="flex-1 flex overflow-hidden">
          <div ref={listRef} className="w-[38%] border-r border-[var(--ui-divider)] overflow-y-auto custom-scrollbar">
            {groups.map(([label, group]) => (
              <div key={label}>
                <div className="px-3 pt-3 pb-1"><span className="text-[10px] font-semibold text-[var(--text-subtle)] uppercase tracking-wider">{label}</span></div>
                {group.map((note) => {
                  const index = notes.indexOf(note);
                  return (
                    <div key={note.id} data-note-item onClick={() => setSelectedIndex(index)} onDoubleClick={() => onOpen(note)}
                      className={`px-3 py-2 cursor-pointer transition-colors ${index === selectedIndex ? 'bg-[var(--accent)]/8' : 'hover:bg-[var(--bg-secondary)]/50'}`}>
                      <div className="flex items-center gap-2">
                        {note.pinned && <Pin size={10} className="text-[var(--text-subtle)] flex-shrink-0" />}
                        {note.icon && <span className="text-[12px] flex-shrink-0">{note.icon}</span>}
                        <span className="text-[12px] text-[var(--text-primary)] font-medium truncate">{note.title || 'Untitled'}</span>
                      </div>
                      <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-[var(--text-disabled)]">
                        <span>{formatRelativeTime(note.updatedAt)}</span><span>&middot;</span><span>{note.content.length} chars</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="w-[62%] flex flex-col overflow-hidden">
            {selected ? (
              <>
                <div className="flex-1 overflow-y-auto custom-scrollbar px-4 py-3" onClick={(e) => {
                  const line = Number((e.target as HTMLElement).closest<HTMLElement>('[data-checkbox-line]')?.dataset.checkboxLine);
                  if (Number.isInteger(line)) onToggleCheckbox(selected, line);
                }}>
                  <div className="flex items-start gap-2 mb-2">
                    {selected.icon && <span className="text-[18px] mt-0.5">{selected.icon}</span>}
                    <h1 className="text-[17px] font-bold text-[var(--text-primary)] leading-tight">{selected.title || 'Untitled'}</h1>
                  </div>
                  <div dangerouslySetInnerHTML={{ __html: previewHtml(selected.content, THEME_ACCENT[selected.theme], 12) }} />
                </div>
                <div className="border-t border-[var(--ui-divider)] px-4 py-2.5 space-y-1 flex-shrink-0">
                  <div className="text-[10px] text-[var(--text-subtle)] font-semibold uppercase tracking-wider mb-1.5">Info</div>
                  <Meta label="Characters" value={selected.content.length.toLocaleString()} />
                  <Meta label="Words" value={wordCount(selected.content).toLocaleString()} />
                  <Meta label="Created" value={formatRelativeTime(selected.createdAt)} />
                </div>
              </>
            ) : <div className="flex-1 flex items-center justify-center"><span className="text-[12px] text-[var(--text-disabled)]">Select a note</span></div>}
          </div>
        </div>
      )}
      <ExtensionActionFooter leftContent={<span className="flex items-center gap-2"><Search className="w-3.5 h-3.5" /><span className="truncate">Search Notes</span></span>}
        primaryAction={selected ? { label: 'Open Note', onClick: () => onOpen(selected), shortcut: ['↩'] } : undefined}
        actionsButton={{ label: 'Actions', onClick: onShowActions, shortcut: ['⌘', 'K'] }} />
    </div>
  );
};

/** ⌘P quick switcher. */
const NotesManager: React.FC<{ initialView: 'search' | 'create' }> = ({ initialView }) => {
  const { t } = useI18n();
  const [notes, setNotes] = useState<Note[]>([]);
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [current, setCurrent] = useState<Note | null>(null);
  const [view, setView] = useState<'editor' | 'search'>(initialView === 'search' ? 'search' : 'editor');
  const [showBrowse, setShowBrowse] = useState(false);
  const [showFind, setShowFind] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // ⌘[ and ⌘] walk the notes opened in this window.
  const [nav, setNav] = useState<{ ids: string[]; index: number }>({ ids: [], index: -1 });

  const load = useCallback(async () => {
    try { setNotes(await (query.trim() ? window.electron.noteSearch(query) : window.electron.noteGetAll())); } catch (e) { console.error('Failed to load notes:', e); }
  }, [query]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => setSelectedIndex(0), [query]);

  // Arrow order in the search list follows the date groups.
  const ordered = useMemo(() => groupByDate(notes).flatMap(([, group]) => group), [notes]);
  const selected = ordered[selectedIndex] || null;
  const target = view === 'editor' ? current : selected;
  const pinned = useMemo(() => notes.filter((n) => n.pinned).sort((a, b) => b.updatedAt - a.updatedAt), [notes]);

  const remember = (id: string) => setNav(({ ids, index }) => {
    const kept = ids.slice(0, index + 1);
    return kept[kept.length - 1] === id ? { ids: kept, index: kept.length - 1 } : { ids: [...kept, id], index: kept.length };
  });
  // The note a new draft became (or is becoming): overlapping saves of one draft create it once.
  const draft = useRef<Promise<Note> | null>(null);
  // One editor per opened note or new draft: a draft that gets its id keeps its editor (and the text typed meanwhile).
  const [session, setSession] = useState(0);
  const flush = useRef<(() => Promise<boolean>) | null>(null);
  // What each note was last saved as in this window, recorded as the save is sent:
  // a note reopened from an older list (or while its save is in flight) opens with it.
  const saved = useRef(new Map<string, NoteData>());
  /** Opens a note (or a new draft) in a fresh editor once the current one is saved; false keeps the current one. */
  const switching = useRef<Promise<unknown>>(Promise.resolve());
  const begin = (note: Note | null): Promise<boolean> => {
    // One switch at a time, in order: a later one must not skip the save of an earlier one.
    const run = switching.current.then(() => beginNow(note));
    switching.current = run.catch(() => {});
    return run;
  };
  const beginNow = async (note: Note | null): Promise<boolean> => {
    if (flush.current && !(await flush.current())) return false;
    flush.current = null;
    draft.current = null;
    const latest = note && saved.current.get(note.id);
    setSession((n) => n + 1);
    setCurrent(note && latest ? { ...note, ...latest } : note);
    setView('editor');
    return true;
  };
  const open = useCallback((note: Note) => void begin(note).then((opened) => { if (opened) { setShowBrowse(false); remember(note.id); } }), []);
  const go = (step: 1 | -1) => {
    const note = notes.find((n) => n.id === nav.ids[nav.index + step]);
    if (!note) return;
    void begin(note).then((opened) => { if (opened) setNav((n) => ({ ...n, index: n.index + step })); });
  };
  // A new note is an in-memory draft until it has content, so an untouched one leaves nothing behind.
  const newNote = useCallback(() => void begin(null), []);

  const [saveError, setSaveError] = useState('');
  /** False (with the reason shown in the editor) when the note could not be saved. */
  const save = useCallback(async (data: NoteData): Promise<boolean> => {
    if (!data.content.trim()) return true;
    try {
      // Waiting on a draft that failed to be created fails too; the next save retries it once.
      const target = current ?? (draft.current && await draft.current);
      if (target) {
        saved.current.set(target.id, data);
        // A note deleted elsewhere cannot take the text: that is a failed save, not a saved one.
        if (!(await window.electron.noteUpdate(target.id, data))) throw new Error(`Note ${target.id} no longer exists`);
        setCurrent((prev) => (prev?.id === target.id ? { ...prev, ...data } : prev));
        // Keep the list current, so reopening this note from Browse shows what was saved.
        setNotes((prev) => prev.map((n) => (n.id === target.id ? { ...n, ...data, updatedAt: Date.now() } : n)));
      } else {
        const creating = window.electron.noteCreate({ ...data, title: data.title || 'Untitled' });
        draft.current = creating;
        const created = await creating.catch((error) => { if (draft.current === creating) draft.current = null; throw error; });
        // A save that waited on this creation may already have recorded newer text.
        if (!saved.current.has(created.id)) saved.current.set(created.id, data);
        // Adopt it unless another note was opened meanwhile.
        if (draft.current === creating) { setCurrent(created); remember(created.id); }
      }
      setSaveError('');
      return true;
    } catch (error) {
      console.error('Failed to save note:', error);
      setSaveError(t('notes.saveFailed'));
      return false;
    }
  }, [current, t]);

  const actions = noteActions(target, {
    newNote,
    duplicate: async () => { if (!target) return; const dup = await window.electron.noteDuplicate(target.id); void load(); if (dup) open(dup); },
    togglePin: async () => { if (target) { await window.electron.noteTogglePin(target.id); void load(); } },
    exportNote: () => target && window.electron.noteExportToFile(target.id, 'markdown'),
    requestDelete: () => target && setConfirmDelete(true),
    reload: () => void load(),
  }, view === 'editor' ? [
    { title: 'Browse Notes', icon: <LayoutList size={14} />, shortcut: ['⌘', 'P'], section: 'actions', execute: () => setShowBrowse(true) },
    { title: 'Find in Note', icon: <Search size={14} />, shortcut: ['⌘', 'F'], section: 'find', execute: () => setShowFind(true) },
  ] : []);
  const panel = useActionPanel(actions, { searchable: true });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (showBrowse || confirmDelete) return;
      if (panel.open) return void panel.handleKey(e);
      const meta = e.metaKey || e.ctrlKey;
      if (meta && !e.shiftKey && !e.altKey) {
        // ⌘1–⌘9 open pinned notes (⌘0 the first).
        if (/^[0-9]$/.test(e.key)) { const note = pinned[e.key === '0' ? 0 : Number(e.key) - 1]; if (note) { e.preventDefault(); open(note); } return; }
        if (e.key === '[' || e.key === ']') { e.preventDefault(); return go(e.key === '[' ? -1 : 1); }
        // Control works like Command for actions, a new note and browsing.
        const key = e.key.toLowerCase();
        if (e.ctrlKey && !e.metaKey && (key === 'k' || key === 'n' || (key === 'p' && view === 'editor'))) {
          e.preventDefault();
          return key === 'k' ? panel.setOpen(true) : key === 'n' ? newNote() : setShowBrowse(true);
        }
      }
      if (panel.handleKey(e)) return;
      if (view !== 'search') return;
      if (e.key === 'Escape') { e.preventDefault(); window.close(); }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setSelectedIndex((i) => Math.min(Math.max(i + (e.key === 'ArrowDown' ? 1 : -1), 0), ordered.length - 1)); }
      else if (e.key === 'Enter' && selected) { e.preventDefault(); open(selected); }
    };
    // Capture phase: the open panel takes its keys before the editor sees them.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // The window may be reused: main sends the mode (and a note to open).
  const openPayload = useCallback((noteJson: string | null | undefined) => {
    try { const note = noteJson ? JSON.parse(noteJson) : null; if (note?.id) { void begin(note); return true; } } catch {}
    return false;
  }, []);
  useEffect(() => window.electron.onNotesMode((payload: any) => {
    if (!openPayload(typeof payload === 'object' ? payload?.noteJson : undefined) && (typeof payload === 'object' ? payload?.mode : payload) === 'create') newNote();
  }), [newNote, openPayload]);
  useEffect(() => {
    window.electron.notesGetPending().then((json) => openPayload(json), () => false).then((opened) => { if (!opened && initialView === 'create') newNote(); });
  }, []);

  return (
    <div className="flex flex-col h-full">
      {view === 'editor'
        ? <EditorView key={session} note={current} onSave={save} saveError={saveError} flushRef={flush} onBrowse={() => setShowBrowse(true)} onNewNote={newNote} onShowActions={() => panel.setOpen(true)} showFind={showFind} setShowFind={setShowFind} />
        : <SearchView query={query} setQuery={setQuery} notes={ordered} selectedIndex={selectedIndex} setSelectedIndex={setSelectedIndex} onOpen={open} onShowActions={() => panel.setOpen(true)}
            onToggleCheckbox={async (note, line) => {
              const content = toggleCheckboxLine(note.content, line);
              if (content === null) return;
              await window.electron.noteUpdate(note.id, { content, title: note.title || 'Untitled' });
              void load();
            }} />}
      {showBrowse && (
        <BrowseOverlay label="Notes" placeholder="Search for notes..." empty="No notes found" currentId={current?.id || null}
          onSelect={(id) => { const note = notes.find((n) => n.id === id); if (note) open(note); }} onClose={() => setShowBrowse(false)}
          items={[...notes].sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt - a.updatedAt).map((note) => ({
            id: note.id, title: note.title || 'Untitled', body: note.content, updatedAt: note.updatedAt, meta: [`${note.content.length} chars`],
            prefix: <>{note.icon && <span className="text-[12px] flex-shrink-0">{note.icon}</span>}{note.pinned && <Pin size={10} className="text-[var(--text-subtle)] flex-shrink-0" />}</>,
            action: { title: note.pinned ? 'Unpin' : 'Pin', icon: note.pinned ? <PinOff size={11} /> : <Pin size={11} />, run: async () => { await window.electron.noteTogglePin(note.id); void load(); } },
          }))} />
      )}
      {panel.panel}
      {confirmDelete && target && (
        <ConfirmDeleteDialog title="Delete Note" target={target.title || 'Untitled'} onCancel={() => setConfirmDelete(false)} onConfirm={async () => {
          await window.electron.noteDelete(target.id);
          setConfirmDelete(false);
          if (view === 'editor') { setCurrent(null); window.close(); } else { setSelectedIndex((i) => Math.max(0, i - 1)); void load(); }
        }} />
      )}
    </div>
  );
};

export default NotesManager;
