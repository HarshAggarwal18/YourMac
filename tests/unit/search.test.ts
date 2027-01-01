import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearFrecency, frecencyBoost, recordLaunch } from '../../src/system/frecency';
import { editDistance, matchScore, normalize, rankApps, score } from '../../src/system/search';

// Start menu names as a Windows 11 laptop with Microsoft 365, developer tools
// and common third-party apps shows them, including names that compete for
// the same queries.
const WINDOWS_APPS = [
  'Word',
  'WordPad',
  'Excel',
  'Excel Viewer',
  'PowerPoint',
  'OneNote',
  'Outlook (new)',
  'Outlook (classic)',
  'Microsoft Teams',
  'Microsoft To Do',
  'OneDrive',
  'Visual Studio Code',
  'Visual Studio Code - Insiders',
  'Visual Studio 2022',
  'Visual Studio Installer',
  'Adobe Photoshop 2025',
  'Adobe Illustrator 2025',
  'Adobe Premiere Pro 2025',
  'Adobe Lightroom Classic',
  'Photos',
  'Google Chrome',
  'Chrome Remote Desktop',
  'Microsoft Edge',
  'Firefox',
  'Brave',
  'Settings',
  'Sound settings',
  'Display settings',
  'Microsoft Store',
  'Store Purchase App',
  'Terminal',
  'Windows Terminal Preview',
  'Command Prompt',
  'Windows PowerShell',
  'Windows PowerShell ISE',
  'PowerShell 7 (x64)',
  'File Explorer',
  'Snipping Tool',
  'Notepad',
  'Notepad++',
  'Calculator',
  'Calendar',
  'Clock',
  'Camera',
  'Paint',
  'Media Player',
  'Windows Media Player Legacy',
  'Sticky Notes',
  'Spotify',
  'WhatsApp',
  'Discord',
  'Steam',
  'Task Manager',
  'Control Panel',
  'Registry Editor',
  'Zoom Workplace',
  'OBS Studio',
  'VLC media player',
  '7-Zip File Manager',
  'WinRAR',
  'Git Bash',
  'Git CMD',
  'Git GUI',
  'Docker Desktop',
  'Postman',
  'Figma',
  'Notion',
  'Slack',
  'Microsoft Clipchamp',
  'Copilot',
  'Phone Link',
  'Remote Desktop Connection',
  'Windows Security',
  'Character Map',
  'Python 3.12 (64-bit)',
  'IDLE (Python 3.12 64-bit)',
];

const fixture = WINDOWS_APPS.map((name) => ({ key: `ext:shell:AppsFolder\\${name}`, name }));

const names = (query: string, items = fixture) => rankApps(query, items).map((r) => r.item.name);
const top = (query: string, items = fixture) => names(query, items)[0];

function memoryStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear: () => data.clear(),
    getItem: (k) => data.get(k) ?? null,
    key: (i) => [...data.keys()][i] ?? null,
    removeItem: (k) => void data.delete(k),
    setItem: (k, v) => void data.set(k, String(v)),
  };
}

