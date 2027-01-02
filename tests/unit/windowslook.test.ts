import { describe, expect, it } from 'vitest';
import { defaultSettings, migrateSettings, SETTINGS_VERSION } from '../../src/system/settings';
import { chromeConfig, desiredTweaks, settingOfTweak, tweakChanges, TWEAK_NAMES, type WindowsLookSettings } from '../../src/system/windowsLook';

const on: WindowsLookSettings = {
  windowButtons: true,
  windowBorders: true,
  matchWindowsAppearance: true,
  windowsSnapTweaks: true,
  appearance: 'dark',
  appearanceChosen: true,
};

describe('chrome.configure from the settings', () => {
  it('maps the two toggles and the shown appearance', () => {
    expect(chromeConfig(on, 'dark')).toEqual({ trafficLights: true, border: 'mac', appearance: 'dark' });
    expect(chromeConfig({ ...on, windowButtons: false, windowBorders: false, appearance: 'auto' }, 'light')).toEqual({
      trafficLights: false,
      border: 'default',
      appearance: 'light',
    });
  });
});

describe('the Windows settings YourMac wants', () => {
  it('asks for everything with every toggle on', () => {
    expect(desiredTweaks(on)).toEqual({
      darkMode: 'dark',
      accentTitleBars: false,
      snapFlyout: false,
      snapBar: false,
      aeroShake: false,
    });
  });
  it('never turns on window contents while dragging by default (a performance choice)', () => {
    expect(desiredTweaks(on).dragFullWindows).toBeUndefined();
  });
  it('leaves Windows’ light/dark alone until the person picks an Appearance', () => {
    const d = defaultSettings;
    expect(d.appearance).toBe('light');
    expect(d.appearanceChosen).toBe(false);
    expect(desiredTweaks(d).darkMode).toBeUndefined();
    expect(desiredTweaks({ ...d, appearanceChosen: true }).darkMode).toBe('light');
  });
  it('never writes light/dark while Appearance is Auto (YourMac follows Windows then)', () => {
    expect(desiredTweaks({ ...on, appearance: 'auto' }).darkMode).toBeUndefined();
    expect(desiredTweaks({ ...on, appearance: 'light' }).darkMode).toBe('light');
    expect(desiredTweaks({ ...on, matchWindowsAppearance: false }).darkMode).toBeUndefined();
  });
  it('asks for nothing with every toggle off', () => {
    expect(desiredTweaks({ windowButtons: false, windowBorders: false, matchWindowsAppearance: false, windowsSnapTweaks: false, appearance: 'dark', appearanceChosen: true })).toEqual({});
  });
  it('is on by default', () => {
    const d = defaultSettings;
    expect([d.windowButtons, d.windowBorders, d.matchWindowsAppearance, d.windowsSnapTweaks]).toEqual([true, true, true, true]);
    expect(d.windowsLookNotice).toBe(false);
  });
});

describe('what to send', () => {
  it('applies everything to a helper that has changed nothing', () => {
    const want = desiredTweaks(on);
    expect(tweakChanges(null, want)).toEqual({ apply: want, restore: [] });
    expect(tweakChanges(null, {})).toEqual({ apply: {}, restore: [] });
  });
  it('sends only differences', () => {
    const sent = desiredTweaks(on);
    expect(tweakChanges(sent, sent)).toEqual({ apply: {}, restore: [] });
    expect(tweakChanges(sent, desiredTweaks({ ...on, appearance: 'light' }))).toEqual({ apply: { darkMode: 'light' }, restore: [] });
  });
  it('puts back just the settings that were switched off', () => {
    const sent = desiredTweaks(on);
    expect(tweakChanges(sent, desiredTweaks({ ...on, windowsSnapTweaks: false }))).toEqual({
      apply: {},
      restore: ['snapFlyout', 'snapBar', 'aeroShake'],
    });
    expect(tweakChanges(sent, desiredTweaks({ ...on, appearance: 'auto' }))).toEqual({ apply: {}, restore: ['darkMode'] });
    expect(tweakChanges(sent, desiredTweaks({ ...on, windowBorders: false })).restore).toEqual(['accentTitleBars']);
  });
  it('names every tweak after the setting that asks for it', () => {
    for (const n of TWEAK_NAMES) expect(settingOfTweak(n)).not.toBeNull();
    expect(settingOfTweak('darkMode')).toBe('matchWindowsAppearance');
    expect(settingOfTweak('snapBar')).toBe('windowsSnapTweaks');
    expect(settingOfTweak('accentTitleBars')).toBe('windowBorders');
    expect(settingOfTweak('taskbar')).toBeNull();
  });
});

describe('stored settings from before the Windows apps settings', () => {
  it('keeps what was stored and asks for the one-time note', () => {
    expect(SETTINGS_VERSION).toBe(3);
    const old = { wallpaper: 'dunes', appearance: 'dark', hideTaskbar: false };
    // pointerNotice: the later 2 -> 3 step (the pointer), tested in pointer.test.ts.
    expect(migrateSettings(old, 1)).toEqual({ ...old, windowsLookNotice: true, appearanceChosen: true, pointerNotice: true });
    expect(migrateSettings(old, 0).windowsLookNotice).toBe(true);
  });
  it('counts only an Appearance other than the old default as chosen', () => {
    expect(migrateSettings({ appearance: 'light' }, 1).appearanceChosen).toBe(false);
    expect(migrateSettings({ appearance: 'auto' }, 1).appearanceChosen).toBe(true);
    expect(migrateSettings({}, 1).appearanceChosen).toBe(false);
  });
  it('leaves current settings alone and survives junk', () => {
    expect(migrateSettings({ wallpaper: 'dunes' }, SETTINGS_VERSION)).toEqual({ wallpaper: 'dunes' });
    expect(migrateSettings(null, 1)).toEqual({ windowsLookNotice: true, appearanceChosen: false, pointerNotice: true });
    expect(migrateSettings('x', 1)).toEqual({ windowsLookNotice: true, appearanceChosen: false, pointerNotice: true });
  });
});
