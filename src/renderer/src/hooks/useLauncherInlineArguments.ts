import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type React from 'react';
import type { CommandInfo, QuickLinkDynamicField } from '../../types/electron';
import { useInlineArgumentAnchor } from './useInlineArgumentAnchor';
import {
  MAX_INLINE_QUICK_LINK_ARGUMENTS,
  getQuickLinkIdFromCommandId,
  normalizeQuickLinkDynamicFields,
} from '../utils/launcher-misc';
import { renderCommandIcon } from '../utils/command-helpers';

export type UseLauncherInlineArgumentsParams = {
  selectedCommand: CommandInfo | null;
  selectedCommandId: string | undefined;
  searchQuery: string;
  isLauncherModeActive: boolean;
  inputRef: React.RefObject<HTMLInputElement>;
};

export type UseLauncherInlineArgumentsResult = {
  inlineArgumentLaneRef: React.RefObject<HTMLDivElement>;
  inlineArgumentClusterRef: React.RefObject<HTMLDivElement>;
  inlineQuickLinkInputRefs: React.MutableRefObject<Array<HTMLInputElement | null>>;

  selectedQuickLinkId: string | null;
  selectedQuickLinkDynamicFields: QuickLinkDynamicField[];
  selectedInlineQuickLinkDynamicFields: QuickLinkDynamicField[];
  selectedInlineQuickLinkDynamicValues: Record<string, string>;
  hasSelectedQuickLinkOverflowDynamicFields: boolean;

  isShowingInlineArgumentInputs: boolean;
  shouldHideAskAi: boolean;
  selectedInlineArgumentLeadingIcon: React.ReactNode;
  inlineArgumentStartPx: number | null;

  inlineQuickLinkDynamicFieldsById: Record<string, QuickLinkDynamicField[]>;
  inlineQuickLinkDynamicValuesById: Record<string, Record<string, string>>;

  getDynamicFieldsForQuickLink: (
    quickLinkId: string,
    options?: { forceRefresh?: boolean }
  ) => Promise<QuickLinkDynamicField[]>;

  updateInlineQuickLinkDynamicValue: (
    quickLinkId: string,
    key: string,
    value: string
  ) => void;
  clearInlineQuickLinkDynamicValuesForId: (quickLinkId: string) => void;
};

