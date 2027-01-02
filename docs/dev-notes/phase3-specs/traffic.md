# traffic

## Summary
Recommendation: YourMac's Rust helper draws the traffic lights itself, in one small window per app window. Each window sits on top of that app's own Windows buttons, in the same top-right spot. It is not owned by the app window, is drawn with per-pixel alpha, never takes focus, and follows the app window by listening to system window events. The app's own buttons stay at the top right in every target app. Chromium's source says so directly ("On Windows, the caption buttons are always on the right"). Moving the lights to the left would cover tabs, the app icon and menus, or Office's toolbar. The Windhawk Caption Buttons Customizer README confirms this: it leaves Notepad, Windows Terminal and File Explorer alone by default because their tabs overlap left-side buttons.

How the exact button positions are found, locale-independently: send the window a hit-test message and map which points answer min / max / close. Chrome, Edge, Brave and VS Code (Electron) all answer it this way. File Explorer answers through its title-bar child window. Classic Win32 windows also report the rectangles directly (WM_GETTITLEBARINFOEX), and the DWM caption-button-bounds attribute works for them.

- That DWM attribute is wrong for Chromium and Electron at high DPI.
- UI Automation should not be used on Chromium: it switches on the browser's accessibility machinery.
- Office is expected to answer the hit-test too, but this must be checked on the device.

Covering Windows' glyphs: the overlay paints a solid patch over the whole Windows button area. Its colour comes from the title bar pixels just left of the buttons, re-read on focus, theme and size changes. Three anti-aliased circles are drawn on it, grey when the app window is inactive, with symbols when the pointer is anywhere over the group. Drawing circles on top of the Windows glyphs without a patch is rejected.

Clicks post the same system commands the real buttons send (close, minimize, maximize/restore). The existing Genie already plays on any outside minimize. Windows of apps running as administrator are skipped, because Windows blocks these messages to them.

Z-order: after every reorder or focus event, the overlay is placed directly above its app window, plus a 2-second check. Making the app window the overlay's owner was rejected: owner links across processes silently join the two threads' input queues, so a hung or busy app could freeze YourMac and the reverse.

The Windhawk Caption Buttons Customizer (MIT) is not recommended by default:
- It runs inside dwm.exe, which Windhawk blocks by default.
- It hooks undocumented uDWM functions and was tested on one Windows build only.
- The original glyphs only come back after dwm.exe restarts.
- It cannot change Chrome, Edge or Office.
- It does not grey the circles for inactive windows, and it shows symbols per button rather than on group hover.

A user button pack (PNG per button and state, with fallbacks) answers the request for adding your own icons.

Limits that cannot be removed: right side only, a possible one-frame glimpse of the Windows buttons during drags and activation, Windows buttons in DWM thumbnails, and no Snap Layouts flyout on hovering the green button.

## Spec
SCOPE AND SOURCES
Read locally:
- /home/user/ramensoftware/windhawk-mods at commit 26109b4f
- /home/user/ramensoftware/windhawk at commit 929b711c
- the windows crate 0.101.0 at /root/.cargo/registry/src/index.crates.io-1949cf8c6b5b557f/windows-0.101.0
- /home/user/YourMac, read only

Fetched on 2027-01-01 from the main branches on raw.githubusercontent.com or by git clone. Copies are in /tmp/claude-0/s/878972216675/scratchpad/p3research/ in the folders chromium, electron, vscode, powertoys, msdocs, clones/wt and lic.

"file:N" means a line in that file. Chromium file names are given without the directory chrome/browser/ui/views/frame/.

=====================================================================
A. WHERE THE BUTTONS GO, AND HOW TO GET THEIR EXACT RECTANGLES FROM ANOTHER PROCESS
=====================================================================

VERDICT: replace Windows' buttons in place, at the top right. Do not move them to the left.

Evidence:
- Chromium says: "On Windows, the caption buttons are always on the right" (windows_caption_button.cc:77). The buttons are laid out "at the trailing end" (browser_caption_button_container_win.cc:72-73).
- The Caption Buttons Customizer leaves notepad.exe, taskmgr.exe and WindowsTerminal.exe, plus the CabinetWClass class, on the default layout by default, "because their tabs overlap buttons on the left" (caption-buttons-customizer.wh.cpp:155, :272, :275).
  - File Explorer needs the tab bar cut out, plus another mod or a 145 px shift of the tab bar, before left-side buttons work (:119).
  - "Apps that draw their own title bar (Office apps, Chrome, Edge and others) cannot be changed by this mod" (:154).
- VS Code puts its app icon and menu bar at the left of its custom title bar (src/vs/workbench/electron-browser/parts/titlebar/titlebarPart.ts:168-175).
- Only code running inside each app can make room on the left. That is excluded here.

