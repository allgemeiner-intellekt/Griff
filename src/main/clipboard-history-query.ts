/**
 * Read-only views of the clipboard history: search, bounded summaries, details
 * of one item.
 */

import { createHash } from 'crypto';
import type { ClipboardItem } from './clipboard-history-store';
import type {
  ClipboardDetail,
  ClipboardQuery,
  ClipboardSummary,
} from '../shared/clipboard-view';

export const MAX_QUERY_LIMIT = 100;
const MAX_PREVIEW_LENGTH = 200;

function imageTitle(item: ClipboardItem): string {
  return item.metadata?.filename || 'Image';
}

function searchableText(item: ClipboardItem): string {
  if (item.type !== 'image') return item.content;
  const { width, height } = item.metadata ?? {};
  const dimensions = width && height ? `${width}×${height} ${width} ${height}` : '';
  return `${imageTitle(item)} ${dimensions}`;
}

function bounded(text: string): string {
  return text.length > MAX_PREVIEW_LENGTH ? `${text.slice(0, MAX_PREVIEW_LENGTH)}...` : text;
}

/** Identifies what an item holds. An edit can change that under the same id and time. */
export function clipboardItemVersion(item: ClipboardItem): string {
  return createHash('sha1').update(JSON.stringify([item.type, item.content, item.metadata])).digest('hex');
}

/** The item, if it is still the version the user acted on. */
export function resolveClipboardItem(
  getById: (id: string) => ClipboardItem | null,
  id: string,
  version: string
): ClipboardItem | null {
  const item = getById(id);
  return item && clipboardItemVersion(item) === version ? item : null;
}

function toSummary(item: ClipboardItem): ClipboardSummary {
  const image = item.type === 'image';
  return {
    id: item.id,
    type: item.type,
    preview: image ? bounded(imageTitle(item)) : bounded(item.preview || item.content),
    version: clipboardItemVersion(item),
    timestamp: item.timestamp,
    pinned: Boolean(item.pinned),
    ...(image ? { width: item.metadata?.width, height: item.metadata?.height } : {}),
  };
}

export function queryClipboardItems(
  items: readonly ClipboardItem[],
  query: ClipboardQuery
): { items: ClipboardSummary[]; total: number; selectedIndex: number } {
  const text = String(query.text ?? '');
  const needle = text.trim() ? text.toLowerCase() : '';
  const matches = items.filter((item) =>
    (query.filter === 'all' || item.type === query.filter)
    && (!needle || searchableText(item).toLowerCase().includes(needle)));
  const offset = Math.max(0, Math.floor(Number(query.offset) || 0));
  const limit = Math.min(MAX_QUERY_LIMIT, Math.max(0, Math.floor(Number(query.limit) || 0)));
  return {
    items: matches.slice(offset, offset + limit).map(toSummary),
    total: matches.length,
    selectedIndex: query.selectedId ? matches.findIndex((item) => item.id === query.selectedId) : -1,
  };
}

export function toClipboardDetail(item: ClipboardItem): ClipboardDetail {
  return {
    id: item.id,
    type: item.type,
    version: clipboardItemVersion(item),
    content: item.content,
    timestamp: item.timestamp,
    filename: item.metadata?.filename ?? undefined,
    sourcePath: item.metadata?.sourcePath ?? undefined,
  };
}

