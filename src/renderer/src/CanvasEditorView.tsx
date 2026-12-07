/**
 * Canvas Editor View
 *
 * Renders the Excalidraw canvas editor in the detached canvas window.
 * - Lazy-loads Excalidraw from canvas-lib/ via sc-asset://canvas-lib/ protocol
 * - Auto-saves scene data with size-adaptive debounce
 * - Shows save status in footer
 */

import React, { useState, useEffect, useRef, useCallback, createElement } from 'react';
import ReactDOM from 'react-dom';
import { Image, FilePlus, RotateCcw, Download, Copy, Sun, Moon } from 'lucide-react';
import IconCodeEditor from './icons/Snippet';

const canvasIconStyle = {
  '--nc-gradient-1-color-1': '#fcd34d',
  '--nc-gradient-1-color-2': '#d97706',
  '--nc-gradient-2-color-1': '#fef3c7b8',
  '--nc-gradient-2-color-2': '#fcd34d90',
} as React.CSSProperties;
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { useActionPanel } from './components/ActionPanel';
import { useI18n } from './i18n';

// Excalidraw's UMD bundle expects React/ReactDOM as window globals
(window as any).React = React;
(window as any).ReactDOM = ReactDOM;

// Targeted Tailwind preflight overrides for Excalidraw
const excalidrawOverrideCSS = `
.excalidraw-container .excalidraw button,
.excalidraw-container .excalidraw [role="button"] {
  overflow: hidden;
}
.excalidraw-container .excalidraw .color-picker-content button,
.excalidraw-container .excalidraw .color-picker__button {
  font-size: 0 !important;
  overflow: hidden !important;
}
.excalidraw-container .excalidraw svg {
  display: inline !important;
  vertical-align: middle;
}
`;

if (!document.getElementById('excalidraw-tailwind-fix')) {
  const style = document.createElement('style');
  style.id = 'excalidraw-tailwind-fix';
  style.textContent = excalidrawOverrideCSS;
  document.head.appendChild(style);
}

const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

async function generateCanvasTitle(): Promise<string> {
  const now = new Date();
  const day = String(now.getDate()).padStart(2, '0');
  const month = MONTHS[now.getMonth()];
  const year = String(now.getFullYear()).slice(-2);
  const base = `${day} ${month} ${year}`;
  const re = new RegExp(`^${base}( \\d+)?$`);
  const existing: any[] = await window.electron.canvasGetAll();
  const count = existing.filter((c) => re.test(c.title)).length;
  return count === 0 ? base : `${base} ${count + 1}`;
}

