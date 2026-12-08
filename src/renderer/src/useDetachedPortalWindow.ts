/**
 * Renders a launcher view into its own small window (the window manager
 * panel): opens a popup that main places and styles, copies the launcher's
 * styles into it, and returns the element to portal into.
 */
import { useEffect, useRef, useState } from 'react';

const ROOT_ID = '__sc_detached_portal_root__';

function prepareDocument(doc: Document, name: string, title: string): HTMLElement {
  doc.title = title;
  doc.head.querySelectorAll('[data-sc-detached-style="1"]').forEach((node) => node.remove());
  const add = (node: HTMLElement) => { node.setAttribute('data-sc-detached-style', '1'); doc.head.appendChild(node); };
  document.head.querySelectorAll('style, link[rel="stylesheet"]').forEach((node) => {
    if (node.tagName.toLowerCase() === 'style') {
      const style = doc.createElement('style');
      style.textContent = node.textContent || '';
      add(style);
    } else if ((node as HTMLLinkElement).href) {
      const link = doc.createElement('link');
      link.rel = 'stylesheet';
      link.href = (node as HTMLLinkElement).href;
      add(link);
    }
  });
  const base = doc.createElement('style');
  base.textContent = `html, body, #${ROOT_ID} { width: 100%; height: 100%; margin: 0; padding: 0; overflow: hidden; background: transparent; } body { position: relative; }`;
  add(base);
  doc.documentElement.classList.add('sc-detached-window');
  doc.body?.classList.add('sc-detached-window');
  doc.body?.setAttribute('data-sc-detached-name', name);
  let root = doc.getElementById(ROOT_ID);
  if (!root) {
    root = doc.createElement('div');
    root.id = ROOT_ID;
    doc.body.appendChild(root);
  }
  return root;
}

export function useDetachedPortalWindow(isOpen: boolean, options: { name: string; title: string; width: number; height: number; onClosed?: () => void }): HTMLElement | null {
  const [target, setTarget] = useState<HTMLElement | null>(null);
  const onClosedRef = useRef(options.onClosed);
  onClosedRef.current = options.onClosed;

  useEffect(() => {
    if (!isOpen) return;
    const features = `width=${Math.max(80, Math.round(options.width))},height=${Math.max(36, Math.round(options.height))},resizable=no,scrollbars=no`;
    const name = `${options.name}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const child = window.open(`about:blank?sc_detached=${encodeURIComponent(options.name)}`, name, features);
    if (!child) return;
    setTarget(prepareDocument(child.document, options.name, options.title));
    try { child.focus(); } catch {}
    let closingOurselves = false;
    // Closed by the user (or by losing focus): tell the owner.
    const onUnload = () => {
      setTarget(null);
      if (!closingOurselves) onClosedRef.current?.();
    };
    child.addEventListener('beforeunload', onUnload);
    return () => {
      closingOurselves = true;
      try { child.removeEventListener('beforeunload', onUnload); child.close(); } catch {}
      setTarget(null);
    };
  }, [isOpen, options.name, options.title, options.width, options.height]);

  return target;
}
