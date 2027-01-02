import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { TWEAK_NAMES as PAGE_TWEAK_NAMES } from '../../src/system/windowsLook';

const { LOOK_COMMANDS, TWEAK_NAMES, chromeConfigureArgs, tweaksApplyArgs, tweaksRestoreArgs, lookArgs } = createRequire(import.meta.url)(
  '../../electron/chrome-args.cjs',
);

describe('chrome.configure arguments', () => {
  it('passes the three settings through, and nothing else', () => {
    expect(chromeConfigureArgs({ trafficLights: true, border: 'mac', appearance: 'dark', extra: 1 })).toEqual({
      trafficLights: true,
      border: 'mac',
      appearance: 'dark',
    });
    expect(chromeConfigureArgs({ trafficLights: false, border: 'default', appearance: 'light' })).toEqual({
      trafficLights: false,
      border: 'default',
      appearance: 'light',
    });
  });
  it('refuses missing or wrong values', () => {
    expect(() => chromeConfigureArgs(null)).toThrow();
    expect(() => chromeConfigureArgs([])).toThrow();
    expect(() => chromeConfigureArgs({ border: 'mac', appearance: 'dark' })).toThrow(/trafficLights/);
    expect(() => chromeConfigureArgs({ trafficLights: 1, border: 'mac', appearance: 'dark' })).toThrow(/trafficLights/);
    expect(() => chromeConfigureArgs({ trafficLights: true, border: 'round', appearance: 'dark' })).toThrow(/border/);
    expect(() => chromeConfigureArgs({ trafficLights: true, border: 'mac', appearance: 'auto' })).toThrow(/appearance/);
  });
});

describe('tweaks.apply arguments', () => {
  it('keeps only the keys that are present', () => {
    expect(tweaksApplyArgs({})).toEqual({});
    expect(tweaksApplyArgs({ snapFlyout: false, darkMode: 'dark' })).toEqual({ snapFlyout: false, darkMode: 'dark' });
    expect(tweaksApplyArgs({ darkMode: null, aeroShake: undefined })).toEqual({ darkMode: null });
  });
  it('accepts every setting the page can send', () => {
    const all = { darkMode: 'light', snapFlyout: false, snapBar: false, aeroShake: false, dragFullWindows: true, accentTitleBars: false };
    expect(tweaksApplyArgs(all)).toEqual(all);
    expect([...TWEAK_NAMES].sort()).toEqual([...PAGE_TWEAK_NAMES].sort());
  });
  it('refuses unknown keys and bad values', () => {
    expect(() => tweaksApplyArgs({ snapAssist: false })).toThrow(/unknown/);
    expect(() => tweaksApplyArgs({ __proto__: { snapBar: 1 }, toString: 1 })).toThrow(/unknown/);
    expect(() => tweaksApplyArgs({ darkMode: 'auto' })).toThrow(/darkMode/);
    expect(() => tweaksApplyArgs({ snapBar: 'no' })).toThrow(/snapBar/);
    expect(() => tweaksApplyArgs('snapBar')).toThrow();
  });
});

describe('tweaks.restore arguments', () => {
  it('restores everything without names', () => {
    expect(tweaksRestoreArgs(undefined)).toEqual({});
    expect(tweaksRestoreArgs({})).toEqual({});
  });
  it('passes known names once each', () => {
    expect(tweaksRestoreArgs({ names: ['darkMode', 'snapBar', 'darkMode'] })).toEqual({ names: ['darkMode', 'snapBar'] });
    expect(tweaksRestoreArgs({ names: [] })).toEqual({ names: [] });
  });
  it('refuses anything else', () => {
    expect(() => tweaksRestoreArgs({ names: 'darkMode' })).toThrow();
    expect(() => tweaksRestoreArgs({ names: ['taskbar'] })).toThrow(/unknown/);
    expect(() => tweaksRestoreArgs({ names: [1] })).toThrow();
    expect(() => tweaksRestoreArgs({ names: new Array(50).fill('darkMode') })).toThrow();
  });
});

describe('lookArgs', () => {
  it('covers the five window-look commands', () => {
    expect(LOOK_COMMANDS).toEqual(['chrome.configure', 'chrome.status', 'tweaks.apply', 'tweaks.status', 'tweaks.restore']);
    expect(lookArgs('chrome.status', { anything: 1 })).toEqual({});
    expect(lookArgs('tweaks.status', undefined)).toEqual({});
    expect(lookArgs('tweaks.restore', { names: ['aeroShake'] })).toEqual({ names: ['aeroShake'] });
    expect(() => lookArgs('window.close', {})).toThrow();
  });
});
