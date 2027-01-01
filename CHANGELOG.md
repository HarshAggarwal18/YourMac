# Changelog

All notable changes to YourMac. Versions follow [Semantic Versioning](https://semver.org/).

## 2.1.0 — 2027-01-01

- **Shell mode (Windows):** YourMac can be your whole desktop instead of one full-screen window. It hides the taskbar, reserves space for the menu bar and Dock on every screen, gives each YourMac app its own window, and treats Windows programs as apps: Dock icon with a running dot, app switcher, Mission Control previews, Hide and Quit. Offered on first start; nothing changes until you accept. See [docs/shell-mode.md](docs/shell-mode.md).
- **Native helper** (`native/helper`, Rust): tracks Windows programs' windows, runs the global shortcuts (Alt+Tab, the Windows key, Alt+Space and others), manages the taskbar and reserved space, and restores Windows if YourMac crashes or is killed. Emergency exit: Ctrl+Alt+Shift+Backspace.
- Open YourMac when you sign in (installed app only), per-user installer without administrator rights, and an uninstaller that restores the taskbar and removes the startup entry.
- Windows end-to-end test on GitHub's Windows machines, with screenshots on each run.
- [docs/code-signing.md](docs/code-signing.md): the options for signing the Windows files.

## 2.0.0 — 2026-12-31

A complete rebuild that replaces the Tide overlay of 1.0.0: a Mac-style desktop environment that runs full screen on Windows, on Linux and in a browser.

- Desktop shell: menu bar, Dock, windows with snapping and tiling, Spaces, Mission Control, Launchpad, Spotlight, Control Center, Notification Center, app switcher, hot corners and lock screen.
- Apps: Finder, Terminal, Text Editor, Preview, Notes, Calendar, Reminders, Music, Camera, Clock, Browser, Calculator, Activity Monitor, System Settings and About This Mac.
- Themes: Light/Dark/Auto, accent colours, colour themes for the whole desktop, Wallpaper and Custom themes, tint strength and icon styles.
- Desktop build (Electron): real files, Start Menu programs, PowerShell in Terminal, real processes and an embedded browser.

Full notes: [docs/releases/v2.0.0.md](docs/releases/v2.0.0.md).
