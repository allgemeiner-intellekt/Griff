/**
 * Multi-turn AI chat: one input, question/answer cards with the newest
 * scrolled to the top, ⌘K actions and a searchable chat history.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, ChevronLeft, ChevronRight, Copy, Eraser, History, Plus, Sparkles, Trash2 } from 'lucide-react';
import { renderSimpleMarkdown } from '../utils/markdown';
import type { AiChat, AiMessage } from '../hooks/useAiChat';
import ConfirmDeleteDialog from '../components/ConfirmDeleteDialog';
import { BrowseOverlay } from '../components/BrowseOverlay';
import { controlAsCommand, Kbd, useActionPanel, type PanelAction } from '../components/ActionPanel';
import { isImeComposing } from '../utils/keyboard';
import { GriffMark } from '../brand/GriffMark';

type Pair = { id: string; question: string; answer: AiMessage | null };

/** Each question with the answer that follows it. */
function groupIntoPairs(messages: AiMessage[]): Pair[] {
  const pairs: Pair[] = [];
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'user') pairs.push({ id: m.id, question: '', answer: m });
    else if (messages[i + 1]?.role === 'assistant') pairs.push({ id: m.id, question: m.content, answer: messages[++i] });
    else pairs.push({ id: m.id, question: m.content, answer: null });
  }
  return pairs;
}

const accentMix = (percent: number) => `color-mix(in srgb, var(--accent) ${percent}%, transparent)`;

