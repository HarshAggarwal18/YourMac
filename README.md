# YourMac

A Mac-style desktop environment that runs full screen on a Windows PC, or in any modern browser.

It isn't a Windows theme. YourMac draws the whole desktop itself and has its own window manager, Dock, menu bar, Spotlight, Mission Control and apps. On Windows it runs as a full-screen app, so you work inside it rather than on top of the Windows shell. It works with your real files, opens your installed Windows programs and uses PowerShell for the Terminal.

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

- Windows programs you open from YourMac still appear in their own Windows-style windows above YourMac. YourMac can launch them, but it can't redraw or manage them.
- Electron adds about 100 MB to the download and a few hundred MB of memory. In return you get one shared codebase with the web demo and a mature, sandboxed browser engine.
- Some keys belong to Windows and can't be captured by any app: Ctrl+Alt+Del, the Windows key and Alt+Tab.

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

The Windows files aren't code-signed, so SmartScreen will warn the first time. Choose **More info › Run anyway**. Each release also has `SHA256SUMS.txt` with the files' checksums.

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

Start with `--kiosk` to stop other windows from coming in front. CI builds the Windows installer for every push to `main` and every pull request. Publishing a GitHub release builds all the downloads and attaches them to it.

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

## Limitations

- **Windows build status:** the Electron shell has been run and tested on Linux (files, Terminal, processes, file streaming). It hasn't yet been run on a real Windows machine. The Windows-only parts haven't been exercised: Start Menu scanning, PowerShell, the Recycle Bin, WMI brightness and drive letters. Reports and fixes are very welcome.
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
electron/     main process, preload bridge and path mapping for the desktop app
tests/        unit tests (Vitest) and end-to-end tests (Playwright)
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
