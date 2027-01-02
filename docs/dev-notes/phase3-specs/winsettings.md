# winsettings

## Summary
Read-only research done. Nothing under /home/user/YourMac was changed. Scratch copies of the sources I fetched are in /tmp/claude-0/s/878972216675/scratchpad/p3research/ (spi.md, settings/, settings/chromium/, settings/electron/).

What is worth doing, in order:
(1) Sync YourMac's Light/Dark setting to Windows (AppsUseLightTheme and SystemUsesLightTheme, then a WM_SETTINGCHANGE "ImmersiveColorSet" broadcast). This gives the biggest visible change: Chrome, Edge, Brave and VS Code switch live, because Chromium watches that registry key itself.
(2) Keep Transparency effects on. DWM acrylic and Mica need it.
(3) Turn off the snap-layouts flyout and the snap bar (EnableSnapAssistFlyout=0, EnableSnapBar=0), plus Aero Shake (DisallowShaking=1). Optionally turn off SnapAssist.
(4) Make sure "Show window contents while dragging" and "Scroll inactive windows" are on.
(5) Only if the setting is currently on: turn off the accent colour on title bars (DWM ColorPrevalence=0).
(6) Cross-team: turn off Windows' own minimize animation (SPI_SETANIMATION iMinAnimate=0) while the native Genie runs.

Read but do not change, because they are the person's own or accessibility choices: scrollbars (DynamicScrollbars; Chromium ignores it by default anyway), animation effects (map to YourMac Reduce motion), pointer precision and scroll lines.
- Grayscale font smoothing: optional, off by default.
- Classic context menu: only through the Windhawk mod explorer-context-menu-classic, and only when menus are themed. Not through the CLSID registry trick.
- Real desktop icons: already covered by YourMac's desktop window. Leave the person's HideIcons setting alone.
- Copilot key: it sends LShift+LWin+F23. Map it in keys.rs (to Spotlight by default).

Launchpad: draw YourMac's own wallpaper (it is already in settings and IndexedDB) blurred once into a cached bitmap. Do not use acrylic for it: DWM acrylic shows the windows, not the desktop picture; it turns solid when the window is inactive, on battery saver or with transparency off; and Microsoft says not to put it on large backgrounds. DWM thumbnails cannot be blurred, and the destination window must belong to the calling process.
- Mission Control: use the same wallpaper path. There is a real bug: a custom photo shows as Headlands.
- Spotlight: give it its own small BrowserWindow with backgroundMaterial:'acrylic'. Electron 45.8.3 maps this to DWMSBT_TRANSIENTWINDOW (background acrylic, which does blur the windows behind, on Windows 11 22H2+). Keep an opaque fallback.

All setting changes go into a snapshot record first, are restored only if the value is still what YourMac wrote, and are never restored by the update installer.

Not verified: whether the snap, shake and DWM ColorPrevalence registry writes take effect without restarting Explorer.

On your icon-pack request: this topic did not cover it, but the section at the end says where it would plug in (the two icon components in src/icons/AppIcon.tsx).

