// What the clipboard view and main exchange. Types only: the sandboxed preload
// imports this file too.

export type ClipboardItemType = 'text' | 'image' | 'url' | 'file';
export type ClipboardFilter = 'all' | ClipboardItemType;

/** One list row. Every field is bounded, however large the item is. */
export interface ClipboardSummary {
  id: string;
  type: ClipboardItemType;
  preview: string;
  /** Changes with the item's content and metadata. */
  version: string;
  timestamp: number;
  pinned: boolean;
  width?: number;
  height?: number;
}

/** Everything the preview shows of one item. `content` of an image is its file path. */
export interface ClipboardDetail {
  id: string;
  type: ClipboardItemType;
  version: string;
  content: string;
  timestamp: number;
  filename?: string;
  sourcePath?: string;
}

export interface ClipboardQuery {
  text: string;
  filter: ClipboardFilter;
  offset: number;
  limit: number;
  selectedId: string | null;
}

export interface ClipboardQueryResult {
  revision: number;
  total: number;
  items: ClipboardSummary[];
  /** Position of `selectedId` among all matches, or -1. */
  selectedIndex: number;
  status: { state: 'ready' | 'unreadable' | 'conflict'; unsaved: boolean };
}

/** `ignored`: nothing done. `changed`: the item no longer holds what the user saw. `missing`: no such item. `clipboard`: could not be written. `keystroke`: written, but not pasted. */
export type ClipboardActivation = 'done' | 'ignored' | 'changed' | 'missing' | 'clipboard' | 'keystroke';

export interface ClipboardOffsetContent {
  text: string;
  file?: string;
}
