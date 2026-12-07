/**
 * AI chat: conversations kept by main, the active one's messages, and the
 * streamed reply. Snapshot loading and stream listeners wait until AI mode is
 * first used.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { isImeComposing } from '../utils/keyboard';
import type { AiChatConversation as AiConversation, AiChatMessage as AiMessage, AiChatSnapshot } from '../../types/electron';

export type { AiConversation, AiMessage };

const MAX_CONVERSATIONS = 50;
const makeTitle = (text: string) => {
  const t = (text || '').trim().replace(/\s+/g, ' ');
  return !t ? 'New Chat' : t.length > 48 ? `${t.slice(0, 48)}…` : t;
};
const uid = (prefix: string) => `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export function useAiChat({ onExitAiMode, setAiMode }: { onExitAiMode?: () => void; setAiMode: (value: boolean) => void }) {
  const [conversations, setConversations] = useState<AiConversation[]>([]);
  const [activeConversationId, setActive] = useState<string | null>(null);
  const [messages, setMessages] = useState<AiMessage[]>([]);
  const [aiStreaming, setAiStreaming] = useState(false);
  const [aiAvailable, setAiAvailable] = useState(false);
  const [aiQuery, setAiQuery] = useState('');
  const [activated, setActivated] = useState(false);

  const requestIdRef = useRef<string | null>(null);
  const streamingRef = useRef(false);
  const streamingMessageIdRef = useRef<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  const messagesRef = useRef<AiMessage[]>([]);
  messagesRef.current = messages;
  const conversationsRef = useRef<AiConversation[]>([]);
  conversationsRef.current = conversations;
  const aiInputRef = useRef<HTMLInputElement>(null);
  const aiResponseRef = useRef<HTMLDivElement>(null);

  const setActiveId = (id: string | null) => { activeIdRef.current = id; setActive(id); };
  /** Stops any reply in flight and forgets it. */
  const cancelReply = useCallback(() => {
    if (requestIdRef.current && streamingRef.current) window.electron.aiCancel(requestIdRef.current);
    requestIdRef.current = null;
    streamingRef.current = false;
    streamingMessageIdRef.current = null;
    setAiStreaming(false);
  }, []);
  const editStreamingMessage = (edit: (message: AiMessage) => AiMessage) => {
    const id = streamingMessageIdRef.current;
    if (id) setMessages((prev) => prev.map((message) => (message.id === id ? edit(message) : message)));
  };

  const persistConversation = useCallback((conversation: AiConversation) => {
    setConversations((prev) => [conversation, ...prev.filter((entry) => entry.id !== conversation.id)].slice(0, MAX_CONVERSATIONS));
    void window.electron.upsertAiChatConversation(conversation);
  }, []);

  // Conversations come from main, also when another window changes them.
  useEffect(() => {
    if (!activated) return;
    const refresh = () => window.electron.getAiChatSnapshot().then((snapshot: AiChatSnapshot | null) => {
      const next = Array.isArray(snapshot?.conversations) ? snapshot!.conversations.slice(0, MAX_CONVERSATIONS) : [];
      setConversations(next);
      const activeId = activeIdRef.current;
      if (streamingRef.current || !activeId) return;
      const active = next.find((c) => c.id === activeId);
      if (active) setMessages(active.messages);
      else if (!messagesRef.current.length) setActiveId(null);
    }).catch(() => {});
    void refresh();
    return window.electron.onAiChatsUpdated(refresh);
  }, [activated]);

  useEffect(() => {
    if (!activated) return;
    const ours = (data: { requestId: string }) => data.requestId === requestIdRef.current;
    // A finished (or failed) reply saves the conversation.
    const finish = () => {
      streamingRef.current = false;
      setAiStreaming(false);
      streamingMessageIdRef.current = null;
      const id = activeIdRef.current;
      if (!id) return;
      setMessages((current) => {
        const existing = conversationsRef.current.find((c) => c.id === id);
        persistConversation({
          id,
          title: existing?.title && existing.title !== 'New Chat' ? existing.title : makeTitle(current.find((m) => m.role === 'user')?.content || 'New Chat'),
          messages: current,
          createdAt: existing?.createdAt ?? Date.now(),
          updatedAt: Date.now(),
          source: existing?.source || 'local',
          ...(existing?.sourceConversationId ? { sourceConversationId: existing.sourceConversationId } : {}),
          ...(existing?.metadata ? { metadata: existing.metadata } : {}),
        });
        return current;
      });
    };
    const removers = [
      window.electron.onAIStreamChunk((data) => { if (ours(data)) editStreamingMessage((m) => ({ ...m, content: m.content + data.chunk })); }),
      window.electron.onAIStreamDone((data) => { if (ours(data)) finish(); }),
      window.electron.onAIStreamError((data) => {
        if (!ours(data)) return;
        editStreamingMessage((m) => ({ ...m, content: m.content + (m.content ? '\n\n' : '') + `Error: ${data.error}` }));
        finish();
      }),
    ];
    return () => removers.forEach((remove) => remove?.());
  }, [activated, persistConversation]);

  useEffect(() => {
    if (aiResponseRef.current) aiResponseRef.current.scrollTop = aiResponseRef.current.scrollHeight;
  }, [messages]);
  useEffect(() => { window.electron.aiIsAvailable().then(setAiAvailable); }, []);

  const sendMessage = useCallback((text: string) => {
    const content = text.trim();
    if (!content || !aiAvailable) return;
    if (!activeIdRef.current) {
      const id = uid('conv');
      setActiveId(id);
      persistConversation({ id, title: makeTitle(content), messages: [], createdAt: Date.now(), updatedAt: Date.now(), source: 'local' });
    }
    const user: AiMessage = { id: uid('msg'), role: 'user', content, createdAt: Date.now() };
    const reply: AiMessage = { id: uid('msg'), role: 'assistant', content: '', createdAt: Date.now() };
    streamingMessageIdRef.current = reply.id;
    if (requestIdRef.current && streamingRef.current) window.electron.aiCancel(requestIdRef.current);
    const requestId = uid('ai');
    requestIdRef.current = requestId;
    streamingRef.current = true;
    setAiStreaming(true);
    const history = [...messagesRef.current, user];
    messagesRef.current = [...history, reply];
    window.electron.aiChat(requestId, history.map(({ role, content: c }) => ({ role, content: c })));
    setMessages(messagesRef.current);
    setAiQuery('');
  }, [aiAvailable, persistConversation]);

  const startAiChat = useCallback((searchQuery: string) => {
    if (!aiAvailable) return;
    setActivated(true);
    setActiveId(null);
    messagesRef.current = [];
    setMessages([]);
    setAiMode(true);
    const query = searchQuery.trim();
    if (query) setTimeout(() => sendMessage(query), 0);
    else setAiQuery('');
  }, [aiAvailable, setAiMode, sendMessage]);

  const stopStreaming = useCallback(() => {
    editStreamingMessage((m) => ({ ...m, cancelled: true }));
    cancelReply();
  }, [cancelReply]);

  const focusInput = () => setTimeout(() => aiInputRef.current?.focus(), 0);
  const newChat = useCallback(() => {
    cancelReply();
    setActiveId(null);
    setMessages([]);
    setAiQuery('');
    focusInput();
  }, [cancelReply]);

  const selectConversation = useCallback((id: string) => {
    cancelReply();
    const conversation = conversationsRef.current.find((c) => c.id === id);
    if (conversation) {
      setActiveId(id);
      setMessages(conversation.messages);
    }
    setAiQuery('');
    focusInput();
  }, [cancelReply]);

  const deleteConversation = useCallback((id: string) => {
    setConversations((prev) => prev.filter((c) => c.id !== id));
    void window.electron.deleteAiChatConversation(id);
    if (activeIdRef.current !== id) return;
    setActiveId(null);
    setMessages([]);
    cancelReply();
  }, [cancelReply]);

  const exitAiMode = useCallback(() => {
    cancelReply();
    setAiMode(false);
    setAiQuery('');
    onExitAiMode?.();
  }, [cancelReply, setAiMode, onExitAiMode]);

  // Escape leaves AI mode once there is something to leave.
  useEffect(() => {
    if (!messages.length && !aiQuery && !aiStreaming) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isImeComposing(event, event.keyCode)) return;
      event.preventDefault();
      exitAiMode();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [messages.length, aiQuery, aiStreaming, exitAiMode]);

  return {
    messages, aiStreaming, aiAvailable, setAiAvailable, aiQuery, setAiQuery, aiInputRef, aiResponseRef,
    conversations, activeConversationId, startAiChat, sendMessage, stopStreaming, newChat, selectConversation, deleteConversation, exitAiMode,
  };
}

export type AiChat = ReturnType<typeof useAiChat>;