---------------------------------------------------------------------
1) Chrome, Edge and Brave (class Chrome_WidgetWin_1)
---------------------------------------------------------------------
- The buttons are drawn by Chromium itself, not by Windows.
- Size: 45 DIP wide plus 1 DIP spacing, 29 DIP tall when restored (chrome/browser/ui/frame/window_frame_util.h:18-20). When maximized the height is min(29, tab strip height − 2) (windows_caption_button.cc:58-73).
- Hit-test (WM_NCHITTEST): BrowserFrameViewWin::NonClientHitTest (browser_frame_view_win.cc:254, :320) calls BrowserCaptionButtonContainer::NonClientHitTest (browser_caption_button_container_win.cc:93-136). That returns HTMINBUTTON, HTMAXBUTTON (also for Restore) or HTCLOSE for normal browser windows.
  - Exception: installed web apps with Window Controls Overlay return HTCLIENT for min and close on Windows 11, and HTMAXBUTTON only for max.
- DWM caption-button bounds (DWMWA_CAPTION_BUTTON_BOUNDS = 5, windows crate Graphics/Dwm/mod.rs:236):
  - Chrome reads it only to keep the resize cursor off the buttons (browser_frame_view_win.cc:336-339).
  - Chromium's own sizes "are for 1x device scale and don't match Windows button sizes at hidpi" (windows_caption_button.cc:61).
  - frosted-window-blur.wh.cpp:1137-1142 (MIT): apps with their own title bar "report hidden or wrong DWM caption button bounds, but they answer WM_NCHITTEST with HTMINBUTTON/HTMAXBUTTON/HTCLOSE".
  - Do not use the DWM bounds for geometry here.
- UI Automation:
  - Names come from IDS_APP_ACCNAME_MINIMIZE, _MAXIMIZE, _RESTORE and _CLOSE (browser_caption_button_container_win.cc:52, :58, :64, :71). In English they are "Close", "Minimize", "Maximize", "Restore" (ui/strings/ui_strings.grd:553-564). They are translated, so they change with the display language.
  - The buttons are views::Button with the name set (windows_caption_button.cc:42).
  - AutomationId: could not verify.
  - Do not use UIA on Chromium. UIA clients switch on AXMode kNativeAPIs|kWebContents (content/browser/accessibility/browser_accessibility_state_impl_win.cc:49-56), which makes the browser run its accessibility machinery.
- Edge and Brave: same upstream code expected. Unverified on the device.

---------------------------------------------------------------------
2) VS Code (Code.exe, Electron)
---------------------------------------------------------------------
- Default settings: custom title bar plus window.controlsStyle "native" (src/vs/workbench/electron-browser/desktop.contribution.ts:249-256). This gives the Electron titleBarOverlay (src/vs/platform/windows/electron-main/windows.ts:309-326; src/vs/platform/window/common/window.ts:488-505).
- Electron's buttons use the same accessible names (shell/browser/ui/views/win_caption_button_container.cc:56-74).
- Hit-test returns HTMINBUTTON, HTMAXBUTTON (for max and restore) or HTCLOSE (win_caption_button_container.cc:93-108; win_frame_view.cc:79-95).
- Electron also reads the DWM bounds only to suppress the resize cursor (win_frame_view.cc:101-104).
- With controlsStyle "custom", VS Code draws HTML divs (.window-icon.window-minimize and similar) with no aria labels (titlebarPart.ts:177-205). No hit-test codes are expected there. Unverified; treat it as unsupported.

---------------------------------------------------------------------
3) Word, Excel, PowerPoint (OpusApp, XLMAIN, PPTFrameClass)
---------------------------------------------------------------------
- Office draws its own title bar (caption-buttons-customizer.wh.cpp:154; titlebar-for-everyone.wh.cpp header lists winword, excel and powerpnt).
- Microsoft's guidance for custom title bars is to return HTMAXBUTTON for max/restore so Snap Layouts work (MicrosoftDocs windows-dev-docs hub/apps/desktop/modernize/ui/apply-snap-layout-menu.md:23-50).
- Winstant runs outside the apps and claims its minimize-button detection (hit-test HTMINBUTTON, then DWM geometry as fallback) works with Office (winstant.wh.cpp:197-200, :6816-6860).
- Still unverified: that Office returns HTMINBUTTON and HTCLOSE, and what Office's UIA names are.

---------------------------------------------------------------------
4) File Explorer on Windows 11 (CabinetWClass)
---------------------------------------------------------------------
- The system draws the buttons.
- A child window of class TITLE_BAR_SCAFFOLDING_WINDOW_CLASS "hit-tests them as HTMINBUTTON, HTMAXBUTTON and HTCLOSE, at the same places the system draws them" (explorer-new-look.wh.cpp:8365-8378, MIT).
- The DWM bounds work, but have "some extra room left of them (about 8 DIPs at 125%)" (:8398-8400).
- Also used this way by explorer-title-bar-label.wh.cpp:1000.

