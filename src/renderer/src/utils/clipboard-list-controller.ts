/**
 * State of one open clipboard view. Holds the rows loaded so far and the details
 * of one item; main holds the history.
 *
 * Rules:
 * - It asks main only when the view opens, the search changes, main signals a
 *   change, or the view needs more rows. There is no timer.
 * - The selection is an item, not a position. If that item disappears because
 *   the user deleted it here, its neighbor is selected. If it disappears for any
 *   other reason nothing is selected, so Enter cannot reach an item the user
 *   did not choose.
 * - Until the results of the current search arrive, the rows on screen belong to
 *   an older search and nothing may act on them.
 */

import type {
  ClipboardActivation,
  ClipboardDetail,
  ClipboardFilter,
  ClipboardQuery,
  ClipboardQueryResult,
  ClipboardSummary,
} from '../../../shared/clipboard-view';

export const PAGE_SIZE = 50;
const MAX_PAGE = 100;
const PREFETCH_ROWS = 20;

export interface ClipboardListApi {
  open(sessionId: string): Promise<void>;
  close(sessionId: string): Promise<void>;
  query(sessionId: string, query: ClipboardQuery): Promise<ClipboardQueryResult | null>;
  item(sessionId: string, itemId: string): Promise<ClipboardDetail | null>;
  onChanged(listener: (sessionId: string) => void): () => void;
  onEnded(listener: (sessionId: string, restart: boolean) => void): () => void;
  paste(sessionId: string, itemId: string, version: string): Promise<ClipboardActivation>;
  copy(sessionId: string, itemId: string, version: string): Promise<ClipboardActivation>;
  remove(itemId: string): Promise<boolean>;
  /** The ids main removed. Rejects when nothing was. */
  clear(): Promise<string[]>;
  togglePin(itemId: string): Promise<boolean>;
  movePinned(itemId: string, direction: 'up' | 'down'): Promise<boolean>;
}

export interface ClipboardListState {
  text: string;
  filter: ClipboardFilter;
  items: readonly ClipboardSummary[];
  total: number;
  selectedId: string | null;
  /** Position of the selection in `items`, or -1. */
  selectedIndex: number;
  /** Details of the selected item, never of another one. */
  detail: ClipboardDetail | null;
  /** The rows are the results of the current search and may be acted on. */
  settled: boolean;
  /** The first results have not arrived yet. */
  loading: boolean;
  failed: boolean;
  status: ClipboardQueryResult['status'];
}

const EMPTY: ClipboardListState = {
  text: '',
  filter: 'all',
  items: [],
  total: 0,
  selectedId: null,
  selectedIndex: -1,
  detail: null,
  settled: false,
  loading: true,
  failed: false,
  status: { state: 'ready', unsaved: false },
};

export class ClipboardListController {
  private state = EMPTY;
  private listeners = new Set<() => void>();
  private sessionId: string | null = null;
  private stopEvents: Array<() => void> = [];
  private request = 0;
  private revision = -1;
  /** The results to come belong to another search, so they select their first row. */
  private newSearch = true;
  private loadingMore = false;
  private refreshing = false;
  private detailInFlight = false;
  // Deletions asked for here, one record per request. An id the store removed
  // never comes back in this session, so a row with one cannot be acted on.
  private deletions = new Set<{ ids: Set<string>; confirmed: boolean }>();
  /** The selected row that disappeared and left nothing selected. */
  private lostId: string | null = null;
  /** Where to continue from when nothing is selected. */
  private anchor = 0;

  constructor(
    private readonly api: ClipboardListApi,
    private readonly onEnded: (restart: boolean) => void,
    private readonly newId: () => string = () => `${Date.now()}-${Math.random()}`
  ) {}

