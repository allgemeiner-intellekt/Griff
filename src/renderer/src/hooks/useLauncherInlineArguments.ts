/**
 * Quick link arguments in the launcher: up to three are typed inline next to
 * the search text; more open a dialog. Also opens quick links with them.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';
import type { CommandInfo, QuickLinkDynamicField } from '../../types/electron';
import { useInlineArgumentAnchor } from './useInlineArgumentAnchor';
import { MAX_INLINE_QUICK_LINK_ARGUMENTS, getQuickLinkIdFromCommandId, normalizeQuickLinkDynamicFields } from '../utils/launcher-misc';

export type QuickLinkPrompt = { command: CommandInfo; quickLinkId: string; fields: QuickLinkDynamicField[]; values: Record<string, string> };

export function useLauncherInlineArguments(o: {
  selectedCommand: CommandInfo | null;
  searchQuery: string;
  isLauncherModeActive: boolean;
  inputRef: React.RefObject<HTMLInputElement>;
  onOpened: (command: CommandInfo) => unknown;
  closeMenus: () => void;
}) {
  const [fieldsById, setFieldsById] = useState<Record<string, QuickLinkDynamicField[]>>({});
  const [valuesById, setValuesById] = useState<Record<string, Record<string, string>>>({});
  const [prompt, setPrompt] = useState<QuickLinkPrompt | null>(null);
  const laneRef = useRef<HTMLDivElement>(null);
  const clusterRef = useRef<HTMLDivElement>(null);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  const quickLinkId = o.selectedCommand ? getQuickLinkIdFromCommandId(o.selectedCommand.id) : null;
  const allFields = (quickLinkId && fieldsById[quickLinkId]) || [];
  const fields = allFields.slice(0, MAX_INLINE_QUICK_LINK_ARGUMENTS);
  const values = (quickLinkId && valuesById[quickLinkId]) || {};
  const active = o.isLauncherModeActive && !prompt;
  const startPx = useInlineArgumentAnchor({
    enabled: fields.length > 0, query: o.searchQuery, searchInputRef: o.inputRef, laneRef, inlineRef: clusterRef, minStartRatio: 0.3,
  });

  // Stable, reading the cache through a ref: the refresh effect below must not
  // re-run because its own fetch updated the cache.
  const fieldsRef = useRef(fieldsById);
  fieldsRef.current = fieldsById;
  const getFields = useCallback(async (id: string, forceRefresh = false): Promise<QuickLinkDynamicField[]> => {
    if (!id) return [];
    if (fieldsRef.current[id] && !forceRefresh) return fieldsRef.current[id];
    try {
      const fetched = normalizeQuickLinkDynamicFields(await window.electron.quickLinkGetDynamicFields(id) || []);
      setFieldsById((prev) => (JSON.stringify(prev[id]) === JSON.stringify(fetched) ? prev : { ...prev, [id]: fetched }));
      return fetched;
    } catch (error) {
      console.error('Failed to load quick link dynamic fields for launcher inline input:', error);
      return [];
    }
  }, []);

  const setValue = useCallback((id: string, key: string, value: string) => {
    if (id && key) setValuesById((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }));
  }, []);
  const clearValues = (id: string) => setValuesById((prev) => {
    if (!prev[id]) return prev;
    const { [id]: _removed, ...rest } = prev;
    return rest;
  });

  useEffect(() => { inputRefs.current = inputRefs.current.slice(0, fields.length); }, [fields.length]);
  useEffect(() => {
    if (active && quickLinkId) void getFields(quickLinkId, true);
  }, [getFields, active, quickLinkId]);
  // Fill in each field's default the first time it is shown.
  useEffect(() => {
    if (!quickLinkId || !allFields.length) return;
    setValuesById((prev) => {
      const existing = prev[quickLinkId];
      const missing = allFields.filter((field) => field.key.trim() && existing?.[field.key.trim()] === undefined);
      if (existing && !missing.length) return prev;
      return { ...prev, [quickLinkId]: { ...existing, ...Object.fromEntries(missing.map((field) => [field.key.trim(), String(field.defaultValue || '')])) } };
    });
  }, [allFields, quickLinkId]);
  // Keep the search field focused as the selection moves.
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => { if (document.activeElement !== o.inputRef.current) o.inputRef.current?.focus(); }, 0);
    return () => window.clearTimeout(timer);
  }, [active, o.selectedCommand?.id, fields.length]);

  /** Opens the quick link, asking for its arguments first when they do not fit inline. */
  const executeQuickLink = async (command: CommandInfo, options: { skipPrompt?: boolean; dynamicValues?: Record<string, string> } = {}): Promise<boolean> => {
    const id = getQuickLinkIdFromCommandId(command.id);
    if (!id) return false;
    const linkFields = await getFields(id, true);
    const inline = { ...valuesById[id] };
    // Read live input values: the latest keystroke may not be in state yet.
    if (id === quickLinkId) fields.forEach((field, index) => { const live = inputRefs.current[index]?.value; if (live !== undefined) inline[field.key] = live; });
    const resolved = Object.fromEntries(linkFields.filter((field) => field.key.trim())
      .map((field) => [field.key.trim(), String(options.dynamicValues?.[field.key.trim()] ?? inline[field.key.trim()] ?? field.defaultValue ?? '')]));
    if (!options.skipPrompt && linkFields.length > MAX_INLINE_QUICK_LINK_ARGUMENTS) {
      o.closeMenus();
      o.inputRef.current?.blur();
      setPrompt({ command, quickLinkId: id, fields: linkFields, values: resolved });
      return true;
    }
    const dynamicValues = options.dynamicValues ?? (linkFields.length ? resolved : undefined);
    if (!(await window.electron.quickLinkOpen(id, dynamicValues))) return false;
    clearValues(id);
    setPrompt(null);
    await o.onOpened(command);
    await window.electron.hideWindow();
    return true;
  };

  return {
    laneRef, clusterRef, inputRefs, quickLinkId, allFields, fields, values, startPx, fieldsById,
    getFields, setValue, executeQuickLink, prompt, setPrompt,
  };
}