interface CanvasEditorViewProps {
  mode: 'create' | 'edit';
  canvasId: string | null;
  openRequest?: number;
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';
type Scene = { elements: any[]; appState: any; files: any };

/** openError for a canvas the index does not list; translated when shown. */
const NOT_LISTED = 'canvas-not-listed';

const CanvasEditorView: React.FC<CanvasEditorViewProps> = ({ mode, canvasId, openRequest }) => {
  const { t } = useI18n();
  const [title, setTitle] = useState('Untitled Canvas');
  const [currentCanvasId, setCurrentCanvasId] = useState<string | null>(canvasId);
  const [isExcalidrawLoaded, setIsExcalidrawLoaded] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  /** The canvas itself could not be opened or created: nothing to edit, nor to retry into. */
  const [openError, setOpenError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [isInstalled, setIsInstalled] = useState<boolean | null>(null);
  const [installStatus, setInstallStatus] = useState<{ status: string; progress?: number; error?: string } | null>(null);
  const [sceneReady, setSceneReady] = useState(false);
  const [ExcalidrawComponent, setExcalidrawComponent] = useState<any>(null);
  const [excalidrawKey, setExcalidrawKey] = useState(0);
  const [theme, setTheme] = useState<'dark' | 'light'>('light');

  const initialSceneRef = useRef<any>(null);
  const savedLibraryRef = useRef<any[]>([]);
  const excalidrawApiRef = useRef<any>(null);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Changed since the last save started. */
  const dirtyRef = useRef(false);
  /** The canvas being edited, for code that runs after a re-render (mirrors currentCanvasId). */
  const canvasIdRef = useRef<string | null>(canvasId);
  const setCanvasId = (id: string | null) => { canvasIdRef.current = id; setCurrentCanvasId(id); };
  /** A drawing left behind by a switch whose save failed; the next switch saves it first. */
  const unsavedRef = useRef<{ id: string; scene: Scene } | null>(null);
  const switching = useRef<Promise<void>>(Promise.resolve());
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    window.electron.canvasCheckInstalled().then(setIsInstalled);
    window.electron.loadCanvasLibrary?.().then((items: any[]) => { if (items?.length) savedLibraryRef.current = items; });
    const offInstall = window.electron.onCanvasInstallStatus((payload: any) => {
      setInstallStatus(payload);
      if (payload.status === 'done') { setIsInstalled(true); setInstallStatus(null); }
    });
    // Library items sent from the library browser ("Add to Excalidraw").
    const offLibrary = window.electron.onCanvasAddLibrary?.((payload) => {
      const items = payload?.libraryItems;
      const api = excalidrawApiRef.current;
      if (!items?.length || !api) return;
      if (typeof api.updateLibrary === 'function') api.updateLibrary({ libraryItems: items, merge: true, openLibraryMenu: true });
      else api.updateScene({ libraryItems: items });
    });
    return () => {
      offInstall?.();
      offLibrary?.();
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
      if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    };
  }, []);

