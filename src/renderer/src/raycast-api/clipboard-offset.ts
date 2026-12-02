/**
 * Clipboard.read/readText with an `offset`. Raycast: 0 (the default) is the
 * current clipboard, 1 and up index the recorded history, newest first. An offset outside
 * that range, or past the end of the history, has no content; it never falls
 * back to the current clipboard.
 */

export interface ClipboardOffsetContent {
  text: string;
  file?: string;
}

/** Undefined means "read the current clipboard". Null means there is no such entry. */
export async function readClipboardAtOffset(
  offset: number | undefined | null,
  readOffset: ((offset: number) => Promise<ClipboardOffsetContent | null>) | undefined
): Promise<ClipboardOffsetContent | null | undefined> {
  if (offset === undefined || offset === null || offset === 0) return undefined;
  if (!readOffset) return null;
  try {
    return await readOffset(offset);
  } catch {
    return null;
  }
}
