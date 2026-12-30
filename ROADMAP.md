# Tide · desktop feature map

Target the feel of a recent macOS desktop on Windows 11 x64. Start with the
floating Dock, a compact menu bar and Mission Control. Use original artwork
and Windows fonts. Match interaction timings against a chosen reference Mac
before claiming visual parity. Keep the Start menu, Win+Tab, Snap and the
taskbar available. The user's working windows remain owned by their apps.

This is a design inventory. Each semicolon-separated item is a proposed
individual switch or setting. See FEATURES.md for implementation status and README.md for controls.

| Surface | Controls | How to build it and where it stops |
|---|---|---|
| System | Master pause; restore defaults; start at sign-in; per-monitor profiles; app exclusions; import/export; shortcut editor | User-scoped settings with validation and rollback. Startup only by opt-in. Always keep an exit path. |
| Dock layout | Visibility; bottom/left/right; size; spacing; live magnification; magnification radius; auto-hide; reveal delay; monitor; glass; indicator dots; separators | Top-level tool window in the work area, scale in device-independent pixels, interpolate icon centers from pointer distance. Reserve space only by opt-in via AppBar. |
| Dock apps | Pins; running windows; group by app; drag reorder; launch bounce; attention bounce; badges; recent apps; minimized thumbnails; right-click tasks; drag files to app | Track HWND and AppUserModelID, use app-supplied icons and shortcuts. Badge and task data varies by app. |
| Dock folders | Folder stacks; fan/grid/list; downloads; recycle bin; eject volumes; drop targets | Shell items and supported file operations. Confirm destructive actions in Windows. |
| Workspace overview | Overview; live previews; labels; hover highlight; keyboard navigation; app grouping; show desktop; single-app Exposé; hot corners; swipe up | Enumerate eligible windows on demand. Fit DWM thumbnails into a grid, animate bounds, select with foreground activation. Map a Windows precision touchpad gesture to the overview shortcut through Settings. Protected surfaces may be blank. |
| Spaces | Desktop strip; names; move a window; switch; create; remove; per-space wallpaper; swipe sideways | Use documented IVirtualDesktopManager for membership and supported moves. Hand off management to Task View where public APIs stop. No private COM interfaces. |
| Stage Manager | Side strip; recent groups; stacked previews; hide strip; drag into group; switch group; restore positions; per-display group | Begin with single-window stages. Save placements before user-requested grouping. Recover only matching live windows, never force other apps to hide. |
| Window controls | Traffic lights; left/right alignment; double-click zoom; title spacing; rounded corners; shadows; tabs; full screen; hover tile menu | Custom non-client area on Tide windows. Use DWM attributes on owned HWNDs. Third-party custom title bars and system dialogs stay native. |
| Window management | Halves; quarters; thirds; center; maximize; restore; cascade; keyboard move; send to monitor; edge snapping; layout presets; focus follows pointer | Optional SetWindowPos for consenting windows. Respect minimum sizes, DPI, Snap, integrity levels and user exclusions. |
| Motion | Genie minimize/restore; scale alternative; launch; app switching; overview zoom; stage slide; spring response; speed; reduced motion | Tide 0.3 warps its panel into the dock with GDI scanlines and an alpha surface. Profile on Windows before deciding whether a GPU renderer is warranted. Native minimize from unrelated apps cannot reliably be intercepted. Disable animations on accessibility request. |
| Menu bar | Visibility; active app; active document; app menu; file/edit/view/window/help; auto-hide; display; spacing; color; translucency | Own menus for Tide. Read accessible actions through UI Automation only when requested, with timeouts. Use app-native menus when no reliable actions exist. |
| Status area | Clock; date; calendar; battery; network; input source; audio; media; Bluetooth; tray shortcuts; privacy indicators | Windows status APIs and links to native flyouts. Preserve authentic system security indicators. No scraping or reparenting third-party tray icons. |
| Control Center | Panel; volume; brightness; output devices; Wi-Fi; Bluetooth; focus; night light; power mode; media controls | Core Audio, media sessions, supported monitor APIs and Settings deep links. Indicate unsupported capabilities. |
| Notifications | Center; calendar; grouping; quiet mode; widgets; alerts; sounds | Windows notification access by consent, otherwise open native center. Do not suppress security alerts or retain private messages. |
| Files | Finder-style browser; sidebar; tabs; breadcrumbs; path/status bar; icon/list/column/gallery; cover previews; tags; favorites; smart folders; quick actions; network; trash | Separate browser over Shell and filesystem APIs. Start with Explorer handoff. Keep permissions, OneDrive placeholders, file associations and prompts intact. |
| Quick Look | Space preview; next/previous; text; images; PDFs; video; metadata; open with | Start in Tide's file browser. Bound input sizes and isolate parsers. No silent shell extensions. |
| Search & launcher | Spotlight-style search; apps; files; recent documents; calculator; conversions; commands; Launchpad grid; folders; pages; keyboard navigation | Local index and Start shortcuts. Per-source opt-in, no remote queries by default, no arbitrary command evaluation. |
| Desktop | Wallpaper; dynamic schedule; widgets; desktop icons; labels; grid; sort; stacks by type/date; show drives; drag selection; click wallpaper to reveal | Separate desktop surface and opt-in wallpaper changes with backup. Do not patch Explorer or attach to undocumented desktop windows. |
| Appearance | Light/dark/auto; accents; selection color; icon packs; folder colors; cursor theme; density; blur; transparency; corner radius; shadows; font scale; scrollbars; sounds | Shared theme tokens and local data-only packs. Start within Tide. No Apple assets, system resource replacements or unsigned theme patches. |
| Input | Gesture mapping; hot corners; mouse back/forward; natural scrolling; modifier layout; shortcut hints; app switcher; window cycling; dictionary lookup | RegisterHotKey with collision reporting and user-configured Windows gestures. App-specific input in focused Tide surfaces. Some system gestures are reserved. |
| Accessibility | High contrast; reduced transparency; reduced motion; screen reader labels; text size; keyboard-only navigation; large hit targets | Respect OS preferences before local overrides. Provide UI Automation peers and test with Narrator and keyboard. |
| Compatibility | Fullscreen pause; game exclusions; battery saver; remote desktop; monitor hotplug; mixed DPI; portrait; HDR; touch; high refresh | Recompute on shell/display events. Fall back to opaque static surfaces. Never cover secure desktop, logon, UAC or lock screens. |