## Spec
=== A. PRIORITY TABLE (Mac value / Windows default / live? / worth) ===
1 appearance.sync  Personalize AppsUseLightTheme+SystemUsesLightTheme = YourMac appearance | default 1/1 | live (Chromium registry watch; shell via broadcast) | YES, top
2 transparency     Personalize EnableTransparency=1 | default 1 | live (Chromium watch; broadcast) | YES read + offer
3 snap.flyout      Explorer\Advanced EnableSnapAssistFlyout=0, EnableSnapBar=0 | default 1 | UNVERIFIED | YES cheap
4 snap.assist      Explorer\Advanced SnapAssist=0 | default 1 | UNVERIFIED | optional
5 shake            Explorer\Advanced DisallowShaking=1 | Win11 default believed off (unverified) | UNVERIFIED | YES cheap
6 dragFull         SPI_SETDRAGFULLWINDOWS TRUE | default on | live | ensure only
7 wheelRouting     SPI_SETMOUSEWHEELROUTING = 2 (MOUSE_POS) | ensure only | live | cheap
8 titleAccent      HKCU\Software\Microsoft\Windows\DWM ColorPrevalence=0 | default 0 | UNVERIFIED (may need sign-out) | only if currently 1
9 minAnimate       SPI_SETANIMATION iMinAnimate=0 while native Genie is on | session group | live | YES (coordinate with the Genie team)
10 scrollbars      Control Panel\Accessibility DynamicScrollbars: 1 = auto-hide | default 1 | Chromium live; WinUI unverified | READ-ONLY (accessibility)
11 animations      SPI_GETCLIENTAREAANIMATION | READ-ONLY, feeds YourMac reduceMotion
12 mouse accel     SPI_GETMOUSE | READ-ONLY
13 fontSmoothing   SPI_SETFONTSMOOTHINGTYPE FE_FONTSMOOTHINGSTANDARD | OPTIONAL, default off, apps need a restart
14 context menu    Windhawk mod explorer-context-menu-classic only when menus are themed | no registry
15 desktop icons   already covered by the desktop surface | do nothing (optional non-persistent hide)
16 Copilot key     keys.rs F23 handling | no registry
17 Win shortcuts   already in keys.rs | optionally swallow Win+Z / Win+W

=== B. HELPER MODULE (new native/helper/src/win/tweaks.rs) ===
Record file: %LOCALAPPDATA%\YourMac\tweaks-state.json, next to shell-state.json (state.rs:28-30). Write it atomically with temp file + rename, copying state.rs:41-51.
Record shape: {records:[{id, original, applied}]}. Original and applied are one of:
- RegDword{present:bool, value:u32}
- SpiBool{value}
- SpiU32{value}
- SpiMouse{[i32;3]}
- Anim{iMinAnimate:i32}

apply(id):
1. Read the current value. If it already equals the Mac value, record nothing.
2. Otherwise append the record and save. If the save fails, abort with "could not write the recovery record, nothing was changed" (same as taskbar.rs:85-86).
3. Write the new value.
4. Broadcast on a worker thread.
5. Read it back. If it did not stick, roll back and drop the record.

restore(id):
- If the current value equals `applied`, write `original`. If `present` was false, delete the value with RegDeleteKeyValueW (crate System/Registry/mod.rs:185).
- If the current value is anything else, the person changed it since. Drop the record without writing.

Lifecycle:
- "Preference" tweaks (1-8, 13) survive a YourMac quit or crash. They are restored only by an explicit "Restore Windows settings" action, by turning off the Mac look, or by uninstall.
- Add a CLI flag --restore-tweaks. Call it from build/installer.nsh inside the `${ifNot} ${isUpdated}` block (installer.nsh:12-16). The existing `--restore` also runs on every update (installer.nsh:6-8), so tweaks must not hang off it.
- "Session" tweaks (9 minAnimate, the optional desktop-icon hide) go into ShellState (state.rs:9-26) and into is_dirty(), so the watchdog undoes them (watchdog.rs:96-107).

Commands (add next to "shell.restore" in win/mod.rs:494):
- "tweaks.status" → [{id, current, mac, applied, original, available}]
- "tweaks.apply" {ids:[..]}
- "tweaks.restore" {ids?:[..]}
- Emit event "tweaks.changed".
Electron side: add an IPC handler desktop:tweaks → helper.call.

Threading: never broadcast on the server thread.
- SendMessageTimeout with HWND_BROADCAST "does not return until each window has timed out", so the total wait can be timeout × the number of top-level windows (MicrosoftDocs sdk-api nf-winuser-sendmessagetimeoutw.md:77,171).
- Spawn a thread, as win/mod.rs:400 and :485 already do.
- The keyboard hook has its own thread (hook.rs:1-3), so it is safe.

