'use strict';
/*
 * Checks the page's arguments for the helper's window-look commands before
 * they reach the native helper (see electron/desktop.cjs, EXTERNAL):
 *
 *   chrome.configure  Mac traffic lights over real apps' caption buttons, and
 *                     Mac corners and borders (DWM attributes per window)
 *   tweaks.apply      per-user Windows settings (light/dark, Snap pop-up, Shake...)
 *   tweaks.restore    puts recorded settings back
 *
 * Each returns a fresh object with only the keys the helper knows, or throws
 * with a readable message. Kept free of Electron so it can be unit tested
 * (tests/unit/chrome-args.test.ts).
 */

const BORDERS = new Set(['mac', 'default']);
const APPEARANCES = new Set(['light', 'dark']);

/** The settings tweaks.apply can change, with what each accepts. */
const TWEAKS = {
  darkMode: (v) => v === null || v === 'light' || v === 'dark',
  snapFlyout: (v) => typeof v === 'boolean',
  snapBar: (v) => typeof v === 'boolean',
  aeroShake: (v) => typeof v === 'boolean',
  dragFullWindows: (v) => typeof v === 'boolean',
  accentTitleBars: (v) => typeof v === 'boolean',
};
const TWEAK_NAMES = Object.keys(TWEAKS);

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

/** "chrome.configure" {trafficLights, border, appearance}: all three are required. */
function chromeConfigureArgs(a) {
  if (!isObject(a)) throw new Error('chrome.configure needs {trafficLights, border, appearance}');
  if (typeof a.trafficLights !== 'boolean') throw new Error('trafficLights must be true or false');
  if (!BORDERS.has(a.border)) throw new Error('border must be mac or default');
  if (!APPEARANCES.has(a.appearance)) throw new Error('appearance must be light or dark');
  return { trafficLights: a.trafficLights, border: a.border, appearance: a.appearance };
}

/** "tweaks.apply": only the keys present are changed; an unknown key is refused rather than dropped. */
function tweaksApplyArgs(a) {
  if (!isObject(a)) throw new Error('tweaks.apply needs an object of settings');
  const out = {};
  for (const [k, v] of Object.entries(a)) {
    const ok = Object.prototype.hasOwnProperty.call(TWEAKS, k) ? TWEAKS[k] : null;
    if (!ok) throw new Error(`tweaks.apply: unknown setting ${String(k).slice(0, 32)}`);
    if (v === undefined) continue;
    if (!ok(v)) throw new Error(`tweaks.apply: ${k} has an invalid value`);
    out[k] = v;
  }
  return out;
}

/** "tweaks.restore" {names?}: without names, everything YourMac changed goes back. */
function tweaksRestoreArgs(a) {
  if (a === undefined || a === null) return {};
  if (!isObject(a)) throw new Error('tweaks.restore takes {names?: [...]}');
  if (a.names === undefined) return {};
  if (!Array.isArray(a.names) || a.names.length > TWEAK_NAMES.length) throw new Error('names must be a list of settings');
  const names = [];
  for (const n of a.names) {
    if (typeof n !== 'string' || !TWEAK_NAMES.includes(n)) throw new Error(`tweaks.restore: unknown setting ${String(n).slice(0, 32)}`);
    if (!names.includes(n)) names.push(n);
  }
  return { names };
}

/** The commands above plus the two status queries, which take no arguments. */
const LOOK_COMMANDS = ['chrome.configure', 'chrome.status', 'tweaks.apply', 'tweaks.status', 'tweaks.restore'];

/** Checks and copies the arguments of one of LOOK_COMMANDS. */
function lookArgs(cmd, a) {
  switch (cmd) {
    case 'chrome.configure':
      return chromeConfigureArgs(a);
    case 'tweaks.apply':
      return tweaksApplyArgs(a);
    case 'tweaks.restore':
      return tweaksRestoreArgs(a);
    case 'chrome.status':
    case 'tweaks.status':
      return {};
    default:
      throw new Error(`not a window-look command: ${cmd}`);
  }
}

module.exports = { LOOK_COMMANDS, TWEAK_NAMES, chromeConfigureArgs, tweaksApplyArgs, tweaksRestoreArgs, lookArgs };
