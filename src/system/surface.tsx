/**
 * Surfaces: the DOM windows YourMac draws into.
 *
 * In classic mode (browser, Linux, or Windows without shell mode) there is one
 * surface, the page itself. In shell mode every app window, menu bar, Dock,
 * desktop and overlay is a separate native window, but all of them are drawn by
 * the same JavaScript (the host page opens them with window.open). So module
 * code always runs in the host's realm, and the globals `window`, `document`,
 * `requestAnimationFrame`, `getSelection`, `HTMLElement`, `ResizeObserver` and
 * `navigator.clipboard` refer to the hidden host page, not to what the person
 * sees.
 *
 * Rules for code that touches the DOM:
 * - In a component, get the DOM window from `useSurfaceWindow()` (or
 *   `winOf(element)` in an event handler) instead of using `window`/`document`.
 * - Never use `instanceof HTMLElement` and friends: each window has its own
 *   constructors. Use `isElement` / `isHTMLElement` below.
 * - Coordinates stored in shared state (context menus, window bounds) are
 *   screen coordinates: convert with `toScreen` / `fromScreen`. In classic mode
 *   both are the identity, so classic behaviour is unchanged.
 */
import { createContext, useContext, useSyncExternalStore } from 'react';
import { isShellMode } from './native';

export type SurfaceKind = 'classic' | 'desktop' | 'menubar' | 'dock' | 'overlay' | 'window';

export interface Surface {
  kind: SurfaceKind;
  /** The display the surface belongs to; 'main' in classic mode. */
  displayId: string;
  /** The DOM window the surface is drawn in. */
  win: Window;
  /** The YourMac window id, for kind 'window'. */
  windowId?: string;
  /** The native window's frame name (shell mode). */
  name?: string;
}

const hasWindow = typeof window !== 'undefined';
export const classicSurface: Surface = { kind: 'classic', displayId: 'main', win: hasWindow ? window : (undefined as unknown as Window) };

export const SurfaceContext = createContext<Surface>(classicSurface);

export const useSurface = (): Surface => useContext(SurfaceContext);
export const useSurfaceWindow = (): Window => useContext(SurfaceContext).win;
export const useSurfaceDocument = (): Document => useContext(SurfaceContext).win.document;

// ---------------------------------------------------------------- registry

const live = new Set<Surface>();
type Watcher = (s: Surface) => (() => void) | void;
const watchers = new Set<Watcher>();
const cleanups = new Map<Surface, Map<Watcher, () => void>>();

function attach(s: Surface, w: Watcher) {
  const off = w(s);
  if (off) {
    let m = cleanups.get(s);
    if (!m) cleanups.set(s, (m = new Map()));
    m.set(w, off);
  }
}

/** Adds a surface to the registry. Returns a function that removes it. */
export function registerSurface(s: Surface): () => void {
  live.add(s);
  for (const w of watchers) attach(s, w);
  return () => {
    live.delete(s);
    const m = cleanups.get(s);
    cleanups.delete(s);
    m?.forEach((off) => off());
  };
}

/**
 * Runs `fn` for every surface, now and in the future (e.g. to add a keydown
 * listener to every window). The returned function undoes all of it.
 */
export function forEachSurface(fn: Watcher): () => void {
  watchers.add(fn);
  for (const s of live) attach(s, fn);
  return () => {
    watchers.delete(fn);
    for (const s of live) {
      const m = cleanups.get(s);
      const off = m?.get(fn);
      m?.delete(fn);
      off?.();
    }
  };
}

export const allSurfaces = (): Surface[] => [...live];
export const surfaceOf = (win: Window | null | undefined): Surface | undefined => [...live].find((s) => s.win === win);
export const surfacesOn = (displayId: string, kind?: SurfaceKind) => [...live].filter((s) => s.displayId === displayId && (!kind || s.kind === kind));

if (hasWindow && !isShellMode) registerSurface(classicSurface);

// ---------------------------------------------------------------- DOM helpers

/** The DOM window a node lives in. Falls back to the host window. */
export function winOf(node: unknown): Window {
  if (!node || typeof node !== 'object') return window;
  const n = node as Node & { defaultView?: Window | null; document?: Document };
  if (n.nodeType === 9) return (n as unknown as Document).defaultView ?? window;
  if (n.ownerDocument?.defaultView) return n.ownerDocument.defaultView;
  const maybeWin = node as { window?: unknown };
  if (n.document && maybeWin.window === node) return node as Window;
  return window;
}

