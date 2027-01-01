import { describe, expect, it } from 'vitest';
import type { DefaultBrowser, ExternalApp } from '../../src/system/native';
import { findBrowser, findRealApp, migrateDock, replacementFor, windowsDock } from '../../src/system/realApps';
import { DEFAULT_DOCK } from '../../src/system/settings';
import { matchInstalledApp } from '../../src/shell/native/external';

const AF = 'shell:AppsFolder\\';
const packaged = (name: string, aumid: string): ExternalApp => ({ name, aumid, target: AF + aumid, kind: 'packaged' });
const desktop = (name: string, aumid: string, exe: string): ExternalApp => ({ name, aumid, target: AF + aumid, exe, kind: 'desktop' });

// Entries shaped like `yourmac-helper --apps-list` output after electron/main.cjs maps it.
const explorer = packaged('File Explorer', 'Microsoft.Windows.Explorer');
const calculator = packaged('Calculator', 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App');
const terminal = packaged('Terminal', 'Microsoft.WindowsTerminal_8wekyb3d8bbwe!App');
const notepad = packaged('Notepad', 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App');
const settingsApp = packaged('Settings', 'windows.immersivecontrolpanel_cw5n1h2txyewy!microsoft.windows.immersivecontrolpanel');
const store = packaged('Microsoft Store', 'Microsoft.WindowsStore_8wekyb3d8bbwe!App');
const photos = packaged('Photos', 'Microsoft.Windows.Photos_8wekyb3d8bbwe!App');
const mediaPlayer = packaged('Media Player', 'Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic');
const sticky = packaged('Sticky Notes', 'Microsoft.MicrosoftStickyNotes_8wekyb3d8bbwe!App');
const outlookNew = packaged('Outlook (new)', 'Microsoft.OutlookForWindows_8wekyb3d8bbwe!Microsoft.OutlookforWindows');
const clock = packaged('Clock', 'Microsoft.WindowsAlarms_8wekyb3d8bbwe!App');
const camera = packaged('Camera', 'Microsoft.WindowsCamera_8wekyb3d8bbwe!App');
const edge = desktop('Microsoft Edge', 'MSEdge', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe');
const chrome = desktop('Google Chrome', 'Chrome', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe');
const chromePwa: ExternalApp = { name: 'YouTube', aumid: 'Chrome._crx_agimnkijcaahngcdmfeangaknmldooml', target: AF + 'Chrome._crx_agimnkijcaahngcdmfeangaknmldooml', exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', kind: 'web' };
const powershell = desktop('Windows PowerShell', '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe', 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
const taskmgr = desktop('Task Manager', '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\Taskmgr.exe', 'C:\\Windows\\system32\\Taskmgr.exe');
const spotify = desktop('Spotify', 'Spotify', 'C:\\Users\\me\\AppData\\Roaming\\Spotify\\Spotify.exe');
const oneNoteDesktop = desktop('OneNote', 'Microsoft.Office.ONENOTE.EXE.15', 'C:\\Program Files\\Microsoft Office\\root\\Office16\\ONENOTE.EXE');

const FULL = [calculator, camera, chrome, chromePwa, clock, edge, explorer, mediaPlayer, store, notepad, outlookNew, photos, settingsApp, sticky, taskmgr, terminal, powershell];
const chromeDefault: DefaultBrowser = { progId: 'ChromeHTML', exe: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', aumid: null };
const edgeDefault: DefaultBrowser = { progId: 'MSEdgeHTM', exe: 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', aumid: 'MSEdge' };

describe('real apps for built-in copies', () => {
  it('finds each role by app id', () => {
    expect(findRealApp('files', FULL, null)).toBe(explorer);
    expect(findRealApp('calculator', FULL, null)).toBe(calculator);
    expect(findRealApp('terminal', FULL, null)).toBe(terminal);
    expect(findRealApp('settings', FULL, null)).toBe(settingsApp);
    expect(findRealApp('store', FULL, null)).toBe(store);
    expect(findRealApp('clock', FULL, null)).toBe(clock);
    expect(findRealApp('reminders', FULL, null)).toBeUndefined();
  });

  it('falls back in the stated order', () => {
    // Terminal, else Windows PowerShell.
    expect(findRealApp('terminal', [powershell, calculator], null)).toBe(powershell);
    // Media Player, else Spotify.
    expect(findRealApp('music', [spotify], null)).toBe(spotify);
    expect(findRealApp('music', [spotify, mediaPlayer], null)).toBe(mediaPlayer);
    // Notes: Sticky Notes or OneNote, else Notepad.
    expect(replacementFor('notes', [notepad, oneNoteDesktop], null)).toEqual({ app: oneNoteDesktop, target: oneNoteDesktop.target });
    expect(replacementFor('notes', [notepad], null)).toEqual({ app: notepad, target: notepad.target });
    expect(replacementFor('activity', FULL, null)).toEqual({ app: taskmgr, target: taskmgr.target });
  });

  it('keeps a built-in copy with no real equivalent', () => {
    expect(replacementFor('reminders', FULL, null)).toBeNull();
    expect(replacementFor('camera', [calculator], null)).toBeNull();
    // YourMac's own apps are never replaced.
    expect(replacementFor('settings', FULL, null)).toBeNull();
    expect(replacementFor('launchpad', FULL, null)).toBeNull();
  });

  it('has fixed targets for File Explorer and the browser', () => {
    expect(replacementFor('finder', [], null)).toEqual({ target: 'shell:AppsFolder\\Microsoft.Windows.Explorer' });
    expect(replacementFor('browser', FULL, null)).toBe('web');
  });

  it('matches the default browser to its app, never to one of its web apps', () => {
    expect(findBrowser(FULL, chromeDefault)).toBe(chrome);
    expect(findBrowser([chromePwa, chrome], chromeDefault)).toBe(chrome);
    expect(findBrowser(FULL, edgeDefault)).toBe(edge);
    // Only the program's file name matches (a per-user install under another path).
    expect(findBrowser([chrome], { progId: 'ChromeHTML', exe: 'C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe', aumid: null })).toBe(chrome);
    expect(findBrowser(FULL, { progId: 'FirefoxURL-308046B0AF4A39CB', exe: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe', aumid: null })).toBeUndefined();
  });
});

describe('the Windows default Dock', () => {
  it('follows the Mac order with the apps that are installed', () => {
    expect(windowsDock(FULL, chromeDefault)).toEqual([
      `ext:${explorer.target}`,
      'launchpad',
      `ext:${chrome.target}`,
      // Outlook (new) is Mail and Calendar; it is pinned once.
      `ext:${outlookNew.target}`,
      `ext:${photos.target}`,
      `ext:${sticky.target}`,
      `ext:${mediaPlayer.target}`,
      `ext:${store.target}`,
      `ext:${settingsApp.target}`,
      `ext:${terminal.target}`,
    ]);
  });

  it('replaces the old built-in default', () => {
    expect(migrateDock(DEFAULT_DOCK, FULL, chromeDefault)).toEqual(windowsDock(FULL, chromeDefault));
  });

  it('waits for the Apps folder list before replacing the old default', () => {
    // What main sends when `--apps-list` fails: Start Menu shortcuts only, no Store apps.
    const SM = 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\';
    const shortcuts: ExternalApp[] = [
      { name: 'File Explorer', target: SM + 'File Explorer.lnk', exe: 'C:\\Windows\\explorer.exe', kind: 'shortcut' },
      { name: 'Google Chrome', target: SM + 'Google Chrome.lnk', exe: chromeDefault.exe!, kind: 'shortcut' },
      { name: 'Windows PowerShell', target: SM + 'Windows PowerShell.lnk', exe: powershell.exe, kind: 'shortcut' },
    ];
    expect(migrateDock(DEFAULT_DOCK, shortcuts, chromeDefault)).toBeNull();
    // The Dock is still the old default, so the Apps folder list that follows gives the full Mac-style Dock.
    expect(migrateDock(DEFAULT_DOCK, FULL, chromeDefault)).toEqual(windowsDock(FULL, chromeDefault));
  });

  it('keeps an arranged Dock, swapping built-in copies in place', () => {
    const mine = ['terminal', 'launchpad', 'calculator', 'settings', `ext:${calculator.target}`, 'reminders'];
    expect(migrateDock(mine, FULL, chromeDefault)).toEqual([
      `ext:${terminal.target}`,
      'launchpad',
      // Calculator is already pinned as the real app: the built-in pin just goes.
      'settings',
      `ext:${calculator.target}`,
      // No To Do installed: the built-in Reminders stays.
      'reminders',
    ]);
    expect(migrateDock(['launchpad', `ext:${edge.target}`], FULL, chromeDefault)).toBeNull();
  });

  it('moves pins of Start Menu shortcuts (YourMac 2.1) to the same app in the Apps folder list', () => {
    const lnk = 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Google Chrome.lnk';
    const gone = 'C:\\ProgramData\\Microsoft\\Windows\\Start Menu\\Programs\\Old Tool.lnk';
    expect(migrateDock(['launchpad', `ext:${lnk}`, `ext:${gone}`], FULL, chromeDefault)).toEqual(['launchpad', `ext:${chrome.target}`, `ext:${gone}`]);
    // The same app pinned twice (once as the browser copy, once as a shortcut) ends up once.
    expect(migrateDock(['browser', `ext:${lnk}`], FULL, chromeDefault)).toEqual([`ext:${chrome.target}`]);
    // A shortcut the list still has as a shortcut stays as it is.
    const kept: ExternalApp = { name: 'Old Tool', target: gone, kind: 'shortcut' };
    expect(migrateDock(['launchpad', `ext:${gone}`], [...FULL, kept], chromeDefault)).toBeNull();
  });
});

describe('running windows to installed apps', () => {
  it('matches by app id first', () => {
    expect(matchInstalledApp({ aumid: 'Microsoft.WindowsCalculator_8wekyb3d8bbwe!App', exe: 'C:\\Windows\\System32\\ApplicationFrameHost.exe' }, FULL)).toBe(calculator);
    expect(matchInstalledApp({ aumid: 'Chrome._crx_agimnkijcaahngcdmfeangaknmldooml', exe: chrome.exe! }, FULL)).toBe(chromePwa);
  });

  it('matches by program path, then Store package folder, then file name', () => {
    expect(matchInstalledApp({ aumid: null, exe: chrome.exe! }, FULL)).toBe(chrome);
    expect(matchInstalledApp({ aumid: null, exe: 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminal_1.21.2361.0_x64__8wekyb3d8bbwe\\WindowsTerminal.exe' }, FULL)).toBe(terminal);
    expect(matchInstalledApp({ aumid: null, exe: 'D:\\WindowsApps\\Microsoft.WindowsNotepad_11.2409.9.0_x64__8wekyb3d8bbwe\\Notepad\\Notepad.exe' }, FULL)).toBe(notepad);
    // A preview build is a different package.
    expect(matchInstalledApp({ aumid: null, exe: 'C:\\Program Files\\WindowsApps\\Microsoft.WindowsTerminalPreview_1.22.1.0_x64__8wekyb3d8bbwe\\WindowsTerminal.exe' }, [terminal])).toBeUndefined();
    expect(matchInstalledApp({ aumid: null, exe: 'C:\\WINDOWS\\SYSTEM32\\TASKMGR.EXE' }, FULL)).toBe(taskmgr);
    expect(matchInstalledApp({ aumid: null, exe: 'C:\\Tools\\portable.exe' }, FULL)).toBeUndefined();
  });
});