APIs, all present in windows 0.101 with features the helper already enables (Cargo.toml):
- SystemParametersInfoW(uiaction, uiparam:u32, pvparam:Option<*mut c_void>, fwinini) -> Result<()> (UI/WindowsAndMessaging/mod.rs:2593)
- SendMessageTimeoutW(hwnd, msg, WPARAM, LPARAM, SEND_MESSAGE_TIMEOUT_FLAGS, u32, Option<*mut usize>) -> LRESULT (:2225)
- HWND_BROADCAST (:4322), WM_SETTINGCHANGE=26 (:7407), SMTO_ABORTIFHUNG (:6263)
- SPIF_UPDATEINIFILE=1 (:6387), SPIF_SENDCHANGE=2 (:6385)
- RegGetValueW (Registry/mod.rs:322); RegSetKeyValueW (:666, whose dwtype is a u32, so pass REG_DWORD.0); RRF_RT_REG_DWORD (:1888); HKEY_CURRENT_USER (:808)

Broadcast after any Personalize or DWM write:
  SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE, WPARAM(0), LPARAM(w!("ImmersiveColorSet").as_ptr() as isize), SMTO_ABORTIFHUNG, 100, None)
- Precedent: auto-theme-switcher.wh.cpp:444-448, theme-toggler-tray.wh.cpp:55-59, windhawk-topbar.wh.cpp:39548-39558.
- "ImmersiveColorSet" is not in Microsoft's WM_SETTINGCHANGE doc, which only names "Policy", "intl" and "Environment" (MicrosoftDocs/win32 desktop-src/winmsg/wm-settingchange.md).
- SPI_SET* calls with SPIF_SENDCHANGE broadcast by themselves (spi.md:2961-2965). Call them on the worker thread too.

The SPI docs are MicrosoftDocs/sdk-api sdk-api-src/content/winuser/nf-winuser-systemparametersinfow.md; my copy with line numbers is /tmp/claude-0/s/878972216675/scratchpad/p3research/spi.md.

=== C. ITEMS ===
1 APPEARANCE (dark/light)
- What you see: Chrome, Edge, Brave, VS Code and Explorer, plus Office if its theme is "Use system setting" (unverified), switch light/dark together with YourMac, the way macOS Appearance does.
- Key: HKCU\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize. Values AppsUseLightTheme and SystemUsesLightTheme, REG_DWORD, 1 = light, 0 = dark (Sophia.psm1:2841/2845; auto-theme-switcher.wh.cpp:444-445).
- Live: Chromium opens this key with KEY_NOTIFY and re-reads it (chromium main ui/native_theme/os_settings_provider_win.cc:48-55, 166-180, 205-210; a missing value is treated as 1, line 208). Shell and WinUI follow the broadcast (by precedent; verify on the device). Classic Win32 dialogs stay light.
- Direction rules:
  - Write Windows only when YourMac appearance is explicitly 'light' or 'dark'.
  - When it is 'auto', Windows is the source. YourMac already follows prefers-color-scheme (src/shell/theme.ts:6-24), so writing in 'auto' would create a loop.
  - Also set nativeTheme.themeSource to the appearance instead of 'system' (electron/main.cjs:1375). Electron sets DWMWA_USE_IMMERSIVE_DARK_MODE per window from NativeTheme (electron v45.8.3 shell/browser/win/dark_mode.cc:13-50). I expect the acrylic tint to follow that attribute; that part is unverified.
- Build: any Windows 11.

2 TRANSPARENCY
- Key: Personalize EnableTransparency, REG_DWORD, 1 = on.
- Chromium maps 0 to prefers-reduced-transparency (os_settings_provider_win.cc:212-214).
- It is required for all acrylic and Mica. Acrylic also turns solid on Battery Saver, on low-end hardware, and (background acrylic) when the window deactivates (MicrosoftDocs/windows-dev-docs hub/apps/design/style/acrylic.md:70, 76-85).
- Battery saver can be read with GetSystemPowerStatus: SYSTEM_POWER_STATUS.SystemStatusFlag, 1 = on (sdk-api ns-winbase-system_power_status.md; crate System/Power/mod.rs:73, 1985-1991).
- Recommendation: do not force it. If it is 0, offer to turn it on. Make YourMac's reduceTransparency follow it.

