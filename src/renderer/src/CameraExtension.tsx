/** Camera: a live feed; pictures save to ~/Pictures/Griff Captures and are copied to the clipboard. */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Camera, Image, RefreshCw, RotateCcw, Settings, Video, X } from 'lucide-react';
import ExtensionActionFooter from './components/ExtensionActionFooter';
import { Kbd, useActionPanel, type PanelAction } from './components/ActionPanel';

type Permission = 'checking' | 'granted' | 'denied' | 'error';
const stop = (stream?: MediaStream | null) => stream?.getTracks().forEach((track) => { try { track.stop(); } catch {} });

function describeError(error: unknown): { state: Permission; message: string } {
  const name = String((error as any)?.name || '').toLowerCase();
  if (['notallowederror', 'securityerror', 'permissiondeniederror'].includes(name)) return { state: 'denied', message: 'Camera access is denied. Allow camera access in System Settings and retry.' };
  if (['notfounderror', 'devicesnotfounderror'].includes(name)) return { state: 'error', message: 'No camera was found on this device.' };
  if (['notreadableerror', 'trackstarterror'].includes(name)) return { state: 'error', message: 'Camera is currently in use by another app.' };
  if (['overconstrainederror', 'constraintnotsatisfiederror'].includes(name)) return { state: 'error', message: 'The selected camera is unavailable.' };
  return { state: 'error', message: String((error as any)?.message || '') || 'Failed to start camera.' };
}

