'use strict';
/*
 * Deep theme (Windhawk, opt-in): the Electron side. See docs/deep-theme.md.
 *
 * The page may send two helper commands through desktop:helper:
 *
 *   deepTheme.status           what is installed, YourMac's record, the mods
 *   deepTheme.run {action}     apply | restore | uninstall
 *
 * For "apply" on a PC without Windhawk, this module first downloads the one
 * pinned Windhawk installer with Electron's net module: https only, redirects
 * only to GitHub's release hosts, a hard size cap, and the SHA-256 checked as
 * it arrives. It goes to a per-user temp file whose path is passed to the
 * helper; the page never supplies a path. The helper's elevated runner copies
 * that file into an admin-only folder and checks size, SHA-256 and the
 * Authenticode signature again on the copy before running it (the check that
 * counts). YourMac never bundles Windhawk.
 *
 * Kept free of a hard Electron dependency so it can be unit tested
 * (tests/unit/deep-theme.test.ts).
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** The one Windhawk release YourMac installs (windhawk.md 1.1; same values as native/helper/src/deep_theme.rs). */
const PINNED = Object.freeze({
  version: '2.0.0-beta.1',
  url: 'https://github.com/ramensoftware/windhawk/releases/download/2.0.0-beta.1/windhawk_setup.exe',
  size: 18_638_520,
  sha256: 'c1b437e0a4684966aafa19a61f74994d069f72d602df273d7ebf7b6bc0fce4f4',
});

/** github.com answers a release download with a redirect to one of its asset hosts. */
const ALLOWED_HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com', 'github-releases.githubusercontent.com']);
const MAX_REDIRECTS = 5;
const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000;
/** The elevated runner may install Windhawk and three mods (downloads, maybe compiles). */
const RUN_TIMEOUT_MS = 65 * 60 * 1000;

const DEEP_THEME_COMMANDS = ['deepTheme.status', 'deepTheme.run'];
const ACTIONS = new Set(['apply', 'restore', 'uninstall']);

function isAllowedUrl(u) {
  try {
    const x = new URL(String(u));
    return x.protocol === 'https:' && ALLOWED_HOSTS.has(x.hostname) && !x.username && !x.password && (x.port === '' || x.port === '443');
  } catch {
    return false;
  }
}

/** The page's arguments: status takes none, run takes {action} only. */
function deepThemeArgs(cmd, a) {
  if (cmd === 'deepTheme.status') return {};
  if (cmd === 'deepTheme.run') {
    if (!a || typeof a !== 'object' || Array.isArray(a)) throw new Error('deepTheme.run needs {action}');
    if (!ACTIONS.has(a.action)) throw new Error('action must be apply, restore or uninstall');
    // Anything else (an installer path in particular) is dropped: paths come only from download().
    return { action: a.action };
  }
  throw new Error(`not a Deep theme command: ${String(cmd).slice(0, 40)}`);
}

