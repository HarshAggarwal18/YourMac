import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  canApply,
  canRemove,
  modPageUrl,
  parseResult,
  parseStatus,
  progressText,
  RECOMMENDED_MODS,
  resultMessage,
  statusLine,
  trafficLightsAllowed,
  WINDHAWK_RELEASE,
} from '../../src/system/deepTheme';

const { PINNED, DEEP_THEME_COMMANDS, isAllowedUrl, deepThemeArgs, download, createDeepTheme } = createRequire(import.meta.url)('../../electron/deep-theme.cjs');

const rust = readFileSync(new URL('../../native/helper/src/deep_theme.rs', import.meta.url), 'utf8');
const dir = mkdtempSync(join(tmpdir(), 'yourmac-deep-theme-test-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
let n = 0;
const dest = () => join(dir, `dl-${++n}.exe`);

/** A stand-in for Electron's net.request: `script` drives it once end() is called. */
function fakeRequest(script: (req: FakeReq, opts: Record<string, unknown>) => void) {
  const made: FakeReq[] = [];
  const request = (opts: Record<string, unknown>) => {
    const req = new FakeReq(opts, script);
    made.push(req);
    return req;
  };
  return { request, made };
}
class FakeReq extends EventEmitter {
  aborted = false;
  followed = 0;
  constructor(
    public opts: Record<string, unknown>,
    private script: (req: FakeReq, opts: Record<string, unknown>) => void,
  ) {
    super();
  }
  end() {
    queueMicrotask(() => this.script(this, this.opts));
  }
  abort() {
    this.aborted = true;
  }
  followRedirect() {
    this.followed++;
  }
  respond(status: number, body: Buffer[], headers: Record<string, string> = {}) {
    const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string> };
    res.statusCode = status;
    res.headers = headers;
    this.emit('response', res);
    for (const b of body) res.emit('data', b);
    res.emit('end');
  }
}

const body = Buffer.from('not really windhawk, just test bytes');
const expected = {
  url: PINNED.url,
  size: body.length,
  sha256: createHash('sha256').update(body).digest('hex'),
};

describe('pinned Windhawk release', () => {
  it('is the same in Electron and in the helper', () => {
    expect(PINNED.version).toBe(WINDHAWK_RELEASE.version);
    expect(PINNED.url).toBe(`https://github.com/ramensoftware/windhawk/releases/download/${PINNED.version}/windhawk_setup.exe`);
    expect(rust).toContain(`pub const WINDHAWK_VERSION: &str = "${PINNED.version}";`);
    expect(rust).toContain(`"${PINNED.url}"`);
    expect(rust).toContain(`pub const WINDHAWK_SIZE: u64 = ${PINNED.size.toLocaleString('en-US').replace(/,/g, '_')};`);
    expect(rust).toContain(`"${PINNED.sha256}"`);
    expect(PINNED.size).toBe(18_638_520);
    expect(PINNED.sha256).toBe('c1b437e0a4684966aafa19a61f74994d069f72d602df273d7ebf7b6bc0fce4f4');
  });

  it('recommends the helper preset’s mods, at the same versions', () => {
    const ids = [...rust.matchAll(/ModPreset \{\s*id: "([^"]+)",\s*version: "([^"]+)"/g)].map((m) => `${m[1]}@${m[2]}`);
    expect(ids).toEqual(RECOMMENDED_MODS.map((m) => `${m.id}@${m.version}`));
    // C1: YourMac's traffic lights are the window buttons; never part of the preset.
    expect(ids.some((x) => x.startsWith('caption-buttons-customizer'))).toBe(false);
    for (const m of RECOMMENDED_MODS) expect(m.license).toBe('GPL-3.0');
  });
});

describe('deep theme arguments from the page', () => {
  it('allows only the two commands and the three actions', () => {
    expect(DEEP_THEME_COMMANDS).toEqual(['deepTheme.status', 'deepTheme.run']);
    expect(deepThemeArgs('deepTheme.status', { anything: 1 })).toEqual({});
    for (const action of ['apply', 'restore', 'uninstall']) expect(deepThemeArgs('deepTheme.run', { action })).toEqual({ action });
    expect(() => deepThemeArgs('deepTheme.run', { action: 'format' })).toThrow();
    expect(() => deepThemeArgs('deepTheme.run', null)).toThrow();
    expect(() => deepThemeArgs('deepTheme.other', {})).toThrow();
  });

  it('drops an installer path sent by the page', () => {
    expect(deepThemeArgs('deepTheme.run', { action: 'apply', installer: 'C:\\evil.exe' })).toEqual({ action: 'apply' });
  });

  it('follows redirects only to GitHub’s hosts over https', () => {
    expect(isAllowedUrl(PINNED.url)).toBe(true);
    expect(isAllowedUrl('https://release-assets.githubusercontent.com/x')).toBe(true);
    expect(isAllowedUrl('https://objects.githubusercontent.com/x')).toBe(true);
    expect(isAllowedUrl('http://github.com/x')).toBe(false);
    expect(isAllowedUrl('https://github.com.evil.example/x')).toBe(false);
    expect(isAllowedUrl('https://user:pw@github.com/x')).toBe(false);
    expect(isAllowedUrl('https://github.com:8443/x')).toBe(false);
    expect(isAllowedUrl('not a url')).toBe(false);
  });
});

describe('Windhawk download', () => {
  it('saves the file after an allowed redirect and checks the checksum', async () => {
    const { request, made } = fakeRequest((req) => {
      req.emit('redirect', 302, 'GET', 'https://release-assets.githubusercontent.com/github-production-release-asset/1');
      req.respond(200, [body.subarray(0, 10), body.subarray(10)], { 'content-length': String(body.length) });
    });
    const seen: number[] = [];
    const file = dest();
    const r = await download({ request, dest: file, expected, onProgress: (got: number) => seen.push(got) });
    expect(r).toEqual({ path: file, sha256: expected.sha256, size: body.length });
    expect(readFileSync(file)).toEqual(body);
    expect(made[0].opts).toMatchObject({ url: PINNED.url, redirect: 'manual', credentials: 'omit' });
    expect(made[0].followed).toBe(1);
    expect(seen).toEqual([10, body.length]);
  });

  it('stops at a redirect to any other host and leaves no file', async () => {
    const { request, made } = fakeRequest((req) => req.emit('redirect', 302, 'GET', 'https://downloads.example.com/windhawk_setup.exe'));
    const file = dest();
    await expect(download({ request, dest: file, expected })).rejects.toThrow(/other than GitHub/);
    expect(made[0].aborted).toBe(true);
    expect(made[0].followed).toBe(0);
    expect(existsSync(file)).toBe(false);
  });

  it('refuses a wrong size, more bytes than expected, or a wrong checksum', async () => {
    const wrongLength = fakeRequest((req) => req.respond(200, [body], { 'content-length': '999' }));
    await expect(download({ request: wrongLength.request, dest: dest(), expected })).rejects.toThrow(/wrong size/);

    const tooBig = fakeRequest((req) => req.respond(200, [body, Buffer.from('more')]));
    const big = dest();
    await expect(download({ request: tooBig.request, dest: big, expected })).rejects.toThrow(/larger than expected/);
    expect(existsSync(big)).toBe(false);

    const other = Buffer.alloc(body.length, 0x41);
    const wrongHash = fakeRequest((req) => req.respond(200, [other]));
    const bad = dest();
    await expect(download({ request: wrongHash.request, dest: bad, expected })).rejects.toThrow(/checksum/);
    expect(existsSync(bad)).toBe(false);

    const notFound = fakeRequest((req) => req.respond(404, []));
    await expect(download({ request: notFound.request, dest: dest(), expected })).rejects.toThrow(/404/);
  });

  it('never overwrites an existing file', async () => {
    const file = dest();
    const first = fakeRequest((req) => req.respond(200, [body]));
    await download({ request: first.request, dest: file, expected });
    const second = fakeRequest((req) => req.respond(200, [body]));
    await expect(download({ request: second.request, dest: file, expected })).rejects.toThrow();
  });
});

describe('Deep theme handler', () => {
  it('asks for status only, and downloads nothing when Windhawk 2.0 is there', async () => {
    const calls: [string, unknown][] = [];
    const call = async (cmd: string, a: unknown) => {
      calls.push([cmd, a]);
      return cmd === 'deepTheme.status' ? { installed: true, state: 'none' } : { ok: true };
    };
    const { request, made } = fakeRequest(() => undefined);
    const handler = createDeepTheme({ call, emit: () => undefined, request, tmpdir: dir });
    await handler('deepTheme.run', { action: 'apply', installer: 'C:\\x.exe' });
    expect(made).toHaveLength(0);
    expect(calls).toEqual([
      ['deepTheme.status', {}],
      ['deepTheme.run', { action: 'apply' }],
    ]);
  });

  it('changes nothing next to Windhawk 1.7', async () => {
    const calls: string[] = [];
    const call = async (cmd: string) => {
      calls.push(cmd);
      return { installed: true, state: 'existing-1.7' };
    };
    const handler = createDeepTheme({ call, emit: () => undefined, request: fakeRequest(() => undefined).request, tmpdir: dir });
    const r = await handler('deepTheme.run', { action: 'apply' });
    expect(r).toMatchObject({ ok: false, state: 'existing-1.7' });
    expect(calls).toEqual(['deepTheme.status']);
  });

  it('does not download for restore or uninstall', async () => {
    const calls: string[] = [];
    const call = async (cmd: string) => {
      calls.push(cmd);
      return { ok: true };
    };
    const { request, made } = fakeRequest(() => undefined);
    const handler = createDeepTheme({ call, emit: () => undefined, request, tmpdir: dir });
    await handler('deepTheme.run', { action: 'uninstall' });
    await handler('deepTheme.run', { action: 'restore' });
    expect(made).toHaveLength(0);
    expect(calls).toEqual(['deepTheme.run', 'deepTheme.run']);
  });
});

describe('Deep theme pane logic', () => {
  const base = {
    installed: true,
    version: '2.0.0-beta.1',
    cli: true,
    portable: false,
    installedByYourMac: true,
    journal: { mods: [{ id: 'notifications-placement' }] },
    mods: [{ id: 'notifications-placement', enabled: true, version: '1.3' }],
    accountConfigActive: false,
    captionButtonsCustomizer: false,
    state: 'applied',
  };

  it('reads the helper’s status defensively', () => {
    expect(parseStatus(null)).toBeNull();
    const st = parseStatus({ ...base, state: 'weird', mods: [{ id: 3 }, { id: 'a', enabled: 'yes' }] })!;
    expect(st.state).toBe('error');
    expect(st.mods).toEqual([{ id: 'a', enabled: false, version: '' }]);
    expect(parseStatus(base)!.state).toBe('applied');
  });

  it('offers the buttons only when they can work', () => {
    const applied = parseStatus(base)!;
    expect(canApply(applied)).toBe(false);
    expect(canRemove(applied)).toBe(true);
    const none = parseStatus({ installed: false, state: 'none', mods: [] })!;
    expect(canApply(none)).toBe(true);
    expect(canRemove(none)).toBe(false);
    expect(canApply(parseStatus({ ...base, state: 'existing-1.7', cli: false })!)).toBe(false);
    expect(canApply(parseStatus({ ...base, state: 'none', accountConfigActive: true })!)).toBe(false);
    expect(canApply(parseStatus({ ...base, state: 'none', running: true })!)).toBe(false);
    expect(canApply(null)).toBe(false);
  });

  it('turns the traffic lights off only for the person’s own caption-buttons customizer (C1)', () => {
    expect(trafficLightsAllowed(null)).toBe(true);
    expect(trafficLightsAllowed(parseStatus(base))).toBe(true);
    expect(trafficLightsAllowed(parseStatus({ ...base, captionButtonsCustomizer: true }))).toBe(false);
  });

  it('says things in plain words', () => {
    expect(statusLine(null)).toBe('Checking…');
    expect(statusLine(parseStatus({ installed: false, state: 'none' }))).toBe('Off. Nothing is installed.');
    expect(progressText({ step: 'download', detail: { received: 9_319_260, total: 18_638_520 } })).toBe('Downloading Windhawk from GitHub… 9.3 of 18.6 MB');
    expect(progressText({ step: 'mod', detail: { id: 'notifications-placement' } })).toBe('Setting up Notifications Placement…');
    expect(resultMessage(parseResult({ ok: false, cancelled: true }), 'apply')).toEqual({
      ok: false,
      text: 'The administrator prompt was declined, so nothing was changed.',
    });
    expect(resultMessage(parseResult({ ok: false, error: 'No internet.' }), 'apply')).toEqual({ ok: false, text: 'No internet.' });
  });

  it('opens only windhawk.net mod pages', () => {
    expect(modPageUrl('windows-11-file-explorer-styler')).toBe('https://windhawk.net/mods/windows-11-file-explorer-styler');
    expect(() => modPageUrl('../../evil')).toThrow();
    expect(() => modPageUrl('https://x')).toThrow();
  });
});