export function docOf(node: unknown): Document {
  return winOf(node).document;
}

/** Cross-window safe replacement for `x instanceof Element`. */
export function isElement(x: unknown): x is Element {
  return !!x && typeof x === 'object' && (x as Node).nodeType === 1;
}

/** Cross-window safe replacement for `x instanceof HTMLElement`. */
export function isHTMLElement(x: unknown): x is HTMLElement {
  return isElement(x) && typeof (x as HTMLElement).focus === 'function' && 'dataset' in x;
}

/** Cross-window safe replacement for `x instanceof Node`. */
export function isNode(x: unknown): x is Node {
  return !!x && typeof x === 'object' && typeof (x as Node).nodeType === 'number';
}

/** Screen (DIP) coordinates of a point in a window's viewport. Identity in classic mode. */
export function toScreen(win: Window, x: number, y: number): { x: number; y: number } {
  return isShellMode ? { x: x + win.screenX, y: y + win.screenY } : { x, y };
}

/** Viewport coordinates in `win` of a screen point. Identity in classic mode. */
export function fromScreen(win: Window, x: number, y: number): { x: number; y: number } {
  return isShellMode ? { x: x - win.screenX, y: y - win.screenY } : { x, y };
}

/** Screen coordinates of a mouse or pointer event. */
export function eventPoint(e: { clientX: number; clientY: number; target?: EventTarget | null; view?: unknown }): { x: number; y: number } {
  const view = e.view as { document?: unknown } | null | undefined;
  const win = view && view.document ? (view as Window) : winOf(e.target);
  return toScreen(win, e.clientX, e.clientY);
}

/** The surface that has keyboard focus (shell mode: among all surfaces). */
export function focusedSurface(): Surface | null {
  if (!isShellMode) return classicSurface;
  for (const s of live) if (s.win.document.hasFocus()) return s;
  return null;
}

/** The DOM window that has keyboard focus (shell mode: among all surfaces). */
export function focusedWindow(): Window | null {
  return focusedSurface()?.win ?? null;
}

/** The element with keyboard focus in whichever surface has focus. */
export function activeElement(): Element | null {
  return focusedWindow()?.document.activeElement ?? null;
}

// ---------------------------------------------------------------- viewport

interface ViewportEntry {
  size: { w: number; h: number };
  subs: Set<() => void>;
}
const viewports = new WeakMap<Window, ViewportEntry>();

function viewportEntry(win: Window): ViewportEntry {
  let e = viewports.get(win);
  if (!e) {
    const entry: ViewportEntry = { size: { w: win.innerWidth, h: win.innerHeight }, subs: new Set() };
    win.addEventListener('resize', () => {
      entry.size = { w: win.innerWidth, h: win.innerHeight };
      entry.subs.forEach((f) => f());
    });
    viewports.set(win, (e = entry));
  }
  return e;
}

/** Size of a window's viewport. */
export function viewportOf(win: Window = window): { w: number; h: number } {
  return viewportEntry(win).size;
}

/** Live size of the current surface's viewport. */
export function useViewport(): { w: number; h: number } {
  const e = viewportEntry(useSurfaceWindow());
  return useSyncExternalStore(
    (cb) => {
      e.subs.add(cb);
      return () => e.subs.delete(cb);
    },
    () => e.size,
  );
}

// ---------------------------------------------------------------- clipboard

/**
 * Writes text to the clipboard through a window that has focus (the async
 * clipboard API refuses unfocused documents, and in shell mode the host page
 * never has focus). Pass the element the action came from when you have it.
 */
export function copyText(text: string, from?: unknown): Promise<void> {
  const win = from ? winOf(from) : (focusedWindow() ?? window);
  // navigator.clipboard is missing on insecure origins: fail like the API would, not by throwing.
  const clip = win.navigator.clipboard as Clipboard | undefined;
  return clip ? clip.writeText(text) : Promise.reject(new Error('The clipboard is not available here.'));
}

/** Reads text from the clipboard through a focused window. */
export function readText(from?: unknown): Promise<string> {
  const win = from ? winOf(from) : (focusedWindow() ?? window);
  const clip = win.navigator.clipboard as Clipboard | undefined;
  return clip ? clip.readText() : Promise.reject(new Error('The clipboard is not available here.'));
}