---------------------------------------------------------------------
5) Classic Win32 windows with a DWM caption
---------------------------------------------------------------------
- The DWM bounds are accurate. They are a window-relative RECT and undefined when minimized (sdk-api ne-dwmapi-dwmwindowattribute.md:80-82).
- WM_GETTITLEBARINFOEX (831) fills TITLEBARINFOEX.rgrect in screen coordinates: [2] minimize, [3] maximize, [4] help, [5] close (ns-winuser-titlebarinfoex.md).
- It is used across processes from windhawk.exe in minimize-to-tray.wh.cpp:766-791 (MIT).
- Control Panel probably opens in an Explorer CabinetWClass frame. Unverified.
- mmc is normally elevated, so it gets no overlay.

=====================================================================
B. THE OVERLAY WINDOW
=====================================================================

STYLES
CreateWindowExW with:
- ex-styles WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE
- style WS_POPUP
- class "YourMacLights" with CS_DBLCLKS
- hWndParent None (no owner)

Then:
- DwmSetWindowAttribute DWMWA_EXCLUDED_FROM_PEEK = TRUE (as in PowerToys WindowBorder.cpp:144-145)
- DWMWA_TRANSITIONS_FORCEDISABLED (3) = TRUE
- DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND (win/genie.rs already imports the last two)

Why these styles:
- WS_EX_NOACTIVATE: the window never becomes the foreground window (extended-window-styles.md:31).
- WS_EX_TOOLWINDOW: not shown in Alt+Tab or the taskbar (:41).
- Pixels with alpha 0 let clicks through; do not set WS_EX_TRANSPARENT (window-features.md:137).

Content: always UpdateLayeredWindow(..., ULW_ALPHA) with a 32-bpp top-down DIB that is premultiplied (BLENDFUNCTION doc line 84: "APIs use premultiplied alpha"). Use AC_SRC_OVER, SourceConstantAlpha 255, AC_SRC_ALPHA.

Window procedure:

| Message | Handling |
|---|---|
| WM_MOUSEACTIVATE | return MA_NOACTIVATE (3) |
| WM_NCHITTEST | return HTCLIENT |
| WM_SETCURSOR | arrow cursor |
| WM_DPICHANGED (736) | ignore the suggested rectangle; re-render at GetDpiForWindow(target) |
| WM_MOUSELEAVE | define `const WM_MOUSELEAVE: u32 = 0x02A3;` (the crate only has it under UI::Controls, mod.rs:11799) |

Windows crate 0.101 API names were checked: UpdateLayeredWindow (WindowsAndMessaging/mod.rs:2675), SetWinEventHook (Accessibility/mod.rs:232), SendMessageTimeoutW (:2225), PostMessageW (:2023), GetWindow/GW_HWNDPREV (:1209/:4027), ChildWindowFromPointEx (:278), IsHungAppWindow (:1446), SetWindowDisplayAffinity/WDA_EXCLUDEFROMCAPTURE (:2451/:6988), PhysicalToLogicalPointForPerMonitorDPI (HiDpi/mod.rs:128), GetWindowDpiAwarenessContext (:96), SHQueryUserNotificationState and QUNS_* (Shell/mod.rs:3804, 56449-56453), TrackMouseEvent/TME_LEAVE (KeyboardAndMouse/mod.rs:234/793), TITLEBARINFOEX (:6826), WM_GETTITLEBARINFOEX=831, HTMINBUTTON=8, HTMAXBUTTON=9, HTCLOSE=20, SC_MINIMIZE=0xF020, SC_MAXIMIZE=0xF030, SC_CLOSE=0xF060, SC_RESTORE=0xF120, EVENT_OBJECT_REORDER=0x8004, EVENT_OBJECT_LOCATIONCHANGE=0x800B, EVENT_SYSTEM_MOVESIZESTART/END=10/11, WINEVENT_SKIPOWNPROCESS=2.

STATE_SYSTEM_INVISIBLE (0x8000) and STATE_SYSTEM_UNAVAILABLE (0x1) are only under UI::Controls; define them locally.

No new Cargo features are needed beyond the existing list (native/helper/Cargo.toml).

THREADING
One new thread, "lights", with its own message loop, the same pattern as win/genie.rs:1-16.
- It owns all overlays and its own WinEvent hooks. Out-of-context events arrive on the thread that installed the hook (nf-winuser-setwineventhook.md remarks).
- Do not reuse win/mod.rs:539-560 win_event_proc. It drops anything that is not OBJID_WINDOW, and that would drop the REORDER event.
- Probing is capped at 50 ms per SendMessageTimeoutW and 80 messages per probe, so a slow app cannot stall the AppBar or menu-bar thread.

Z-ORDER: TWO OPTIONS