  getState = (): ClipboardListState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  private set(patch: Partial<ClipboardListState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  // ─── Lifetime ───────────────────────────────────────────────────

  open(): void {
    const id = this.newId();
    this.sessionId = id;
    this.stopEvents = [
      this.api.onChanged((changed) => { if (changed === this.sessionId) void this.refresh(); }),
      this.api.onEnded((ended, restart) => {
        if (ended !== this.sessionId) return;
        this.release();
        this.onEnded(restart);
      }),
    ];
    this.api.open(id).catch((e) => console.error('Failed to open the clipboard session:', e));
    void this.refresh();
  }

  close(): void {
    const id = this.sessionId;
    this.release();
    if (id !== null) this.api.close(id).catch(() => {});
  }

  private release(): void {
    this.sessionId = null;
    this.request++;
    for (const stop of this.stopEvents) stop();
    this.stopEvents = [];
    this.deletions.clear();
    this.lostId = null;
    this.loadingMore = false;
    this.refreshing = false;
    this.newSearch = true;
    this.state = EMPTY;
  }

  // ─── Results ────────────────────────────────────────────────────

  setText(text: string): void {
    if (text !== this.state.text) this.search({ text });
  }

  setFilter(filter: ClipboardFilter): void {
    if (filter !== this.state.filter) this.search({ filter });
  }

  private search(patch: Partial<ClipboardListState>): void {
    this.newSearch = true;
    this.set({ ...patch, settled: false });
    void this.refresh();
  }

  /** Load the current search again: everything shown so far, and the selection. */
  async refresh(): Promise<void> {
    const sessionId = this.sessionId;
    if (sessionId === null) return;
    const request = ++this.request;
    this.loadingMore = false;
    this.refreshing = true;
    const { text, filter, selectedId } = this.state;
    const keepSelection = !this.newSearch && selectedId !== null;
    let wanted = !this.newSearch ? Math.max(PAGE_SIZE, this.state.items.length) : PAGE_SIZE;
    const items: ClipboardSummary[] = [];
    let first: ClipboardQueryResult | null = null;
    try {
      do {
        const result = await this.api.query(sessionId, {
          text,
          filter,
          offset: items.length,
          limit: Math.min(MAX_PAGE, wanted - items.length),
          selectedId: keepSelection ? selectedId : null,
        });
        if (request !== this.request) return;
        if (!result) throw new Error('the session is not open');
        if (first && result.revision !== first.revision) return void this.refresh();
        first ??= result;
        items.push(...result.items);
        wanted = Math.min(result.total, Math.max(wanted, result.selectedIndex + 1));
        if (result.items.length === 0) break;
      } while (items.length < wanted);
    } catch (e) {
      if (request !== this.request) return;
      this.refreshing = false;
      console.error('Failed to load clipboard history:', e);
      this.set({ loading: false, failed: true, settled: false });
      return;
    }
    const current = this.state.selectedId;
    // Selected meanwhile, so these rows need not reach as far as that item.
    if (!this.newSearch && current !== null && current !== selectedId && !items.some((item) => item.id === current)) {
      return void this.refresh();
    }
    this.refreshing = false;
    this.revision = first.revision;
    this.place(items, first);
  }

  /**
   * The only way rows reach the screen, from a refresh or a further page. Decides
   * the selection; what may be acted on follows from the deletions (see `isDeleted`).
   */
  private place(items: ClipboardSummary[], result: ClipboardQueryResult): void {
    const { newSearch } = this;
    this.newSearch = false;
    const before = this.state.selectedId;
    let selectedId: string | null;
    // The first row of a list that was empty is selected like any first row.
    const wasEmpty = before === null && this.state.items.length === 0;
    if (newSearch || wasEmpty) selectedId = items[0]?.id ?? null;
    else if (before === null || items.some((item) => item.id === before)) selectedId = before;
    else {
      this.lostId = before;
      selectedId = this.wasLostToUser() ? items[Math.min(this.anchor, items.length - 1)]?.id ?? null : null;
    }
    if (newSearch) {
      this.lostId = null;
      this.anchor = 0;
    }
    this.set({
      items,
      total: result.total,
      settled: true,
      loading: false,
      failed: false,
      status: result.status,
      ...this.selection(items, selectedId),
    });
    void this.loadDetail();
  }

  /** Deleted here, or about to be. */
  private isDeleted(id: string): boolean {
    for (const deletion of this.deletions) if (deletion.ids.has(id)) return true;
    return false;
  }

  private wasLostToUser(): boolean {
    for (const deletion of this.deletions) {
      if (deletion.confirmed && this.lostId !== null && deletion.ids.has(this.lostId)) return true;
    }
    return false;
  }

  private selection(items: readonly ClipboardSummary[], id: string | null): Partial<ClipboardListState> {
    const index = id === null ? -1 : items.findIndex((item) => item.id === id);
    if (index >= 0) {
      this.anchor = index;
      this.lostId = null;
    }
    const { detail } = this.state;
    return {
      selectedId: index >= 0 ? id : null,
      selectedIndex: index,
      detail: detail && index >= 0 && detail.id === id && detail.version === items[index].version ? detail : null,
    };
  }

  async loadMore(): Promise<void> {
    const { items, total, text, filter, settled } = this.state;
    if (this.sessionId === null || this.loadingMore || this.refreshing || !settled || items.length >= total) return;
    this.loadingMore = true;
    const request = this.request;
    let result: ClipboardQueryResult | null = null;
    try {
      result = await this.api.query(this.sessionId, {
        text, filter, offset: items.length, limit: PAGE_SIZE, selectedId: null,
      });
    } catch (e) {
      console.error('Failed to load more clipboard history:', e);
    }
    if (request !== this.request) return;
    this.loadingMore = false;
    if (!result) return;
    if (result.revision !== this.revision) return void this.refresh();
    const merged = [...this.state.items, ...result.items];
    this.place(merged, result);
  }

  /** One request at a time, so holding an arrow key does not queue every item. */
  private async loadDetail(): Promise<void> {
    if (this.detailInFlight) return;
    this.detailInFlight = true;
    for (;;) {
      const { sessionId, revision, state: { items, selectedId, selectedIndex, detail } } = this;
      if (sessionId === null || selectedId === null) break;
      if (detail?.id === selectedId) break;
      let loaded: ClipboardDetail | null = null;
      try {
        loaded = await this.api.item(sessionId, selectedId);
      } catch (e) {
        console.error('Failed to load clipboard item:', e);
      }
      // Something else is wanted by now.
      if (this.sessionId !== sessionId || this.state.selectedId !== selectedId || this.revision !== revision) continue;
      // Gone or unavailable: what was shown before may be obsolete by now.
      if (!loaded) {
        this.set({ detail: null });
        break;
      }
      // Changed since: the change signal brings the row and then this again.
      if (loaded.version !== items[selectedIndex].version) break;
      this.set({ detail: loaded });
    }
    this.detailInFlight = false;
  }

  // ─── Selection ──────────────────────────────────────────────────

  select(id: string): void {
    if (!this.state.settled) return;
    this.set(this.selection(this.state.items, id));
    this.afterSelect();
  }

  move(delta: 1 | -1): void {
    const { settled, items, selectedIndex } = this.state;
    if (!settled || items.length === 0) return;
    // With nothing selected, the row that took the lost item's place comes next.
    const target = selectedIndex >= 0 ? selectedIndex + delta : this.anchor + (delta > 0 ? 0 : -1);
    const index = Math.max(0, Math.min(items.length - 1, target));
    this.set(this.selection(items, items[index].id));
    this.afterSelect();
  }

  private afterSelect(): void {
    if (this.state.selectedIndex >= this.state.items.length - PREFETCH_ROWS) void this.loadMore();
    void this.loadDetail();
  }

  /** The item an action may use now, or null. Call it when the action is triggered. */
  target(id: string | null = this.state.selectedId): ClipboardSummary | null {
    if (!this.state.settled || id === null || this.isDeleted(id)) return null;
    return this.state.items.find((item) => item.id === id) ?? null;
  }

  canMovePinned(id: string | null, direction: 'up' | 'down'): boolean {
    // Elsewhere the visible order is not the pinned order.
    if (this.state.text.trim() || this.state.filter !== 'all' || !this.target(id)?.pinned) return false;
    const index = this.state.items.findIndex((item) => item.id === id);
    return Boolean(this.state.items[index + (direction === 'up' ? -1 : 1)]?.pinned);
  }

  // ─── Actions ────────────────────────────────────────────────────

  paste(id?: string | null): Promise<ClipboardActivation> {
    return this.activate(this.target(id), this.api.paste);
  }

  copy(id?: string | null): Promise<ClipboardActivation> {
    return this.activate(this.target(id), this.api.copy);
  }

  private async activate(
    item: ClipboardSummary | null,
    run: (sessionId: string, itemId: string, version: string) => Promise<ClipboardActivation>
  ): Promise<ClipboardActivation> {
    if (!item || this.sessionId === null) return 'ignored';
    try {
      return await run(this.sessionId, item.id, item.version);
    } catch (e) {
      console.error('Failed to use clipboard item:', e);
      return 'clipboard';
    }
  }

  /** Undefined when there was nothing to act on; false when main refused. */
  async remove(id?: string | null): Promise<boolean | undefined> {
    const item = this.target(id);
    if (!item) return undefined;
    const deletion = { ids: new Set([item.id]), confirmed: false };
    this.deletions.add(deletion);
    const removed = await this.edit(() => this.api.remove(item.id));
    this.settle(deletion, removed);
    return removed;
  }

  async clear(): Promise<boolean> {
    const deletion = { ids: new Set<string>(), confirmed: false };
    const cleared = await this.edit(async () => {
      // Only what main removed for this request; something else may have removed more.
      deletion.ids = new Set(await this.api.clear());
      return true;
    });
    this.deletions.add(deletion);
    this.settle(deletion, cleared);
    if (cleared) await this.refresh();
    return cleared;
  }

  /** A refused request is forgotten; a confirmed one may hand the selection on. */
  private settle(deletion: { ids: Set<string>; confirmed: boolean }, done: boolean): void {
    if (this.sessionId === null) return;
    if (!done) {
      this.deletions.delete(deletion);
      return;
    }
    deletion.confirmed = true;
    // The row may have been gone from the screen before main confirmed it.
    const { items, settled } = this.state;
    if (!settled || items.length === 0 || !this.wasLostToUser()) return;
    this.set(this.selection(items, items[Math.min(this.anchor, items.length - 1)].id));
    this.afterSelect();
  }

  async togglePin(id?: string | null): Promise<boolean | undefined> {
    const item = this.target(id);
    return item ? this.edit(() => this.api.togglePin(item.id)) : undefined;
  }

  async movePinned(direction: 'up' | 'down', id: string | null = this.state.selectedId): Promise<boolean | undefined> {
    if (id === null || !this.canMovePinned(id, direction)) return undefined;
    return this.edit(() => this.api.movePinned(id, direction));
  }

  private async edit(run: () => Promise<boolean>): Promise<boolean> {
    try {
      return await run();
    } catch (e) {
      console.error('Failed to edit clipboard history:', e);
      return false;
    }
  }
}
