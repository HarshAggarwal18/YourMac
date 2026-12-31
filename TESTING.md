# Verification report · Tide 0.6.0

The build host was Linux x86-64. Windows compatibility checks ran in a
dedicated Wine 10 prefix on a 1440 × 900 virtual display with disposable
files and windows. **This release has not run on native Windows.**

## Automated checks

| Check | Result |
|---|---|
| Blood 0.0.28 check and lint | Passed, zero lint findings |
| Blood native tests on Linux | 42 passed, 0 failed, 0 refused |
| Linux build | Passed. The Linux entry point is a platform notice. |
| Windows cross-build | Passed. LLVM-MinGW produced an x64 PE GUI executable. |
| Wine self-check | Exit 20 at DWM thumbnail registration. Window creation, initial drawing setup and visibility passed. Live thumbnails remain unverified. |

Run the suite with `blood test --engine native`. The VM-only engine refuses
tests requiring filesystem effects, even those using the in-memory filesystem.

Coverage includes independent bit toggles, malformed preferences, geometry
for up to 256 cards, negative monitor coordinates, aspect fitting, animation
endpoints on three dock edges, Unicode names, Windows path and filename
rules, tab limits and history, paging, kind and hidden-file filtering, tags,
stars, bounded text previews, shortcut collection, calculator input and
the 29 system-action mappings. Mapping tests check labels and target
formats. They do not launch the system handlers.

## Desktop checks in 0.6

The automated suite adds cases for stage targets, pin ordering in both
directions, fixed Windows key sequences, control geometry and command
gating, unit conversions and four work-area corners.

On the Wine test desktop, dragged a Notepad card into Stage 1, observed a
count of one and recalled the window. Reordered two disposable folder pins,
verified the stored path order, restarted, then checked the new first tooltip.
Typed `2 km to m` and observed 2000 metres. Searched for the recent window
strip switch and enabled it. The strip displayed an icon and title.
Checked the Control Center button layout. These GUI checks were performed
across 0.6 development builds. The Wine prefix used sample files and pins.

Device changes, playback, desktop creation and switching, notification and
clipboard panels, hardware latency, live thumbnails, and Windows shell
behavior require native testing. The fixed shortcut sequence test checks
key order only. Use an isolated Windows 11 VM for the first run.

## Desktop checks in 0.5

- Captured 0.4 and 0.5 with the same desktop geometry. See [measurements](BENCHMARK.md).
- Checked the redesigned dock at rest and zoomed, date tile, menu text, tooltip,
  Control Center, Search from the bar, dock and Ctrl+Alt+Space, and placement
  of a running window between utilities and Downloads.
- Typed `ntpd` and used Ctrl+1 to launch Wine Notepad. Revealed the dock
  over it, opened Overview with the dock button, saw the fallback icon card,
  dismissed it and centered Notepad via Search. Ctrl+Alt+Up did not open
  the overview in this virtual desktop. Verify hotkey conflicts on Windows.
- This pass did not validate native Windows Settings handlers, live previews,
  multi-monitor DPI, touchpad mapping, appbar negotiation, startup behavior,
  Explorer drag-and-drop or long sessions. No independent security review.
- The new tests cover slot mapping, dimensions and preference round trips,
  menu alpha and pin ranking. They do not imply that all 87 checklist items passed.

## Desktop checks in 0.4

The isolated Wine desktop used the included Headlands background and
sample folders. The Windows binary was driven through keyboard and pointer
input. The recording uses a 0.4 development executable in Tide Files mode,
before the dock transparency and Explorer default changed. It shows Wine's fonts,
Notepad and window decorations. Windows 11 will render differently.

- Tested the folder shortcut menu. The initial shell namespace failed in Wine.
  After changing the shortcut to the user profile path, clicking the first
  dock icon opened Wine Explorer at the correct folder in the packaged build.
- Opened Files, changed locations, opened a second tab, dragged the title
  and switched tabs. Opened Search above Files and dismissed it without
  losing the tabs. Opened Control Center and Applications as separate
  popovers. Checked the compact results layout and fixed shadows that
  could obscure client content in Wine.
- Found Notepad by typing `ntpd`, launched Notepad and used the Move
  Window Right command after focusing it. The window moved to the right
  half below the bar. Focus matters. When Files owns focus, external
  layout commands are omitted.
- Checked the Files menu and application title fallback. Wine exposed no
  native menu mirror for the test Notepad. Verify native menu forwarding,
  drag-to-pin from Explorer, reserved space on maximize, taskbar coexistence,
  registration after an Explorer restart, auto-hide and teardown on Windows.
- The new tests exercise title parsing, launcher ranking, grid bounds,
  drive-path validation and updated dock indexing. They cannot establish
  native appearance or input latency.

