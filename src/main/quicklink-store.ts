/** Quick links: URL templates with placeholders and {snippet:…} references, opened in a chosen app. */
import { collection, newId, trimmed } from './collection-store';
import { extractSnippetDynamicFields, getSnippetById, getSnippetByKeyword, renderSnippetById, resolveSnippetPlaceholders } from './snippet-store';

export type QuickLinkIcon = string;
export interface QuickLink {
  id: string;
  name: string;
  urlTemplate: string;
  applicationName?: string;
  applicationPath?: string;
  applicationBundleId?: string;
  appIconDataUrl?: string;
  icon: QuickLinkIcon;
  createdAt: number;
  updatedAt: number;
}
export interface QuickLinkDynamicField { key: string; name: string; defaultValue?: string }
type QuickLinkInput = Partial<Omit<QuickLink, 'id' | 'createdAt' | 'updatedAt'>>;

export const QUICK_LINK_COMMAND_PREFIX = 'quicklink-';
const LEGACY_ICONS: Record<string, string> = { default: 'default', link: 'Link', globe: 'Globe', search: 'Search', bolt: 'Bolt' };
const icon = (value: unknown) => { const v = String(value || '').trim(); return v ? LEGACY_ICONS[v.toLowerCase()] || v.slice(0, 80) : 'default'; };
const dataUrl = (value: unknown) => { const v = String(value || '').trim(); return v.startsWith('data:image/') ? v : undefined; };
const required = (value: unknown, what: string) => { const v = String(value || '').trim(); if (!v) throw new Error(`Quick link ${what} is required.`); return v; };
const optional = (data: QuickLinkInput) => ({
  applicationName: trimmed(data.applicationName), applicationPath: trimmed(data.applicationPath), applicationBundleId: trimmed(data.applicationBundleId),
  appIconDataUrl: dataUrl(data.appIconDataUrl), icon: icon(data.icon),
});

const store = collection<QuickLink>({
  dir: 'quicklinks', file: 'quicklinks.json', label: 'QuickLinks',
  order: (a, b) => b.updatedAt - a.updatedAt,
  normalize(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim();
    const urlTemplate = String(raw.urlTemplate ?? raw.url ?? '').trim();
    const id = String(raw.id || newId()).trim();
    if (!name || !urlTemplate || !id) return null;
    const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now();
    return { id, name, urlTemplate, ...optional(raw), createdAt, updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt };
  },
});

export const initQuickLinkStore = () => void store.init();
export const getAllQuickLinks = store.all;
export const getQuickLinkById = (id: string) => store.get(id);
export const deleteQuickLink = store.remove;
export const getQuickLinkCommandId = (id: string) => `${QUICK_LINK_COMMAND_PREFIX}${String(id || '').trim()}`;
export const isQuickLinkCommandId = (commandId: string) => String(commandId || '').trim().startsWith(QUICK_LINK_COMMAND_PREFIX);
export const getQuickLinkByCommandId = (commandId: string) =>
  isQuickLinkCommandId(commandId) ? getQuickLinkById(String(commandId).trim().slice(QUICK_LINK_COMMAND_PREFIX.length)) : null;

export function createQuickLink(data: QuickLinkInput & { name: string; urlTemplate: string }): QuickLink {
  const now = Date.now();
  const link = store.add({ id: newId(), name: required(data.name, 'name'), urlTemplate: required(data.urlTemplate, 'URL'), ...optional(data), createdAt: now, updatedAt: now });
  return { ...link };
}

export function updateQuickLink(id: string, data: QuickLinkInput): QuickLink | null {
  const name = data.name !== undefined ? required(data.name, 'name') : undefined;
  const urlTemplate = data.urlTemplate !== undefined ? required(data.urlTemplate, 'URL') : undefined;
  return store.change(id, (link) => {
    if (name !== undefined) link.name = name;
    if (urlTemplate !== undefined) link.urlTemplate = urlTemplate;
    const next = optional(data);
    for (const key of Object.keys(next) as Array<keyof typeof next>) if (data[key] !== undefined) (link as any)[key] = next[key];
  });
}

export function duplicateQuickLink(id: string): QuickLink | null {
  const link = getQuickLinkById(id);
  if (!link) return null;
  const { id: _, createdAt, updatedAt, ...rest } = link;
  return createQuickLink({ ...rest, name: `${link.name} Copy` });
}

/** A {snippet:…} reference: a snippet id (possibly URI-encoded) or keyword. */
function snippetIdFor(reference: string): string | null {
  const raw = String(reference || '').trim();
  if (!raw) return null;
  let decoded = raw;
  try { decoded = decodeURIComponent(raw); } catch {}
  if (getSnippetById(raw)) return raw;
  if (getSnippetById(decoded)) return decoded;
  return (getSnippetByKeyword(raw) || getSnippetByKeyword(decoded))?.id || null;
}

/** Argument fields from the template and from any referenced snippets, first occurrence wins. */
export function getQuickLinkDynamicFieldsById(id: string): QuickLinkDynamicField[] {
  const template = getQuickLinkById(id)?.urlTemplate || '';
  const fields = [...extractSnippetDynamicFields(template)];
  for (const [, reference] of template.matchAll(/\{snippet:([^}]+)\}/gi)) {
    const snippet = getSnippetById(snippetIdFor(reference) || '');
    if (snippet) fields.push(...extractSnippetDynamicFields(snippet.content));
  }
  const merged = new Map<string, QuickLinkDynamicField>();
  for (const f of fields) {
    const key = String(f.key || f.name || '').trim().toLowerCase();
    if (key && !merged.has(key)) merged.set(key, { key: String(f.key || key), name: String(f.name || f.key || key), defaultValue: f.defaultValue });
  }
  return [...merged.values()];
}

export function resolveQuickLinkUrlTemplate(urlTemplate: string, values?: Record<string, string>): string {
  const withSnippets = String(urlTemplate || '').replace(/\{snippet:([^}]+)\}/gi, (_m, reference: string) => {
    const snippetId = snippetIdFor(reference);
    return snippetId ? renderSnippetById(snippetId, values) || '' : '';
  });
  return String(resolveSnippetPlaceholders(withSnippets, values) || '').trim();
}