  // Open the canvas (or create one), loading its scene before Excalidraw mounts.
  // Requests run one at a time, and only the latest one opens its canvas.
  useEffect(() => {
    let stale = false;
    const openCanvas = async () => {
      if (stale) return;
      // Leaving a drawing: take it, last edits included, and take its editor down at once,
      // so no edit is left out and nothing can pair the next canvas's id with it.
      // A drawing that cannot be saved comes back instead.
      const api = excalidrawApiRef.current;
      const leaving = unsavedRef.current
        ?? (api && dirtyRef.current && canvasIdRef.current ? { id: canvasIdRef.current, scene: snapshot()! } : null);
      cancelAutosave();
      dirtyRef.current = false;
      excalidrawApiRef.current = null;
      setSceneReady(false);
      setOpenError(null);
      if (leaving) {
        try {
          await window.electron.canvasSaveScene(leaving.id, leaving.scene);
          unsavedRef.current = null;
        } catch {
          unsavedRef.current = leaving;
          initialSceneRef.current = leaving.scene;
          dirtyRef.current = true;
          setSaveStatus('error');
          setExcalidrawKey((k) => k + 1);
          setSceneReady(true);
          return;
        }
        if (stale) return;
      }
      let id = canvasId;
      try {
      if (mode === 'edit' && id) {
        const canvas = (await window.electron.canvasGetAll()).find((c: any) => c.id === id);
        // Edits to a canvas the index does not list could never be saved.
        if (!canvas) throw Object.assign(new Error('not listed'), { code: NOT_LISTED });
        if (stale) return;
        setTitle(canvas.title);
      } else {
        const title = await generateCanvasTitle();
        if (stale) return;
        const canvas = await window.electron.canvasCreate({ title });
        id = canvas.id;
        if (stale) return;
        setTitle(canvas.title);
      }
      setCanvasId(id);
      initialSceneRef.current = null;
      const scene = id ? await window.electron.canvasGetScene(id) : null;
      if (stale) return;
      if (scene?.elements?.length) {
        initialSceneRef.current = scene;
        // Element colours are stored absolutely: reopen in the theme they were drawn in.
        const savedTheme = scene.appState?.theme;
        if (savedTheme === 'dark' || savedTheme === 'light') setTheme(savedTheme);
      }
      setExcalidrawKey((k) => k + 1);
      setSceneReady(true);
      } catch (error: any) {
        if (stale) return;
        // The canvas index or scene could not be read: say so instead of loading forever.
        console.error('[Canvas] Failed to open canvas:', error);
        setOpenError(error?.code === NOT_LISTED ? NOT_LISTED : String(error?.message || ''));
        setSceneReady(true);
      }
    };
    switching.current = switching.current.then(openCanvas, openCanvas);
    return () => { stale = true; };
  }, [mode, canvasId, openRequest]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load the Excalidraw bundle (and its CSS) once installed and the scene is known.
  useEffect(() => {
    if (!isInstalled || !sceneReady || isExcalidrawLoaded || loadError) return;
    const ready = (bundle: any) => { setExcalidrawComponent(() => bundle.Excalidraw); setIsExcalidrawLoaded(true); };
    if ((window as any).ExcalidrawBundle?.Excalidraw) return ready((window as any).ExcalidrawBundle);
    void (async () => {
      try {
        if (!document.getElementById('excalidraw-css')) {
          const css = await fetch('sc-asset://canvas-lib/excalidraw-bundle.css').then((r) => (r.ok ? r.text() : null)).catch(() => null);
          if (css) {
            const style = document.createElement('style');
            style.id = 'excalidraw-css';
            style.textContent = css;
            document.head.appendChild(style);
          }
        }
        await new Promise<void>((resolve, reject) => {
          const script = document.createElement('script');
          script.src = 'sc-asset://canvas-lib/excalidraw-bundle.js';
          script.onload = () => resolve();
          script.onerror = () => reject(new Error('Failed to load Excalidraw bundle'));
          document.head.appendChild(script);
        });
        const bundle = (window as any).ExcalidrawBundle;
        if (!bundle?.Excalidraw) throw new Error('Excalidraw bundle loaded but component not found');
        ready(bundle);
      } catch (e: any) {
        console.error('[Canvas] Failed to load Excalidraw:', e);
        setLoadError(e.message || 'Failed to load canvas editor');
      }
    })();
  }, [isInstalled, sceneReady, isExcalidrawLoaded, loadError]);

  /** The scene as saved: without live collaborator state. */
  const snapshot = (): Scene | null => {
    const api = excalidrawApiRef.current;
    if (!api) return null;
    const { collaborators, ...appState } = api.getAppState();
    return { elements: api.getSceneElements(), appState, files: api.getFiles() };
  };
  const flashStatus = (status: SaveStatus, ms: number) => {
    setSaveStatus(status);
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => setSaveStatus('idle'), ms);
  };
  const saveThumbnail = useCallback(async (scene: Scene) => {
    const bundle = (window as any).ExcalidrawBundle;
    const elements = scene.elements.filter((el: any) => !el.isDeleted);
    if (!currentCanvasId || !bundle?.exportToSvg || !elements.length) return;
    try {
      const svg: SVGSVGElement = await bundle.exportToSvg({ elements, appState: { ...scene.appState, exportWithDarkMode: theme === 'dark', exportBackground: true }, files: scene.files });
      await window.electron.canvasSaveThumbnail(currentCanvasId, svg.outerHTML);
    } catch { /* a missing thumbnail is not worth an error */ }
  }, [currentCanvasId, theme]);
  /** Saves the scene and its thumbnail, showing the status for `statusMs`; false if the scene could not be saved. */
  const save = useCallback(async (scene: Scene | null, statusMs: number): Promise<boolean> => {
    if (!currentCanvasId || !scene) return true;
    setSaveStatus('saving');
    try {
      await window.electron.canvasSaveScene(currentCanvasId, scene);
      unsavedRef.current = null;
      void saveThumbnail(scene);
      flashStatus('saved', statusMs);
      return true;
    } catch {
      setSaveStatus('error');
      return false;
    }
  }, [currentCanvasId, saveThumbnail]);
  const cancelAutosave = () => {
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = null;
  };
  /** Saves the scene as it is now; false (and still unsaved) if that failed. */
  const saveNow = async () => {
    cancelAutosave();
    dirtyRef.current = false;
    const saved = await save(snapshot(), 5_000);
    if (!saved) dirtyRef.current = true;
    return saved;
  };
  /** Saves and waits for the thumbnail too, before the window goes away. */
  const saveForClose = async () => {
    cancelAutosave();
    const scene = snapshot();
    if (!currentCanvasId || !scene) return;
    await window.electron.canvasSaveScene(currentCanvasId, scene);
    await saveThumbnail(scene);
  };

