/**
 * useClipboardSession.ts
 *
 * Connects the launcher to main's clipboard session: unmounts the view when main
 * ends the session. Main owns when that is (src/main/clipboard-session.ts).
 */

import { useCallback, useState } from 'react';
import { flushSync } from 'react-dom';

export function useClipboardSession(closeView: () => void): {
  /** Key for the view: a new one is a fresh session in place. */
  clipboardViewKey: number;
  handleClipboardSessionEnded: (restart: boolean) => void;
} {
  const [clipboardViewKey, setClipboardViewKey] = useState(0);

  const handleClipboardSessionEnded = useCallback((restart: boolean) => {
    // A window-shown event may follow at once and must see the view unmounted.
    flushSync(() => {
      if (restart) setClipboardViewKey((key) => key + 1);
      else closeView();
    });
  }, [closeView]);

  return { clipboardViewKey, handleClipboardSessionEnded };
}
