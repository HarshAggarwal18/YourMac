// Builds the native Windows helper (native/helper, Rust) and copies it to
// build/native/yourmac-helper.exe, where electron-builder picks it up.
// On Windows it builds natively (MSVC). Elsewhere it cross-compiles when the
// x86_64-pc-windows-gnu target and MinGW are installed, and otherwise skips:
// the app still runs, in classic single-window mode.
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const crate = join(root, 'native', 'helper');
const outDir = join(root, 'build', 'native');
mkdirSync(outDir, { recursive: true });

const has = (cmd, args) => spawnSync(cmd, args, { stdio: 'ignore', shell: process.platform === 'win32' }).status === 0;
if (!has('cargo', ['--version'])) {
  console.warn('[helper] cargo not found: skipping the native helper. Install Rust from https://rustup.rs to build shell mode.');
  process.exit(0);
}

let target = null;
if (process.platform !== 'win32') {
  const targets = spawnSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' }).stdout || '';
  if (!targets.includes('x86_64-pc-windows-gnu') || !has('x86_64-w64-mingw32-gcc', ['--version'])) {
    console.warn('[helper] not on Windows and no x86_64-pc-windows-gnu toolchain: skipping the native helper.');
    process.exit(0);
  }
  target = 'x86_64-pc-windows-gnu';
}

const args = ['build', '--release', '--locked'];
if (target) args.push('--target', target);
execFileSync('cargo', args, { cwd: crate, stdio: 'inherit', shell: process.platform === 'win32' });
const built = join(crate, 'target', ...(target ? [target] : []), 'release', 'yourmac-helper.exe');
if (!existsSync(built)) throw new Error(`[helper] expected ${built}`);
copyFileSync(built, join(outDir, 'yourmac-helper.exe'));
console.log(`[helper] ${join('build', 'native', 'yourmac-helper.exe')}`);
