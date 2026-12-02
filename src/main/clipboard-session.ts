/**
 * The open clipboard view, as main sees it. Sole owner of how long it lives:
 *
 * - The view opens a session when it mounts and closes it when it unmounts.
 * - A successful paste or copy ends it. A failed one does not.
 * - While the launcher is hidden it lasts for the pop-to-root timeout, then
 *   really ends (0: at once). Showing the launcher again keeps it.
 * - A reload, crash, or destroyed window ends it.
 *
 * Ending releases the store subscription, thumbnails, timer, and listeners, and
 * tells the view to unmount. Nothing is sent to a hidden view; changes made
 * meanwhile are signalled once when it is shown.
 */

import type { ClipboardHistoryStore, ClipboardItem } from './clipboard-history-store';
import type { ClipboardThumbnails } from './clipboard-thumbnails';
import { clipboardItemVersion, queryClipboardItems, toClipboardDetail } from './clipboard-history-query';
import type {
  ClipboardActivation,
  ClipboardDetail,
  ClipboardQuery,
  ClipboardQueryResult,
} from '../shared/clipboard-view';

/** The part of WebContents used here. */
export interface SessionView {
  id: number;
  isDestroyed(): boolean;
  send(channel: string, ...args: unknown[]): void;
  on(event: any, listener: (...args: any[]) => void): unknown;
  removeListener(event: any, listener: (...args: any[]) => void): unknown;
}

interface Session {
  id: string;
  view: SessionView;
  hidden: boolean;
  hiddenUntil: number | null;
  timer: ReturnType<typeof setTimeout> | null;
  changedWhileHidden: boolean;
  activating: boolean;
  /** The launcher was shown again while a paste was still under way. */
  reshown: boolean;
  release: () => void;
}

export interface ClipboardSessions {
  open(view: SessionView, id: string): void;
  close(view: SessionView, id: string): void;
  /** Both return null unless `id` is the open session of `view`. */
  query(view: SessionView, id: string, query: ClipboardQuery): ClipboardQueryResult | null;
  item(view: SessionView, id: string, itemId: string): ClipboardDetail | null;
  paste(view: SessionView, id: string, itemId: string, version: string): Promise<ClipboardActivation>;
  copy(view: SessionView, id: string, itemId: string, version: string): Promise<ClipboardActivation>;
  thumbnail(itemId: string): Promise<Buffer | null>;
  launcherHidden(): void;
  /** Call before telling the view. Returns whether a session survives. */
  launcherShown(): boolean;
}