export function useLauncherInlineArguments({
  selectedCommand,
  selectedCommandId,
  searchQuery,
  isLauncherModeActive,
  inputRef,
}: UseLauncherInlineArgumentsParams): UseLauncherInlineArgumentsResult {
  const [inlineQuickLinkDynamicFieldsById, setInlineQuickLinkDynamicFieldsById] = useState<
    Record<string, QuickLinkDynamicField[]>
  >({});
  const [inlineQuickLinkDynamicValuesById, setInlineQuickLinkDynamicValuesById] = useState<
    Record<string, Record<string, string>>
  >({});

  const inlineArgumentLaneRef = useRef<HTMLDivElement>(null);
  const inlineArgumentClusterRef = useRef<HTMLDivElement>(null);
  const inlineQuickLinkInputRefs = useRef<Array<HTMLInputElement | null>>([]);

  const selectedQuickLinkId = useMemo(
    () => (selectedCommand ? getQuickLinkIdFromCommandId(selectedCommand.id) : null),
    [selectedCommand]
  );
  const selectedQuickLinkDynamicFields = useMemo(
    () => (selectedQuickLinkId ? inlineQuickLinkDynamicFieldsById[selectedQuickLinkId] || [] : []),
    [inlineQuickLinkDynamicFieldsById, selectedQuickLinkId]
  );
  const selectedInlineQuickLinkDynamicFields = useMemo(
    () => selectedQuickLinkDynamicFields.slice(0, MAX_INLINE_QUICK_LINK_ARGUMENTS),
    [selectedQuickLinkDynamicFields]
  );
  const selectedInlineQuickLinkDynamicValues = useMemo(
    () => (selectedQuickLinkId ? inlineQuickLinkDynamicValuesById[selectedQuickLinkId] || {} : {}),
    [inlineQuickLinkDynamicValuesById, selectedQuickLinkId]
  );
  const hasSelectedQuickLinkOverflowDynamicFields =
    selectedQuickLinkDynamicFields.length > selectedInlineQuickLinkDynamicFields.length;
  const isShowingInlineArgumentInputs = selectedInlineQuickLinkDynamicFields.length > 0;
  const shouldHideAskAi = Boolean(selectedQuickLinkId) || isShowingInlineArgumentInputs;
  const selectedInlineArgumentLeadingIcon = useMemo(() => {
    if (!isShowingInlineArgumentInputs || !selectedCommand) return null;
    return renderCommandIcon(selectedCommand);
  }, [isShowingInlineArgumentInputs, selectedCommand]);
  const inlineArgumentStartPx = useInlineArgumentAnchor({
    enabled: isShowingInlineArgumentInputs,
    query: searchQuery,
    searchInputRef: inputRef,
    laneRef: inlineArgumentLaneRef,
    inlineRef: inlineArgumentClusterRef,
    minStartRatio: 0.3,
  });

  const getDynamicFieldsForQuickLink = useCallback(
    async (
      quickLinkId: string,
      options?: { forceRefresh?: boolean }
    ): Promise<QuickLinkDynamicField[]> => {
      const normalizedId = String(quickLinkId || '').trim();
      if (!normalizedId) return [];
      const cached = inlineQuickLinkDynamicFieldsById[normalizedId];
      if (cached && !options?.forceRefresh) return cached;
      try {
        const fetched = await window.electron.quickLinkGetDynamicFields(normalizedId);
        const normalizedFields = normalizeQuickLinkDynamicFields(Array.isArray(fetched) ? fetched : []);
        setInlineQuickLinkDynamicFieldsById((prev) => ({
          ...prev,
          [normalizedId]: normalizedFields,
        }));
        return normalizedFields;
      } catch (error) {
        console.error('Failed to load quick link dynamic fields for launcher inline input:', error);
        return [];
      }
    },
    [inlineQuickLinkDynamicFieldsById]
  );

  useEffect(() => {
    inlineQuickLinkInputRefs.current = inlineQuickLinkInputRefs.current.slice(
      0,
      selectedInlineQuickLinkDynamicFields.length
    );
  }, [selectedInlineQuickLinkDynamicFields.length]);

  useEffect(() => {
    if (!isLauncherModeActive || !selectedQuickLinkId) return;
    void getDynamicFieldsForQuickLink(selectedQuickLinkId, { forceRefresh: true });
  }, [getDynamicFieldsForQuickLink, isLauncherModeActive, selectedQuickLinkId]);

  useEffect(() => {
    if (!selectedQuickLinkId || selectedQuickLinkDynamicFields.length === 0) return;
    setInlineQuickLinkDynamicValuesById((prev) => {
      const existing = prev[selectedQuickLinkId] || {};
      let changed = !prev[selectedQuickLinkId];
      const nextValues = { ...existing };
      for (const field of selectedQuickLinkDynamicFields) {
        const key = String(field.key || '').trim();
        if (!key || nextValues[key] !== undefined) continue;
        nextValues[key] = String(field.defaultValue || '');
        changed = true;
      }
      if (!changed) return prev;
      return {
        ...prev,
        [selectedQuickLinkId]: nextValues,
      };
    });
  }, [selectedQuickLinkDynamicFields, selectedQuickLinkId]);

  useEffect(() => {
    if (!isLauncherModeActive) return;
    const timer = window.setTimeout(() => {
      if (document.activeElement !== inputRef.current) {
        inputRef.current?.focus();
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, [
    isLauncherModeActive,
    selectedCommandId,
    selectedInlineQuickLinkDynamicFields.length,
  ]);

  const updateInlineQuickLinkDynamicValue = useCallback(
    (quickLinkId: string, key: string, value: string) => {
      const normalizedId = String(quickLinkId || '').trim();
      const normalizedKey = String(key || '').trim();
      if (!normalizedId || !normalizedKey) return;
      setInlineQuickLinkDynamicValuesById((prev) => ({
        ...prev,
        [normalizedId]: {
          ...(prev[normalizedId] || {}),
          [normalizedKey]: value,
        },
      }));
    },
    []
  );

  const clearInlineQuickLinkDynamicValuesForId = useCallback((quickLinkId: string) => {
    const normalizedId = String(quickLinkId || '').trim();
    if (!normalizedId) return;
    setInlineQuickLinkDynamicValuesById((prev) => {
      if (!prev[normalizedId]) return prev;
      const next = { ...prev };
      delete next[normalizedId];
      return next;
    });
  }, []);

  return {
    inlineArgumentLaneRef,
    inlineArgumentClusterRef,
    inlineQuickLinkInputRefs,

    selectedQuickLinkId,
    selectedQuickLinkDynamicFields,
    selectedInlineQuickLinkDynamicFields,
    selectedInlineQuickLinkDynamicValues,
    hasSelectedQuickLinkOverflowDynamicFields,

    isShowingInlineArgumentInputs,
    shouldHideAskAi,
    selectedInlineArgumentLeadingIcon,
    inlineArgumentStartPx,

    inlineQuickLinkDynamicFieldsById,
    inlineQuickLinkDynamicValuesById,

    getDynamicFieldsForQuickLink,

    updateInlineQuickLinkDynamicValue,
    clearInlineQuickLinkDynamicValuesForId,
  };
}