Option 1, owner (rejected by default). Set GWLP_HWNDPARENT (−8, "Sets a new owner for a top-level window", nf-winuser-setwindowlongptrw.md:113-119), or pass the owner at creation.
- Good: owned windows stay above their owner, are hidden when it minimizes, and are destroyed with it (window-features.md:183-191, :242).
- Bad: WindowTabs (MIT) notes "Cross-thread owner relationships implicitly attach input queues" (Win32/WindowInputOwnership.cs:67-68). It owns only same-integrity windows and never ApplicationFrameWindow, because the strip "shared its thread's input queue and took no clicks while the app was in front" (WtProgram/WindowGroup.fs:171-176). Attached queues process input in order (nf-winuser-attachthreadinput.md remarks). A hung app would then block YourMac's input, and a blocked YourMac thread would block the app. That breaks the "never break Windows" rule.

Option 2, not owned, placed after the window above the target (RECOMMENDED). Precedents: Winstant tags (winstant.wh.cpp:2706-2723), WindowTabs for windows it may not own (WindowGroup.fs:2098-2110), PowerToys border (WindowBorder.cpp:176, which sits behind its target).

```
place(ov, T):
  above = GetWindow(T, GW_HWNDPREV)
  if topmost(T) != ov.topmost:
      SetWindowPos(ov, topmost(T) ? HWND_TOPMOST : HWND_NOTOPMOST, .., SWP_NOMOVE|SWP_NOSIZE|SWP_NOACTIVATE)
  if above == ov:
      after = none            // add SWP_NOZORDER
  elif above is null or (topmost(above) and not topmost(T)):
      after = HWND_TOP
  else:
      after = above
  SetWindowPos(ov, after, x, y, w, h, SWP_NOACTIVATE | SWP_NOOWNERZORDER [| SWP_SHOWWINDOW])
  if GetWindow(T, GW_HWNDPREV) != ov: retry once
```
Windows the app owns (menus, popups, tooltips) are already above T, so they stay above the overlay.

EVENTS
All hooks use WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS. SKIPOWNPROCESS means our own SetWindowPos calls do not feed back into us.

Global hooks:
- EVENT_SYSTEM_FOREGROUND
- EVENT_SYSTEM_MOVESIZESTART/END
- EVENT_SYSTEM_MINIMIZESTART/END
- EVENT_OBJECT_SHOW, HIDE, DESTROY
- EVENT_OBJECT_CLOAKED, UNCLOAKED
- EVENT_OBJECT_REORDER: accept only hwnd == GetDesktopWindow(), with any idObject (WindowTabs WtProgram/Shared/Win32.fs:339-342). Windows reports top-level z-order changes on the desktop window, including "Chromium browsers raising themselves again a moment after activation" (WindowGroup.fs:2040-2042).

Per-process hook: EVENT_OBJECT_LOCATIONCHANGE with idProcess = pid of each target, as WindowTabs does (WindowGroup.fs watchAppBars). This avoids receiving caret traffic from every process. Keep only idObject = OBJID_WINDOW and CHILDID_SELF.

Handlers:
- REORDER and FOREGROUND: run a z-order pass, merged into one pass per message-loop turn.
- MOVESIZESTART: keep the cached offsets and only move the overlay. frosted-window-blur does the same (:1257-1295).
- LOCATIONCHANGE, size unchanged: move only.
- LOCATIONCHANGE, size changed:
  - If the frame equals the monitor rect and WS_CAPTION is missing, hide at once (full screen).
  - Otherwise move using the cached offsets, then re-probe 80 ms later (Winstant uses 80 ms, :2876) and re-sample the colour 120 ms later.
- MINIMIZESTART: hide at once.
- MINIMIZEEND: show after the rectangle settles (about 300 ms), then probe and sample.
- CLOAKED: hide. UNCLOAKED: show and run a z-order pass.
- HIDE and DESTROY: destroy the overlay.
- Audit timer every 2 s, only while an overlay is visible:
  - z-order check
  - IsHungAppWindow
  - SHQueryUserNotificationState: hide everything when the result is QUNS_BUSY(2), QUNS_RUNNING_D3D_FULL_SCREEN(3) or QUNS_PRESENTATION_MODE(4)
  - re-sample the foreground window's colour
- WM_SETTINGCHANGE ("ImmersiveColorSet", high contrast), WM_DWMCOLORIZATIONCOLORCHANGED (800) and WM_DISPLAYCHANGE: re-sample and re-check eligibility.

PowerToys also polls every 100 ms (WindowBorder.cpp:71-72, 226-235). Not copied here, to save laptop battery. Use events plus the 2 s audit.

HIT-TESTING, HOVER AND STATES
- Inside the patch, each circle owns a slot (d + g) wide and the full patch height, centred on the circle.
- The hover group is the union of the three slots.
  - WM_MOUSEMOVE inside the group: hover on (symbols on all three circles, like TrafficLights.tsx:96 ".hover"), then TrackMouseEvent(TME_LEAVE).
  - WM_MOUSELEAVE: hover off.