  // Autosave after a pause; longer for big scenes.
  const handleSceneChange = (elements: any[], appState: any, files: any) => {
    if (!currentCanvasId) return;
    cancelAutosave();
    dirtyRef.current = true;
    const delay = JSON.stringify({ elements, files }).length > 5_000_000 ? 30_000 : 10_000;
    const { collaborators, ...savable } = appState;
    saveTimerRef.current = setTimeout(() => {
      saveTimerRef.current = null;
      dirtyRef.current = false;
      void save({ elements, appState: savable, files }, 1_500).then((saved) => { if (!saved) dirtyRef.current = true; });
    }, delay);
  };

  const exportPng = async () => {
    const bundle = (window as any).ExcalidrawBundle;
    const scene = snapshot();
    if (!bundle?.exportToBlob || !scene) return null;
    return bundle.exportToBlob({ ...scene, appState: { ...scene.appState, exportWithDarkMode: theme === 'dark' }, mimeType: 'image/png' }) as Promise<Blob>;
  };
  const exportImage = async () => {
    try {
      const blob = await exportPng();
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${title.replace(/[/\\?%*:|"<>]/g, '-')}.png`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      console.error('[Canvas] Export image failed:', e);
    }
  };
  const copyImage = async () => {
    try {
      const blob = await exportPng();
      if (!blob) return;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      flashStatus('saved', 1_500);
    } catch (e) {
      console.error('[Canvas] Copy as image failed:', e);
    }
  };
  const newCanvas = async () => {
    // A drawing that could not be saved stays on screen.
    if (!(await saveNow())) return;
    const previous = canvasIdRef.current;
    const canvas = await window.electron.canvasCreate({ title: await generateCanvasTitle() });
    // Strokes drawn while it was being created belong to the previous canvas.
    if (dirtyRef.current && previous) {
      const scene = snapshot();
      cancelAutosave();
      try { if (scene) await window.electron.canvasSaveScene(previous, scene); } catch { setSaveStatus('error'); return; }
      dirtyRef.current = false;
    }
    setCanvasId(canvas.id);
    setTitle(canvas.title);
    initialSceneRef.current = null;
    excalidrawApiRef.current?.resetScene();
  };
  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    localStorage.setItem('canvas-theme', next);
    excalidrawApiRef.current?.updateScene({ appState: { theme: next } });
  };
  const install = async () => {
    setInstallStatus({ status: 'downloading', progress: 0 });
    try {
      await window.electron.canvasInstall();
    } catch (e: any) {
      setInstallStatus({ status: 'error', error: e.message || 'Installation failed' });
    }
  };

  const icon = (Icon: React.ComponentType<{ className?: string }>) => <Icon className="w-4 h-4" />;
  const panel = useActionPanel([
    { title: 'Export Image', icon: icon(Image), shortcut: ['⇧', '⌘', 'E'], execute: exportImage },
    { title: 'Copy as Image', icon: icon(Copy), shortcut: ['⇧', '⌘', 'C'], execute: copyImage },
    { title: 'Save to Disk', icon: icon(Download), execute: () => currentCanvasId && window.electron.canvasExport(currentCanvasId, 'json') },
    { title: 'New Canvas', icon: icon(FilePlus), shortcut: ['⌘', 'N'], execute: newCanvas },
    { title: theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode', icon: icon(theme === 'dark' ? Sun : Moon), execute: toggleTheme },
    { title: 'Reset Canvas', icon: icon(RotateCcw), execute: () => excalidrawApiRef.current?.resetScene() },
  ]);

  // Capture phase: ahead of Excalidraw's own key handling.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (panel.handleKey(e) || panel.open) return;
      if (e.key === 's' && e.metaKey) {
        e.preventDefault();
        void saveNow();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        // Closing asks for the final save (see onCanvasSaveBeforeClose); a failed save keeps the window open.
        window.close();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // Fit the saved scene into view on open: saved scroll offsets can strand elements off-screen in a resized window.
  useEffect(() => {
    if (!sceneReady || !initialSceneRef.current?.elements?.length) return;
    const timer = setTimeout(() => {
      const api = excalidrawApiRef.current;
      const elements = api?.getSceneElements?.();
      if (elements?.length) api.scrollToContent?.(elements, { fitToContent: true, animate: false });
    }, 150);
    return () => clearTimeout(timer);
  }, [excalidrawKey, sceneReady]);

  // Main asks for a final save before closing the window; a failed save keeps it open, showing the error.
  useEffect(() => window.electron.onCanvasSaveBeforeClose(() => {
    saveForClose().then(() => window.electron.canvasSaveComplete(true), () => {
      setSaveStatus('error');
      window.electron.canvasSaveComplete(false);
    });
  }), [currentCanvasId, saveThumbnail]); // eslint-disable-line react-hooks/exhaustive-deps

  // Install screen
  if (isInstalled === false) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center max-w-sm">
          <div className="mb-4 flex justify-center"><IconCodeEditor size="48px" style={canvasIconStyle} /></div>
          <h2 className="text-lg font-semibold mb-2">Install & Setup Canvas</h2>
          <p className="text-[13px] text-white/50 mb-6 leading-relaxed">
            Canvas uses Excalidraw for drawing. This requires a one-time
            download (~5 MB). Your canvases are stored locally.
          </p>
          {installStatus?.status === 'error' ? (
            <>
              <p className="text-[12px] text-red-400 mb-4">{installStatus.error || 'Download failed'}</p>
              <button onClick={install} className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg border border-[var(--snippet-divider-strong)] bg-white/[0.14] text-[14px] font-medium text-[var(--text-primary)] hover:bg-white/[0.2] transition-colors">
                Retry Download
              </button>
            </>
          ) : installStatus?.status === 'downloading' || installStatus?.status === 'extracting' ? (
            <>
              <div className="w-64 mx-auto h-1.5 bg-white/10 rounded-full overflow-hidden mb-2">
                <div className="h-full bg-indigo-500 rounded-full transition-all duration-300" style={{ width: `${installStatus.progress || 0}%` }} />
              </div>
              <p className="text-[12px] text-white/40">
                {installStatus.status === 'downloading' ? 'Downloading Excalidraw...' : 'Setting up...'}
              </p>
            </>
          ) : (
            <button onClick={install} className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-lg border border-[var(--snippet-divider-strong)] bg-white/[0.14] text-[14px] font-medium text-[var(--text-primary)] hover:bg-white/[0.2] transition-colors">
              Download & Install
            </button>
          )}
        </div>
      </div>
    );
  }

  if (isInstalled === null || !sceneReady) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-[13px] text-white/20 animate-pulse">Loading...</div>
      </div>
    );
  }

