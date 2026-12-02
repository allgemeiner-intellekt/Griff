/**
 * Clipboard Manager UI
 * 
 * Features:
 * - 40/60 split (list/preview)
 * - Actions button styled exactly like List component
 * - Matches settings window theme
 */

import React, { useState, useEffect, useRef, useCallback, useSyncExternalStore } from 'react';
import { Search, X, Trash2, Copy, Clipboard, Image as ImageIcon, Link, FileText, ArrowLeft, ArrowUp, ArrowDown, Pin, Save, FileDown } from 'lucide-react';
import type { ClipboardActivation, ClipboardFilter, ClipboardSummary } from '../../shared/clipboard-view';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { useI18n } from './i18n';
import { ClipboardListController, type ClipboardListApi } from './utils/clipboard-list-controller';
import { resolveClipboardKey } from './utils/clipboard-keys';
import { isImeComposing } from './utils/keyboard';

interface ClipboardManagerProps {
  onClose: () => void;
  /** Main ended the session; `restart` asks for a fresh view in place. */
  onSessionEnded: (restart: boolean) => void;
}

function clipboardImageUrl(filePath: string): string {
  // In development the renderer is served on http://localhost, so raw file://
  // URLs are blocked by webSecurity. sc-clipboard:// is a privileged custom
  // protocol that works from any origin and is handled by the main process.
  return `sc-clipboard://image${encodeURI(filePath).replace(/#/g, '%23').replace(/\?/g, '%3F')}`;
}

interface Action {
  title: string;
  icon?: React.ReactNode;
  shortcut?: string[];
  execute: () => void | Promise<void>;
  style?: 'default' | 'destructive';
}

type ClipboardStatus = {
  kind: 'success' | 'neutral';
  text: string;
};

const listApi: ClipboardListApi = {
  open: (sessionId) => window.electron.clipboardSessionOpen(sessionId),
  close: (sessionId) => window.electron.clipboardSessionClose(sessionId),
  query: (sessionId, query) => window.electron.clipboardSessionQuery(sessionId, query),
  item: (sessionId, id) => window.electron.clipboardSessionItem(sessionId, id),
  onChanged: (listener) => window.electron.onClipboardSessionChanged(listener),
  onEnded: (listener) => window.electron.onClipboardSessionEnded(listener),
  paste: (sessionId, id, version) => window.electron.clipboardPasteItem(sessionId, id, version),
  copy: (sessionId, id, version) => window.electron.clipboardCopyItem(sessionId, id, version),
  remove: (id) => window.electron.clipboardDeleteItem(id),
  clear: () => window.electron.clipboardClearHistory(),
  togglePin: (id) => window.electron.clipboardTogglePin(id),
  movePinned: (id, direction) => window.electron.clipboardMovePinned(id, direction),
};

/** Small image for a row. The original is loaded only by the preview. */
const Thumbnail: React.FC<{ id: string }> = ({ id }) => {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="w-7 h-7 rounded flex-shrink-0 flex items-center justify-center text-[var(--text-muted)]">
        <ImageIcon className="w-4 h-4" />
      </div>
    );
  }
  return (
    <img
      src={`sc-clipboard://thumbnail/${encodeURIComponent(id)}`}
      alt="Clipboard"
      loading="lazy"
      className="w-7 h-7 object-cover rounded flex-shrink-0"
      onError={() => setFailed(true)}
    />
  );
};

