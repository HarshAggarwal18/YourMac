# YourMac

A Mac-style desktop environment that runs full screen on a Windows PC, or in any modern browser.

It isn't a Windows theme. YourMac draws the whole desktop itself and has its own window manager, Dock, menu bar, Spotlight, Mission Control and apps. It works with your real files, opens your installed Windows programs and uses PowerShell for the Terminal.

On Windows it can be your whole desktop (**shell mode**, new and still being tested): the taskbar goes away, the menu bar and Dock sit on every screen and reserve their space, each YourMac app gets its own window, and your Windows programs show up in the Dock, the app switcher and Mission Control. Alt+Tab, the Windows key and the other shortcuts work whichever program is in front. See [docs/shell-mode.md](docs/shell-mode.md). Without it, YourMac runs as one full-screen app.

> **Not affiliated with Apple Inc.** YourMac contains no Apple code, artwork, fonts, sounds or wallpapers. Every icon and wallpaper here was made for this project. See [Name and trademarks](#name-and-trademarks).

![Light desktop with Finder, Notes, Calendar and Calculator](docs/screenshots/desktop-light.jpg)

| Mission Control | Dark appearance and Control Center |
| --- | --- |
| ![Mission Control](docs/screenshots/mission-control.jpg) | ![Dark mode](docs/screenshots/desktop-dark.jpg) |

![Lavender theme in Dark appearance: every window, sidebar and menu takes the theme colour](docs/screenshots/themes.jpg)

## Why it's built this way

Earlier attempts in this repo (kept in [`legacy/tide-blood`](legacy/tide-blood)) layered a dock and overlays on top of the Windows desktop. That approach stays a theme. Windows still owns the title bars, the Start Menu and every window's behaviour, so the result never feels like a Mac.

YourMac takes the other path. It's a complete desktop written in React and TypeScript that owns every pixel:

- **One codebase, two targets.** In a browser, files live in IndexedDB. The desktop build wraps the same app in [Electron](https://www.electronjs.org/) and swaps in a native bridge: real files, Windows apps, PowerShell, process figures and brightness.
- **Mac behaviour, not just Mac looks.** Windows open, minimize (with the Genie effect), zoom, tile and go full screen into their own Space. Menus come from the app in front, and shortcuts follow the Mac's rules.
- **Honest by default.** Nothing is faked. Battery, network, storage, processes and memory show what the host really reports, and say when something isn't available.

### Trade-offs

- Windows programs keep their own Windows-style title bars. In shell mode YourMac tracks them (Dock icon and running dot, the app switcher, Mission Control previews, Hide and Quit), but it can't redraw them.
- Electron adds about 100 MB to the download and a few hundred MB of memory. In return you get one shared codebase with the web demo and a mature, sandboxed browser engine.
- Some keys belong to Windows and no app can take them: Ctrl+Alt+Del and Win+L. Shell mode takes Alt+Tab and the Windows key; the one-window mode can't.

## Features

**Desktop**
- Menu bar with the app menu, clock and status items.
- Dock with magnification, bouncing launches, running indicators, stacks and minimize-to-Dock (Genie or Scale).
- Desktop icons with rubber-band selection and drag and drop.
- Lock and login screen, boot, sleep and restart.

**Windows**
- Traffic lights, drag, eight-way resize and double-click to zoom.
- Edge snapping and tiling (⌃⌥ + arrows).
- Full screen into its own Space.
- Hide and Hide Others, and Force Quit.

**Themes**
- Light, Dark or Auto appearance and eight accent colours.
- Colour themes that tint every window, title bar, sidebar, menu, the Dock, Control Center and all apps: Ocean, Lavender, Rose, Sunset, Sand, Forest, Mint and Slate.
- Wallpaper (takes its colour from your desktop picture) and Custom (any colour), plus a tint-strength slider.
- Icon & widget style: Default, Dark, Clear or Tinted.
- Accessibility: Reduce transparency, Increase contrast and Reduce motion.
- All of these are in System Settings › Appearance and Accessibility.

**Overlays**
- Spotlight with apps, files, settings, calculator, unit conversion and web search.
- Launchpad, Mission Control with Spaces, App Exposé and the app switcher.
- Control Center, Notification Center with widgets, Quick Look and hot corners.

**Apps**

| App | Highlights |
| --- | --- |
| Finder | Icon, list, column and gallery views; sidebar; path bar; Get Info; Trash with Put Back; Go to Folder; drag and drop |
| Terminal | zsh-style shell with pipes, redirection, globs and history. In the desktop build, other commands run in PowerShell (`!cmd` always does) |
| Text Editor | Open, Save and Save As sheets; find; asks about unsaved changes on close |
| Preview | Images (zoom, rotate, browse a folder), video and PDF |
| Notes | Folders, pinning, checklists, headings, search. Pasted HTML is sanitized |
| Calendar | Day, week, month and year views; drag events to move them |
| Reminders | Smart lists, colored lists, due dates and flags |
| Music | Plays files from your Music folder, with shuffle, repeat and seeking |
| Camera | Live preview, effects, countdown, photos and video |
| Clock | World clock, alarms, stopwatch and timers |
| Browser | Tabs and a start page. The desktop build uses a real embedded browser |
| Calculator | Basic calculator with keyboard input |
| Activity Monitor | Real Windows processes in the desktop build |
| System Settings | 16 panes, including appearance and themes, wallpaper, Dock, hot corners, displays, sound, notifications and keyboard |

## Download

Get the latest version from the [Releases page](https://github.com/HarshAggarwal18/YourMac/releases):

| File | For |
| --- | --- |
| `YourMac-<version>-Setup.exe` | Windows 10/11 installer (x64) |
| `YourMac-<version>-win.zip` | Windows, portable: unzip and run `YourMac.exe` |
| `YourMac-<version>-x86_64.AppImage` | Linux (x64): `chmod +x`, then run it |
| `YourMac-<version>-web.zip` | The browser version: serve the folder with any static web server |

The installer sets YourMac up for your account only, in `%LOCALAPPDATA%\Programs\YourMac`, without asking for administrator rights.

The Windows files aren't code-signed, so SmartScreen will warn the first time. Choose **More info › Run anyway**. [docs/code-signing.md](docs/code-signing.md) lists the ways to get them signed. Each release also has `SHA256SUMS.txt` with the files' checksums.

## Run it

You need [Node.js](https://nodejs.org/) 22 or newer.

```bash
git clone https://github.com/HarshAggarwal18/YourMac.git
cd YourMac
npm install
npm run dev            # http://localhost:5173 in your browser
```

In the browser, logging in goes full screen and asks for keyboard lock (Chromium browsers). That way Ctrl+W, Ctrl+N and Ctrl+T reach YourMac instead of closing your browser tab. Hold Esc to leave full screen. You can turn this off in System Settings › Displays.

### Desktop app (Windows)

```bash
npm run desktop        # build, then open YourMac full screen
npm run desktop:dev    # use the dev server (run `npm run dev` first) in a resizable window
npm run dist:win       # build an installer and a zip in release/ (run on Windows)
```

The first time the Windows app starts, it offers shell mode; nothing changes unless you accept. [docs/shell-mode.md](docs/shell-mode.md) explains what it changes and the ways back to plain Windows, including the emergency exit **Ctrl+Alt+Shift+Backspace**. Start with `--classic` to skip shell mode for one run, or with `--kiosk` to keep other windows from coming in front of the one-window mode.

CI builds the Windows installer for every push to `main` and every pull request, and runs the shell-mode tests on a Windows machine. Publishing a GitHub release builds all the downloads and attaches them to it.

The installer isn't code-signed, so Windows SmartScreen will warn the first time you run it.

How YourMac paths map to Windows:

| In YourMac | On Windows |
| --- | --- |
| `/Users/<you>` | `C:\Users\<you>` (Desktop, Documents, Downloads and so on come from Windows' known folders) |
| `/Volumes/C`, `/Volumes/D`, … | each drive letter |
| `/Applications` | YourMac's apps plus every Start Menu shortcut |
| Trash | the Windows Recycle Bin |

## Keyboard on a PC

YourMac writes shortcuts the Mac way and maps them to a PC keyboard: ⌘ → Ctrl, ⌥ → Alt, ⌃ → Ctrl, and ⌃⌘ → Ctrl+Alt so the two never collide. Menus show the Mac glyphs, and each item's tooltip shows the PC keys.

| Action | Mac | PC |
| --- | --- | --- |
| Spotlight | ⌘Space | Ctrl+Space |
| Mission Control | F3 or ⌃↑ | F3 or Ctrl+↑ |
| App Exposé | ⌃↓ | Ctrl+↓ |
| Launchpad | F4 | F4 |
| Show Desktop | F11 | F11 |
| Switch apps | ⌘Tab | Ctrl+Tab (desktop app), Ctrl+\` (anywhere) |
| Switch Spaces | ⌃← ⌃→ | Ctrl+← Ctrl+→ |
| Tile left / right | ⌃⌥← ⌃⌥→ | Ctrl+Alt+← Ctrl+Alt+→ |
| New, Close, Quit, Minimize, Hide | ⌘N ⌘W ⌘Q ⌘M ⌘H | Ctrl+N Ctrl+W Ctrl+Q Ctrl+M Ctrl+H |
| Settings | ⌘, | Ctrl+, |
| Force Quit | ⌥⌘⎋ | Ctrl+Alt+Esc |
| Lock Screen | ⌃⌘Q | Ctrl+Alt+Q |
| Screenshot (desktop app) | ⇧⌘3 | Ctrl+Shift+3 |

On Windows with a Chinese, Japanese or Korean input method, Ctrl+Space may switch the input method before YourMac sees it.

In shell mode another set of shortcuts works whichever program is in front, such as Alt+Tab, Alt+Space for Spotlight and a tap of the Windows key for Launchpad. They're listed in [docs/shell-mode.md](docs/shell-mode.md#shortcuts-that-work-everywhere) and in System Settings › Keyboard.

## Limitations

- **Windows build status:** shell mode is tested on every push on GitHub's Windows machines (one screen, no graphics card); [docs/shell-mode.md](docs/shell-mode.md#what-has-been-tested) lists what passes there and what hasn't been tested: real PCs with a graphics card, several screens, Windows 10/11 desktops, sign-in start and a clean install. The rest of the Electron app has been tested on Linux. Start Menu scanning, PowerShell, the Recycle Bin, WMI brightness and drive letters haven't been exercised on Windows. Reports and fixes are very welcome.
- **Browser app, web build:** most sites refuse to load inside an iframe, so in the browser build those sites show a hint and an "Open outside" button. The desktop build uses a real embedded browser and doesn't have this limit.
- **Screenshots** capture YourMac itself, not other Windows programs on top of it.
- **Brightness** controls the built-in panel of laptops through WMI. External monitors are dimmed with an overlay instead.
- **Activity Monitor and About in a browser** can only report what a web page may know: its own memory, core count and storage quota. They say so on screen.
- **Alarms and timers** ring only while YourMac is running.
- **Spell checking is off in the desktop build.** Chromium would download its dictionaries from a Google server, and YourMac makes no calls home.
- **Browser storage:** the web demo keeps everything in your browser's storage (IndexedDB), up to 512 MB. Clearing site data erases it.

## Project layout

```
src/
  system/     state, window manager, settings, virtual filesystem, keyboard, native bridge types
  shell/      menu bar, Dock, windows, desktop, overlays (Spotlight, Mission Control, …)
  apps/       one folder per app, each loaded on demand
  icons/      original app icons drawn as SVG
electron/     main process, preload bridge, path mapping and shell mode (desktop.cjs) for the desktop app
native/helper the Windows helper (Rust): window tracking, global shortcuts, taskbar and reserved space, watchdog
tests/        unit tests (Vitest), end-to-end tests (Playwright) and the Windows shell-mode test (tests/windows)
tools/        generators for the original wallpapers
legacy/       the earlier Blood-language prototype, kept for reference
```

## Development

```bash
npm run typecheck      # TypeScript
npm test               # unit tests
npm run e2e            # end-to-end tests in Chromium (starts or reuses the dev server)
npm run build          # production build in dist/
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

## Name and trademarks

Apple, Mac, macOS, Finder, Spotlight, Mission Control, Launchpad and the other Apple product names are trademarks of Apple Inc., registered in the U.S. and other countries. YourMac is an independent project and is not affiliated with, endorsed by or sponsored by Apple. Feature names are used only to describe what a feature does.

The project name contains "Mac". If you plan to distribute YourMac widely, for example in app stores or with a website, consider a name without an Apple trademark in it.

## License

[MIT](LICENSE). Third-party components keep their own licences:
- Inter and JetBrains Mono fonts: SIL Open Font License 1.1.
- Lucide icons: ISC.
- idb-keyval: Apache 2.0.
- React, zustand and Electron: MIT.