3/4/5 SNAP and SHAKE
- Key: HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced, all REG_DWORD:
  - EnableSnapAssistFlyout=0 (maximize-button hover flyout) and EnableSnapBar=0 (drag-to-top bar): Win11Debloat Regfiles/Disable_Snap_Layouts.reg (copy in .../settings/).
  - SnapAssist=0 ("suggest what I can snap next"): Sophia.psm1:3058/3062.
  - DisallowShaking=1 (title bar shake off): Sophia.psm1:3114/3118. The policy NoWindowMinimizingShortcuts overrides it (Sophia.psm1:3106-3108).
- Keep edge snapping: HKCU\Control Panel\Desktop WindowArrangementActive REG_SZ "1" (Sophia.psm1:3052). SPI_GETWINARRANGING reads it (spi.md:2579).
- Live: unverified. If Explorer does not pick the values up, they apply at the next sign-in. YourMac must NEVER restart Explorer itself: that recreates the taskbar and resets the AppBars.
- Nuance: macOS 15 has a tiling menu on the green button, so the problem is the Windows look of the flyout, not its existence.

6 DRAG FULL WINDOWS: read with SPI_GETDRAGFULLWINDOWS 0x26 (pvParam = BOOL*). Set with SPI_SETDRAGFULLWINDOWS 0x25, value in uiParam (spi.md:2406, 2702; crate :6410, :6532). Live.

7 WHEEL ROUTING: SPI_GET/SETMOUSEWHEELROUTING 0x201C/0x201D, pvParam = DWORD*.
- The docs describe only 0 and 1 (spi.md:1202, 1545).
- MOUSEWHEEL_ROUTING_MOUSE_POS = 2 exists (crate :5369). windhawk-topbar.wh.cpp:39464-39466 reads 2 as "scroll inactive windows".
- Mac-like value: 2.

8 TITLE-BAR ACCENT
- Key: HKCU\Software\Microsoft\Windows\DWM ColorPrevalence, REG_DWORD, 1 = accent colour on title bars and borders (round-everything.wh.cpp:666-671, 1614-1620).
- Do not confuse it with Personalize\ColorPrevalence, which is Start and the taskbar (better-volume-mixer.wh.cpp:1495-1505).
- DWM reads settings under its own account (round-everything.wh.cpp:662-665), so whether it updates live is unverified; broadcast ImmersiveColorSet and test.

9 MIN/MAX ANIMATION (session group)
- SPI_GETANIMATION 0x48 / SPI_SETANIMATION 0x49 with ANIMATIONINFO{cbSize:8, iMinAnimate}. uiParam = sizeof (spi.md:2343, 2639; crate :2829-2832, :6392, :6509).
- iMinAnimate=0 stops DWM's minimize animation from playing under YourMac's native Genie (genie.rs:1-5).
- Restore it when Genie is turned off, and through the watchdog.

10 SCROLLBARS
- Key: HKCU\Control Panel\Accessibility DynamicScrollbars, REG_DWORD. 0 = "Always show scrollbars"; 1 or missing = auto-hide (win32-ui-modernizer.wh.cpp:1571-1587; winutil config/tweaks.json:1718-1732).
- WinUI/UWP apps honour it through UISettings.AutoHideScrollBars (19H1; MicrosoftDocs winrt-api uisettings_autohidescrollbars.md).
- Chromium reads and watches it live (os_settings_provider_win.cc:65-70, 234-261), but only uses it when the feature OverlayScrollbar is on. That feature is DISABLED by default on Windows (ui/native_theme/features/native_theme_features.cc:19-26, 72-80). So Chrome, Brave and VS Code keep classic scrollbars whatever the setting.
- Office and the Explorer file list use Win32 scrollbars and are unaffected.
- Recommendation: read-only. If it is 0, ask rather than flip it.

11 ANIMATIONS
- SPI_GETCLIENTAREAANIMATION 0x1042 / SPI_SETCLIENTAREAANIMATION 0x1043. For SET, pvParam carries the BOOL by value (spi.md:121, 394).
- Chromium derives prefers-reduced-motion from it (ui/gfx/animation/animation_win.cc:38-48).
- Recommendation: read-only; Windows "off" means YourMac reduceMotion on.

