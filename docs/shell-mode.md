# YourMac as your Windows desktop (shell mode)

In the Windows app, YourMac can be your whole desktop instead of one
full-screen window. This page explains what that changes on Windows, how to
get back, and what has and has not been tested.

## What changes

When you turn it on, YourMac restarts and:

- **Hides the Windows taskbar.** It comes back when you quit YourMac, when
  you turn shell mode off, when YourMac crashes or is killed, and when you
  uninstall it.
- **Reserves space for the menu bar and the Dock** on every screen, the way
  the taskbar does. Maximized Windows programs fit between them.
- **Gives each YourMac app its own window.** Finder, Notes, Terminal and the
  others are real windows that you can move between screens.
- **Treats your Windows programs as apps.** Chrome, Word or Notepad get a Dock
  icon with a running dot, appear in the app switcher and Mission Control
  (with live previews), and the menu bar shows the program in front. Clicking
  its Dock icon brings it forward, or minimizes it if it is already in
  front; right-click lists its windows and offers Keep in Dock, Hide and
  Quit.
- **Takes some keyboard shortcuts system-wide** (below), whichever program is
  in front.

It does **not** replace Windows Explorer as the shell, install a driver or
service, or change system files. Explorer keeps running underneath.

## Turning it on and off

- The Windows app asks once, the first time it starts. Nothing changes until
  you choose **Use as Desktop**.
- Later: **System Settings › Desktop & Dock › YourMac as your desktop**.
- The same place turns it off. YourMac restarts as one window and the taskbar
  comes back.
- **Open YourMac when you sign in** adds a per-user startup entry named
  "YourMac" (Settings › Apps › Startup in Windows shows it). It is offered in
  the installed app only, because the portable zip has no uninstaller to
  remove the entry again.

## Shortcuts that work everywhere

| Action | Keys |
| --- | --- |
| Switch apps (hold Alt, press Tab) | Alt+Tab |
| Switch apps backwards | Alt+Shift+Tab |
| Next window of the same app | Alt + the key above Tab |
| Spotlight | Alt+Space, Win+S or the Copilot key |
| Launchpad | Win (tap) or Ctrl+Esc |
| Mission Control | Win+Tab |
| Show Desktop | Win+D or Win+M |
| Control Center | Win+A |
| Notification Center | Win+N |
| Force Quit | Alt+Win+Esc |
| Lock screen (the Windows lock screen) | Ctrl + left Alt + Q |
| Screenshot: screen / area / window | Alt+Shift+3 / 4 / 5 |
| **Emergency exit to plain Windows** | **Ctrl+Alt+Shift+Backspace** (either Alt) |

Windows keeps **Ctrl+Alt+Del** and **Win+L** for itself; no program can take
them. When you come back from them, YourMac is still in front. Ctrl+Tab and
Ctrl+Space are left to programs (browser tabs, input methods). Right Alt is
left alone where it types characters (AltGr).

Inside YourMac's own windows the Mac-style shortcuts in the README's
[Keyboard on a PC](../README.md#keyboard-on-a-pc) table still apply.

## Getting back to plain Windows

In order of preference:

1. System Settings › Desktop & Dock: turn shell mode off. YourMac restarts
   as one full-screen window; Shut Down in the menu at the far left of its menu bar then quits YourMac.
   (In shell mode, Shut Down, Restart, Log Out and Lock Screen in that
   menu are the real Windows actions.)
2. **Ctrl+Alt+Shift+Backspace**: restores Windows and closes YourMac at once.
3. If YourMac crashes or is ended from Task Manager, a small watchdog process
   restores the taskbar and the reserved space by itself.
4. From a command prompt: `"%LOCALAPPDATA%\Programs\YourMac\resources\native\yourmac-helper.exe" --restore`.
   The uninstaller runs the same command.
5. Start YourMac with `--classic` to skip shell mode for one run.

YourMac writes what it changed to `%LOCALAPPDATA%\YourMac\shell-state.json`
before changing it, so every one of these paths knows what to put back. That
includes the Windows settings it changes for the Mac look (light or dark mode,
the Snap pop-up and snap bar, title bar Shake, the accent colour on title
bars): each is put back only if it still has the value YourMac wrote, so a
change you made yourself in Windows Settings in the meantime is kept, and is
not written again if YourMac's helper restarts after a crash. Windows' light or
dark mode is only changed once you have picked Light or Dark in YourMac's
Appearance, never while it is on Auto or still on its default.

YourMac never restarts Explorer, and it puts your values back when you sign
out. Explorer may read the Snap, snap bar, Shake and title-bar accent values
only when it starts (not yet verified on a real Windows 11 machine); if so,
those changes do not show while YourMac runs.

The Mac-style corners and border of other apps' windows are set on each
window, not in Windows' settings, so they are not in that file. They are reset
when you turn them off and on every way of leaving except a crash: after a
crash they stay on the windows that were already open until you close those
windows (the traffic-light buttons go with the crashed helper at once). While
YourMac keeps running with corners and borders on, its restarted helper takes
those windows over and resets them normally later.

## What has been tested

Shell mode is new. It has been tested only on GitHub's Windows machines
(`windows-latest`: Windows Server, one 1024×768 screen, no graphics card),
by `tests/windows/shell-e2e.cjs`, which presses real keys, clicks with the
real mouse pointer and reads Windows' own state independently of YourMac.
Each run's results and screenshots are attached to it on GitHub.

**Passing there (all 18 checks):**

- The menu bar, Dock, desktop and overlay windows sit where they belong,
  with the bars in Windows' always-on-top band.
- The menu bar and the Dock reserve space (the work area shrinks by 24 px
  at the top and 71 px, the Dock's height, at the bottom) and the taskbar
  is hidden.
- Finder opens from the Dock as its own window; minimize and restore go
  through Windows.
- Notepad is tracked: it gets a Dock icon with a running dot, clicking it
  brings Notepad forward from Finder (three times in a row in each run) and
  the menu bar shows it, and clicking it again minimizes and restores it.
- With Notepad in front: Alt+Space opens Spotlight and Esc closes it and
  puts Notepad back in front; Win+Tab opens Mission Control with live
  previews of the Finder window and Notepad; a tap of the Windows key opens
  Launchpad and not the Start menu (the test samples the foreground window
  every 15 ms to catch it flashing open).
- Alt+Tab opens YourMac's switcher with Notepad, Finder and the Windows
  Terminal in it, and switches both ways.
- Win+D minimizes Notepad and brings it back.
- Ctrl+Alt+Shift+Backspace closes YourMac and puts the taskbar and work area
  back exactly as they were.
- Ending YourMac with `taskkill /F /T`: the watchdog restored the taskbar
  and work area in 0.4 to 0.55 seconds.
- At rest: YourMac under 1% CPU (0.1 to 0.7% across runs) and 400 to
  515 MB of memory (a development build, drawn without a graphics card);
  the helper 0% CPU and about 20 MB.

**Not tested yet:** a real PC with a graphics card, Windows 10 and 11
desktops, two or more screens and mixed scaling, real Chrome or Word,
notifications, UAC prompts, returning from Win+L, starting at sign-in after
a reboot, and installing and uninstalling on a clean machine.