## Prior motion checks in 0.3

The Blood tests cover lens order and hit areas on three edges, retargeting,
spring position and velocity at equivalent elapsed times, stable ordering of
running windows, shortcut indexing, overview interpolation, effect endpoints
and speed settings. These are math and state tests. They do not measure
display latency or guarantee refresh rates.

Linux GUI checks used the Windows executable under Wine with X11 test input.
The recording uses a controlled desktop, sample files and the default
Natural and Genie settings. Pinned shortcuts and Avoid active window were
turned off for these motion checks. Recording at 60 frames per second can
include repeated frames.

- Hovered across adjacent shortcuts. Opened Files, navigated to Documents,
  minimized, restored and reversed direction during a transition.
- Exercised the bottom, left and right edges. An early restore displayed a
  black silhouette. The revised renderer uses a 32-bit alpha surface and
  uploads the first interactive frame before making the panel visible.
- Switched to Scale and Slide and shrink via the menu, checked open and
  minimize, then returned to Genie. A 13-second bottom-dock capture was
  sampled at 60 Hz and downscaled to 160 × 100 grayscale. None of the 780
  samples crossed the black-frame threshold of 10% of pixels below 10/255.
  This check targets the observed black silhouette only.
- Opened the overview with two Notepad windows and used Tab and Enter.
  The test environment supplied icon cards. DWM still needs a Windows run.

## Prior development checks in 0.2

These earlier checks used a 1280 × 800 display. They have not all been
repeated with 0.3.

| Scenario | Observed in Wine |
|---|---|
| Files | Navigated folders and history, filtered by typing, switched tabs, verified list, icon, column and gallery layouts. A Windows path fix restored ancestors to the drive root. |
| Real temporary files | Copied text across tabs, refused a repeat paste, created a folder, renamed and moved the file. A byte comparison matched the original. |
| Preview and organization | Opened text and PNG previews, switched with arrows, pinned a folder, opened its stack and filtered by red tag. Pins, stars and tags survived relaunch. |
| App access | Opened Notepad from Applications, calculated 5 × 7, opened Control Center. Native links were not individually invoked. |
| Desktop | Checked calendar, resource meters, dock hover labels, auto-hide, hot corner, all three dock positions, Genie minimize on all edges, preference reload, pause, resume and exit. |
| Window control | Opened a two-window fallback overview and used keyboard selection. Moved Notepad to the right half, recalled the original stage and undid the recall. |
| Idle sample | One 30-second development-build sample with Notepad present gave about 0.03% of a single CPU core and 28.9 MiB RSS for Tide.exe. This excludes other Wine processes and GPU costs. It is not a Windows benchmark. |

Wine does not implement the full DWM thumbnail path here. Its window manager
also affected global shortcuts when no Wine window had focus. A shortcut worked
with Notepad focused. These observations cannot establish reliability on
Windows.

## Native Windows release gate

On a disposable Windows 11 x64 desktop, use the source tree from a Visual
Studio developer PowerShell with Blood and the tools in README.md. Run
`./tools/verify-windows.ps1` for build, tests and the API probe. For the
prebuilt archive run `./tools/verify-windows.ps1 -UsePackagedBinary`. The
PowerShell wrapper was not run on the Linux host.

Alternatively run this command after extraction.

```powershell
(Start-Process .\Tide.exe -ArgumentList '--self-check' -Wait -PassThru).ExitCode
```

The diagnostic creates two temporary Tide panels without registering
hotkeys or writing preferences. A return of 0 confirms successful API
calls only. Codes 1–2 mean window setup failed, 11 indicates GDI+ startup
failure, 12–14 indicate panel or visibility errors and 20–22 indicate DWM
registration, source dimensions or property update failure.

Before treating the app as production-ready, complete the following checks.

- Confirm live motion in thumbnails, minimized and protected apps, multiple
  windows from one process, app exits during overview, keyboard-only navigation
  and conflicts with other software. Verify the touchpad mapping on hardware.
- Test multiple monitors at 100%, 150% and 200%, monitor removal, negative
  origins, full-screen games, remote desktop and recovery from sleep.
- Verify individual Settings targets, Start links, Explorer selection,
  properties, hidden folders, long names, redirected folders, offline drives,
  OneDrive placeholders, access denials, shell prompts and large transfers.
- Compare CPU, GPU, memory, handle counts and frame times with the app off
  and on. Exercise repeated open/close and rapid activation cycles. Measure
  real 60 Hz and 120 Hz devices. No high-refresh performance claim is made.
- Review accessibility, FFI boundaries, data retention, image decoding and
  shell handlers. Run security review and signing before public distribution.
