REVIEW OF THE FIVE PHASE 3 SPECS (read-only; nothing under /home/user/YourMac was changed. My scratch work is in /tmp/claude-0/s/878972216675/scratchpad/p3research/review/)

Baseline check: local windhawk main (929b711c) differs from tag 2.0.0-beta.1 (1b0004cf) only in README.md and ARCHITECTURE.md. I fetched both commits and ran git diff --stat. So every CLI and engine line cited below also holds for the shipped beta.1 binary.
I recomputed the installer hashes and they match the specs: 5116cc17…3c8f (v1.7.3) and c1b437e0…f4f4 (2.0.0-beta.1).

==================== CROSS-SPEC CONFLICTS (fix these first) ====================
C1. Traffic lights are specified twice.
- The windhawk spec turns on caption-buttons-customizer (Tier B3 macos style, plus L3 custom images).
- The traffic spec rejects that mod and builds its own overlay.
- The customizer's circles are global to DWM glyphs: caption-buttons-customizer.wh.cpp:145, "The circles or custom images are global. Excluded apps keep them too".
- Decision: overlay by default. Remove B3 and L3 from the preset. If the person enables the customizer anyway, turn the overlay off for DWM-captioned windows (detect it with `mod list --json`).

C2. "Your own icon pack" has five different storage roots and manifest formats:
- windhawk L1: %APPDATA%\YourMac\icons\overrides + IconPacks\<Name>\pack.json
- traffic: %APPDATA%\YourMac\packs\<id>\window-buttons
- cursor: %LOCALAPPDATA%\YourMac\Packs\<id>\pack.json with "type":"pointers"
- icons: userData/custom-icons + icon-packs/<id>/icon-pack.json
- winsettings: IconPacks\<pack>\manifest.json
Pick one root and one versioned pack.json with typed sections: icons, pointers, windowButtons, and optionally windows for Resource Redirect. Make the icons spec the L1 implementation and delete windhawk L1 and winsettings section E.

C3. Restore state and flags are duplicated:
- cursor has appearance-state.json and --restore-appearance;
- winsettings has tweaks-state.json and --restore-tweaks.
Use one record and one flag, called only inside the `${ifNot} ${isUpdated}` block. Verified: build/installer.nsh runs `--restore` on updates too.

C4. iMinAnimate already has an owner (winsettings item 9 duplicates it):
- Phase 2 implemented it in win/genie.rs (min_animate/set_min_animate, session-only fWinIni 0, about lines 53-89);
- it is recorded in state.rs (minimize_animation_original, lines 20-24, included in is_dirty);
- the watchdog undoes it (watchdog.rs:103).
Drop item 9 from the tweaks module.

C5. Elevation:
- Windhawk writes need admin.
- YourMac installs per user (build/installer.nsh comment; package.json build.nsis.perMachine=false). A grep finds no elevation code anywhere.
- The traffic spec needs the helper to stay non-elevated (UIPI).
So a separate one-shot elevated runner is required (see W-M1).

==================== windhawk ====================
Verified:
- CLI surface, global flags, JSON envelopes and exit codes (error.rs:137-167).
- App-settings keys (validate/app_settings.rs:27-47) and the restart rule (core app_settings.rs:320-324).
- `settings write` needs every declared key and array indexes with no gaps (validate/mod_settings_map.rs:1-6).
- Boolean parsing (mod_settings.rs:266-273); config fields (commands/mods/config.rs:129-140).
- Include is pipe-joined (settings_io.rs:86-92).
- Engine exclude/include logic (all_processes_injector.cpp:392-403, 562-567).
- Explicit-include rule for critical processes (mod.cpp:255-262).
- Symbol server (symbol_enum.cpp:49).
- Every cited mod's header and settings keys, the theme names, OS26 Tahoe Glass (:393, :12655), the Resource Redirect keys and cache command, and caption-buttons readme lines 25/120/141/151-155.
- The OS26 theme bodies contain no FontFamily, image or http references.

Wrong:
W1. notifications-placement is GPL-3.0, not MIT (notifications-placement.wh.cpp:16).
W2. translucent-windows: "SysColors saved permanently" is false. sdk-api nf-winuser-setsyscolors.md:101 says "affects only the current session. The new colors are not saved". Keep the option off because of flicker (translucent-windows.wh.cpp:1383-1384).
W3. The injectIntoCriticalProcesses reason is wrong. winlogon is not in kCriticalProcesses (commented out, process_lists.h:47), so the engine already loads there. kCriticalProcessesForMods (:55-60) is only a mod-level filter.
  Correct statement: true removes kCriticalProcesses (lsass, csrss, services, dwm …) from the engine's exclude list. Mods still need an explicit non-wildcard @include unless that mod's PatternsMatchCriticalSystemProcesses is set (mod.cpp:255-262). Add the rule: never `mod config set <id> patternsMatchCriticalSystemProcesses true`.
