/**
 * Canvas App
 *
 * Standalone app for the canvas detached window.
 * Loaded via hash-based routing: #/canvas
 * Lightweight entry point — does NOT load the full App.tsx.
 */

import React, { useEffect, useState } from 'react';
import CanvasEditorView from './CanvasEditorView';
import { useAppearance } from './utils/appearance';

const hashParams = () => new URLSearchParams(window.location.hash.split('?')[1] || '');
const getInitialMode = (): 'create' | 'edit' => (hashParams().get('mode') === 'edit' ? 'edit' : 'create');
const getInitialCanvasId = () => hashParams().get('id');

const CanvasApp: React.FC = () => {
  useAppearance();
  const [mode, setMode] = useState(getInitialMode);
  const [canvasId, setCanvasId] = useState<string | null>(getInitialCanvasId);
  // Each request to open a canvas, so opening the same one again (say, after it failed) reloads it.
  const [openRequest, setOpenRequest] = useState(0);



  // Listen for mode changes from main process
  useEffect(() => {
    const cleanup = window.electron.onCanvasMode((payload: any) => {
      if (payload.mode) setMode(payload.mode);
      if (payload.canvasJson) {
        try {
          const data = JSON.parse(payload.canvasJson);
          if (data.id) { setCanvasId(data.id); setOpenRequest((n) => n + 1); }
        } catch {}
      }
    });
    return cleanup;
  }, []);

  return (
    <div className="h-screen glass-effect text-white select-none flex flex-col overflow-hidden">
      <CanvasEditorView mode={mode} canvasId={canvasId} openRequest={openRequest} />
    </div>
  );
};

export default CanvasApp;
