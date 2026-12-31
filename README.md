# Tide 0.6.0

A modular Windows desktop companion written in Blood. This is an **unsigned
experimental build for Windows 11 x64**. Test in a disposable VM before using
it with personal files. Keep Windows security controls enabled.

[Measured comparison](BENCHMARK.md) · [Feature comparison](FEATURES.md) · [Test results and Windows checks](TESTING.md) · [Design inventory](ROADMAP.md)

## Get started

Extract the whole Windows archive, leaving **assets/dock** next to the executable. Run **Tide.exe** as a normal user. No installer
or sign-in is required. Windows Explorer, Start, Snap and the taskbar stay in place.

**Ctrl+Alt+T** opens preferences. Start with the light appearance and
translucent bars on a fresh profile. Existing preferences carry over.
To use the new defaults, choose **Reset switches**. This resets feature
preferences and keeps your pinned paths and tags.

Tide requests a top edge through the Windows appbar API so a maximized
application can use the rest of the workspace. **Desktop and widgets →
Reserve top bar space** controls the request. **Avoid active window**
hides overlays where they would obscure the foreground window. Move to
the dock edge of the working area to reveal it. Windows may manage or
deny reserved space. Pause or quit Tide to release the reservation.

For the look in the demo, right-click **assets/Headlands.png** in Explorer
and choose **Set as desktop background**. For a single visible dock, use
the active name in the top bar → **Windows taskbar settings** → **Taskbar
behaviors** → **Automatically hide the taskbar**. Both changes are optional,
persist in Windows and can be reversed in Personalization. Tide never hides
the Windows taskbar itself.

| Shortcut | Action |
|---|---|
| Ctrl+Alt+T | Menu, switches, presets, pause, reset and quit |
| Ctrl+Alt+Up | Window overview |
| Ctrl+Alt+F | Tide Files |
| Ctrl+Alt+A | Applications |
| Ctrl+Alt+Space | Local search and calculator |
| Ctrl+Alt+C | Control Center |
| Ctrl+Alt+W | Layouts and stage groups for the active window |

Click the **three vertical bars** at top left or right-click the menu bar for the same menu. If the primary
shortcut is already registered, the app reports the conflict and exits.
Other busy shortcuts leave their corresponding menu actions available.

On supported Windows precision touchpads, go to **Settings → Bluetooth &
devices → Touchpad → Advanced gestures**. Record Ctrl+Alt+Up as the custom
upward swipe. Save the old assignment first. This is a Windows shortcut
mapping, so Windows owns gesture recognition and restoration.

## Windows Explorer integration

Click the first dock icon to open your user folder in Windows Explorer.
Right-click for locations, both file browsers and taskbar settings.
Shift-click or press **Ctrl+Alt+F** for Tide Files when enabled. If you
minimized Tide Files, the next click restores it.

**Desktop and widgets → Open folders in Windows Explorer** is on by default.
It applies to the dock, Pictures, Downloads, pinned folders, the Go menu
and folder results in Search. Turn it off with Tide Files enabled to use
the optional browser. This setting only affects Tide.

## New in 0.6

- Press **Ctrl+Alt+Space** and type **toggle** to find the 30 main switches.
  Choose a result to change it. **Ctrl+Alt+T → Search settings** opens the
  same list when Search is enabled. The original menu stays available.
- In Overview, drag an external window onto Stage 1, 2 or 3. Drop it onto
  the same stage again to remove it. Click a populated stage to recall it.
  Stages are session-only. The optional recent window strip requests DWM
  previews with a title and icon fallback. Disable live previews for icons.
- Drag a pinned path onto another pin to reorder. To unpin, drag well
  outside the dock and confirm **Remove pin**. This does not delete files.
  Running and built-in icons have fixed positions.
- Control Center has Previous, Play / Pause, Next, Mute and volume buttons.
  These send Windows app commands. Your media player must support them.
- Use the **Windows** menu for Task View or previous, next and new desktop.
  Search also contains these commands, Notification Center, Clipboard
  history and Windows Quick Settings. They send fixed Windows shortcuts.
  Release modifier keys before activation. Windows manages the data.
  Disable Control Center to disable these commands.
- **More hot corners** adds Search at bottom right, Applications at bottom
  left and Control Center at top right. They start disabled. The existing
  upper-left Overview switch remains under Status, motion and shortcuts.
  Corners refer to the work area, which can exclude the taskbar.
- Type conversions like `2 km to m`, `72 f to c` or `3 gib to mib`.
  Units are mm, cm, m, km, in, ft, yd, mi, g, kg, oz, lb, s, min, h, day,
  mb, gb, tb, mib, gib, tib, c and f. Use spaces around each term.