const CameraExtension: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const [permission, setPermission] = useState<Permission>('checking');
  const [errorText, setErrorText] = useState('');
  const [starting, setStarting] = useState(false);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState('');
  const [stream, setStream] = useState<MediaStream | null>(null);
  const [preview, setPreview] = useState<{ url: string; visible: boolean } | null>(null);
  const [status, setStatus] = useState<{ kind: 'success' | 'neutral'; text: string } | null>(null);
  const [flash, setFlash] = useState(false);
  const [mirrored, setMirrored] = useState(true);
  const [lastCapture, setLastCapture] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const timers = useRef<Record<string, number>>({});
  const startSeq = useRef(0);
  const unmounted = useRef(false);
  const streamRef = useRef<MediaStream | null>(null);

  const later = (name: string, ms: number, fn: () => void) => { window.clearTimeout(timers.current[name]); timers.current[name] = window.setTimeout(fn, ms); };
  const refocus = useCallback(() => requestAnimationFrame(() => rootRef.current?.focus()), []);
  const notify = (kind: 'success' | 'neutral', text: string, ms = 3000) => { setStatus({ kind, text }); later('status', ms, () => setStatus(null)); };
  const assignStream = useCallback((next: MediaStream | null) => {
    if (streamRef.current && streamRef.current !== next) stop(streamRef.current);
    streamRef.current = next;
    if (!unmounted.current) setStream(next);
  }, []);

  const start = useCallback(async (preferred?: string): Promise<boolean> => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setPermission('error');
      setErrorText('Camera API is not available in this environment.');
      return false;
    }
    const seq = ++startSeq.current;
    const current = () => !unmounted.current && seq === startSeq.current;
    setStarting(true);
    setErrorText('');
    setPermission('checking');
    let next: MediaStream | null = null;
    const id = String(preferred || '').trim();
    try {
      try {
        next = await navigator.mediaDevices.getUserMedia({ video: id ? { deviceId: { exact: id } } : { facingMode: 'user' }, audio: false });
      } catch (error) {
        if (!id) throw error;
        next = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      }
      if (!current()) { stop(next); return false; }
      setPermission('granted');
      const selected = String(next.getVideoTracks()[0]?.getSettings?.().deviceId || id || '');
      setDeviceId(selected);
      assignStream(next);
      const cameras = (await navigator.mediaDevices.enumerateDevices().catch(() => [])).filter((d) => d.kind === 'videoinput');
      setDevices(cameras);
      setDeviceId((prev) => selected || prev || cameras[0]?.deviceId || '');
      return true;
    } catch (error) {
      stop(next);
      if (!current()) return false;
      assignStream(null);
      const described = describeError(error);
      setPermission(described.state);
      setErrorText(described.message);
      return false;
    } finally {
      if (current()) setStarting(false);
    }
  }, [assignStream]);

  const close = useCallback(() => { assignStream(null); onClose(); }, [assignStream, onClose]);

  useEffect(() => {
    void start();
    refocus();
    return () => {
      unmounted.current = true;
      startSeq.current++;
      Object.values(timers.current).forEach((t) => window.clearTimeout(t));
      stop(streamRef.current);
      streamRef.current = null;
    };
  }, [start, refocus]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.srcObject = stream;
    if (stream) void video.play().catch(() => {});
  }, [stream]);
  useEffect(() => window.electron.onWindowHidden(close), [close]);

  const switchCamera = async () => {
    if (devices.length <= 1 || starting) return notify('neutral', 'Only one camera is available.', 2200);
    const index = devices.findIndex((d) => d.deviceId === deviceId);
    const next = devices[index >= 0 ? (index + 1) % devices.length : 0];
    if (next?.deviceId) await start(next.deviceId);
  };

  const openLastCapture = async () => {
    if (!lastCapture.trim()) return notify('neutral', 'No capture available yet.', 2200);
    if (!(await window.electron.openUrl(lastCapture, 'Preview'))) notify('neutral', 'Failed to open capture in Preview.', 2200);
    refocus();
  };

  const takePicture = async () => {
    const video = videoRef.current;
    if (!video || !stream) return;
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, video.videoWidth || 1280);
    canvas.height = Math.max(1, video.videoHeight || 720);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    if (mirrored) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    // A thumbnail shows for 5 s, then fades; a white flash marks the shot.
    setPreview({ url: canvas.toDataURL('image/png'), visible: true });
    later('fade', 5000, () => setPreview((p) => p && { ...p, visible: false }));
    later('clear', 5300, () => setPreview(null));
    setFlash(true);
    later('flash', 140, () => setFlash(false));

    const home = String((window.electron as any)?.homeDir || '').trim();
    const dir = home ? `${home}/Pictures/Griff Captures` : '/tmp/Griff Captures';
    const two = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const file = `${dir}/griff-capture-${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}_${two(now.getHours())}-${two(now.getMinutes())}-${two(now.getSeconds())}.png`;
    const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
    try {
      if (!blob) throw new Error('no image');
      await window.electron.execCommand('/bin/mkdir', ['-p', dir], {});
      await window.electron.fsWriteBinaryFile(file, new Uint8Array(await blob.arrayBuffer()));
      setLastCapture(file);
    } catch {
      notify('neutral', 'Failed to save picture.');
      return refocus();
    }
    const copied = await window.electron.clipboardWrite({ file }).catch(() => false);
    notify(copied ? 'success' : 'neutral', copied ? 'Picture captured and copied to clipboard.' : 'Failed to copy picture to clipboard.');
    refocus();
  };

  const live = permission === 'granted' && !starting;
  const actions: PanelAction[] = [
    { title: 'Take Picture', icon: <Camera className="w-4 h-4" />, shortcut: ['↩'], disabled: !live, execute: takePicture },
    { title: 'Flip Camera', icon: <RotateCcw className="w-4 h-4" />, shortcut: ['⌘', 'F'], disabled: !live, execute: () => setMirrored((m) => !m) },
    { title: 'Switch Camera', icon: <RefreshCw className="w-4 h-4" />, shortcut: ['⌘', '⇧', 'F'], disabled: !live || devices.length <= 1, execute: switchCamera },
    { title: 'Open Last Capture in Preview', icon: <Image className="w-4 h-4" />, shortcut: ['⌘', 'O'], disabled: !lastCapture, execute: openLastCapture },
    { title: 'Close', icon: <X className="w-4 h-4" />, shortcut: ['⌘', 'W'], style: 'destructive', execute: close },
  ];
  const panel = useActionPanel(actions);

  // Window capture so the keys work wherever focus is.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      // Nudges run even when disabled in the menu (they explain why), like before.
      if (e.metaKey && !e.repeat && e.key.toLowerCase() === 'f') { e.preventDefault(); return void (e.shiftKey ? switchCamera() : setMirrored((m) => !m)); }
      if (e.metaKey && !e.repeat && e.key.toLowerCase() === 'o') { e.preventDefault(); return void openLastCapture(); }
      if (panel.handleKey(e) || panel.open) return;
      const plainEnter = (e.key === 'Enter' || e.code === 'NumpadEnter') && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
      if (plainEnter) { e.preventDefault(); if (live) void takePicture(); }
      else if (e.key === 'Escape') { e.preventDefault(); close(); }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  const cameraLabel = !devices.length ? 'No camera'
    : devices.find((d) => d.deviceId === deviceId)?.label || `Camera ${Math.max(1, devices.findIndex((d) => d.deviceId === deviceId) + 1)}`;
  const loading = permission === 'checking' || starting;

  return (
    <div ref={rootRef} className="relative w-full h-full flex flex-col" tabIndex={0}>
      <button type="button" onClick={close} aria-label="Back" style={{ filter: 'drop-shadow(0 2px 4px rgba(0, 0, 0, 0.7))' }}
        className="absolute left-3 top-3 z-20 w-9 h-9 rounded-full bg-black/55 hover:bg-black/70 text-white flex items-center justify-center backdrop-blur-md transition-colors ring-1 ring-white/25 shadow-[0_6px_18px_rgba(0,0,0,0.65)]">
        <ArrowLeft className="w-4 h-4" />
      </button>
      <div className="flex-1 min-h-0">
        {permission === 'granted' ? (
          <div className="h-full">
            <div className="relative flex-1 min-h-0 overflow-hidden bg-black">
              <video ref={videoRef} className="w-full h-full object-cover" style={mirrored ? { transform: 'scaleX(-1)' } : undefined} playsInline autoPlay muted />
              {flash && <div className="absolute inset-0 bg-white/80 pointer-events-none" />}
              <div className="absolute top-3 left-3 px-2 py-1 rounded-md bg-black/55 text-white/85 text-xs flex items-center gap-1.5">
                <Video className="w-3.5 h-3.5" /><span className="truncate max-w-[240px]">{cameraLabel}</span>
              </div>
              {preview && (
                <div className={`absolute right-3 bottom-3 w-28 h-20 rounded-lg border border-white/20 overflow-hidden bg-black/80 shadow-xl transition-opacity duration-300 ${preview.visible ? 'opacity-100' : 'opacity-0'}`}>
                  <img src={preview.url} alt="Latest capture" className="w-full h-full object-cover" draggable={false} />
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="h-full flex items-center justify-center">
            <div className="max-w-md text-center space-y-3 px-8">
              <div className="w-12 h-12 rounded-full bg-[var(--overlay-item-hover-bg)] mx-auto flex items-center justify-center">
                {loading ? <div className="w-5 h-5 border-2 border-[var(--surface-tint-6)] border-t-[var(--text-primary)] rounded-full animate-spin" /> : <Camera className="w-5 h-5 text-[var(--text-muted)]" />}
              </div>
              <h3 className="text-sm font-medium text-[var(--text-primary)]">{loading ? 'Starting Camera...' : 'Camera Access Required'}</h3>
              <p className="text-xs text-[var(--text-subtle)] leading-relaxed">{loading ? 'Griff is requesting camera access.' : errorText || 'Allow camera permission to view your camera feed in Griff.'}</p>
              {!loading && (
                <div className="flex items-center justify-center gap-2">
                  <button type="button" onClick={() => void start(deviceId)} className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--overlay-item-hover-bg)] text-[var(--text-primary)] hover:bg-[var(--overlay-item-hover-active-bg)] transition-colors">Retry Permission</button>
                  <button type="button" onClick={() => void window.electron.openUrl('x-apple.systempreferences:com.apple.preference.security?Privacy_Camera').catch(() => {})}
                    className="px-3 py-1.5 rounded-lg text-xs font-medium border border-[var(--ui-divider)] text-[var(--text-muted)] hover:text-[var(--text-primary)] transition-colors inline-flex items-center gap-1.5">
                    <Settings className="w-3.5 h-3.5" />Open Settings
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
      <ExtensionActionFooter
        leftContent={status ? (
          <span className="inline-flex items-center gap-2 min-w-0 max-w-[760px]">
            {status.kind === 'success' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400/90 shadow-[0_0_0_3px_rgba(52,211,153,0.18)] flex-shrink-0" />}
            <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{status.text}</span>
            {status.kind === 'success' && lastCapture && (
              <button type="button" onClick={() => void openLastCapture()} className="inline-flex items-center gap-1.5 text-[var(--text-muted)] hover:text-[var(--text-secondary)] transition-colors shrink-0">
                <span className="text-xs font-normal">Open</span><Kbd keys={['⌘', 'O']} />
              </button>
            )}
          </span>
        ) : <span className="truncate">{permission === 'granted' ? cameraLabel : 'Camera'}</span>}
        primaryAction={{ label: 'Take Picture', onClick: () => { if (live) void takePicture(); refocus(); }, disabled: !live, shortcut: ['↩'] }}
        actionsButton={{ label: 'Actions', onClick: () => panel.setOpen(true), shortcut: ['⌘', 'K'] }} />
      {panel.panel}
    </div>
  );
};

export default CameraExtension;