export function createClipboardSessions(options: {
  store: () => ClipboardHistoryStore;
  thumbnails: ClipboardThumbnails;
  timeoutMs: () => number;
  isLauncherVisible: () => boolean;
  hideLauncher: () => void;
  /** Deliver `item` elsewhere instead of the pasteboard; true when it did. */
  divertPaste: (item: ClipboardItem) => boolean;
  writeToPasteboard: (itemId: string) => boolean;
  hideAndPaste: () => Promise<boolean>;
  now?: () => number;
  setTimeout?: (callback: () => void, ms: number) => any;
  clearTimeout?: (timer: any) => void;
}): ClipboardSessions {
  const { store, thumbnails } = options;
  const now = options.now ?? Date.now;
  const startTimer = options.setTimeout ?? setTimeout;
  const stopTimer = options.clearTimeout ?? clearTimeout;
  let session: Session | null = null;
  let revision = 0;
  // Every session uses the one pasteboard, also while an ended one still pastes.
  let pasteboardBusy = false;

  function owned(view: SessionView, id: string): Session | null {
    return session && session.id === id && session.view.id === view.id ? session : null;
  }

  function stopCountdown(current: Session): void {
    if (current.timer !== null) stopTimer(current.timer);
    current.timer = null;
    current.hiddenUntil = null;
  }

  /** `notify: null` when the view is already gone. */
  function end(current: Session, notify: 'unmount' | 'restart' | null): void {
    if (session !== current) return;
    session = null;
    stopCountdown(current);
    current.release();
    thumbnails.clear();
    if (notify === null || current.view.isDestroyed()) return;
    try {
      current.view.send('clipboard-session-ended', current.id, notify === 'restart');
    } catch { /* the renderer is going away */ }
  }

  function startCountdown(current: Session): void {
    stopCountdown(current);
    const timeout = Math.max(0, options.timeoutMs());
    if (timeout === 0) {
      end(current, 'unmount');
      return;
    }
    current.hiddenUntil = now() + timeout;
    current.timer = startTimer(() => end(current, 'unmount'), timeout);
  }

  function hide(current: Session): void {
    if (current.hidden) return;
    current.hidden = true;
    // Pasting hides the launcher before its outcome is known. If the user showed
    // it again meanwhile, this is the user hiding it.
    const byPaste = current.activating && !current.reshown;
    current.reshown = false;
    if (!byPaste) startCountdown(current);
  }

  function signalChange(current: Session): void {
    if (current.hidden) {
      current.changedWhileHidden = true;
      return;
    }
    try {
      if (!current.view.isDestroyed()) current.view.send('clipboard-session-changed', current.id);
    } catch { /* the renderer is going away */ }
  }

  function attach(current: Session): () => void {
    const gone = () => end(current, null);
    const navigated = (details: any, _url?: string, sameDocument?: boolean, mainFrame?: boolean) => {
      if ((details?.isMainFrame ?? mainFrame) && !(details?.isSameDocument ?? sameDocument)) gone();
    };
    const stopStore = store().onChange(() => {
      revision++;
      signalChange(current);
    });
    current.view.on('destroyed', gone);
    current.view.on('render-process-gone', gone);
    current.view.on('did-start-navigation', navigated);
    return () => {
      stopStore();
      current.view.removeListener('destroyed', gone);
      current.view.removeListener('render-process-gone', gone);
      current.view.removeListener('did-start-navigation', navigated);
    };
  }

  async function activate(
    view: SessionView,
    id: string,
    run: (current: Session) => ClipboardActivation | Promise<ClipboardActivation>
  ): Promise<ClipboardActivation> {
    const current = owned(view, id);
    if (!current || pasteboardBusy) return 'ignored';
    pasteboardBusy = true;
    current.activating = true;
    current.reshown = false;
    let outcome: ClipboardActivation = 'keystroke';
    try {
      outcome = await run(current);
    } catch (e) {
      console.error('[Clipboard] Activation failed:', e);
    } finally {
      pasteboardBusy = false;
      current.activating = false;
      if (session === current) {
        if (outcome === 'done') end(current, current.reshown ? 'restart' : 'unmount');
        // A failure must not discard the session, so with a timeout of 0 it
        // waits for the next time the launcher is shown.
        else if (current.hidden && current.timer === null && options.timeoutMs() > 0) startCountdown(current);
      }
    }
    return outcome;
  }

  return {
    open(view, id) {
      if (session) end(session, session.view.id === view.id ? null : 'unmount');
      const current: Session = {
        id,
        view,
        hidden: false,
        hiddenUntil: null,
        timer: null,
        changedWhileHidden: false,
        activating: false,
        reshown: false,
        release: () => {},
      };
      // Opening is when the owner looks: retry what could not be read or saved.
      const status = store().getStatus();
      if (status.state === 'unreadable' || status.unsaved) store().load();
      current.release = attach(current);
      session = current;
      revision++;
      if (!options.isLauncherVisible()) hide(current);
    },

    close(view, id) {
      const current = owned(view, id);
      if (current) end(current, null);
    },

    query(view, id, query) {
      if (!owned(view, id)) return null;
      const result = queryClipboardItems(store().list(), query);
      const { state, unsaved } = store().getStatus();
      return { ...result, revision, status: { state, unsaved } };
    },

    item(view, id, itemId) {
      const item = owned(view, id) && store().getById(itemId);
      return item ? toClipboardDetail(item) : null;
    },

    paste(view, id, itemId, version) {
      return activate(view, id, async () => {
        const item = store().getById(itemId);
        if (!item) return 'missing';
        if (clipboardItemVersion(item) !== version) return 'changed';
        if (options.divertPaste(item)) return 'done';
        if (!options.writeToPasteboard(itemId)) return 'clipboard';
        return (await options.hideAndPaste()) ? 'done' : 'keystroke';
      });
    },

    copy(view, id, itemId, version) {
      return activate(view, id, () => {
        const item = store().getById(itemId);
        if (!item) return 'missing';
        if (clipboardItemVersion(item) !== version) return 'changed';
        if (!options.writeToPasteboard(itemId)) return 'clipboard';
        options.hideLauncher();
        return 'done';
      });
    },

    async thumbnail(itemId) {
      if (!session) return null;
      const item = store().getById(itemId);
      return item?.type === 'image' ? thumbnails.get(item) : null;
    },

    launcherHidden() {
      if (session) hide(session);
    },

    launcherShown() {
      if (!session) return false;
      const current = session;
      // A sleeping machine runs no timers; the deadline still counts.
      if (current.hiddenUntil !== null && now() >= current.hiddenUntil) {
        end(current, 'unmount');
        return false;
      }
      stopCountdown(current);
      if (current.activating && current.hidden) current.reshown = true;
      current.hidden = false;
      if (current.changedWhileHidden) {
        current.changedWhileHidden = false;
        signalChange(current);
      }
      return true;
    },
  };
}