- Tide Files now distinguishes ordinary folders from the file browser icon.

## Changes in 0.5

The dock has up to 13 built-in shortcuts, including Window Overview,
Task Manager and Windows Settings. The calendar shows today’s date.
Downloads and the Recycle Bin stay at the end when all built-in icons fit.
The dock adjusts to the available space. **Overview and appearance →
Large icons** increases spacing from 48 to 60 px at 96 DPI.

Under **Desktop and widgets**, turn off **Frame Windows icons** for the
original Windows icons. **Sound and network shortcuts** adds two links
to Windows Settings when Control Center is enabled. These are shortcuts,
independent of actual volume and connection state. Turn off **Translucent
bars** for an opaque menu bar and dock.

Search suggests dock pins first on an empty query. Press **Ctrl+1** through
**Ctrl+7** to activate the corresponding visible result. Check the name
before activating a pinned shortcut. Disable **Pinned shortcuts** to hide
pins from both Search and the dock.

## Active desktop

The top bar identifies the foreground application from its title. For an
accessible standard Windows menu, Tide reads top-level labels and simple
commands and passes your selection back to the owner. Nested, dynamic,
owner-drawn and elevated menus can be unavailable. Use the original menu
in those applications. The **File**, **View**, **Go** and **Windows**
fallback menus provide Tide navigation and layouts. Disable the menu bridge
under **Desktop and widgets → Active app menus**.

Search, Applications and Control Center open over Files. Escape dismisses
them and leaves Files in place. Search keeps Start shortcuts in memory
for up to one minute. F5 refreshes the list. Type an abbreviation such as
`ntpd`, use arrows and Enter to launch or switch, and press Ctrl+K for
item actions. With an external window focused, search for `move window`
to tile it or `undo window` to restore the most recent layout. Control
Center also opens Windows settings. Device state remains under Windows control.

## Motion

Move across the dock to magnify neighboring icons. The dock keeps its order
as focus changes. The first four icons open **Folders**, **Applications**,
**Search** and **Control Center** when all four features are enabled.
Minimize Files with the yellow button. Select its icon again to return to
the same folder. Select it during motion to reverse direction. The Genie effect applies to Files. Search and system popovers open directly.

Open **Ctrl+Alt+T → Animation speed and effect**. Quick, Natural and Relaxed
control the speed of the dock, overview and panel transitions. Genie, Scale
and Slide and shrink apply to Files. Natural and Genie are the defaults.

| Menu | What to change |
|---|---|
| Desktop and widgets | Extra magnification, Tide shortcuts in dock, click active window to minimize |
| Dock and menu bar | Magnify on hover |
| Overview and appearance | Overview animation, live previews and titles |
| Status, motion and shortcuts | Smooth dock zoom, Animate Tide panels, auto-hide |
| Presets | Low motion turns off zoom, animated transitions and live previews |

Clicking an active running window's dock icon requests native minimize.
Click again to restore it. Other applications keep their own window controls
and Windows animations. The animated overview moves from each window's
bounds toward a grid and returns on exit. Minimized windows use a synthetic
origin. The overview uses live DWM previews when Windows grants access.

## Desktop and windows

- Select a window in Overview with a click or Tab/arrows and Enter. Esc
  cancels. Hover the dock for a preview. Shift-click a running icon to show
  windows of the same process. Protected, minimized or unsupported previews
  may be blank, stale or represented by an icon.
- Right-click a running icon for halves, quarters, thirds, center, maximize,
  minimize, restore, tile all and undo. **Tile all** moves the eligible windows
  to the current work area. Test with disposable windows first.
- Select **Include in stage 1**, 2 or 3 on each member window. This records
  its placement. Recall that stage from the same menu to bring the members
  forward. Toggle membership off and on to recapture a placement. Stages
  and the most recent undo record are session-only. Unrelated windows stay
  open. Restoring a minimized or maximized window depends on the target app.
- Under **Desktop and widgets**, choose the bottom, left or right dock,
  accent, translucent bars, active display tracking, hover previews and
  date widgets. Click the time for the calendar and resource meters. Click
  the panel again to dismiss. The top-left hot corner and auto-hide are
  optional. Move to the work-area edge to reveal a hidden dock.
- **Presets** replace the main switch set. Desktop placement and accents
  are separate. **Reset switches** restores both sets and keeps pins and tags.

## Files

Press **Ctrl+Alt+F** to open Tide Files. Drag the title to move Files. Use the sidebar to change locations or open Drives. The three-dot menu opens More.
Single-click to select and double-click or press Enter to open. The red
button closes the panel, yellow minimizes it with the selected effect,
and green toggles its size. Alt+F4 closes the Files panel. The toolbar offers
List, Icons, Columns and Gallery. Columns shows ancestors, the current
folder and the selected item's details or children. Gallery shows one
preview above a strip of items.