12 MOUSE
- SPI_GETMOUSE / SPI_SETMOUSE use an int[3]: {threshold1, threshold2, acceleration} (spi.md:1132, 1456; sdk-api nf-winuser-mouse_event.md:314-316).
- "Enhance pointer precision" means acceleration != 0 (windhawk-topbar.wh.cpp:39454-39457).
- Registry mirror: HKCU\Control Panel\Mouse MouseSpeed "1", MouseThreshold1 "6", MouseThreshold2 "10", all REG_SZ (winutil tweaks.json:1782-1805).
- Leave it, and leave SPI_GETWHEELSCROLLLINES (default 3, spi.md:1287).

13 FONT SMOOTHING (optional)
- SPI_SETFONTSMOOTHING 0x4B with uiParam TRUE, then SPI_SETFONTSMOOTHINGTYPE 0x200B with pvParam = FE_FONTSMOOTHINGSTANDARD (1) by value (ClearType is 2) (spi.md:837, 878; crate :3754/:3757/:6541/:6544).
- Rust: SystemParametersInfoW(SPI_SETFONTSMOOTHINGTYPE, 0, Some(FE_FONTSMOOTHINGSTANDARD as usize as *mut c_void), SPIF_UPDATEINIFILE|SPIF_SENDCHANGE)
- Read SPI_GETFONTSMOOTHINGTYPE 0x200A with pvParam = UINT*.
- What you see: grayscale antialiasing with no colour fringes, and lighter, softer text. Chromium uses subpixel rendering only when ClearType is on (ui/gfx/font_render_params_win.cc:85-94) and caches this in its renderer and GPU processes (TODO at :130-131), so Chrome, Edge and VS Code need a restart.
- Windows does not thicken glyphs the way macOS does, so text looks thinner than on a Mac. It looks blurrier at 100-125% scaling.

14 CONTEXT MENU
- Use Windhawk mod id `explorer-context-menu-classic` (setting overrideWithCtrl, default true; explorer-context-menu-classic.wh.cpp:2-11, 27-33). It hooks explorer.exe, changes no registry, and is undone by disabling the mod.
- Enable it only when classic menus are themed. The modern menu's icon row and "Show more options" are not Mac-like, but unthemed classic menus look worse.
- Registry trick, for reference only: an empty default value under HKCU\Software\Classes\CLSID\{86ca1aa0-34aa-4e8b-a509-50c905bae2a2}\InprocServer32. Per the local readme, a Nov 2026 25H2 update also needs {51668040-5e31-4023-bbe3-149163bd80f1} (wheel-context-menu.wh.cpp:85-92, 4604-4611; explorer-home-devices.wh.cpp:2840-2856). It needs an Explorer restart and updates have undone it. NOT recommended.

15 DESKTOP ICONS
- Already handled: the desktop surface sits directly above Progman/WorkerW (tracker.rs:334-362; desktop.cjs:9; surfaces.tsx:79-89).
- Grep found no HideIcons or SSF_HIDEICONS code in YourMac.
- Do not change the person's HideIcons setting.
- Optional, non-persistent: ShowWindowAsync on the SysListView32 child of SHELLDLL_DefView with SW_HIDE (desktop-icon-dock.wh.cpp:1340-1378; crate ShowWindowAsync :2572). It reverts on Explorer restart.
- Reading: SHGetSetSettings(SSF_HIDEICONS=0x4000). In windows 0.101 it takes SHELLSTATEA (UI/Shell/mod.rs:3439, 58686).

16 COPILOT KEY
- It sends LShift+LWin+F23; VK_F23 = 0x86 (remap-copilot-key.wh.cpp:17, 267-268; crate KeyboardAndMouse/mod.rs:937). keys.rs does not handle it yet.
- Add to the state machine: when F23 goes down while Win is held:
  - swallow the F23 down and up events;
  - set win_used = true and win_needs_mask = true, so the existing 0xE8 mask stops Start from opening (keys.rs:12-17, 513-560);
  - emit Hotkey::Spotlight (configurable).
- Leave the Windows page ms-settings:personalization-textinput-copilot-hardwarekey alone (start-everything.wh.cpp:10581).