- WM_LBUTTONDOWN: SetCapture and mark the slot pressed (brightness 0.82, as in window.css:150-152). WM_LBUTTONUP on the same slot runs the action.
- Alt held while hovering: show "+" on green (TrafficLights.tsx:36-41).
- The rest of the patch is dead caption. Double-click there zooms. Dragging from there is not supported; this area was Windows' buttons anyway.
- Optional: hovering green for 650 ms sends an event so Electron shows YourMac's tile popover (TrafficLights.tsx:85-88). Or send Win+Z, which Microsoft documents as opening Snap Layouts for the active window (apply-snap-layout-menu.md:11).

ACTIONS
PostMessageW(T, WM_SYSCOMMAND, code, 0). This is the message the real buttons produce (menurc/wm-syscommand.md:22).

| Button | Code |
|---|---|
| Red | SC_CLOSE |
| Yellow | SC_MINIMIZE. The helper's external_minimize already plays Genie on EVENT_SYSTEM_MINIMIZESTART (win/mod.rs:342-375). |
| Green | IsZoomed(T) ? SC_RESTORE : SC_MAXIMIZE. Grey and inactive when WS_MAXIMIZEBOX is missing. |

- Posting to a higher-integrity window fails with error 5 (postmsg.md:109, :141). Skip elevated targets: compare TokenIntegrityLevel (Security/mod.rs:2347), as WindowInputOwnership.cs does.
- Keep the helper non-elevated.

OPEN-SOURCE PRECEDENTS AND LICENCES
Use the ideas only, and keep the notice if any MIT code is copied.
- PowerToys Always On Top: MIT, Microsoft (LICENSE line 1).
- WindowTabs: MIT, leafOfTree fork, "Copyright (c) 2018 Maurice Flanagan".
- Windhawk mods:
  - winstant: no licence tag, so MIT under the rule in windhawk-mods README.md:21
  - frosted-window-blur: MIT (:10)
  - minimize-to-tray: MIT (:14)
  - explorer-new-look: MIT (:21)
  - caption-buttons-customizer: MIT (:9)
- Do not copy:
  - macos-finder-explorer: GPL-3.0 (:13)
  - mac-island-dock: GPL-3.0 (:31)
  - Seelen UI: AGPL-3.0
  - TranslucentTB: GPL-3.0
- Groupy is proprietary (not inspected). Could not identify a "MacDock" project.

=====================================================================
C. COVERING WINDOWS' GLYPHS
=====================================================================

Options compared:
- Circles with transparent surroundings: Windows' glyphs stay visible around them. Rejected.
- Opaque patch over the full button area: RECOMMENDED. Chrome's area is about 3×45+2 = 137 DIP by 29 DIP; the Mac group is 52 DIP.
- Sampling from under our own window with SetWindowDisplayAffinity(ov, WDA_EXCLUDEFROMCAPTURE): the window "does not appear at all" in captures (swda.md:105-114). Exact colours, but screenshots and screen sharing would show Windows' buttons. Offer it only as a setting, off by default.

PATCH SHAPE
- patch = union of the min, max and close rectangles, clipped to DWMWA_EXTENDED_FRAME_BOUNDS, inset by 1 physical px on the top and right.
  - This keeps the resize strip and border that Chromium deliberately leaves (browser_frame_view_win.cc:~345 kCaptionButtonTopInset).
- When not maximized, mask the top-right corner to a radius of 8 DIP. The value is not in the fetched doc, so make it a constant and measure it on the device.

COLOUR SAMPLING
Sample strip: x from patch.left − 6 DIP to patch.left − 1 DIP, over the full patch height.

Take a sample only when all of these hold:
- WindowFromPoint at 3 points on the strip has T as its root window
- the cursor is more than 40 DIP away
- T is not in a move/size loop and is not hung

How: GetDC(None), then BitBlt into a DIB section, then a median per row. If the rows agree, fill the patch flat; if not (Mica gradient), fill each row with its own colour.

Per-app rules:
- Chromium: flat colour from the top 20% of rows. A tab may reach the strip.
- Explorer: colour per row (Mica).
- VS Code and Office: median of the whole column.

Re-sample:
- on first show
- after a focus change, at +120 ms and +400 ms
- after size or move ends
- on theme messages
- every 2 s while T is in front

RENDERING (procedural; no Apple files)
Sizes, at scale s = target DPI / 96:
- diameter d = 12 DIP, gap g = 8 DIP (window.css:109-128)
- group width 3d + 2g = 52 DIP
- order close, minimize, zoom from left to right (setting order: mac | windows)
- group right edge at patch.right − 14 DIP (setting rightMarginDip)
- centred vertically on the patch

Colours (src/styles/tokens.css:20-25):
- close #ff5f57, rim #e2463f
- minimize #febc2e, rim #e1a116
- zoom #28c840, rim #14ae2a
- inactive, light background: #dcdcdc, rim #cbcbcb (tokens.css:67-68)
- inactive, dark background: #4a4a4c, rim #404042 (tokens.css:109-110)
- pick light or dark from the sampled luminance, below 0.45 means dark

Symbol colours (window.css:141-149): #4c0002, #985700, #0a5c00.

