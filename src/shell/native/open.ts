/**
 * Opening native windows from the host page.
 *
 * Each window is `about:blank`, opened with window.open so it shares this
 * page's JavaScript. It starts empty: we copy in the page's stylesheets and
 * the attributes the theme sets on <html>, and keep both in sync.
 */
import { native } from '../../system/native';

const desktop = () => native!.desktop!;

/** Keeps every open document's <head> styles and <html> attributes in sync with the host's. */
const mirrors = new Set<Document>();
let observing = false;

const isStyle = (n: Node): n is HTMLStyleElement | HTMLLinkElement =>
  n.nodeType === 1 && ((n as Element).tagName === 'STYLE' || ((n as Element).tagName === 'LINK' && (n as HTMLLinkElement).rel === 'stylesheet'));

/** Elements copied from the host, so an HMR update or removal can find its copy. */
const copies = new WeakMap<Node, Map<Document, Element>>();

function copyInto(doc: Document, src: HTMLStyleElement | HTMLLinkElement) {
  let el: Element;
  if (src.tagName === 'LINK') {
    const link = doc.createElement('link');
    link.rel = 'stylesheet';
    // The absolute URL: about:blank resolves relative ones against the opener, but be explicit.
    link.href = (src as HTMLLinkElement).href;
    el = link;
  } else {
    const style = doc.createElement('style');
    style.textContent = src.textContent;
    for (const a of Array.from(src.attributes)) style.setAttribute(a.name, a.value);
    el = style;
  }
  doc.head.appendChild(el);
  let m = copies.get(src);
  if (!m) copies.set(src, (m = new Map()));
  m.set(doc, el);
}

/** Attributes a surface sets on its own <html>, which the host's must not overwrite. */
const OWN = /^data-surface/;

function syncRoot(doc: Document) {
  const from = document.documentElement;
  const to = doc.documentElement;
  for (const a of Array.from(to.attributes)) if (!OWN.test(a.name) && !from.hasAttribute(a.name)) to.removeAttribute(a.name);
  for (const a of Array.from(from.attributes)) if (to.getAttribute(a.name) !== a.value) to.setAttribute(a.name, a.value);
}

function observe() {
  if (observing) return;
  observing = true;
  new MutationObserver((records) => {
    for (const r of records) {
      r.addedNodes.forEach((n) => {
        if (isStyle(n)) mirrors.forEach((doc) => copyInto(doc, n));
      });
      r.removedNodes.forEach((n) => {
        copies.get(n)?.forEach((el) => el.remove());
        copies.delete(n);
      });
      // Vite's dev server updates a <style> in place on save.
      if (r.type === 'characterData' || (r.type === 'childList' && r.target.nodeType === 1 && (r.target as Element).tagName === 'STYLE')) {
        const style = (r.target.nodeType === 3 ? r.target.parentNode : r.target) as HTMLStyleElement | null;
        if (style) copies.get(style)?.forEach((el) => (el.textContent = style.textContent));
      }
    }
  }).observe(document.head, { childList: true, subtree: true, characterData: true });
  new MutationObserver(() => mirrors.forEach(syncRoot)).observe(document.documentElement, { attributes: true });
}

function prepareDocument(win: Window, title: string): HTMLElement {
  const doc = win.document;
  observe();
  // The initial about:blank document already has <head> and <body>. Don't
  // document.open() it: that would also erase listeners on the window.
  if (!doc.head.querySelector('meta[charset]')) {
    const meta = doc.createElement('meta');
    meta.setAttribute('charset', 'utf-8');
    doc.head.appendChild(meta);
  }
  doc.title = title;
  for (const n of Array.from(document.head.childNodes)) if (isStyle(n)) copyInto(doc, n);
  syncRoot(doc);
  mirrors.add(doc);
  win.addEventListener('pagehide', () => mirrors.delete(doc));
  const root = doc.createElement('div');
  root.id = 'root';
  doc.body.appendChild(root);
  // Dropping a file from Explorer on a window must never navigate it away.
  for (const type of ['dragover', 'drop'] as const) win.addEventListener(type, (e) => e.preventDefault());
  return root;
}

export interface Opened {
  win: Window;
  root: HTMLElement;
}

/**
 * Opens a native window. `name` is `surface:<kind>:<display>` or `win:<id>`;
 * `opts` tells the main process how to create it (bounds, title, colours).
 */
export function forgetDocument(win: Window) {
  try {
    mirrors.delete(win.document);
  } catch {
    /* already gone */
  }
}

export async function openNativeWindow(name: string, opts: Record<string, unknown>, title = 'YourMac', kind = 'window'): Promise<Opened> {
  await desktop().prepare(name, opts);
  const win = window.open('about:blank', name);
  if (!win) throw new Error(`Could not open ${name}`);
  win.document.documentElement.setAttribute('data-surface', kind);
  const root = prepareDocument(win, title);
  return { win, root };
}