17 WIN SHORTCUTS
- Already mapped (docs/shell-mode.md table). Win+E etc. pass through (keys.rs:782-786).
- Keep Win+V, Win+. and Win+Shift+S.
- Optionally swallow Win+Z and Win+W in the hook.
- I could not verify the DisabledHotkeys registry value, so do not use it.

CORNER RADIUS / SHADOW
- There is no per-user registry value or SPI. DWMWA_WINDOW_CORNER_PREFERENCE is per window and only offers round, small or none (sdk-api ne-dwmapi-dwmwindowattribute.md:156-160).
- The radius and shadow need dwm.exe mods: custom-corner-radius (setting `radius`, Win11 default 8 per its description) and native-shadow-tuner. That belongs to the theme-engine topic.
- acrylic-effect-radius-changer says it works on Windows 10 only (its readme).

=== D. LAUNCHPAD / MISSION CONTROL / SPOTLIGHT ===
Current state:
- .launchpad uses rgba(30,30,40,0.28) plus backdrop-filter blur(44px) (overlays.css:188-197).
- In shell mode it lives in the transparent full-display overlay window (surfaces.tsx:169-215; desktop.cjs:104-105). There backdrop-filter only sees the page's own, transparent content, so real windows show through unblurred.
- Spotlight and menus have the same problem: --popover-bg is 80% alpha (tokens.css:58,100) over crisp windows.