Symbol shapes, from TrafficLights.tsx:14-41, on a 12-unit grid:
- X: strokes 3.6,3.6→8.4,8.4 and 8.4,3.6→3.6,8.4, width 1.1
- minus: 2.8,6→9.2,6, width 1.2
- expand (zoom): triangles (3.3,3.3)(7.3,3.3)(3.3,7.3) and (8.7,8.7)(4.7,8.7)(8.7,4.7)
- shrink (shown when maximized): (6.2,1.9)(6.2,5.8)(2.3,5.8) and (5.8,10.1)(5.8,6.2)(9.7,6.2)

Draw with analytic 1 px anti-aliasing, or 4×4 supersampling as the customizer does (caption-buttons-customizer.wh.cpp:1927-1959, MIT). Rim 0.5 DIP. Render at the target's DPI exactly.

USER BUTTON PACK (the "own icon pack" request)
Folder: %APPDATA%\YourMac\packs\<packId>\window-buttons\
- Agree the pack root with the Dock icon-pack work.
- Optional pack.json: {"name", "author", "license", "windowButtons": {"diameterDip": 12, "gapDip": 8}}.

Files, all PNG:
- close, minimize, zoom, zoom_restore
- each with optional _hover, _pressed, _inactive, _disabled variants

Fallbacks:
- _hover missing: base image plus the built-in symbol
- _pressed missing: base image darkened to 0.82
- _inactive missing: built-in grey circle
- _disabled missing: the _inactive image

Handling:
- Decode with the png 0.18 crate that is already a dependency. Limit: 2 MB and 512×512.
- Scale to d×s with a box filter, premultiply, and hit-test on alpha > 32.
- Any error: emit lights.error and use the built-in image for that file.
- Reload via lights.configure.
- The settings text should say the person must own the rights to the images. The customizer's file scheme is similar (kIconNames/kIconSuffix at :1972-1973).

=====================================================================
D. WINDHAWK CAPTION BUTTONS CUSTOMIZER
=====================================================================
Identity: id caption-buttons-customizer, version 1.1, MIT, @include dwm.exe and explorer.exe (lines 1-14).

What it can do:
- Moves the DWM buttons left or right (buttons.moveButtons, :162)
- Order presets closeMinMax, closeMaxMin, minMaxClose (:171)
- Tighten spacing
- buttonStyle.style macos | custom | windows (:184), with hex colours (:197)
- Custom images per button with _hover, _pressed, _disabled (:200, :1973)
- Title and icon alignment
- Excluded apps (:272) and classes (:275)
- A File Explorer mode that cuts out the tab bar (:280)

Which apps: standard Win32 windows with DWM-drawn captions only.
- Not UWP or packaged apps (:153)
- Not Office, Chrome or Edge (:154)

What it does not do:
- RenderGlyph takes only role and state (hover/pressed/disabled), with no active/inactive input (:1927-1959). So there is no grey-when-inactive look.
- Symbols show per button on hover or press, not for the whole group.

Costs:
- dwm.exe must be added to Windhawk's inclusion list (:25), because it is in Windhawk's kCriticalProcesses (src/windhawk/engine/process_lists.h:21).
- It hooks undocumented uDWM symbols such as CTopLevelWindow::UpdateNCAreaButton and CBitmapSource::Update (:3387-3433).
- Tested only on Windows 11 25H2 build 26200.9457 (:151).
- It rewrites a glyph bitmap that all windows share. The originals return only after dwm.exe restarts (:141). The alternative, restartDwmOnUnload, terminates dwm.exe (:215-217, :2417).

VERDICT: do not install it by default. It breaks "reversible" and "never break Windows", and gives nothing for the person's daily apps. It could be an expert opt-in for left-side buttons in rare classic Win32 windows, with restartDwmOnUnload=true, and with Windhawk's state recorded before enabling.

=====================================================================
E. RISKS AND MITIGATIONS
=====================================================================
- Drag, resize and activation: the overlay trails by one frame or more, so a sliver or all of a Windows glyph can flash.
  - Move using cached offsets; place at once on FOREGROUND and REORDER.
  - When YourMac itself activates a window (Dock, switcher), re-place the overlay in the same step.
  - Optional: a low-level mouse hook that makes the overlay briefly TOPMOST on a left click inside the target. Unverified.
  - Cannot be removed without an owner link or code inside the app.
- Full-screen video: immediate hide on a monitor-sized frame with no caption; the probe finds no buttons there anyway.
- Games: overlays are never topmost; QUNS_RUNNING_D3D_FULL_SCREEN hides everything.
- Several monitors and DPI: use the target's DPI, ignore the suggested rectangle in WM_DPICHANGED, re-probe after a size or DPI change. DPI-unaware targets need their probe points converted with PhysicalToLogicalPointForPerMonitorDPI (winstant.wh.cpp:6825-6838).
- Performance: no polling faster than 2 s; per-process location hooks; at most 80 messages per probe, only after size changes; a colour sample costs roughly 1-3 ms (estimate) and runs only on triggers; each overlay DIB is under 60 KB.
- Accessibility:
  - Screen readers still use the app's real buttons through UIA.
  - Turn overlays off when SPI_GETSCREENREADER (70) or high contrast (SPI_GETHIGHCONTRAST with HCF_HIGHCONTRASTON) is on.
  - Offer "always show symbols".
  - Hit slots are 20 DIP wide.