W4. error.rs:406's "run as administrator" hint is printed in text mode only. JSON callers must check error.details.osError == 5 (error.rs:381, :631).
W5. `mod list` rows sit under data.mods (list.rs:242).

Previously unverified, now resolved:
- The export archive is JSON with "format":"windhawk-user-data-v1" (domain/src/user_data/deserialize.rs:69; serialize.rs:15).
- Core storage uses the 64-bit registry view throughout (windows/src/registry.rs:2, :136). Only the installer's "language" value is 32-bit (windows/src/storage.rs:148-152).

New unverified risks:
- Both installers contain URLs for windhawk-dependencies (compiler-1.6.7z, winrt_winui…7z, windhawk-ui-1.0.7z) and the WebView2 bootstrapper (go.microsoft.com/fwlink/p/?LinkId=2124703) (str20b1.txt).
- The 18.6 MB 2.0 installer seems to bundle only compiler libraries (list20b1.txt).
- So a silent install probably downloads these files, and our SHA-256 pin does not cover them. Treat the install as needing network, and check on the device.
- 2.0 also has /SKIP_INSTALL_WEBVIEW2, which the spec's switch list misses.
- The theme READMEs (OS26 needs acrylicblur and dark mode) are not in the local sources.

Missing:
W-M1. Elevated runner. Example: `yourmac-helper.exe --deep-theme <plan.json> --result <file>`, launched with ShellExecuteExW, verb "runas" (UI/Shell/mod.rs:4459). One UAC prompt per apply or restore batch. It owns the download, the checks, the installer, every CLI call and the journal.
W-M2. TOCTOU: never check a file in a user-writable folder and then run it elevated. The runner should download into an admin-only folder (ACL: Administrators/SYSTEM write, Users read), check that copy while holding it open without FILE_SHARE_WRITE, then run it.
W-M3. WinVerifyTrust returns i32, where 0 means trusted (WinTrust/mod.rs:51). It needs WINTRUST_DATA with WTD_STATEACTION_VERIFY (:1262), then CLOSE. Read the signer from that same check with WTHelperProvDataFromStateData / WTHelperGetProvSignerFromChain (:45/:39), not from a separate CryptQueryObject parse.
W-M4. 2.0 per-account configs: journal `mod user-config status <id>`. While an account config is active, reads and writes go to it (core/src/services/user_scope.rs:1-8). dwm.exe runs under its own account, so Tier B mods probably read the global config (my inference). Ask the person before applying if an account config is active.
W-M5. Resource Redirect (@include *) parses pack DLLs inside elevated processes, so the L2 output folder must be admin-write-only and built by the runner.
W-M6. change-more-fonts preset: General.FontFamily is missing, and the default is "Tahoma". It must be set before enable.
W-M7. Restoring with `settings write` fails if the mod was updated since the snapshot. Merge settingsBefore with `mod settings defaults` first.
W-M8. YourMac uninstall: the per-user silent uninstaller cannot run the elevated restore. Decide the behaviour: offer "Remove Deep theme" in Settings, or have the uninstaller show a UAC prompt, or leave Windhawk installed and tell the person.

==================== traffic ====================
Verified:
- Every windows-crate constant and API named.
- Chromium's hit-test table (browser_caption_button_container_win.cc:93-136) and "always on the right" (windows_caption_button.cc:77).
- kCaptionButtonTopInset is at browser_frame_view_win.cc:354, not ~345.
- frosted-window-blur:1137-1142; explorer-new-look:8365-8378 and :8398-8400; winstant:195-200.
- caption-buttons lines 141/151/154/155/272/275 and RenderGlyph (:1927-1959); tokens.css and window.css values.
- filter.rs:61 already drops WS_EX_TOOLWINDOW and WS_EX_NOACTIVATE windows, so overlays will not leak into the Dock or Mission Control.

Corrections:
T1. WM_GETTITLEBARINFOEX across processes is real use, not only an inference. minimize-to-tray is a windhawk.exe tool mod (@include windhawk.exe, :10) and sends it to other apps' windows. It is still undocumented.
T2. win_event_proc is now at win/mod.rs:846-868; cite it by name. The claim about what it filters is correct.
T3. For Explorer, find the child the way explorer-new-look does: walk GW_CHILD for a visible TITLE_BAR_SCAFFOLDING_WINDOW_CLASS (:8368-8377), instead of ChildWindowFromPointEx.
T4. png is a Windows-only dependency (Cargo.toml [target.'cfg(windows)'.dependencies]). The Linux unit tests for "pack fallback" cannot decode PNG unless png moves to [dependencies].

