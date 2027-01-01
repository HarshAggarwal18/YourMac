'use strict';
/*
 * Mapping between YourMac paths and host paths. Kept free of Electron so it
 * can be unit tested on any OS (tests/unit/electron-paths.test.ts).
 *
 *   /Users/<you>/...   <->  home folder (C:\Users\<you>\...)
 *   /Volumes/C/...     <->  C:\...      (Windows, one per drive letter)
 *   /Volumes/Root/...  <->  /...        (Linux and macOS hosts)
 */
const path = require('node:path');

function createPathMap({ home, user, platform }) {
  const win = platform === 'win32';
  const P = win ? path.win32 : path.posix;
  const macHome = `/Users/${user}`;

  /** YourMac path -> host path. Throws for paths with no host location. */
  function toHost(p) {
    if (typeof p !== 'string' || !p.startsWith('/')) throw new Error('Invalid path');
    const norm = path.posix.normalize(p).replace(/\/+$/, '') || '/';
    if (norm === macHome || norm.startsWith(macHome + '/')) {
      return P.join(home, ...norm.slice(macHome.length).split('/').filter(Boolean));
    }
    const m = /^\/Volumes\/([^/]+)(\/.*)?$/.exec(norm);
    if (m) {
      const rest = (m[2] || '/').split('/').filter(Boolean);
      if (win && /^[A-Za-z]$/.test(m[1])) return P.join(`${m[1].toUpperCase()}:\\`, ...rest);
      if (!win && m[1] === 'Root') return P.join('/', ...rest);
    }
    throw new Error(`“${p}” isn’t on a disk YourMac can reach.`);
  }

  /** Host path -> YourMac path. */
  function toMac(h) {
    const abs = P.resolve(h);
    const rel = P.relative(home, abs);
    if (rel === '') return macHome;
    if (!rel.startsWith('..') && !P.isAbsolute(rel)) return `${macHome}/${rel.split(P.sep).join('/')}`;
    if (win) {
      const m = /^([A-Za-z]):\\?(.*)$/.exec(abs);
      if (m) return `/Volumes/${m[1].toUpperCase()}${m[2] ? '/' + m[2].split('\\').filter(Boolean).join('/') : ''}`;
      throw new Error('Network paths aren’t supported');
    }
    return `/Volumes/Root${abs === '/' ? '' : abs}`;
  }

  return { macHome, toHost, toMac };
}

module.exports = { createPathMap };