const QACard: React.FC<{ pair: Pair; isStreaming: boolean }> = ({ pair, isStreaming }) => {
  const answer = pair.answer?.content || '';
  const cancelled = pair.answer?.cancelled;
  const thinking = isStreaming && !answer;
  const [copied, setCopied] = useState(false);
  const copy = () => answer && navigator.clipboard.writeText(answer).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400); });

  return (
    <div className="flex flex-col gap-3">
      {pair.question && (
        <div className="flex justify-end">
          <div className="max-w-[85%] px-3.5 py-2 text-[13.5px] leading-snug whitespace-pre-wrap break-words"
            style={{ background: 'var(--accent-soft)', color: 'var(--text-primary)', border: `1px solid ${accentMix(24)}`, borderRadius: '16px 16px 4px 16px', boxShadow: '0 1px 2px rgba(0,0,0,0.06)' }}>
            {pair.question}
          </div>
        </div>
      )}
      {(thinking || answer || cancelled) && (
        <div className="group relative flex gap-3">
          <div className="flex-shrink-0 w-7 h-7 rounded-full flex items-center justify-center mt-0.5 relative"
            style={{ background: accentMix(14), border: `1px solid ${accentMix(28)}`, color: 'var(--accent)' }}>
            <Sparkles size={13} strokeWidth={2.25} />
            {isStreaming && (
              <span aria-hidden="true" className="absolute inset-0 rounded-full" style={{ boxShadow: `0 0 0 0 ${accentMix(55)}`, animation: 'sc-ai-pulse 1.6s ease-out infinite' }} />
            )}
          </div>
          <div className="flex-1 min-w-0 pt-0.5">
            {thinking ? (
              <div className="flex flex-col gap-1.5 pt-1">
                {[78, 62, 44].map((width, i) => <div key={width} className="h-2.5 rounded-full sc-ai-shimmer" style={{ width: `${width}%`, animationDelay: i ? `${i * 0.15}s` : undefined }} />)}
              </div>
            ) : answer ? (
              <div className="text-[14px] leading-[1.65] text-[var(--text-primary)] ai-markdown sc-ai-selectable" style={cancelled ? { opacity: 0.75 } : undefined}>
                {renderSimpleMarkdown(answer, (src) => src)}
                {isStreaming && (
                  <span aria-hidden="true" className="inline-block align-[-2px] ml-0.5"
                    style={{ width: '6px', height: '14px', background: 'var(--accent)', borderRadius: '1.5px', animation: 'sc-ai-caret 1.1s steps(2) infinite' }} />
                )}
              </div>
            ) : null}
            {cancelled && (
              <div className="mt-2 inline-flex items-center gap-1.5 text-[11px]" style={{ color: 'var(--danger, #ef4444)' }}>
                <span className="w-1.5 h-1.5 rounded-full" style={{ background: 'var(--danger, #ef4444)' }} />
                Response cancelled
              </div>
            )}
          </div>
          {answer && !isStreaming && (
            <button type="button" onClick={copy} title={copied ? 'Copied' : 'Copy'} aria-label={copied ? 'Copied' : 'Copy response'}
              className={`absolute top-0 right-0 inline-flex items-center gap-1 h-7 px-2 rounded-md text-[11px] transition-opacity ${copied ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
              style={{ background: 'var(--ui-segment-active-bg)', border: '1px solid var(--ui-segment-border)', color: copied ? 'var(--accent)' : 'var(--text-muted)' }}>
              {copied ? <Check size={12} /> : <Copy size={12} />}
              <span>{copied ? 'Copied' : 'Copy'}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};

type Confirm = { title: string; target?: string; message?: React.ReactNode; confirmLabel: string; onConfirm: () => void };

const AiChatView: React.FC<{ ai: AiChat }> = ({ ai }) => {
  const { messages, conversations, activeConversationId: activeId, aiQuery, aiStreaming, aiInputRef, aiResponseRef } = ai;
  const pairs = useMemo(() => groupIntoPairs(messages), [messages]);
  const prevPairCount = useRef(pairs.length);
  const pairRefs = useRef(new Map<string, HTMLDivElement>());
  const spacerRef = useRef<HTMLDivElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const focusInput = () => setTimeout(() => aiInputRef.current?.focus(), 0);

  // A new card scrolls to the top of the list, and the spacer below the last
  // card is tall enough to let it get there.
  useEffect(() => {
    if (pairs.length > prevPairCount.current) {
      const el = pairRefs.current.get(pairs[pairs.length - 1]?.id);
      const container = aiResponseRef.current;
      const frame = requestAnimationFrame(() => {
        if (!el || !container) return;
        const padding = parseFloat(getComputedStyle(container).paddingTop) || 0;
        container.scrollTo({ top: container.scrollTop + el.getBoundingClientRect().top - container.getBoundingClientRect().top - padding, behavior: 'smooth' });
      });
      return () => cancelAnimationFrame(frame);
    }
    prevPairCount.current = pairs.length;
  }, [pairs.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const container = aiResponseRef.current;
    const el = pairRefs.current.get(pairs[pairs.length - 1]?.id);
    if (!container || !spacerRef.current || !el) return;
    const style = getComputedStyle(container);
    const visible = container.clientHeight - (parseFloat(style.paddingTop) || 0) - (parseFloat(style.paddingBottom) || 0);
    spacerRef.current.style.height = `${Math.max(0, visible - el.offsetHeight)}px`;
  }, [pairs]); // eslint-disable-line react-hooks/exhaustive-deps

  // conversations is newest first.
  const index = conversations.findIndex((c) => c.id === activeId);
  const older = index >= 0 ? conversations[index + 1] : undefined;
  const newer = index > 0 ? conversations[index - 1] : undefined;
  const askDelete = useCallback((id: string) => setConfirm({
    title: 'Delete Chat', target: conversations.find((c) => c.id === id)?.title || 'this chat', confirmLabel: 'Delete',
    onConfirm: () => { ai.deleteConversation(id); setConfirm(null); },
  }), [conversations, ai.deleteConversation]);

  const actions: PanelAction[] = [
    { id: 'new', title: 'New Chat', icon: <Plus size={14} />, shortcut: ['⌘', 'N'], execute: ai.newChat },
    ...(older ? [{ id: 'prev', title: 'Previous Chat', icon: <ChevronLeft size={14} />, shortcut: ['⌘', '['], execute: () => ai.selectConversation(older.id) }] : []),
    ...(newer ? [{ id: 'next', title: 'Next Chat', icon: <ChevronRight size={14} />, shortcut: ['⌘', ']'], execute: () => ai.selectConversation(newer.id) }] : []),
    { id: 'history', title: 'Show History', icon: <History size={14} />, shortcut: ['⌘', 'H'], execute: () => setHistoryOpen(true) },
    ...(pairs.length ? [{
      id: 'delete-chat', title: 'Delete Chat', icon: <Trash2 size={14} />, shortcut: ['⌘', 'X'], style: 'destructive' as const,
      execute: () => (activeId ? askDelete(activeId) : ai.newChat()),
    }] : []),
    ...(conversations.length ? [{
      id: 'delete-history', title: 'Delete History', icon: <Eraser size={14} />, shortcut: ['⌘', '⇧', 'X'], style: 'destructive' as const,
      execute: () => setConfirm({
        title: 'Delete All History', confirmLabel: 'Delete All',
        message: <>{conversations.length} conversation{conversations.length === 1 ? '' : 's'} will be permanently removed. This action cannot be undone.</>,
        onConfirm: () => { for (const c of [...conversations]) ai.deleteConversation(c.id); ai.newChat(); setConfirm(null); },
      }),
    }] : []),
  ];
  const panel = useActionPanel(actions, { searchable: true });
  // ⌘K and the action shortcuts, unless the history or a confirmation is up.
  useEffect(() => {
    if (historyOpen || confirm) return;
    // Control works like Command for these, as it always has.
    const onKey = (e: KeyboardEvent) => {
      const control = e.ctrlKey && !e.metaKey && ['k', 'n', 'h', 'x', '[', ']'].includes(e.key.toLowerCase());
      panel.handleKey(control ? controlAsCommand(e) : e);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const onInputKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isImeComposing(e.nativeEvent, e.keyCode)) return;
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      if (aiStreaming) ai.stopStreaming();
      else if (aiQuery.trim()) ai.sendMessage(aiQuery);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      ai.exitAiMode();
    }
  };
  const primary = aiStreaming ? { label: 'Cancel', run: ai.stopStreaming }
    : aiQuery.trim() ? { label: messages.length ? 'Ask Follow-up' : 'Ask AI', run: () => ai.sendMessage(aiQuery) } : null;
  const footerButton = 'flex items-center gap-1.5 text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors';

  return (
    <div className="w-full h-full">
      <div className="glass-effect overflow-hidden h-full flex flex-col relative">
        <div className="drag-region flex items-center gap-3 px-4 py-3 border-b border-[var(--ui-divider)]">
          <button onClick={ai.exitAiMode} title="Back" style={{ background: 'var(--ui-segment-active-bg)', border: '1px solid var(--ui-segment-border)' }}
            className="w-7 h-7 flex items-center justify-center rounded-md hover:bg-[var(--ui-segment-hover-bg)] text-[var(--text-primary)] transition-colors flex-shrink-0">
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>
          <input ref={aiInputRef} type="text" value={aiQuery} onChange={(e) => ai.setAiQuery(e.target.value)} onKeyDown={onInputKey} autoFocus
            placeholder={pairs.length ? 'Ask follow-up…' : 'Ask AI anything…'}
            className="flex-1 bg-transparent border-none outline-none text-[var(--text-primary)] placeholder:text-[color:var(--text-muted)] text-[15px] font-light tracking-wide min-w-0" />
        </div>

        <div ref={aiResponseRef} className="flex-1 overflow-y-auto custom-scrollbar px-5 py-5 space-y-7">
          {pairs.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center gap-4 px-8 -mt-4">
              <div className="relative w-14 h-14 rounded-2xl flex items-center justify-center" style={{ background: accentMix(12), border: `1px solid ${accentMix(26)}`, color: 'var(--accent)' }}>
                <Sparkles size={22} strokeWidth={2.25} />
                <div aria-hidden="true" className="absolute -inset-3 rounded-[24px] pointer-events-none"
                  style={{ background: `radial-gradient(circle at 50% 50%, ${accentMix(32)}, transparent 68%)`, filter: 'blur(14px)', opacity: 0.9 }} />
              </div>
              <div className="space-y-1 max-w-[320px]">
                <div className="text-[15px] font-medium text-[var(--text-primary)]">Ask AI anything</div>
                <div className="text-[12px] text-[var(--text-muted)] leading-relaxed">Ideas, code, writing, quick answers — start typing to begin a new conversation.</div>
              </div>
            </div>
          ) : (
            <>
              {pairs.map((pair, i) => (
                <div key={pair.id} ref={(el) => { if (el) pairRefs.current.set(pair.id, el); else pairRefs.current.delete(pair.id); }}>
                  <QACard pair={pair} isStreaming={aiStreaming && i === pairs.length - 1} />
                </div>
              ))}
              <div ref={spacerRef} aria-hidden="true" />
            </>
          )}
        </div>

        <div className="sc-glass-footer sc-launcher-footer px-4 py-2.5 flex items-center justify-between text-xs">
          <div className="flex items-center gap-2">
            <GriffMark alt="Griff" className="w-4 h-4" />
            <span className="text-[12px] text-[var(--text-primary)]">Ask AI</span>
          </div>
          <div className="flex items-center gap-3">
            {primary && <button onClick={primary.run} className={footerButton}><span className="text-xs font-normal">{primary.label}</span><Kbd keys={['↵']} /></button>}
            <div className="w-px h-4 bg-[var(--border-subtle)]" />
            <button onClick={() => panel.setOpen(true)} className={footerButton}><span className="text-xs font-normal">Actions</span><Kbd keys={['⌘', 'K']} /></button>
          </div>
        </div>

        {panel.panel}
        {historyOpen && (
          <BrowseOverlay label="Chats" placeholder="Search for chats..." empty="No chats found" currentId={activeId}
            onSelect={(id) => { ai.selectConversation(id); setHistoryOpen(false); focusInput(); }} onClose={() => { setHistoryOpen(false); focusInput(); }}
            items={conversations.map((c) => ({
              id: c.id, title: c.title || 'New Chat', body: c.messages.map((m) => m.content).join('\n'), updatedAt: c.updatedAt,
              meta: [`${c.messages.length} messages`, `${c.messages.reduce((n, m) => n + m.content.length, 0)} chars`],
              action: { title: 'Delete', icon: <Trash2 size={11} />, danger: true, run: () => askDelete(c.id) },
            }))} />
        )}
        {confirm && (
          <ConfirmDeleteDialog title={confirm.title} target={confirm.target} message={confirm.message} confirmLabel={confirm.confirmLabel}
            onConfirm={confirm.onConfirm} onCancel={() => { setConfirm(null); focusInput(); }} />
        )}
      </div>
    </div>
  );
};

export default AiChatView;