  if (openError !== null || loadError) {
    return (
      <div className="flex-1 flex items-center justify-center">
        <div className="text-center max-w-sm">
          <div className="text-4xl mb-3">⚠️</div>
          <p className="text-[14px] font-medium text-white/70 mb-1">{openError !== null ? t('canvas.openFailed') : 'Failed to load canvas'}</p>
          <p className="text-[12px] text-white/40 mb-4">{openError === NOT_LISTED ? t('canvas.notListed') : openError ?? loadError}</p>
          {openError === null && (
            <button onClick={() => { setLoadError(null); setIsExcalidrawLoaded(false); }} className="px-4 py-2 rounded-lg text-[13px] font-medium text-white bg-indigo-500/20">
              Retry
            </button>
          )}
        </div>
      </div>
    );
  }

  const renderSaveStatus = () => {
    const dotClass = saveStatus === 'saving'
      ? 'bg-[#5a8bff]'
      : saveStatus === 'saved'
        ? 'bg-[var(--status-success)]'
        : saveStatus === 'error'
          ? 'bg-[var(--status-danger)]'
          : 'bg-white/20';
    const dotShadow = saveStatus === 'saving'
      ? '0 0 0 4px rgba(90, 139, 255, 0.18), 0 0 14px rgba(90, 139, 255, 0.22)'
      : saveStatus === 'saved'
        ? '0 0 0 4px rgba(47, 154, 100, 0.18)'
        : saveStatus === 'error'
          ? '0 0 0 4px rgba(217, 75, 75, 0.16)'
          : 'none';
    const label = saveStatus === 'saving' ? 'Saving'
      : saveStatus === 'saved' ? 'Saved'
        : saveStatus === 'error' ? 'Save failed'
          : 'Auto-save on';

    return (
      <span className="inline-flex items-center gap-2">
        <span className={`w-2 h-2 rounded-full flex-shrink-0 ${dotClass}`} style={{ boxShadow: dotShadow }} />
        <span className="text-[var(--text-secondary)] text-[0.8125rem] font-medium">{label}</span>
      </span>
    );
  };