Missing:
- Mutual exclusion with the customizer (C1).
- An Office probe in selftest or on the device before Office is listed as supported.

==================== cursor ====================
Verified:
- Crate values: SPI_SETCURSORS=87 (:6521), SPIF flags, SPI_GET/SETCURSORSHADOW 4122/4123, OCR_* (:5656-5672), SYSTEM_CURSOR_ID (:6722), SetSystemCursor (:2439), HCF_HIGHCONTRASTON, and the registry APIs.
- All cited Windhawk mod lines.
- tiny-skia 0.12.0: BSD-3-Clause, published 2026-02-02; dependencies and features std/simd/png-format as stated (crates.io API).
- PMv2 (win/mod.rs:936), WM_DISPLAYCHANGE (:897), and the temp-file-plus-rename save in state.rs.

Wrong:
K1. The crate has no OCR_NWPEN, OCR_PIN or OCR_PERSON; only IDC_PIN and IDC_PERSON exist (:4421-4422). Use SYSTEM_CURSOR_ID(32631), (32671) and (32672).
K2. Step 9 (check IDC_ARROW's hotspot at the effective size) is unreliable. animated-dynamic-cursor.wh.cpp:1465-1467 says the handles Windows hands out "can stay at the smallest size". Check the hotspot against the returned bitmap's own width, and log a mismatch as a warning, not a rollback.
K3. "Schemes\YourMac" is a value named YourMac inside the key HKCU\Control Panel\Cursors\Schemes. It is not a subkey.
K4. The cited Windhawk ANI writer puts single-image CURs in each frame (count=1, cursor-scheme-extension.wh.cpp:2199-2202), so it proves nothing about multi-size frames. Default to single-size .ani files at the effective size, regenerated when size or DPI changes, until selftest proves multi-size frames work. This also removes the 3.28 MB files.

Missing: C2 and C3.

==================== icons ====================
Verified:
- Electron 45.8.3. Its Clipboard interface has only clear/has/read/readText/write/writeText (electron.d.ts:7462-7500), so there is indeed no readImage.
- iconFit FULL_MIN 96/256 and FULL_SIZE 0.8 (iconFit.ts:36-38).
- iconmeta.cjs:87 does not export CORNER.
- handle/trustedSender (main.cjs:130-139); serveAppIcon headers (:667); settings merge (settings.ts:171); Erase all (content.tsx:180-182); TILE (shapes.ts:31); hidden apps in the registry (apps/registry.ts:171).

Corrections:
I1. The generic yourmac-file branch ignores the URL host and serves any path toHost accepts (main.cjs:1364-1375). The custom-icon and icon-pack branches must come before that fall-through.
I2. external.ts is at src/shell/native/external.ts (appKeyOf :56, programPathOf :203). IconStyle is at themes.ts:23.
I3. CSP img-src allows https: and http: (main.cjs:1346). The rule of building icon URLs only from hashes and ids is therefore the only barrier against remote icons, so keep its unit test.

Missing:
- Make this spec the single L1 (C2).
- Optional hand-off to Windhawk L2 for Windows-wide icons.
- Passing a base64 literal of up to 16 MiB through executeJavaScript is heavy. Lower the cap or send chunks, and measure it.

==================== winsettings ====================
Verified:
- Chromium watches Personalize with KEY_NOTIFY and reads AppsUseLightTheme and EnableTransparency (os_settings_provider_win.cc:205-214). DynamicScrollbars defaults to 1 (:253-261).
- OverlayScrollbar is disabled by default on Windows (native_theme_features.cc).
- Disable_Snap_Layouts.reg values.
- MOUSEWHEEL_ROUTING_MOUSE_POS=2 (:5369); RegSetKeyValueW's dwtype is u32 (:666).
- SPI doc text: wheel routing (spi.md:1207-1211) and font smoothing type passed by value (spi.md:878-885).
- hasAcrylic checks build >= 22621 (desktop.cjs:25-28).
- The Mission Control wallpaper bug is real: wallpaperById falls back to WALLPAPERS[0] (wallpapers.ts:49-51), used at mission.tsx:159,172 and MissionControl.tsx:107.

Corrections:
S1. Drop item 9 (C4).
S2. Chromium's dark mode follows only AppsUseLightTheme. SystemUsesLightTheme affects only shell surfaces. Still write both.
S3. Re-anchor lines: themeSource is at main.cjs:1504; "shell.restore" at win/mod.rs:801; the worker thread spawns at :707 and :792.

Missing:
- C3.
- Tie appearance sync to the Windhawk preset: the Explorer Styler's acrylic needs EnableTransparency=1, and the OS26 themes' dark-mode requirement is unverified. So re-check the Windhawk theme choice when appearance changes.