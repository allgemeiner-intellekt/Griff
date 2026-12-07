/**
 * Notes App
 *
 * Standalone app for the notes detached window.
 * Loaded via hash-based routing: #/notes
 */

import React, { useState } from 'react';
import NotesManager from './NotesManager';
import { useAppearance } from './utils/appearance';

const getInitialMode = (): 'search' | 'create' => (new URLSearchParams(window.location.hash.split('?')[1] || '').get('mode') === 'create' ? 'create' : 'search');

const NotesApp: React.FC = () => {
  useAppearance();
  const [initialMode] = useState(getInitialMode);



  return (
    <div className="h-screen glass-effect text-white select-none flex flex-col overflow-hidden">
      <NotesManager initialView={initialMode} />
    </div>
  );
};

export default NotesApp;