const header = (headers, name) => {
  const v = headers && headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * Downloads PINNED.url to `dest` (created new, never overwritten).
 * `request` is Electron's net.request (or a test double with the same events).
 * Resolves {path, sha256, size}; on any failure the partial file is removed.
 */
function download({ request, dest, onProgress = () => {}, timeoutMs = DOWNLOAD_TIMEOUT_MS, expected = PINNED }) {
  return new Promise((resolve, reject) => {
    let req = null;
    let done = false;
    let got = 0;
    let hops = 0;
    const hash = crypto.createHash('sha256');
    let timer = null;
    let out;
    try {
      // Opened synchronously so an existing file is refused before anything
      // else happens (and is never removed by the clean-up below).
      out = fs.createWriteStream(dest, { fd: fs.openSync(dest, 'wx', 0o600) });
    } catch (err) {
      reject(err);
      return;
    }
    const fail = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try {
        if (req) req.abort();
      } catch {
        /* already gone */
      }
      out.destroy();
      fs.rm(dest, { force: true }, () => reject(err));
    };
    timer = setTimeout(() => fail(new Error('The Windhawk download took too long.')), timeoutMs);
    out.on('error', (err) => fail(new Error(`The Windhawk installer could not be saved: ${err.message}`)));
    req = request({ url: expected.url, method: 'GET', redirect: 'manual', credentials: 'omit', useSessionCookies: false });
    req.on('redirect', (_status, _method, redirectUrl) => {
      if (++hops > MAX_REDIRECTS || !isAllowedUrl(redirectUrl)) {
        fail(new Error('The download was sent somewhere other than GitHub, so it was stopped.'));
        return;
      }
      req.followRedirect();
    });
    req.on('response', (res) => {
      if (res.statusCode !== 200) {
        fail(new Error(`GitHub answered ${res.statusCode} for the Windhawk download.`));
        return;
      }
      const len = Number(header(res.headers, 'content-length'));
      if (len && len !== expected.size) {
        fail(new Error(`The Windhawk download has the wrong size (${len} bytes).`));
        return;
      }
      res.on('data', (chunk) => {
        if (done) return;
        got += chunk.length;
        if (got > expected.size) {
          fail(new Error('The Windhawk download is larger than expected, so it was stopped.'));
          return;
        }
        hash.update(chunk);
        out.write(chunk);
        onProgress(got, expected.size);
      });
      res.on('aborted', () => fail(new Error('The Windhawk download was interrupted.')));
      res.on('error', (err) => fail(new Error(`The Windhawk download failed: ${err.message}`)));
      res.on('end', () => {
        if (done) return;
        out.end((err) => {
          if (done) return;
          if (err) return fail(new Error(`The Windhawk installer could not be saved: ${err.message}`));
          const sha256 = hash.digest('hex');
          if (got !== expected.size) return fail(new Error(`The Windhawk download is incomplete (${got} of ${expected.size} bytes).`));
          if (sha256 !== expected.sha256) return fail(new Error('The Windhawk download is not the expected file (checksum mismatch), so it was not used.'));
          done = true;
          clearTimeout(timer);
          resolve({ path: dest, sha256, size: got });
        });
      });
    });
    req.on('error', (err) => fail(new Error(`The Windhawk download failed: ${err.message}`)));
    req.end();
  });
}

/**
 * The handler behind desktop:helper for DEEP_THEME_COMMANDS.
 * `call(cmd, args, timeoutMs)` talks to the running helper; `emit` sends a
 * desktop event to the page (progress arrives like the helper's own events).
 */
function createDeepTheme({ call, emit, log = () => {}, request = null, tmpdir = null }) {
  let busy = false;
  const progress = (data) => emit({ type: 'helper', event: 'deepTheme.progress', data });
  const netRequest = request || ((opts) => require('electron').net.request(opts));
  const tempDir = () => tmpdir || require('electron').app.getPath('temp');

  return async function deepTheme(cmd, rawArgs) {
    const args = deepThemeArgs(cmd, rawArgs);
    if (cmd === 'deepTheme.status') return call('deepTheme.status', {}, 60_000);
    if (busy) throw new Error('Deep theme is already being changed.');
    busy = true;
    let file = null;
    try {
      let installer;
      if (args.action === 'apply') {
        const st = await call('deepTheme.status', {}, 60_000);
        if (st && st.state === 'existing-1.7') {
          return { ok: false, state: 'existing-1.7', code: 'existing-1.7', error: 'Windhawk 1.7 is already installed, so YourMac changes nothing. Use the mod pages below to add the look in Windhawk yourself.' };
        }
        if (!st || !st.installed) {
          file = path.join(tempDir(), `yourmac-windhawk-${crypto.randomBytes(8).toString('hex')}.exe`);
          let last = 0;
          progress({ step: 'download', detail: { received: 0, total: PINNED.size } });
          await download({
            request: netRequest,
            dest: file,
            onProgress: (received, total) => {
              const now = Date.now();
              if (now - last < 250 && received < total) return;
              last = now;
              progress({ step: 'download', detail: { received, total } });
            },
          });
          log(`deep theme: downloaded and checked ${PINNED.url}`);
          installer = file;
        }
      }
      return await call('deepTheme.run', installer ? { action: args.action, installer } : { action: args.action }, RUN_TIMEOUT_MS);
    } finally {
      busy = false;
      // The runner has copied it into its own folder by now (or never will).
      if (file) fs.rm(file, { force: true }, () => {});
    }
  };
}

module.exports = { PINNED, ALLOWED_HOSTS, DEEP_THEME_COMMANDS, isAllowedUrl, deepThemeArgs, download, createDeepTheme };
