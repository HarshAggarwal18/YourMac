# Tide

A Windows x64 desktop overlay written in Blood. This first prototype explores
a macOS-style window overview, a dock and a menu bar. [The feature map](ROADMAP.md)
covers the longer-term design, individual switches, platform constraints and test plan.

## Try it

This build is unsigned and experimental. Use a Windows 11 x64 test VM or a
spare non-admin account first. Review the source and build it locally if
preferred. No installer, elevation or startup entry is required. Leave Windows
security controls enabled.

1. Run Tide.exe. On the primary display, look for a menu bar and a bottom dock.
   **Avoid active window** hides each panel that overlaps the foreground window
   by default. A maximized app can hide both. Use **Ctrl+Alt+T** for settings
   even if all panels are hidden.
2. Open several apps. Press **Ctrl+Alt+Up** or choose **Overview** in the bar.
   Select a window by clicking it or using Tab and Enter. Arrow keys cycle
   through the same list. Esc or clicking the background cancels. A second
   press of the shortcut also dismisses the overview.
3. To try swipe-up on a compatible precision touchpad, open Windows Settings →
   Bluetooth & devices → Touchpad → Advanced gestures. Set the three-finger
   or four-finger upward swipe to a custom shortcut and record Ctrl+Alt+Up.
   This replaces that gesture's previous assignment. Record the old setting
   first and restore it there when done. Tide does not install a gesture driver.
4. Click the folder to open This PC in Explorer, or an app icon to activate
   its window. The optional left strip follows window Z order. The dock and
   strip show only as many entries as fit. Use the overview for the rest.
5. Click Tide, right-click a panel or press **Ctrl+Alt+T**. Each menu choice
   toggles independently. Child options retain their values while a parent
   panel is off. Use **Pause Tide** to hide everything, then Ctrl+Alt+T to
   resume. **Reset to defaults** resets preferences. **Quit Tide** closes it.

If the settings shortcut belongs to another app, Tide reports the conflict
and exits. If the overview shortcut is busy, use the menu. In an emergency,
end Tide.exe in Task Manager. To remove the prototype, quit, delete the
executable and optionally delete `%LOCALAPPDATA%\Tide-preferences-v1.txt`.
That local text file holds only the decimal switch mask. Delete it while
Tide is closed to recover defaults. No changes are made to Explorer or to
the system theme.

## What works in the prototype

| Surface | Switches and behavior |
|---|---|
| Dock | Show, enlarge hovered icon, running indicators, large icons. Folder shortcut plus one icon per eligible window. |
| Bar | Show, 24-hour clock, active window title. Click the title area for settings. |
| Overview | Show, DWM previews, window titles, 200 ms preview zoom. Fits up to 256 titled, visible, non-cloaked task windows. |
| Side strip | Show recent windows as individual icons. No grouping yet. |
| Appearance and compatibility | Light palette, hide for exact primary full-screen bounds, avoid foreground window, pause all. |

The preview switch asks Desktop Window Manager to composite thumbnails directly.
Tide does not save screenshots, log titles, use the network, install hooks or
inject code. Window titles and previews can expose private content on a shared
screen. Disable both title options and previews before sharing. Fallback icons
can still show an initial. Minimized or restricted windows can show stale or
blank content. Foreground activation is subject to Windows policy.

This is a primary-display prototype with system DPI and a 1.5-second refresh
timer. The overview takes a snapshot of the window list when opened. App icons
fall back to colored initials. The default taskbar stays in place. Turning off
overlap avoidance can cover native controls. The UI uses Win32 drawing and
native context menus. No custom file browser, Genie warp, full Stage Manager,
per-monitor support or global reskin is included yet.

## Build and verify

Use [Blood 0.0.28](https://github.com/anomalyco/blood/releases/tag/v0.0.28).
The Windows target is experimental. For a native build use an x64 Visual Studio
developer prompt with the Windows SDK, MSVC C++ build tools, Clang 16+ and lld-link.

```powershell
blood check
blood test --engine native
blood lint
blood build -o Tide.exe
```

On Linux, the same tests exercise the portable logic. A plain host build prints
a platform notice. For the cross-built GUI executable put LLVM-MinGW UCRT
(20261215 x86_64 Linux distribution) first on PATH, then run
`bash tools/cross-build.sh`. The script compiles Blood's Windows LLVM IR
and supplies a small linker bridge for the MSVC stack probe and floating-point
marker. There are no third-party runtime packages to install with Tide.

The Linux checks cover preference decoding, flags, window overlap, Unicode
initials, overview layout, aspect fitting and motion endpoints. Wine 10 smoke
tests covered startup, a two-window fallback overview, keyboard navigation,
menu actions, pause, settings persistence and exit. Wine's DWM implementation
did not provide live thumbnails. Native Windows rendering, activation,
gesture behavior, accessibility, CPU/GPU cost and security still need validation.

Before public distribution, select a license, review the Win64 FFI and run the
Windows acceptance checks in ROADMAP.md. The project is local and unpublished.
