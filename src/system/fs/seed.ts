import type { MemoryFs } from './memory';
import { join } from './path';

const WELCOME = `Welcome to YourMac

YourMac is an open-source desktop environment with the look and feel of a
Mac. Everything you see is drawn by YourMac itself: the menu bar, the Dock,
windows, Mission Control and the built-in apps.

Things to try
  • Move the pointer along the Dock to magnify icons.
  • Press Ctrl+Space (⌘Space) to search apps, files, maths and units.
  • Press F3 or Ctrl+↑ for Mission Control. Add desktops at the top.
  • Press F4 for Launchpad.
  • Drag a window to the left or right edge of the screen to tile it.
  • Hold the pointer over the green button for more layouts.
  • Click the clock for Notification Center and widgets.

Keyboard on a PC
  ⌘ Command  →  Ctrl
  ⌥ Option   →  Alt
  ⌃ Control  →  Ctrl (⌃⌘ is Ctrl+Alt)

In the browser, files live in your browser's storage. In the desktop app
for Windows, Finder shows the real files in your user folder.
`;

const SHORTCUTS = `# Keyboard shortcuts

| Action | Mac | PC |
|---|---|---|
| Spotlight | ⌘Space | Ctrl+Space |
| Switch apps | ⌘Tab | Ctrl+Tab (desktop app) |
| Mission Control | ⌃↑ or F3 | Ctrl+↑ or F3 |
| App windows | ⌃↓ | Ctrl+↓ |
| Next / previous desktop | ⌃→ / ⌃← | Ctrl+→ / Ctrl+← |
| Launchpad | F4 | F4 |
| Show desktop | F11 | F11 |
| Close window | ⌘W | Ctrl+W |
| Quit app | ⌘Q | Ctrl+Q |
| Minimize | ⌘M | Ctrl+M |
| Full screen | ⌃⌘F | Ctrl+Alt+F |
| Force Quit | ⌥⌘Esc | Ctrl+Alt+Esc |
| Lock screen | ⌃⌘Q | Ctrl+Alt+Q |
| Screenshot | ⇧⌘3 | Ctrl+Shift+3 (desktop app) |
`;

const IDEAS = `Ideas
- Try the Terminal: type "help"
- Open Notes and write something
- Change the wallpaper in System Settings
`;

export async function seedVirtualFs(fs: MemoryFs) {
  const d = fs.dirs;
  await fs.writeText(join(d.desktop, 'Welcome to YourMac.txt'), WELCOME);
  await fs.mkdir(join(d.desktop, 'Projects'));
  await fs.writeText(join(d.desktop, 'Projects', 'ideas.md'), IDEAS);
  await fs.writeText(join(d.documents, 'Keyboard Shortcuts.md'), SHORTCUTS);
  await fs.mkdir(join(d.documents, 'Work'));
  await fs.writeText(
    join(d.documents, 'Work', 'todo.txt'),
    '1. Read the welcome note\n2. Open Mission Control\n3. Make this desktop yours\n',
  );
  await fs.writeText(join(d.downloads, 'readme.txt'), 'Files you drop onto a Finder window are copied here.\n');
  await fs.mkdir(join(d.pictures, 'Photo Booth'));
  await fs.mkdir(join(d.pictures, 'Wallpapers'));
  await fs.writeText(join(d.music, 'About Music.txt'), 'Drop audio files on a Finder window to add them here, then open Music.\n');
  try {
    const res = await fetch('./wallpapers/headlands.svg');
    if (res.ok) await fs.writeText(join(d.pictures, 'Wallpapers', 'Headlands.svg'), await res.text());
  } catch {
    // Offline first run: the wallpaper copy is optional.
  }
}
