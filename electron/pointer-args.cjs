'use strict';
/*
 * Checks the page's arguments for the helper's pointer commands before they
 * reach the native helper (see electron/desktop.cjs, EXTERNAL):
 *
 *   cursors.status    what Windows uses now, the pointer size, high contrast
 *   cursors.preview   pictures of a pointer style for System Settings
 *   cursors.apply     installs YourMac's pointers (or a pack's); the helper
 *                     records Windows' own first and puts them back on every
 *                     way out (quit, emergency exit, crash, uninstaller)
 *   cursors.restore   puts Windows' own pointers back now
 *
 * "cursors.validatePack" is not here on purpose: only the main process asks
 * for it, right after it imported a pack (electron/packs.cjs).
 *
 * Each returns a fresh object with only the keys the helper knows, or throws
 * with a readable message. Kept free of Electron so it can be unit tested
 * (tests/unit/pointer-args.test.ts).
 */

/** The same rule as the helper and electron/packs.cjs: [a-z0-9-]{1,48}. */
const PACK_ID = /^[a-z0-9-]{1,48}$/;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** "graphite" | "snow" | "pack:<id>". */
function checkStyle(style, cmd) {
  if (style === 'graphite' || style === 'snow') return style;
  if (typeof style === 'string' && style.startsWith('pack:') && PACK_ID.test(style.slice(5))) return style;
  throw new Error(`${cmd}: style must be graphite, snow or pack:<id>`);
}

/** "cursors.apply" {style, shadow?}. */
function applyArgs(a) {
  if (!isObject(a)) throw new Error('cursors.apply needs {style, shadow?}');
  const out = { style: checkStyle(a.style, 'cursors.apply') };
  if (a.shadow !== undefined) {
    if (typeof a.shadow !== 'boolean') throw new Error('cursors.apply: shadow must be true or false');
    out.shadow = a.shadow;
  }
  return out;
}

/** "cursors.preview" {style, size?, shadow?}: size is the picture size in pixels, 16 to 128. */
function previewArgs(a) {
  if (!isObject(a)) throw new Error('cursors.preview needs {style, size?}');
  const out = { style: checkStyle(a.style, 'cursors.preview') };
  if (a.size !== undefined) {
    if (!Number.isInteger(a.size) || a.size < 16 || a.size > 128) throw new Error('cursors.preview: size must be a whole number from 16 to 128');
    out.size = a.size;
  }
  if (a.shadow !== undefined) {
    if (typeof a.shadow !== 'boolean') throw new Error('cursors.preview: shadow must be true or false');
    out.shadow = a.shadow;
  }
  return out;
}

const POINTER_COMMANDS = ['cursors.status', 'cursors.preview', 'cursors.apply', 'cursors.restore'];

/** How long the page's request may take (ms): apply draws and test-loads 17 files, then Windows reloads its pointers. */
const POINTER_TIMEOUTS = { 'cursors.apply': 20000, 'cursors.preview': 10000, 'cursors.restore': 10000, 'cursors.status': 4000 };

/** Checks and copies the arguments of one of POINTER_COMMANDS; status and restore take none. */
function pointerArgs(cmd, a) {
  switch (cmd) {
    case 'cursors.apply':
      return applyArgs(a);
    case 'cursors.preview':
      return previewArgs(a);
    case 'cursors.status':
    case 'cursors.restore':
      return {};
    default:
      throw new Error(`not a pointer command: ${String(cmd).slice(0, 32)}`);
  }
}

module.exports = { POINTER_COMMANDS, POINTER_TIMEOUTS, PACK_ID, applyArgs, previewArgs, pointerArgs };