let store: Storage;
beforeEach(() => {
  store = memoryStorage();
  vi.stubGlobal('localStorage', store);
  clearFrecency();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('normalize', () => {
  it('drops case, accents, trademark signs and punctuation', () => {
    expect(normalize('Microsoft® Word™')).toBe('microsoft word');
    expect(normalize('Café  Crème')).toBe('cafe creme');
    expect(normalize('7-Zip File_Manager')).toBe('7 zip file manager');
    expect(normalize('Outlook (new)')).toBe('outlook new');
  });

  it('keeps + and # so Notepad++ is not Notepad', () => {
    expect(normalize('Notepad++')).toBe('notepad++');
    expect(normalize('C#')).toBe('c#');
  });
});

describe('editDistance', () => {
  it('counts an adjacent swap as one edit', () => {
    expect(editDistance('chrome', 'chrome')).toBe(0);
    expect(editDistance('chrme', 'chrome')).toBe(1);
    expect(editDistance('ecxel', 'excel')).toBe(1);
    expect(editDistance('calculater', 'calculator')).toBe(1);
    expect(editDistance('abc', 'xyz', 1)).toBe(2);
  });
});

describe('score (existing callers)', () => {
  it('still ranks prefix over word start over substring over letters in order', () => {
    const prefix = score('note', 'Notepad');
    const word = score('pad', 'Note Pad');
    const sub = score('tep', 'Notepad');
    const letters = score('ntpd', 'Notepad');
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(letters);
    expect(letters).toBeGreaterThan(0);
  });

  it('matches keywords and rejects unrelated text', () => {
    expect(score('dark', 'Appearance', ['dark mode'])).toBeGreaterThan(0);
    expect(score('zqxj nothing matches this', 'Appearance', ['dark mode'])).toBe(0);
    expect(score('', 'Notepad')).toBe(0);
  });

  it('does not apply app aliases to settings panes and files', () => {
    expect(score('ps', 'Adobe Photoshop 2025')).toBeLessThan(matchScore('ps', 'Adobe Photoshop 2025', { aliases: true }));
  });
});

describe('rankApps top hits', () => {
  it.each([
    ['word', 'Word'],
    ['excel', 'Excel'],
    ['powerpoint', 'PowerPoint'],
    ['ppt', 'PowerPoint'],
    ['outlook', 'Outlook (new)'],
    ['teams', 'Microsoft Teams'],
    ['vscode', 'Visual Studio Code'],
    ['vs code', 'Visual Studio Code'],
    ['code', 'Visual Studio Code'],
    ['vs', 'Visual Studio 2022'],
    ['ps', 'Adobe Photoshop 2025'],
    ['photoshop', 'Adobe Photoshop 2025'],
    ['photos', 'Photos'],
    ['ai', 'Adobe Illustrator 2025'],
    ['pr', 'Adobe Premiere Pro 2025'],
    ['lr', 'Adobe Lightroom Classic'],
    ['chrome', 'Google Chrome'],
    ['edge', 'Microsoft Edge'],
    ['settings', 'Settings'],
    ['system settings', 'Settings'],
    ['preferences', 'Settings'],
    ['store', 'Microsoft Store'],
    ['app store', 'Microsoft Store'],
    ['terminal', 'Terminal'],
    ['cmd', 'Command Prompt'],
    ['powershell', 'PowerShell 7 (x64)'],
    ['explorer', 'File Explorer'],
    ['finder', 'File Explorer'],
    ['calc', 'Calculator'],
    ['notepad', 'Notepad'],
    ['textedit', 'Notepad'],
    ['task manager', 'Task Manager'],
    ['activity monitor', 'Task Manager'],
    ['snip', 'Snipping Tool'],
    ['screenshot', 'Snipping Tool'],
    ['regedit', 'Registry Editor'],
    ['notes', 'Sticky Notes'],
    ['music', 'Media Player'],
    ['mail', 'Outlook (new)'],
    ['paint', 'Paint'],
    ['zoom', 'Zoom Workplace'],
    ['obs', 'OBS Studio'],
    ['vlc', 'VLC media player'],
    ['7zip', '7-Zip File Manager'],
    ['git bash', 'Git Bash'],
    ['docker', 'Docker Desktop'],
    ['microsoft word', 'Word'],
  ])('%s → %s', (query, expected) => {
    expect(top(query)).toBe(expected);
  });

  it.each([
    ['chrme', 'Google Chrome'],
    ['exel', 'Excel'],
    ['spotfy', 'Spotify'],
    ['calculater', 'Calculator'],
    ['powershel', 'PowerShell 7 (x64)'],
    ['discrod', 'Discord'],
    ['task manger', 'Task Manager'],
  ])('typo %s → %s', (query, expected) => {
    expect(top(query)).toBe(expected);
  });

  it.each([
    ['vsc', 'Visual Studio Code'],
    ['gc', 'Google Chrome'],
    ['crd', 'Chrome Remote Desktop'],
  ])('initials %s → %s', (query, expected) => {
    expect(top(query)).toBe(expected);
  });

  it('puts every app first when its exact name is typed', () => {
    for (const name of WINDOWS_APPS) expect(top(name), name).toBe(name);
  });

  it('prefers the shorter name among prefix matches', () => {
    expect(names('note').slice(0, 2)).toEqual(['Notepad', 'Notepad++']);
    expect(names('word').slice(0, 2)).toEqual(['Word', 'WordPad']);
  });

  it('finds multi-word names from the starts of their words', () => {
    expect(top('vis stu inst')).toBe('Visual Studio Installer');
    expect(top('win term')).toBe('Windows Terminal Preview');
  });

  it('breaks ties by shorter name, then alphabetically', () => {
    const items = [
      { key: 'b', name: 'Beta Tool' },
      { key: 'a', name: 'Alfa Tool' },
      { key: 'c', name: 'Tool Long' },
    ];
    // Both "… Tool" names match "tool" as a word start with the same score.
    expect(names('tool', items)).toEqual(['Tool Long', 'Alfa Tool', 'Beta Tool']);
  });

  it('works when Office apps carry the Microsoft prefix', () => {
    const office = ['Microsoft Word', 'WordPad', 'Microsoft Excel', 'Excel Viewer', 'Microsoft PowerPoint', 'Microsoft Outlook'].map((name) => ({ key: name, name }));
    expect(top('word', office)).toBe('Microsoft Word');
    expect(top('excel', office)).toBe('Microsoft Excel');
    expect(top('ppt', office)).toBe('Microsoft PowerPoint');
    expect(top('mail', office)).toBe('Microsoft Outlook');
    expect(top('wordpad', office)).toBe('WordPad');
  });

  it('returns nothing for text that matches no app', () => {
    expect(names('zqxj nothing matches this')).toEqual([]);
  });

  it('uses keywords of built-in apps', () => {
    const items = [{ key: 'app:activity', name: 'Activity Monitor', keywords: ['task manager', 'cpu'] }];
    expect(names('cpu', items)).toEqual(['Activity Monitor']);
  });
});

describe('frecency', () => {
  const key = (name: string) => `ext:shell:AppsFolder\\${name}`;

  it('re-ranks matches toward what was opened for the query', () => {
    expect(top('te')).toBe('Terminal');
    recordLaunch(key('Microsoft Teams'), 'te');
    expect(top('te')).toBe('Microsoft Teams');
    // A prefix of the query that picked it counts too.
    clearFrecency();
    recordLaunch(key('Microsoft Teams'), 'tea');
    expect(top('te')).toBe('Microsoft Teams');
  });

  it('lets repeated picks beat an exact name', () => {
    recordLaunch(key('Windows Terminal Preview'), 'terminal');
    recordLaunch(key('Windows Terminal Preview'), 'terminal');
    expect(top('terminal')).toBe('Windows Terminal Preview');
  });

  it('never adds an app that does not match', () => {
    const before = names('word');
    for (let i = 0; i < 50; i++) recordLaunch(key('Spotify'), 'word');
    expect(frecencyBoost(key('Spotify'), 'word')).toBeGreaterThan(0);
    const after = names('word');
    expect(after).not.toContain('Spotify');
    expect([...after].sort()).toEqual([...before].sort());
    expect(names('zqxj nothing matches this')).toEqual([]);
  });

  it('gives a bounded boost, larger for the same query than for plain use', () => {
    for (let i = 0; i < 500; i++) recordLaunch('app:notes', 'no');
    const plain = frecencyBoost('app:notes');
    const same = frecencyBoost('app:notes', 'no');
    const other = frecencyBoost('app:notes', 'zz');
    expect(plain).toBeGreaterThan(0);
    // Time moves between the two calls, so the faded counts differ by a hair.
    expect(other).toBeCloseTo(plain, 6);
    expect(same).toBeGreaterThan(plain);
    expect(same).toBeLessThanOrEqual(300);
    expect(frecencyBoost('app:never-opened', 'no')).toBe(0);
  });

  it('fades old launches', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    for (let i = 0; i < 10; i++) recordLaunch('app:old');
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
    recordLaunch('app:recent');
    expect(frecencyBoost('app:recent')).toBeGreaterThan(frecencyBoost('app:old'));
  });

  it('persists under one versioned key, bounded in size', () => {
    for (let i = 0; i < 1000; i++) recordLaunch(`file:/tmp/f${i}`, `query number ${i % 20} with a long tail of extra words`);
    for (let i = 0; i < 20; i++) recordLaunch('app:notes', `q${i}`);
    expect(store.length).toBe(1);
    const raw = store.getItem('yourmac.frecency.v1');
    expect(raw).not.toBeNull();
    const data = JSON.parse(raw!) as { v: number; items: Record<string, { q: Record<string, unknown> }> };
    expect(data.v).toBe(1);
    expect(Object.keys(data.items).length).toBeLessThanOrEqual(200);
    expect(Object.keys(data.items['app:notes'].q).length).toBeLessThanOrEqual(6);
    for (const q of Object.keys(data.items['app:notes'].q)) expect(q.length).toBeLessThanOrEqual(32);
    expect(raw!.length).toBeLessThan(80_000);
  });

  it('always keeps what was just opened, even when full of busier entries', () => {
    for (let i = 0; i < 200; i++) for (let j = 0; j < 5; j++) recordLaunch(`app:busy${i}`, `b${j}`);
    recordLaunch('app:new', 'fresh');
    expect(frecencyBoost('app:new', 'fresh')).toBeGreaterThan(frecencyBoost('app:new'));
    for (let j = 0; j < 6; j++) for (let k = 0; k < 3; k++) recordLaunch('app:busy0', `q${j}`);
    recordLaunch('app:busy0', 'latest');
    expect(frecencyBoost('app:busy0', 'latest')).toBeGreaterThan(frecencyBoost('app:busy0'));
  });

  it.each([
    ['not JSON', '{not json'],
    ['another version', JSON.stringify({ v: 2, items: { 'app:notes': { n: 5, t: 0, q: {} } } })],
    ['a broken entry', JSON.stringify({ v: 1, items: { 'app:notes': { n: 'many', t: 0, q: {} }, 'app:clock': { n: 1, t: Date.now(), q: { cl: 'x' } } } })],
  ])('ignores stored data it cannot use: %s', (_, raw) => {
    store.setItem('yourmac.frecency.v1', raw);
    expect(frecencyBoost('app:notes')).toBe(0);
    expect(frecencyBoost('app:clock', 'cl')).toBeCloseTo(frecencyBoost('app:clock'), 6);
    expect(() => recordLaunch('app:notes', 'n')).not.toThrow();
    expect(frecencyBoost('app:notes', 'n')).toBeGreaterThan(frecencyBoost('app:notes'));
  });
});