  return (
    <div className="flex-1 flex flex-col" style={{ borderRadius: 14, overflow: 'hidden', border: '1.5px solid rgba(0,0,0,0.22)', boxSizing: 'border-box' }}>
      {/* Title bar — tall enough for traffic lights (y:16 + 12px button = 28px min) */}
      <div className="h-[38px] flex items-center justify-center" style={{ WebkitAppRegion: 'drag' } as any}>
        <input
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (currentCanvasId) window.electron.canvasUpdate(currentCanvasId, { title: e.target.value });
          }}
          className="max-w-[260px] appearance-none bg-transparent p-0 text-center text-[12px] leading-[38px] text-white/50 font-medium outline-none"
          style={{ WebkitAppRegion: 'no-drag' } as any}
          placeholder="Canvas title..."
        />
      </div>

      {/* Canvas content area */}
      <div className="flex-1 relative overflow-hidden excalidraw-container">
        {!isExcalidrawLoaded ? (
          <div className="absolute inset-0 flex items-center justify-center">
            <div className="text-[13px] text-white/20 animate-pulse">Loading canvas...</div>
          </div>
        ) : ExcalidrawComponent ? (
          createElement(ExcalidrawComponent, {
            key: excalidrawKey,
            excalidrawAPI: (api: any) => { excalidrawApiRef.current = api; },
            theme,
            initialData: {
              ...(initialSceneRef.current ? {
                elements: initialSceneRef.current.elements,
                appState: {
                  ...initialSceneRef.current.appState,
                  theme,
                  collaborators: new Map(),
                },
                files: initialSceneRef.current.files,
              } : { appState: { theme } }),
              libraryItems: savedLibraryRef.current,
            },
            onLibraryChange: (items: any[]) => {
              savedLibraryRef.current = items;
              window.electron.saveCanvasLibrary?.(items);
            },
            onChange: (elements: any[], appState: any, files: any) => {
              handleSceneChange(elements, appState, files);
            },
            UIOptions: {
              canvasActions: {
                saveToActiveFile: false,
                loadScene: false,
                export: false,
                saveAsImage: false,
              },
            },
          })
        ) : null}
      </div>

      {panel.panel}

      {/* Footer — uses ExtensionActionFooter for consistent styling */}
      <ExtensionActionFooter
        leftContent={<span className="truncate">{renderSaveStatus()}</span>}
        primaryAction={{
          label: 'Save',
          onClick: () => void saveNow(),
          shortcut: ['⌘', 'S'],
        }}
        actionsButton={{
          label: 'Actions',
          onClick: () => panel.setOpen(!panel.open),
          shortcut: ['⌘', 'K'],
        }}
      />
    </div>
  );
};

export default CanvasEditorView;