const ClipboardManager: React.FC<ClipboardManagerProps> = ({ onClose, onSessionEnded }) => {
  const { t } = useI18n();
  const onSessionEndedRef = useRef(onSessionEnded);
  onSessionEndedRef.current = onSessionEnded;
  const [controller] = useState(() => new ClipboardListController(
    listApi,
    (restart) => onSessionEndedRef.current(restart)
  ));
  const view = useSyncExternalStore(controller.subscribe, controller.getState);
  const { text: searchQuery, filter: filterType, items, total, selectedId, selectedIndex, detail } = view;
  // The item the actions menu was opened for.
  const [menuTargetId, setMenuTargetId] = useState<string | null>(null);
  const [showActions, setShowActions] = useState(false);
  const [selectedActionIndex, setSelectedActionIndex] = useState(0);
  const [frontmostAppName, setFrontmostAppName] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<ClipboardStatus | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLDivElement | null)[]>([]);
  const actionsOverlayRef = useRef<HTMLDivElement>(null);
  const statusTimerRef = useRef<number | null>(null);
  const isGlassyTheme =
    document.documentElement.classList.contains('sc-glassy') ||
    document.body.classList.contains('sc-glassy');
  const isNativeLiquidGlass =
    document.documentElement.classList.contains('sc-native-liquid-glass') ||
    document.body.classList.contains('sc-native-liquid-glass');

  const focusSearchInput = useCallback(() => {
    // Defer focus to the next frame so window/show transitions don't steal it.
    window.requestAnimationFrame(() => {
      inputRef.current?.focus({ preventScroll: true });
    });
  }, []);

  const refreshFrontmostAppName = useCallback(async () => {
    try {
      const app = await window.electron.getLastFrontmostApp();
      setFrontmostAppName(app?.name || null);
    } catch (e) {
      console.error('Failed to load frontmost app name:', e);
    }
  }, []);

  const showStatusMessage = useCallback((status: ClipboardStatus, durationMs = 3000) => {
    setStatusMessage(status);
    if (statusTimerRef.current != null) {
      window.clearTimeout(statusTimerRef.current);
    }
    statusTimerRef.current = window.setTimeout(() => {
      setStatusMessage(null);
      statusTimerRef.current = null;
    }, durationMs);
  }, []);

  useEffect(() => {
    controller.open();
    return () => controller.close();
  }, [controller]);

  useEffect(() => {
    focusSearchInput();
    const focusTimer = window.setTimeout(() => {
      focusSearchInput();
    }, 40);
    void refreshFrontmostAppName();
    return () => {
      window.clearTimeout(focusTimer);
    };
  }, [focusSearchInput, refreshFrontmostAppName]);

  useEffect(() => {
    const cleanupWindowShown = window.electron.onWindowShown(() => {
      focusSearchInput();
      void refreshFrontmostAppName();
    });
    return cleanupWindowShown;
  }, [focusSearchInput, refreshFrontmostAppName]);

  useEffect(() => {
    return () => {
      if (statusTimerRef.current != null) {
        window.clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    itemRefs.current = itemRefs.current.slice(0, items.length);
  }, [items.length]);

  const scrollToSelected = useCallback(() => {
    const selectedElement = itemRefs.current[selectedIndex];
    const scrollContainer = listRef.current;

    if (selectedElement && scrollContainer) {
      const containerRect = scrollContainer.getBoundingClientRect();
      const elementRect = selectedElement.getBoundingClientRect();

      if (elementRect.top < containerRect.top) {
        selectedElement.scrollIntoView({ block: 'start', behavior: 'smooth' });
      } else if (elementRect.bottom > containerRect.bottom) {
        selectedElement.scrollIntoView({ block: 'end', behavior: 'smooth' });
      }
    }
  }, [selectedIndex]);

  useEffect(() => {
    scrollToSelected();
  }, [selectedIndex, selectedId, scrollToSelected]);

  useEffect(() => {
    if (!showActions) return;
    setSelectedActionIndex(0);
    setTimeout(() => actionsOverlayRef.current?.focus(), 0);
  }, [showActions]);

  // Without a selection the menu still offers "Delete All Entries".
  const openActions = () => {
    setMenuTargetId(controller.target()?.id ?? null);
    setShowActions(true);
  };

  const closeActions = () => {
    setShowActions(false);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  // The menu belongs to the item it was opened for.
  useEffect(() => {
    if (showActions && (menuTargetId !== selectedId || !view.settled)) closeActions();
  }, [showActions, menuTargetId, selectedId, view.settled]);

  // What Enter, the shortcuts, and the menu act on. Fixed for the key press or
  // click that runs the action.
  const targetId = showActions ? menuTargetId : selectedId;

  const reportActivation = (outcome: ClipboardActivation, action: 'paste' | 'copy') => {
    if (outcome === 'done' || outcome === 'ignored') return;
    const text = t(
      outcome === 'changed' ? 'clipboard.notices.itemChanged'
        : outcome === 'missing' ? 'clipboard.notices.itemGone'
        : outcome === 'keystroke' ? 'clipboard.notices.pasteFailed'
          : `clipboard.notices.${action}Rejected`
    );
    showStatusMessage({ kind: 'neutral', text });
    // The launcher may already be hidden.
    if (action === 'paste' && outcome !== 'changed') void window.electron.reportNoViewStatus('error', text);
  };

  const reportEdit = (done: boolean | undefined) => {
    if (done !== false) return;
    const { state } = controller.getState().status;
    showStatusMessage({
      kind: 'neutral',
      text: t(state === 'unreadable' ? 'clipboard.notices.editUnreadable'
        : state === 'conflict' ? 'clipboard.notices.editConflict'
          : 'clipboard.notices.editFailed'),
    });
  };

  const handlePasteItem = async (id: string | null = targetId) => {
    reportActivation(await controller.paste(id), 'paste');
  };

  const handleCopyToClipboard = async () => {
    reportActivation(await controller.copy(targetId), 'copy');
  };

  const handleDeleteItem = async () => {
    reportEdit(await controller.remove(targetId));
  };

  const handleTogglePinItem = async () => {
    reportEdit(await controller.togglePin(targetId));
  };

  const handleMovePinnedItem = async (direction: 'up' | 'down') => {
    reportEdit(await controller.movePinned(direction, targetId));
  };

  const handleSaveAsSnippet = async () => {
    const item = controller.target(targetId);
    if (!item || (item.type !== 'text' && item.type !== 'url')) return;

    try {
      const snippet = await window.electron.clipboardSaveAsSnippet(item.id, item.version);
      if (snippet) {
        showStatusMessage({ kind: 'success', text: 'Snippet saved successfully.' });
      } else {
        showStatusMessage({ kind: 'neutral', text: 'Failed to save snippet.' });
      }
    } catch (e) {
      console.error('Failed to save clipboard item as snippet:', e);
      showStatusMessage({ kind: 'neutral', text: 'Failed to save snippet.' });
    }
  };

  const handleSaveAsFile = async () => {
    const item = controller.target(targetId);
    if (!item) return;

    try {
      await window.electron.clipboardSaveAsFile(item.id, item.version);
    } catch (e) {
      console.error('Failed to save clipboard item as file:', e);
    }
  };

  const handleClearAll = async () => {
    if (confirm(t('clipboard.confirmDeleteAll'))) reportEdit(await controller.clear());
  };

  const selectedItem: ClipboardSummary | undefined = items[selectedIndex];
  const canSaveAsSnippet = selectedItem?.type === 'text' || selectedItem?.type === 'url';

  const pasteLabel = frontmostAppName ? `Paste in ${frontmostAppName}` : 'Paste';

  const actions: Action[] = [];
  actions.push({
    title: pasteLabel,
    icon: <Clipboard className="w-4 h-4" />,
    shortcut: ['↩'],
    execute: () => handlePasteItem(),
  });
  actions.push({
    title: 'Copy to Clipboard',
    icon: <Copy className="w-4 h-4" />,
    shortcut: ['⌘', '↩'],
    execute: handleCopyToClipboard,
  });
  actions.push({
    title: selectedItem?.pinned ? 'Unpin Clipboard Entry' : 'Pin Clipboard Entry',
    icon: <Pin className="w-4 h-4" />,
    shortcut: ['⌃', 'P'],
    execute: handleTogglePinItem,
  });
  if (controller.canMovePinned(selectedId, 'up')) {
    actions.push({
      title: 'Move Pin Up',
      icon: <ArrowUp className="w-4 h-4" />,
      shortcut: ['⌘', '⌥', '↑'],
      execute: () => handleMovePinnedItem('up'),
    });
  }
  if (controller.canMovePinned(selectedId, 'down')) {
    actions.push({
      title: 'Move Pin Down',
      icon: <ArrowDown className="w-4 h-4" />,
      shortcut: ['⌘', '⌥', '↓'],
      execute: () => handleMovePinnedItem('down'),
    });
  }
  if (canSaveAsSnippet) {
    actions.push({
      title: 'Save as Snippet',
      icon: <Save className="w-4 h-4" />,
      shortcut: ['⌃', 'S'],
      execute: handleSaveAsSnippet,
    });
  }
  actions.push({
    title: 'Save as File',
    icon: <FileDown className="w-4 h-4" />,
    shortcut: ['⌃', '⇧', 'S'],
    execute: handleSaveAsFile,
  });
  actions.push({
    title: 'Delete',
    icon: <Trash2 className="w-4 h-4" />,
    shortcut: ['⌃', 'X'],
    execute: () => handleDeleteItem(),
    style: 'destructive',
  });
  actions.push({
    title: 'Delete All Entries',
    icon: <Trash2 className="w-4 h-4" />,
    shortcut: ['⌃', '⇧', 'X'],
    execute: handleClearAll,
    style: 'destructive',
  });

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Candidate keys, and the Enter that confirms them, belong to the input method.
    if (isImeComposing(e.nativeEvent, e.keyCode)) return;
    const command = resolveClipboardKey(e, {
      showActions,
      rowCount: items.length,
      searchEmpty: !searchQuery,
    });
    if (command.kind === 'none') return;
    if (command.kind === 'menu-ignore') {
      if (e.key === 'Enter') e.preventDefault();
      return;
    }
    e.preventDefault();
    switch (command.kind) {
      case 'toggle-actions':
        // When closing, return focus to the search input so the selected
        // item stays keyboard-navigable (matches the Escape behavior).
        if (showActions) closeActions();
        else openActions();
        return;
      case 'quick-paste':
        void handlePasteItem(items[command.index].id);
        return;
      case 'move-pinned':
        void handleMovePinnedItem(command.direction);
        return;
      case 'move':
        controller.move(command.delta);
        return;
      case 'menu-move':
        setSelectedActionIndex((prev) => Math.max(0, Math.min(actions.length - 1, prev + command.delta)));
        return;
      case 'menu-run':
        void actions[selectedActionIndex]?.execute();
        setShowActions(false);
        return;
      case 'menu-close':
        closeActions();
        return;
      case 'snippet':
        if (!canSaveAsSnippet) return;
        void handleSaveAsSnippet();
        setShowActions(false);
        return;
      case 'paste':
        void handlePasteItem();
        return;
      case 'close':
        onClose();
        return;
      case 'copy':
        void handleCopyToClipboard();
        break;
      case 'clear':
        void handleClearAll();
        break;
      case 'delete':
        void handleDeleteItem();
        break;
      case 'pin':
        void handleTogglePinItem();
        break;
      case 'file':
        void handleSaveAsFile();
        break;
    }
    setShowActions(false);
  };

  const formatDate = (timestamp: number): string =>
    new Date(timestamp).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });

  const getItemIcon = (type: string) => {
    switch (type) {
      case 'image':
        return <ImageIcon className="w-4 h-4" />;
      case 'url':
        return <Link className="w-4 h-4" />;
      case 'file':
        return <FileText className="w-4 h-4" />;
      default:
        return <FileText className="w-4 h-4" />;
    }
  };

  return (
    <div className="w-full h-full flex flex-col" onKeyDown={handleKeyDown} tabIndex={-1}>
      {/* Header - transparent background same as main screen */}
      <div className="drag-region flex items-center gap-3 px-5 py-3.5 border-b border-[var(--ui-divider)]">
        <button
          onClick={onClose}
          className="text-[var(--text-subtle)] hover:text-[var(--text-muted)] transition-colors flex-shrink-0 focus:outline-none focus-visible:outline-none focus:ring-0 focus-visible:ring-0"
          tabIndex={-1}
          title="Back"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <input
          ref={inputRef}
          type="text"
          placeholder="Search clipboard history..."
          value={searchQuery}
          onChange={(e) => controller.setText(e.target.value)}
          className="flex-1 bg-transparent border-none outline-none text-[var(--text-primary)] placeholder:text-[color:var(--text-muted)] text-[15px] font-medium tracking-[0.005em]"
          autoFocus
        />
        {searchQuery && (
          <button
            onClick={() => controller.setText('')}
            className="text-[var(--text-subtle)] hover:text-[var(--text-muted)] transition-colors flex-shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Filter tabs */}
      <div className="flex items-center gap-1 px-5 py-2.5 border-b border-[var(--ui-divider)]">
        {['all', 'text', 'image', 'url', 'file'].map((type) => (
          <button
            key={type}
            onClick={() => controller.setFilter(type as ClipboardFilter)}
            className={`px-2.5 py-1 text-xs rounded-md border transition-colors ${
              filterType === type
                ? 'bg-[var(--ui-segment-active-bg)] text-[var(--text-primary)] border-[var(--ui-segment-border)]'
                : 'text-[var(--text-muted)] border-transparent hover:text-[var(--text-secondary)] hover:border-[var(--ui-segment-border)] hover:bg-[var(--ui-segment-hover-bg)]'
            }`}
          >
            {type.charAt(0).toUpperCase() + type.slice(1)}
          </button>
        ))}
      </div>

      {view.status.state !== 'ready' || view.status.unsaved ? (
        <div role="status" className="px-5 py-2 text-xs text-[var(--text-secondary)] border-b border-[var(--ui-divider)]">
          {t(view.status.state === 'ready' ? 'clipboard.notices.unsaved' : `clipboard.notices.${view.status.state}`)}
        </div>
      ) : null}

      {/* Main content */}
      <div className="flex-1 flex min-h-0">
        {/* Left: List (40%) */}
        <div
          ref={listRef}
          onScroll={(e) => {
            const { scrollHeight, scrollTop, clientHeight } = e.currentTarget;
            if (scrollHeight - scrollTop - clientHeight < 800) void controller.loadMore();
          }}
          className="flex-[0_0_40%] min-w-0 overflow-y-auto custom-scrollbar border-r border-[var(--ui-divider)]"
        >
          {view.loading ? (
            <div className="flex items-center justify-center h-full text-[var(--text-muted)]">
              <p className="text-sm">Loading history...</p>
            </div>
          ) : view.failed && items.length === 0 ? (
            <div className="flex items-center justify-center h-full text-[var(--text-muted)]">
              <p className="text-sm">{t('clipboard.notices.loadFailed')}</p>
            </div>
          ) : items.length === 0 ? (
            <div className="flex items-center justify-center h-full text-[var(--text-muted)]">
              <p className="text-sm">No items found</p>
            </div>
          ) : (
            <div className="p-2 space-y-1">
              {items.map((item, index) => (
                <div
                  key={item.id}
                  ref={(el) => (itemRefs.current[index] = el)}
                  className={`px-2.5 py-2 rounded-md border cursor-pointer transition-colors ${
                    index === selectedIndex
                      ? 'bg-[var(--launcher-card-selected-bg)] border-transparent'
                      : 'border-transparent hover:border-[var(--launcher-card-border)] hover:bg-[var(--launcher-card-hover-bg)]'
                  }`}
                  onClick={() => controller.select(item.id)}
                  onDoubleClick={() => handlePasteItem(item.id)}
                >
                  <div className="flex items-center gap-2">
                    {item.type === 'image' ? (
                      <>
                        <Thumbnail id={item.id} />
                        <div className="flex-1 min-w-0">
                          <div className="text-[var(--text-secondary)] text-[13px] truncate leading-tight">
                            {item.preview}
                          </div>
                          <div className="text-[var(--text-muted)] text-[11px] leading-tight truncate whitespace-nowrap">
                            {item.width} × {item.height}
                          </div>
                        </div>
                        {item.pinned ? (
                          <Pin className="w-3.5 h-3.5 text-[var(--text-muted)] flex-shrink-0" />
                        ) : null}
                      </>
                    ) : (
                      <>
                        <div className="text-[var(--text-muted)] flex-shrink-0">
                          {getItemIcon(item.type)}
                        </div>
                        <div className="flex-1 min-w-0">
                          <div className="text-[var(--text-secondary)] text-[13px] truncate">
                            {item.preview}
                          </div>
                        </div>
                        {item.pinned ? (
                          <Pin className="w-3.5 h-3.5 text-[var(--text-muted)] flex-shrink-0" />
                        ) : null}
                      </>
                    )}
                    {index < 9 && (
                      <span className="inline-flex items-center gap-0.5 flex-shrink-0">
                        <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--kbd-bg)] text-[10px] font-medium text-[var(--text-muted)]">⌘</kbd>
                        <kbd className="inline-flex items-center justify-center w-[18px] h-[18px] rounded bg-[var(--kbd-bg)] text-[10px] font-medium text-[var(--text-muted)]">{index + 1}</kbd>
                      </span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Right: Preview (60%) */}
        <div className="flex-1 min-w-0 min-h-0 flex flex-col">
          {selectedItem ? (
            <>
              <div className="flex-1 min-h-0 overflow-auto custom-scrollbar p-3.5 flex items-center justify-center">
                {selectedItem.type === 'image' ? (
                  detail ? (
                    <img
                      key={detail.id}
                      src={clipboardImageUrl(detail.content)}
                      alt="Clipboard"
                      className="max-w-full max-h-full object-contain"
                      onError={(e) => {
                        const fallback = detail.sourcePath;
                        const img = e.currentTarget;
                        if (fallback && img.dataset.fallback !== '1') {
                          img.dataset.fallback = '1';
                          img.src = clipboardImageUrl(fallback);
                        }
                      }}
                    />
                  ) : null
                ) : (
                  <pre className="w-full self-start text-[var(--text-secondary)] text-xs whitespace-pre-wrap break-words font-mono leading-normal">
                    {detail ? detail.content : selectedItem.preview}
                  </pre>
                )}
              </div>
              <div className="shrink-0 px-5 pt-3 pb-4 border-t border-[var(--ui-divider)]">
                <div className="grid grid-cols-[90px_minmax(0,1fr)] items-center gap-3 text-xs">
                  <span className="text-[var(--text-subtle)]">Date</span>
                  <span className="text-[var(--text-muted)] text-right truncate min-w-0">
                    {formatDate(selectedItem.timestamp)}
                  </span>
                </div>
                {detail?.filename ? (
                  <div className="grid grid-cols-[90px_minmax(0,1fr)] items-center gap-3 text-xs mt-2">
                    <span className="text-[var(--text-subtle)]">Filename</span>
                    <span className="text-[var(--text-muted)] text-right truncate min-w-0" title={detail.filename}>
                      {detail.filename}
                    </span>
                  </div>
                ) : null}
                {detail?.sourcePath ? (
                  <div className="grid grid-cols-[90px_minmax(0,1fr)] items-center gap-3 text-xs mt-2">
                    <span className="text-[var(--text-subtle)]">Source path</span>
                    <span className="text-[var(--text-muted)] text-right truncate min-w-0" title={detail.sourcePath}>
                      {detail.sourcePath}
                    </span>
                  </div>
                ) : null}
              </div>
            </>
          ) : (
            <div className="flex items-center justify-center h-full text-[var(--text-muted)]">
              <p className="text-sm">Select an item to preview</p>
            </div>
          )}
        </div>
      </div>

      <ExtensionActionFooter
        leftContent={
          statusMessage ? (
            <span className="inline-flex items-center gap-2 min-w-0">
              {statusMessage.kind === 'success' ? (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/90 shadow-[0_0_0_3px_rgba(52,211,153,0.18)] flex-shrink-0" />
              ) : null}
              <span className="truncate text-[var(--text-secondary)]">{statusMessage.text}</span>
            </span>
          ) : (
            <span className="truncate">{view.failed ? t('clipboard.notices.loadFailed') : `${total} items`}</span>
          )
        }
        primaryAction={
          selectedItem
            ? {
                label: actions[0].title,
                onClick: () => handlePasteItem(),
                shortcut: ['↩'],
              }
            : undefined
        }
        actionsButton={{
          label: 'Actions',
          onClick: openActions,
          shortcut: ['⌘', 'K'],
        }}
      />

      {/* Actions Overlay - styled exactly like ActionPanelOverlay */}
      {showActions && (
        <div 
          className="fixed inset-0 z-50" 
          onClick={() => setShowActions(false)}
          style={{ background: 'var(--bg-scrim)' }}
        >
          <div
            ref={actionsOverlayRef}
            className="absolute bottom-12 right-3 w-80 max-h-[65vh] rounded-xl overflow-hidden flex flex-col shadow-2xl outline-none focus:outline-none focus-visible:outline-none ring-0 focus:ring-0 focus-visible:ring-0"
            tabIndex={0}
            style={
              isNativeLiquidGlass
                ? {
                    background: 'rgba(var(--surface-base-rgb), 0.72)',
                    backdropFilter: 'blur(44px) saturate(155%)',
                    WebkitBackdropFilter: 'blur(44px) saturate(155%)',
                    border: '1px solid rgba(var(--on-surface-rgb), 0.22)',
                    boxShadow: '0 18px 38px -12px rgba(var(--backdrop-rgb), 0.26)',
                  }
                : isGlassyTheme
                ? {
                    background: 'linear-gradient(160deg, rgba(var(--on-surface-rgb), 0.08), rgba(var(--on-surface-rgb), 0.01)), rgba(var(--surface-base-rgb), 0.42)',
                    backdropFilter: 'blur(96px) saturate(190%)',
                    WebkitBackdropFilter: 'blur(96px) saturate(190%)',
                    border: '1px solid rgba(var(--on-surface-rgb), 0.05)',
                  }
                : {
                    background: 'var(--card-bg)',
                    backdropFilter: 'blur(40px)',
                    WebkitBackdropFilter: 'blur(40px)',
                    border: '1px solid var(--border-primary)',
                  }
            }
            onFocus={(e) => {
              (e.currentTarget as HTMLDivElement).style.outline = 'none';
            }}
            onClick={e => e.stopPropagation()}
          >
            <div className="flex-1 overflow-y-auto py-1">
              {actions.map((action, idx) => (
                <div
                  key={idx}
                  className={`mx-1 px-2.5 py-1.5 rounded-lg border border-transparent flex items-center gap-2.5 cursor-pointer transition-colors ${
                    idx === selectedActionIndex
                      ? action.style === 'destructive'
                        ? 'bg-[var(--action-menu-selected-bg)] text-[var(--status-danger-faded)]'
                        : 'bg-[var(--action-menu-selected-bg)] text-[var(--text-primary)]'
                      : ''
                  } ${
                    action.style === 'destructive'
                      ? 'hover:bg-[var(--overlay-item-hover-bg)] text-[var(--status-danger-faded)]'
                      : 'hover:bg-[var(--overlay-item-hover-bg)] text-[var(--text-secondary)]'
                  }`}
                  style={
                    idx === selectedActionIndex
                      ? {
                          background: 'var(--action-menu-selected-bg)',
                          borderColor: 'var(--action-menu-selected-border)',
                          boxShadow: 'var(--action-menu-selected-shadow)',
                        }
                      : undefined
                  }
                  onMouseMove={() => setSelectedActionIndex(idx)}
                  onClick={() => {
                    action.execute();
                    setShowActions(false);
                  }}
                >
                  {action.icon ? (
                    <span className={action.style === 'destructive' ? 'text-[var(--status-danger-faded)]' : 'text-[var(--text-muted)]'}>
                      {action.icon}
                    </span>
                  ) : null}
                  <span className="flex-1 text-sm truncate">
                    {action.title}
                  </span>
                  {action.shortcut ? (
                    <span className="flex items-center gap-0.5">
                      {action.shortcut.map((key, keyIdx) => (
                        <kbd
                          key={`${idx}-${key}-${keyIdx}`}
                          className="inline-flex items-center justify-center min-w-[22px] h-[22px] px-1.5 rounded bg-[var(--kbd-bg)] text-[11px] font-medium text-[var(--text-muted)]"
                        >
                          {key}
                        </kbd>
                      ))}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ClipboardManager;
