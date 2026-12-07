/**
 * Canvas App
 *
 * Standalone app for the canvas detached window.
 * Loaded via hash-based routing: #/canvas
 * Lightweight entry point — does NOT load the full App.tsx.
 */

import React from 'react';
import CanvasEditorView from './CanvasEditorView';
import { useAppearance } from './utils/appearance';

// One canvas per window: main opens a new window for another canvas.
const params = new URLSearchParams(window.location.hash.split('?')[1] || '');
const mode: 'create' | 'edit' = params.get('mode') === 'edit' ? 'edit' : 'create';
const canvasId = params.get('id');

const CanvasApp: React.FC = () => {
  useAppearance();
  return (
    <div className="h-screen glass-effect text-white select-none flex flex-col overflow-hidden">
      <CanvasEditorView mode={mode} canvasId={canvasId} />
    </div>
  );
};

export default CanvasApp;