| Action | Control |
|---|---|
| Narrow results | Type, then Backspace to edit. Esc clears the filter. |
| Parent / history | Backspace with no filter, or the back/forward buttons |
| New / cycle / close tab | Ctrl+T / Ctrl+Tab / Ctrl+W. Up to eight locations. |
| Preview | Space with no filter. Arrows browse. Esc dismisses. |
| Refresh / change view | F5 / Ctrl+1 through Ctrl+4 for List, Icons, Columns, Gallery |
| Make folder / rename | Ctrl+N / F2. Ctrl+A clears the name, Enter saves. |
| Copy file / cut / paste | Ctrl+C / Ctrl+X / Ctrl+V within Tide Files |
| Tags, stars, pins, sorting, hidden files | More or right-click the item |
| Properties, reveal or open folder in Explorer | More |

Copy and move use Windows APIs and refuse occupied destinations. Copying a
whole folder, deletion, permissions management, drag-and-drop and bulk
operations remain in Explorer. **Cut** does not move anything until Paste.
A move or rename changes the actual filesystem and has no Tide undo.
Tags, stars and pins are local path references. Reapply them after moves
or renames. Stars and color filters apply within the current directory.

Drag drive-based files or folders from Explorer onto the dock or use **Pin to dock** for up to eight items. Dropping pins a path and never executes the item. **Desktop and widgets → Everyday dock shortcuts** controls the built-in utility icons. In Tide Files mode, pinned folders open a stack of
up to 18 visible entries and links to both browsers. Use **Remove pin** in
Tide's main menu to remove an unavailable item. Open only trusted items.
Windows can run an executable, shortcut or script when you open it.

Quick Look supports folder listings, a bounded UTF-8 text excerpt and common
images through Windows GDI+. Text input is limited to 256 KiB and the excerpt
to 4096 bytes. Image input is limited to 16 MiB with a 32-megapixel check
after opening. Preview decoding runs in the app. Disable image previews for
untrusted files. Gallery reads the selected preview as you browse.

## Search and system actions

Search matches running titles, Windows Start menu shortcuts, system actions
and the current Files folder. It supports single calculations such as
`125 * 8`. Matching folds ASCII case. It does not recursively index drives.
Applications reads user and common Start menu Programs folders with limits
of 128 directories and 4096 entries, plus selected Windows utilities.

Control Center links to native Windows settings and tools. These links depend
on Windows version, policy and installed handlers. Windows controls actual
device and security changes. The screenshot action invokes Windows' clipping UI.

## Privacy and recovery

Tide has no telemetry, bundled server, automatic startup, system patching,
process injection or background service. It reads titles and directory entries
to draw the UI. DWM previews are live compositor surfaces. Tide does not
write screenshots. Titles, filenames and images can appear while sharing a
screen. Windows can access the network for a shortcut, icon, cloud file,
mapped drive or native service. This is not a security audit.

Use **Pause Tide** and Ctrl+Alt+T to resume. **Quit Tide** removes the
overlays. If necessary, end Tide.exe in Task Manager. Window layout changes
and file operations persist. Quit and delete the executable to uninstall.
These optional files in `%LOCALAPPDATA%` contain switches and local paths.

- `Tide-preferences-v2.txt` stores main switches. A legacy v1 file is read
  on first use when v2 is missing.
- `Tide-desktop.txt` stores extra switches, dock edge, motion settings and accent.
- `Tide-favorites.json` contains starred, pinned and tagged paths in plain text.

Remove those files and any old `Tide-preferences-v1.txt` while the app is
closed for a clean start. Tide does not change your Windows gesture assignments.

## Build

Use [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28).
Native Windows builds require an x64 Visual Studio developer PowerShell,
MSVC C++ tools, Windows SDK, Clang 16+ and lld-link. Run
`./tools/verify-windows.ps1` or see [TESTING.md](TESTING.md). Blood's Windows
backend is experimental.

Rebuild the bundled PNGs with Python 3 and Inkscape using `python tools/icons.py`.

On Linux, run `blood check`, `blood lint`, `blood test --engine native` and
`blood build`. The host executable reports that Windows is required. For
a Windows GUI binary, put LLVM-MinGW UCRT 20261215 on PATH before system
Clang and run `bash tools/cross-build.sh`. This compiles Windows LLVM IR
and bridges the MSVC stack-probe and floating-point symbols at link time.

This repository is local and unpublished. Choose a license before distributing
it as open source. No Apple artwork or fonts are bundled.