## Delivery sequence and acceptance criteria

1. **Switch windows.** Test preview geometry at 1, 2, 9, 25, 50 and 100 windows.
   Verify click, keyboard, cancel, closed windows and minimized windows on Windows.
   A gesture mapped to the same shortcut must behave identically.
2. **Live alongside Windows.** Verify toggles, pause, recovery after forced exit,
   shortcut conflicts, full-screen games, taskbar on each edge, sleep, displays
   at 100/150/200% and Explorer restarts. Shift from refreshes to event-driven
   updates. Scope exclusions before adding automatic window movement.
3. **Refine motion and materials.** Move to DirectComposition, measure with
   PresentMon and Windows Performance Recorder. Compare the same workload
   with Tide off/on on integrated and discrete GPUs. Targets, not results:
   idle CPU under 0.5% of one core, private working set under 100 MiB, no
   continuous idle animation, 95th percentile frame time within 16.7 ms at
   60 Hz or 8.3 ms at 120 Hz. Measure first frame, dropped frames and power.
4. **Organize work.** Add reversible groups, pinning, search, tiling, then the
   file browser and Quick Look. Give each new feature a switch, an explicit
   permission boundary, tests and a native fallback before enabling by default.
5. **Release.** Review FFI layouts and package provenance, test accessibility,
   profile resource leaks, document limitations per Windows build, decide on an
   open-source license, sign releases and publish checksums. No telemetry,
   remote theme code, elevation, process injection, drivers or shell replacement.

Apple-only services such as AirDrop, iCloud, Handoff, iMessage and Touch ID
are outside a Windows theme. Use Windows sharing and Windows Hello through
their native UI where relevant. Never imitate credential prompts.