Option 1, RECOMMENDED for Launchpad: YourMac's own wallpaper, blurred.
- The source is the same one the desktop surface draws: settings.wallpaper id → wallpaperById (wallpapers.ts:49-51), the custom data URL in IndexedDB 'yourmac.wallpaper.custom' (wallpapers.ts:54-60), the darkCss variant, and the 'yourmac:wallpaper' event (Wallpaper.tsx:7-27).
- Add useBlurredWallpaper():
  - For url() wallpapers (public/wallpapers/*.svg, custom): draw the image "cover"-fitted onto an OffscreenCanvas at about 1/8 of screen size, padded by 3r to avoid dark edges, with ctx.filter = 'blur(r) saturate(1.4)' where r ≈ 6-8 canvas px (≈50-60 CSS px).
  - Crop the padding, convertToBlob, and cache the blob URL keyed by id|theme|custom|size. Revoke the old URL when the wallpaper changes.
  - For pure-CSS gradient wallpapers (aurora, sky, graphite, silver), use the CSS as is.
- In Launchpad.tsx render <div className="lp-bg" style={{background: url cover}}/> plus the existing tint as the first child of .launchpad (Launchpad.tsx:118), and remove backdrop-filter.
- Fade .lp-bg in by opacity and scale only the pages. The opaque background hides the windows, as on macOS.
- The simple fallback is <Wallpaper blur={40}/> (already supported, Wallpaper.tsx:23-26), but a full-screen CSS blur under animated icons costs GPU on every frame.

Option 2 (Electron acrylic) rejected for Launchpad:
- What Electron 45.8.3 supports: backgroundMaterial 'auto' | 'none' | 'mica' | 'acrylic' | 'tabbed' (node_modules/electron/electron.d.ts:4314, 3706). 'acrylic' maps to DWMSBT_TRANSIENTWINDOW (electron v45.8.3 shell/browser/native_window_views.cc:105-115, 1659-1690). It needs Windows 11 22H2 (returns early below that, :1662-1665; YourMac hasAcrylic() checks build 22621, desktop.cjs:24-29).
- DWMSBT_TRANSIENTWINDOW is "Desktop Acrylic, also known as Background Acrylic" (sdk-api ne-dwmapi-dwm_systembackdrop_type.md:57-59). That "reveals the desktop wallpaper and other windows that are behind" (acrylic.md:38), so it DOES blur other windows.
- Reasons against it here:
  - it shows the windows, where Launchpad should show the desktop picture;
  - the blur radius is fixed;
  - it turns solid when the window is inactive, on battery saver, or with transparency off;
  - Microsoft's guidance is "Don't put desktop acrylic on large background surfaces" (acrylic.md:99).

Option 3 (DWM thumbnails) rejected:
- DWM_THUMBNAIL_PROPERTIES only has rects, opacity, visibility and client-only fields (crate Graphics/Dwm/mod.rs:383-390); there is no blur.
- The destination must be a top-level window owned by the calling process (sdk-api nf-dwmapi-dwmregisterthumbnail.md:59,77). The helper cannot draw into Electron's windows. The thumbnail also draws above the page's HTML.
- Better kept for live previews in a helper-owned window, as genie.rs already does.

Mission Control:
- Keep the dimmed wallpaper (native.css:69-71) but use the same resolved background.
- Bug: wallpaperById('custom') falls back to WALLPAPERS[0], and darkCss is ignored, at src/shell/native/mission.tsx:152 and :165 and src/shell/overlays/MissionControl.tsx:105.
- A light pre-blur is optional.

Spotlight: acrylic works because Spotlight is active while open and is transient (acrylic.md:53, 98).
- Add a surface kind 'panel' (surface:panel:<display>). Pre-create it hidden so Spotlight opens instantly.
- Options, copied from the working vibrant app windows (desktop.cjs:111-137): frame:false, thickFrame:true, roundedCorners:true, backgroundColor '#00000000', backgroundMaterial 'acrylic', resizable:false, focusable:true, alwaysOnTop at the 'pop-up-menu' level, no transparent:true.
- Extend the regexes at desktop.cjs:149, 278 and 402, the switch at :86-109, and KINDS/COMPONENT in host.tsx:28-29.
- The page draws a light tint with alpha ≈0.35-0.5 and a 0.5px inset border, and no backdrop-filter.
- Resize the window to the panel height with setBounds.
- Fallback when build < 22621, EnableTransparency=0, or battery saver is on: keep it in the overlay with an opaque popover background (alpha ≥0.95).
- The same 'panel' window can later host Control Center and Notification Center.
- Known limitation of YourMac's vibrant app windows: they go solid when inactive (acrylic.md:85).

=== E. ICON PACK (your request; outside this topic) ===
There is no icon-pack mechanism yet; grep for iconPack / customIcons found nothing.
- Every surface (Launchpad tiles Launchpad.tsx:40-52, Dock, Spotlight) renders through AppIcon and NativeAppIcon({src}) (src/icons/AppIcon.tsx:570). That is the single hook point.
- Suggested design: %APPDATA%\YourMac\IconPacks\<pack>\manifest.json, mapping "app:<id>", "exe:<basename or full path>" and "aumid:<id>" to png/svg/ico files. Serve them through the existing yourmac-file protocol (main.cjs:1364).

=== F. DEVICE TESTS NEEDED ===
- For each Explorer\Advanced, DWM and DynamicScrollbars write: check whether it applies without an Explorer restart.
- Check whether the acrylic tint follows nativeTheme.themeSource.
- Check the Launchpad pre-blur timing on the laptop's iGPU (target under 30 ms, once per wallpaper change).

## Ceilings
- CSS backdrop-filter can never blur other processes' windows. Real behind-window blur is possible only through DWM system backdrops (Electron backgroundMaterial), and they cannot be tuned: fixed blur radius (30 per the acrylic-effect-radius-changer readme; that mod says it works only on Windows 10), no per-window blur amount.
- Background acrylic turns solid when the window is inactive, on Battery Saver, on low-end hardware, and when Transparency effects is off (acrylic.md:76-85). True Mac-style vibrancy on inactive windows is not available through a documented API.
- There is no documented per-user setting for DWM window corner radius or shadow size. DWMWA_WINDOW_CORNER_PREFERENCE only offers round/small/none. Anything more needs dwm.exe injection (Windhawk mods such as custom-corner-radius and native-shadow-tuner).
- Chrome, Brave and VS Code keep classic scrollbars whatever DynamicScrollbars says: Chromium's OverlayScrollbar feature is off by default on Windows. YourMac cannot safely change other browsers' flags.
- Classic Win32 dialogs and common controls do not follow Windows dark mode, so some light surfaces remain.
- Grayscale font smoothing cannot reproduce macOS glyph thickening, so text stays thinner than on a Mac. Running Chromium apps only pick up the change after a restart.
- The Copilot-key remap and the Win-key shortcuts work only while the helper's keyboard hook is running.
- DWM thumbnails cannot be blurred and cannot be drawn into Electron's windows from the helper process.

## Risks
- Overriding accessibility choices: DynamicScrollbars, client-area animation and EnableTransparency are accessibility or preference settings. Forcing them against the person's deliberate choice is wrong, so keep them read-only or offer them with a prompt.
- Broadcast stalls: SendMessageTimeout to HWND_BROADCAST can block for timeout × the number of hung windows. Run every broadcast, and every SPIF_SENDCHANGE call, on a worker thread, never on the server thread.
- Explorer restart: the snap, shake, DWM ColorPrevalence and CLSID changes may need one. An automatic Explorer restart would recreate the taskbar and drop the AppBars, breaking shell mode. Never restart Explorer automatically.
- Appearance feedback loop: writing AppsUseLightTheme while YourMac appearance is 'auto' would loop with the prefers-color-scheme listener in theme.ts. Only write when the appearance is explicitly light or dark.
- Clobbering later changes: restoring blindly would undo changes the person made in Windows Settings after YourMac applied its values. Compare the current value with the applied value before restoring.
- The existing --restore runs on every update (installer.nsh). If tweaks are tied to it, the theme would flip on each update. Use a separate --restore-tweaks flag, only on a real uninstall.
- Group Policy or MDM values, for example NoWindowMinimizingShortcuts, can override the HKCU writes. Verify by reading back after writing.
- The CLSID context-menu trick has been undone by Windows updates and, per the local readme, needs a second CLSID on newer builds. Prefer the Windhawk mod.
- GPU cost: a full-screen CSS blur under the animated Launchpad icons could drop frames on the iGPU. Use the cached pre-blurred bitmap.
- The Genie team is editing native/helper right now. The SPI_SETANIMATION (iMinAnimate) change must be coordinated with win/genie.rs to avoid two owners of one setting.
- The Chromium line numbers come from chromium/chromium main (fetched 2027-01-01), not the exact Chromium branch inside Electron 45. Feature names and defaults may differ slightly there.

## Unverified
- Whether EnableSnapAssistFlyout, EnableSnapBar, SnapAssist, DisallowShaking, DWM ColorPrevalence, and DynamicScrollbars (for WinUI apps) take effect live after a registry write plus broadcast, or need an Explorer restart or sign-in.
- The minimum Windows 11 builds for EnableSnapAssistFlyout (believed 21H2) and EnableSnapBar (believed 22H2), and the Windows 11 default for title bar shake.
- Whether the Windows 11 'Animation effects' toggle maps only to SPI_SETCLIENTAREAANIMATION or also changes other SPI flags.
- Whether DWM's acrylic tint follows DWMWA_USE_IMMERSIVE_DARK_MODE, and therefore nativeTheme.themeSource.
- Whether prefers-reduced-transparency is exposed to CSS in Electron 45's Chromium, and the exact name of the overlay-scrollbar feature in that Chromium branch.
- Edge's default scrollbar behaviour. Whether VS Code and Office follow Windows dark mode by default: VS Code needs window.autoDetectColorScheme, Office needs 'Use system setting'; not checked in their sources.
- The need for the second context-menu CLSID {51668040-5e31-4023-bbe3-149163bd80f1}; the only source is a local windhawk-mods readme.
- Whether Windows 11 24H2 'Energy saver' is reported through SYSTEM_POWER_STATUS.SystemStatusFlag.
- Whether precision touchpads ignore 'Enhance pointer precision'.
- That the Copilot key exists on this person's laptop.
- macOS reference details: how Mission Control's background is treated (dimmed or blurred), and the Spotlight corner radius.
- The DisabledHotkeys registry value: no source found, so it is not recommended.
- The live and GPU behaviour of all of the above on the person's actual hardware. No Windows machine was available; everything here comes from reading source and documentation.