- Apps that hang: SMTO_ABORTIFHUNG|SMTO_BLOCK with 50 ms; hide the overlay while IsHungAppWindow is true so Windows' ghost window close button works; no owner link, so no shared input queue.
- Virtual desktops: hide on CLOAKED.
- Chromium raises itself after activation: handled by the REORDER pass.
- Office and VS Code theme changes: periodic re-sample.
- Helper crash: overlays die with the process; nothing to restore.
- DWM thumbnails (Alt+Tab, Task View, taskbar previews, YourMac's Mission Control and Genie strips) show Windows' buttons.

=====================================================================
F. RECOMMENDATION AND EXACT ALGORITHM
=====================================================================

WHICH APPS GET WHAT
- Overlay:
  - chrome.exe, msedge.exe, brave.exe browser windows (hit-test probe only)
  - Code.exe with controlsStyle native (probe)
  - WINWORD, EXCEL, POWERPNT (probe; only if the probe passes on the device)
  - explorer.exe CabinetWClass (probe on the root, then the child at the point; DWM bounds minus the ~8 DIP left room as fallback)
  - other same-integrity windows with WS_CAPTION, WS_SYSMENU and both min and max boxes (WM_GETTITLEBARINFOEX, then DWM bounds, then probe)
  - close-only windows: a single red circle (setting)
- Nothing:
  - elevated windows (Task Manager, regedit, mmc)
  - ApplicationFrameWindow, UWP and WinUI packaged apps, Windows Terminal, the new Notepad (later phase)
  - web apps with Window Controls Overlay (the probe rejects them)
  - VS Code with controlsStyle custom or hidden
  - tool windows, full-screen windows, games
- Windhawk customizer: off.

PROBE
1. F = extended frame bounds, s = dpi / 96.
2. send(pt) = SendMessageTimeoutW(root, WM_NCHITTEST, 0, MAKELPARAM(pt), SMTO_ABORTIFHUNG|SMTO_BLOCK, 50).
3. If the result is not min/max/close, send the same to ChildWindowFromPointEx(root, client pt, CWP_SKIPINVISIBLE).
4. Scan the row y = F.top + 8 DIP from F.right − 2 DIP leftwards in 4 DIP steps. Give up if no button is found within 80 DIP. Stop after leaving HTMINBUTTON by 8 DIP.
5. Bisect the 4 horizontal edges and the top and bottom edges to 1 px.
6. Accept only if:
   - all three buttons are found and contiguous, with gaps of 2 DIP or less
   - each is 24-64 DIP wide and 18-64 DIP tall
   - the right end is within 4 DIP of F.right
7. Cache the result per (hwnd, width, height, dpi, zoomed).
8. On any send failure, the method fails.

PROPOSED PROTOCOL (new)
- lights.configure {enabled, apps: {exe: "overlay"|"off"}, classicWin32, closeOnly, order, alwaysShowSymbols, zoomHoverMenu, sampling: "outside"|"excludeFromCapture", pack, rightMarginDip}
- lights.status: per overlay {hwnd, exe, method, rects, active, visible, reason}
- lights.probe {hwnd}
- events:
  - lights.action {hwnd, action, ok, error}
  - lights.zoomHover {hwnd, anchor}
  - lights.error

FILES
- native/helper/src/lights.rs: pure logic with Linux unit tests — layout, probe validation, median and flat-colour decision, pack fallback, action mapping, eligibility table.
- native/helper/src/win/lights.rs: thread, hooks, windows, probing, sampling, drawing.
- win/selftest.rs: start a second helper process with a test captioned window. Check:
  - GetWindow(target, GW_HWNDPREV) == overlay
  - the patch equals the TITLEBARINFOEX rectangles
  - SC_* commands are received

ON-DEVICE CHECKS
Chrome, Edge, Brave, VS Code, Word, Excel, PowerPoint, Explorer, and legacy Notepad if present. Each at 100, 125 and 150%, light and dark, active and inactive, restored, maximized and snapped. Record which detection method was used and the measured lag.

## Ceilings
- The buttons must stay at the top right, where Windows' buttons were. An out-of-process overlay cannot make room on the left in Chrome, Edge, Brave, VS Code, Office or Explorer. Only code running inside each app could, and that is excluded. The dwm.exe-injecting Windhawk mod can do left-side buttons, but only for classic DWM-caption windows.
- The overlay trails its window by at least one composition frame during drags, resizes, maximize/restore and activation. A glimpse of the Windows glyph can appear. Only an owner link, which couples input queues, or code inside the app could remove it.
- DWM thumbnails are taken from the app window itself, so they show the original Windows buttons: Alt+Tab, Task View, taskbar previews, YourMac's Mission Control and the Genie strips.
- Hovering the green button cannot open Windows 11's Snap Layouts flyout, because the app never sees the hover. The replacements are YourMac's own tile popover or Win+Z.
- The patch colour is sampled from screen pixels. It can be slightly off on Mica or gradients, when app UI touches the sample strip, and briefly after a theme change inside the app (Office backstage, VS Code theme).
- These windows get no overlay: elevated windows (Windows blocks messages to them, and the helper stays non-elevated), UWP and packaged apps, Windows Terminal and the new Notepad in this phase, web apps with Window Controls Overlay, and VS Code with controlsStyle custom or hidden.
- The rest of each app's title bar (title text, Office toolbar, Chrome tab strip) keeps its Windows look. Only the button cluster changes.
- The empty part of the patch cannot reliably start a window drag from another process. It swallows clicks, as Windows' buttons did, and double-click zooms.
- The green button cannot give true macOS full screen for arbitrary Windows apps. It maximizes and restores.

## Risks
- Office hit-test support is the biggest single uncertainty. If Word, Excel or PowerPoint do not answer the hit-test with HTMINBUTTON and HTCLOSE, the probe fails and Office gets no overlay.
- Flashes of the Windows glyph on activation and drag are the main visual-quality risk for a look meant to seem expensive. The mitigations reduce them but cannot remove them.
- Colour sampling heuristics can pick a tab, avatar or icon colour. Chrome tabs can reach the buttons, VS Code's layout-control icons sit just left of the window controls, and Office's account picture is near the buttons. The per-app rules need tuning on the device.
- The global EVENT_OBJECT_REORDER hook fires often, for menus and tooltips. Z-order passes must be merged into one per message-loop turn, and each pass must stay cheap.
- Probing with SendMessageTimeoutW costs up to 50 ms per message while an app is busy but not yet flagged as hung. It needs the 80-message budget and must never run on the AppBar or menu-bar thread.
- Narrator's mouse mode reads the overlay instead of the app's Close button. Overlays must turn off when a screen reader or high contrast is detected.
- The WDA_EXCLUDEFROMCAPTURE sampling option would make screenshots and screen sharing show Windows' buttons. Keep it off by default.
- Tool-window overlays may stay visible across virtual-desktop switches unless they are hidden on EVENT_OBJECT_CLOAKED.
- The optional low-level mouse hook trick, if built, adds latency risk to all mouse input.
- If the person enables Windhawk's caption-buttons-customizer anyway: DWM-drawn glyphs change for every window until dwm.exe restarts, it depends on undocumented uDWM symbols, and a Windows update can break it.

## Unverified
- That Word, Excel and PowerPoint (Microsoft 365) answer WM_NCHITTEST with HTMINBUTTON, HTMAXBUTTON and HTCLOSE. The only evidence is Winstant's README claim and Microsoft's Snap Layouts guidance. Office's UIA names and AutomationIds are also unknown.
- That Edge and Brave use upstream Chromium's caption button code unchanged: the same 45+1 DIP × 29 DIP size, hit-test codes and accessible names.
- AutomationIds of the caption buttons in any app. Chrome and Electron set only accessible names in the code that was read.
- Whether the File Explorer root window (CabinetWClass) answers button hit-test codes itself, or only its TITLE_BAR_SCAFFOLDING_WINDOW_CLASS child does. Also Explorer's UIA names.
- That WM_GETTITLEBARINFOEX is marshalled across processes. The only evidence is its use in minimize-to-tray.wh.cpp; the Microsoft doc does not say.
- How far the DWM caption-button bounds are off for Chromium, Electron and Office at 125 and 150%.
- The idObject that EVENT_OBJECT_REORDER carries for the desktop window. WindowTabs accepts any idObject.
- The Windows 11 rounded-corner radius (8 DIP assumed). It is not in the fetched apply-rounded-corners.md.
- Whether a cross-process owner link's input-queue attachment spreads across several target apps owned from one thread. Raymond Chen's article could not be fetched (devblogs.microsoft.com is blocked).
- Whether WDA_EXCLUDEFROMCAPTURE hides a window from GDI BitBlt of the screen DC. The doc only says 'does not appear at all' elsewhere.
- Whether posting WM_NCLBUTTONDOWN with HTCAPTION, or SC_MOVE|HTCAPTION, starts a window drag reliably from another process.
- The window class of Control Panel on Windows 11 24H2 and 25H2 (CabinetWClass expected).
- How the customizer's inactive glyph set (DWM factor 0.4, :1561) looks on screen.
- Whether a 'MacDock' open-source project exists, and its licence. Groupy's licence is proprietary by common knowledge; its source was not inspected.
- The cost figures: about 1-3 ms per screen-DC sample, and the DIB sizes.
