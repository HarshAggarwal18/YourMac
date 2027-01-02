# windhawk

## Summary
I finished the research without changing anything under /home/user/YourMac. My only scratch files are in /tmp/claude-0/s/878972216675/scratchpad/p3research/ (downloaded installers, winget manifests, parser scripts).

Which Windhawk to use:
- The current stable release is v1.7.3, in winget with SHA-256 5116CC17…3C8F and silent switches `/S /STANDARD`. It does not include windhawk-cli. I checked this by listing the installer's contents.
- The CLI (with `--json`) ships only in the pre-release 2.0.0-beta.1. That build is not in winget, so the only SHA-256 is the one I computed from the GitHub release file: c1b437e0…f4f4.
- Both installers are signed with a Certum Code Signing 2021 CA certificate. Subject: O=Open Source Developer, CN contains "Michael Maltsev". I only parsed the signatures; I did not verify them cryptographically.
- Recommendation: install 2.0.0-beta.1 when Windhawk is not already present, because a preset that can be scripted and undone needs the CLI. If the person already has 1.7.x, do nothing until they agree.

The spec covers:
- every CLI command, with its source file and line;
- how to find an installed Windhawk;
- how to let mods run inside dwm.exe: add it to `engine.include`, and never turn on inject-into-critical-processes;
- exact settings for 3 mods on by default (Tier A: Explorer Styler, Notification Center Styler, Notifications Placement);
- 4 optional Explorer mods, 3 opt-in dwm.exe mods (Tier B) and a list of mods to avoid;
- a change journal with snapshot and restore steps, and silent uninstall;
- how to check the download.

The icon section you asked for has three levels:
1. **YourMac's own icon overrides:** your own PNG/ICO per app, or a whole icon pack, for the Dock, Launchpad, Spotlight and Mission Control.
2. **Windows-wide icon packs:** uses the Resource Redirect mod (`themePaths` plus a `theme.ini` file). YourMac's helper would build the icon files with existing windows-crate functions.
3. **Your own images for the window buttons:** through the caption-buttons mod (`style=custom` plus an icon folder).

The biggest limit: changes to the window buttons and title bar do not reach Chrome, Edge, Brave, Office or VS Code, which are most of the person's daily apps.

## Spec
DEEP THEME PRESET ON WINDHAWK: IMPLEMENTATION SPEC (research as of 2027-01-01; every fact points to the file or line I read; anything I could not check is in "unverified")

====================================================================
1. WHICH WINDHAWK AND HOW TO INSTALL IT
====================================================================
1.1 Available versions
- Stable: v1.7.3. Source: `git ls-remote --tags` on github.com/ramensoftware/windhawk, where the newest non-prerelease tag is v1.7.3, and the winget manifest manifests/r/RamenSoftware/Windhawk/1.7.3/RamenSoftware.Windhawk.installer.yaml (ReleaseDate 2025-12-09).
  InstallerUrl: https://github.com/ramensoftware/windhawk/releases/download/v1.7.3/windhawk_setup.exe
  InstallerSha256 (winget): 5116CC1703384AAC88B8D7A3B57F172AEA5DA32B6DF7355FB2F8247D23813C8F. My own download matched it: 11,570,480 bytes.
  InstallerType nullsoft, Scope machine, ElevationRequirement elevationRequired, Architecture x86, Silent "/S /STANDARD", SilentWithProgress "/S /STANDARD", UpgradeBehavior install, Protocols windhawk.
  Older winget entries: 1.7.2 AB9F389AE946C74611A34171F24E9302ADF2949CD11B87A5C01AEE35A5A4B09B; 1.7.1 43A799CFD02EC07A835D3BB0B76A0D019622C4483AAD11F7A87A622FDF22363C.
  The 1.7.3 installer contains NO windhawk-cli. Its 7-Zip listing shows windhawk.exe (x86, FileVersion 1.7.3), uninstall.exe, windhawk-x64-helper.exe, Engine\, Compiler\ and UI\ (based on VS Code).
- Pre-release: 2.0.0-beta.1. Tag 2.0.0-beta.1 is commit 1b0004cf9099d13b8020672d6130d4809e914a84. Local main agrees: src/windhawk/shared/version.h has VERSION 2.0.0 and VERSION_PRERELEASE "-beta.1"; src/windhawk-core/Cargo.toml:23 has version = "2.0.0-beta.1". Earlier pre-release tags are 2.0.0-alpha.1 to alpha.8.
  InstallerUrl: https://github.com/ramensoftware/windhawk/releases/download/2.0.0-beta.1/windhawk_setup.exe (18,638,520 bytes).
  SHA-256: c1b437e0a4684966aafa19a61f74994d069f72d602df273d7ebf7b6bc0fce4f4. I computed this myself; there is no winget or other independent source to compare against. winget returns 404 for every 2.0.* version and for the package ids RamenSoftware.Windhawk.Beta, .Preview, .Prerelease and .PreRelease.
  Contents: windhawk-cli.exe (x64, FileVersion 2.0.0-beta.1, "Windhawk CLI"), windhawk-core.dll, windhawk-ui.exe (Tauri; needs WebView2, which the installer checks for and installs), windhawk-mod*.exe, command-line.txt and uninstall.exe.
- Answer to "is windhawk-cli with --json in a released build?" No. It exists only in 2.0.0-beta.1. ARCHITECTURE.md lists windhawk-cli.exe as part of windhawk-core, which is 2.0 only.

1.2 Installer switches
- `/S /STANDARD` come from the winget manifest.
- Other switches, found as strings in the NSIS header I decompressed: 1.7.3 has /SAFEMODE /SKIP_INSTALL_COMPILER /SKIP_INSTALL_WINRT /SKIP_INSTALL_UI /SKIP_SCHEDULED_TASK_UI /SKIP_SCHEDULED_TASK_UPDATE /STANDARD /PORTABLE /LANG= /RUN /AUTO_UPDATE /SKIP_INSTALL_ALL. 2.0 adds /AUTO_REINSTALL and /DEVTOOLS.
- Use only `/S /STANDARD`. Never use /PORTABLE.

1.3 Decision rule for YourMac
  a) Windhawk not installed: offer "Install Windhawk 2.0 beta for Deep theme".
     Download the pinned URL to %ProgramData%\YourMac\downloads\, check the SHA-256 and the Authenticode signature (section 4), then run elevated: `windhawk_setup.exe /S /STANDARD`. Wait for the process to exit, then confirm with the detection steps in 1.4.
     Record in the journal: installedByYourMac = true.
  b) Windhawk 1.7.x already installed: change nothing without explicit consent.
     Offer either (i) "Manual mode": YourMac shows the recommended mods and settings and opens https://windhawk.net/mods/<id> so the person installs them in Windhawk's own UI, or (ii) "Upgrade to 2.0 beta", after the section 3 snapshot (reg export plus a copy of %ProgramData%\Windhawk).
     How 2.0 behaves when installed over 1.7.3 is unverified.
  c) 2.0.x already installed: use its CLI as it is. Record installedByYourMac = false.
  - Do not automate 1.7.3. Mods are compiled from source by Windhawk, so writing registry values alone cannot install a mod, and 1.7.3 has no CLI.
  - Equivalent winget command for the stable channel: `winget install --id RamenSoftware.Windhawk --version 1.7.3 --exact --silent --accept-package-agreements --accept-source-agreements`. These are standard winget flags, but I did not check them against winget's source. The README documents only `winget install --id RamenSoftware.Windhawk`.

1.4 Finding an installed Windhawk, its version and its install path
- Uninstall key, written by the NSIS installer: SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Windhawk.
  Values: DisplayName ("Windhawk v1.7.3" or "Windhawk v2.0 beta 1"), DisplayVersion, InstallLocation, UninstallString ("<instdir>\uninstall.exe", quoted), Publisher "Ramen Software", DisplayIcon, URLInfoAbout https://windhawk.net/, NoModify, NoRepair.
  Read it with both KEY_WOW64_64KEY and KEY_WOW64_32KEY. The installer is 32-bit NSIS, so the WOW6432Node view is likely, but unverified.
- HKLM\SOFTWARE\Windhawk, value install_dir (NSIS string; 32-bit view likely). windows/src/storage.rs:131-152 says the installer writes "language" in the 32-bit view.
- <instdir>\windhawk.ini, section [Storage], keys EnginePath, UIPath, CompilerPath, AppDataPath, Portable, RegistryKey (app/storage_manager.cpp:261-290). The installer writes AppDataPath=%ProgramData%\Windhawk and RegistryKey=HKLM\SOFTWARE\Windhawk. If Portable=1, do not run Deep theme.
- Version: read the VERSIONINFO FileVersion of <instdir>\windhawk.exe.
  2.0 is present if <instdir>\windhawk-cli.exe exists. `windhawk-cli.exe --version` works because clap's `version` attribute is set (cli/src/args.rs:15).
  `windhawk-cli.exe update status --json` returns data.installedVersion and data.latestVersion (cli/src/commands/update.rs:55-57).
- Service name "Windhawk" (app/service_common.h:5). Scheduled tasks: WindhawkRunUITask and WindhawkUpdateTask, plus WindhawkRunBrokerTask in 2.0 (installer and uninstaller strings).

====================================================================
2. WINDHAWK CLI REFERENCE (2.0.0-beta.1; all from src/windhawk-core/cli/src/args.rs unless noted)
====================================================================
How to run it:
- Start "<instdir>\windhawk-cli.exe" from YourMac's elevated helper. Pass arguments as an argv array, with no shell.
- The app root comes from `--app-root <path>`, else WINDHAWK_UI_PATH, else the CLI's own folder if it contains windhawk.ini (cli/src/app_root.rs).
- Global flags: --json, --yes, --quiet, --arch auto|x64|arm64|all. `--yes` is required for `mod remove`, for `user-config enable/delete`, and for `update run`.
- Without elevation, HKLM writes fail. error.rs:406 adds the hint "run this command as administrator".

JSON output (cli/src/output.rs:90-106):
- Success: {"schemaVersion":1,"success":true,"data":...}
- Failure: {"schemaVersion":1,"success":false,"error":{"code","message","details?"}}

Exit codes (cli/src/error.rs:137-167): 0 ok, 1 generic, 2 usage, 3 environment invalid, 4 mod not installed, 5 not in repository, 6 repository unreachable, 7 compile failed, 8 restart required, 9 cancelled, 10 update in progress, 11 IO, 12 registry, 13 invalid request, 14 internal, 15 hotkey capture unavailable, 16 mod nuked, 17 source hash mismatch.

Commands:
- List installed mods: `mod list --json`, optionally with --enabled, --disabled or --update-available. Each row has id, version, name, author, description, enabled, updateAvailable, userRating, config, and optionally sourceSha256 and externalOffer.
- Show one mod: `mod show <id> --json`.
- Catalog (https://mods.windhawk.net/catalog.json): `repo list --with-installed --json`, `repo versions <id> --json`, `repo show <id> [version] --json`.
- Install a mod by id from the catalog: `mod install <id> <version> --disabled --json`.
  Other options: --file <path|->, --no-precompiled, --pch-folder, --strict, --replace. Leave out <version> to get the latest.
- Enable or disable: `mod enable <id> --json`, `mod disable <id> --json`.
- Change some settings: `mod settings set <id> key=value [key=value...] --json`.
  The batch is applied all at once and validated. Booleans accept true/false/1/0 and are stored as 1/0 (cli/src/validate/mod_settings.rs:266-316).
  Keys are flat: nested names use a dot (buttons.order); arrays use indexes (themePaths[0], controlStyles[0].styles[0]).
- Write settings from a JSON file: `mod settings write <id> <path|-> --dry-run --json`, then the same command without --dry-run.
  This replaces ALL settings. The map must contain every declared non-array setting, and array indexes must start at 0 with no gaps.
  For the preset, prefer `settings set`. Keep `settings write` for restoring a full snapshot.
- Read settings: `mod settings get <id> [key] --json`, `mod settings defaults <id> --json`, `mod settings options <id> --json`.
- Per-mod process rules: `mod config get <id> [field] --json`, `mod config set <id> <field> <values...> --json`.
  Fields you can set (cli/src/commands/mods/config.rs:129-140): loggingEnabled, debugLoggingEnabled, includeCustom, excludeCustom, includeExcludeCustomOnly, patternsMatchCriticalSystemProcesses, updatesDisabledForVersion. For string-array fields, each value is one argv element (config.rs:292-343).
- Dry run: the only one is `mod settings write --dry-run`. There is no global dry run, so YourMac must build its own "plan preview" by comparing the preset with `mod list` and `settings get`.
- Remove a mod: `mod remove <id> --yes --json`. This "removes config, source, DLLs, and profile entry".
- App and engine settings: `app settings get [key] --json` and `app settings set <key> <value> [--confirm-app-restart] --json`.
  Lists are comma-separated, and "" clears a list.
  Valid keys (cli/src/validate/app_settings.rs:27-47): language, disableUpdateCheck, disableRunUIScheduledTask, devModeOptOut, hideTrayIcon, alwaysCompileModsLocally, dontAutoShowToolkit, disableToolkitHotkey, modTasksDialogDelay, safeMode, loggingVerbosity, showExternalMods, engine.loggingVerbosity, engine.include, engine.exclude, engine.injectIntoCriticalProcesses, engine.injectIntoIncompatiblePrograms, engine.injectIntoGames.
  Changing safeMode, loggingVerbosity or any engine.* key needs a restart (core/src/services/app_settings.rs:320-324). Without --confirm-app-restart the CLI fails with RESTART_REQUIRED (exit 8).
- Export and import: `data export --out <file.json> --force --offline --json`. The default output is stdout; the source's own test uses "backup.json" (cli/src/commands/data.rs:738).
  Export selection flags: --app-settings/--no-app-settings, --mods all|all-except-local|none|id1,id2, --settings/--no-settings, --config/--no-config, --skip-settings/--skip-config/--with-settings/--with-config <ids>.
  `data inspect <file> --json`.
  `data import <file> --on-conflict overwrite|skip --confirm-app-restart [--no-precompiled] [--offline] --json`.
  Import does NOT remove mods that are missing from the archive. It installs mods disabled first, then enables them (core/src/services/user_data.rs:1-26). engine.include and engine.exclude are included in the archive; safeMode, disableRunUIScheduledTask and showExternalMods are not (user_data.rs ~510-540).
- Updates: `update status --json`. `update run --yes` exists; never run it automatically.
- Safe mode (emergency): `app settings set safeMode true --confirm-app-restart --json`, or `windhawk.exe -safe-mode` (documented in command-line.txt inside the 2.0 installer).
  Other windhawk.exe flags: -tray-only, -exit [-wait -timeout N], -restart [-tray-only], -restart-bg (app/app.cpp).

Allowing mods into dwm.exe (needed for Tier B only):
- Why it is needed: dwm.exe is a critical process (src/windhawk/engine/process_lists.h:21). Critical processes are added to the exclude list unless InjectIntoCriticalProcesses is set (engine/all_processes_injector.cpp:390-419, new_process_injector.cpp:88-116). A process is skipped when it matches exclude AND does not match include (all_processes_injector.cpp:562-567). A mod only enters a critical process if its own @include names it explicitly, without wildcards (engine/mod.cpp:250-290).
- Steps:
  1. `app settings get engine.include --json` and save the value in the journal.
  2. If "dwm.exe" is not in the list (compare ignoring case), run `app settings set engine.include "<old list>,dwm.exe" --confirm-app-restart --json`. The set command replaces the whole list, so always merge with the old value.
- NEVER set engine.injectIntoCriticalProcesses to true. It would open winlogon and the other critical processes to any mod that lists them (kCriticalProcessesForMods, process_lists.h:60).
- The underlying storage is HKLM\SOFTWARE\Windhawk\Engine\Settings, value "Include", a REG_SZ joined with "|" (core/src/services/storage.rs:96-245, settings_io.rs:48-92). Write it only through the CLI.
- Revert: `app settings set engine.include "<saved value, or empty>" --confirm-app-restart --json`.
- Mods that look up Windows symbols download them the first time they load. The engine's default symbol server is https://msdl.microsoft.com/download/symbols (engine/symbol_enum.cpp:49). Every Tier A and Tier B mod below references HookSymbols.

====================================================================
3. MODS (windhawk-mods HEAD 26109b4, 2027-01-01)
====================================================================
A mod with no license line is MIT (windhawk-mods README.md:21).
Install each mod in this order:
  1. `mod install <id> <ver> --disabled --json`
  2. `mod settings set <id> k=v ... --json`
  3. any `mod config set` lines
  4. `mod enable <id> --json`
Write a journal entry before each step.

--- TIER A: ON BY DEFAULT (no critical-process injection) ---

A1. windows-11-file-explorer-styler
- Version 1.7.2 (line 5). License GPL-3.0 (stated in a source comment; no @license line). @include explorer.exe (line 10). x86-64. Settings block lines 352-437.
- Setting keys: theme; backgroundTranslucentEffect ("", default, acrylicblur, acrylic, mica, micaAlt, none); backgroundTranslucentEffectRegion ("", explorerFrame); styleConstants[]; controlStyles[].target and controlStyles[].styles[]; themeResourceVariables[]; explorerFrameContainerHeight (0); xamlDiagnosticsHandling (alert, block, allow).
- Preset: `mod settings set windows-11-file-explorer-styler "theme=Translucent Explorer11"`, leaving backgroundTranslucentEffect at "", which uses the theme's default acrylic (theme defined at line 474, kAcrylic at line 497).
- Style choices for the YourMac UI:
  - "Clean" = theme=NoCommandBar (theme at line 507; hides the command bar).
  - "Liquid glass, dark mode only" = theme="OS26 Liquid Glass" plus backgroundTranslucentEffect=acrylicblur (requirement stated in the theme's README).
  - "Float" = theme=Float.
- Do NOT offer LiquidGlass (deprecated) or ZEUSosX_044 (known bugs: invisible tabs, drag problems).
- What it changes: a translucent acrylic Explorer frame, and restyled tabs, command bar and address bar. The themes contain no images or fonts (only Segoe UI).

A2. windows-11-notification-center-styler
- Version 1.8 (line 5). License GPL-3.0 (comment). @include ShellExperienceHost.exe and ShellHost.exe (lines 10-11). x86-64. Settings lines 368-418, key `theme` (line 370).
- Preset: `mod settings set windows-11-notification-center-styler "theme=OS26 Tahoe Glass"` (option at line 393, implementation at line 12655).
- What it changes: Windows' own notification center, the calendar flyout and toast notifications get a Tahoe-like glass look with dark tints. The theme embeds no images or fonts.

A3. notifications-placement
- Version 1.3 (line 5). MIT (default). @include explorer.exe and ShellExperienceHost.exe (lines 10-11). The mod states "Only Windows 10 64-bit and Windows 11". Settings lines 81-122.
- Keys: monitor (1), monitorInterfaceName (""), horizontalPlacement (right, left, center), horizontalDistanceFromScreenEdge (0), verticalPlacement (bottom, top, center), verticalDistanceFromScreenEdge (0), animationDirection (automatic, fromLeft, fromRight, fromTop, fromBottom).
- Preset: `mod settings set notifications-placement monitor=1 horizontalPlacement=right horizontalDistanceFromScreenEdge=0 verticalPlacement=top verticalDistanceFromScreenEdge=0 animationDirection=fromRight`.
- About the 24 px offset: the mod places notifications relative to the monitor's WORK AREA (rcWork, lines 266-272 and 576-610), and it scales distances from 96-DPI units with MulDiv(dpi/96). When YourMac's menu bar AppBar reserves its 24 DIP, do NOT add 24, because the offset would count twice.
- Only if the menu bar does not reserve space (overlay or autohide mode) set verticalDistanceFromScreenEdge=24. Offer a 0-32 slider for fine-tuning.

A4. icon-resource-redirect ("Resource Redirect")
- Version 1.3. License GPL-3.0 (comment). @include * (line 10). Because the pattern is a wildcard, it never enters critical processes (mod.cpp:250-290).
- Installed DISABLED with the preset. It is enabled only when the person adds an icon pack (section 5).

--- TIER A: OPTIONAL TOGGLES (OFF BY DEFAULT) ---

A5. macos-enter-rename
- Version 0.5.0. MIT. @include explorer.exe. Settings lines 47-53: desktopEnterRename (true).
- Enter renames the selected item, as in Finder. Warn that this changes what Enter does in Explorer.

A6. explorer-column-view
- Version 0.57. MIT (line 8). @include explorer.exe. x86-64. Settings lines 181-272.
- Preset when the toggle is turned on: EnableByDefault=false, so the person switches it on with ToggleShortcut "Ctrl+Alt+Shift+V" (the default).
- Other keys: Browsing.DefaultViewMode, Browsing.FolderExpansion, DefaultColumnWidth (300), and more.
- What it changes: Finder-style column view.

A7. change-more-fonts
- Version 1.3.0. MIT (line 8). @include lines 9-23 cover explorer, StartMenuExperienceHost, SearchHost, ShellExperienceHost, ShellHost, TextInputHost, SystemSettings, dwm.exe, Notepad, mspaint, Taskmgr, regedit, mmc, charmap and msinfo32. Settings lines 248-361.
- Offer it only after the person installs an OFL-licensed font themselves (for example Inter, SIL OFL 1.1). YourMac ships no fonts.
- Preset: General.FontFamily=<that font>, General.ChangeTitleBars=false.
- ALWAYS also run `mod config set change-more-fonts excludeCustom dwm.exe`, so it can never enter dwm even after Tier B adds dwm.exe to engine.include.

A8. macos-finder-explorer
- Version 1.0.0. GPL-3.0 (line 13). @include explorer.exe. Settings lines 346-445 (language, tags, quickLook).
- Experimental: merged 2026-12-26, about 23k lines. Only one of this mod and A1 may be on at a time, and it must not run alongside separate Quick Look or tag mods.

--- TIER B: OPT-IN, RUNS INSIDE dwm.exe (needs engine.include dwm.exe) ---
Before enabling Tier B:
- Check the Windows build: HKLM\SOFTWARE\Microsoft\Windows NT\CurrentVersion, values CurrentBuild and UBR.
- Show the build each mod was tested on, and warn if the person's build is different.
- Enable one mod at a time and confirm after each.

B1. custom-corner-radius
- Version 1.4. License GPL-3.0 (comment). @include dwm.exe (line 10). x86-64. Settings lines 72-125.
- Preset: radius=12, smallRadius=6, tooltipRadius=-1, roundMaximizedAndSnapped=none (perCornerRadius and excludedPrograms keep their defaults).
- The mod says "Disabling the mod instantly restores default behavior".

B2. native-shadow-tuner
- Version 0.9.4. MIT (default). @include dwm.exe (line 8). x86-64. Settings lines 105-145. Tested on uDWM 10.0.26100.9549.
- Preset: opacityPercent=180, sizePercent=150, dynamicShadows=false (the defaults, which give the larger, softer shadows). The UI slider should cover 120-220.
- Restores the original shadows when it unloads.

B3. caption-buttons-customizer
- Version 1.1. MIT (line 9). @include dwm.exe and explorer.exe (lines 10-11). x86-64. Settings lines 159-296. Tested only on Windows 11 25H2 build 26200.9457.
- Preset:
  - buttons.moveButtons=true
  - buttons.order=closeMinMax
  - buttons.buttonTighten=20 (effective up to about 20)
  - buttons.showDialogClose=true
  - buttonStyle.style=macos
  - buttonStyle.closeColor=#FF5F57, buttonStyle.minimizeColor=#FEBC2E, buttonStyle.maximizeColor=#28C840 (the defaults; plain hex colours, not assets)
  - buttonStyle.restartDwmOnUnload=false (the author's "Off (recommended)", line ~215)
  - titleText.titleAlign=center
  - titleText.centerOnText=true
  - titleText.hideMode=icon
  - titleText.iconClickable=false
  - keep exclusions.excludedApps "notepad.exe, taskmgr.exe, WindowsTerminal.exe" and exclusions.excludedClasses "CabinetWClass"
- Explorer is optional and needs BOTH of these:
  1. Remove CabinetWClass from excludedClasses.
  2. In A1, set "controlStyles[0].target=FileExplorerExtensions.FileExplorerTabControl" and "controlStyles[0].styles[0]=Margin=187,0,0,0". This comes from the mod's own readme.
- Revert: after the mod is disabled, the macOS or custom glyphs stay until dwm.exe restarts (line 186). YourMac must ask the person to sign out and back in.
- The mod refuses to load if dwm has restarted 4 or more times in one minute.
- Do NOT run center-titlebar alongside it.

--- AVOID ---
- mac-os-27-finder-bar: duplicates YourMac's menu bar. GPL-3.0; injects into windhawk.exe and explorer.exe.
- macos-gestures-mission-control 1.6.0: replaces Win+Tab and the gestures, so it clashes with YourMac's own Mission Control.
- windows-11-start-menu-styler 1.8 (OS26 Tahoe App Launcher): duplicates YourMac's Launchpad.
- macos-style-dock, mac-island-dock, macos-minimize-animation, genie-minimize-animation: duplicate YourMac's Dock and Genie effect.
- center-titlebar 1.1: runs in dwm, and duplicates caption-buttons centering.
- translucent-windows 1.8.2 (@include *): has no effect on Chromium, Electron, UWP or Qt apps. Its SysColors option is saved permanently through SetSysColors (the code reads the key "RenderingMod.Syscolors" at lines 6516 and 6559). If ever used, force SysColors off.
- office-skins 1.2.1: licensed CC-BY-ND-4.0.
- liquid-glass-context-menu 1.0.0: new, and finds menus by their English labels.
- explorer-translucent-menus 1.4.1: GPL-3.0-or-later. Possible later opt-in, not in the preset.
- Resource Redirect's built-in iconTheme packs (niivu, including the "Big Sur*" and "macOS*" names): no license information and Apple-derived. Always keep iconTheme="".

GPL note: YourMac only runs the CLI with ids and setting values. It must never copy or ship mod source code or theme code.

Preset data, stored by YourMac (for example as src/theme/deepThemePreset.json):
{ "schema":1,
  "windhawk":{"version":"2.0.0-beta.1","url":"https://github.com/ramensoftware/windhawk/releases/download/2.0.0-beta.1/windhawk_setup.exe","sha256":"c1b437e0a4684966aafa19a61f74994d069f72d602df273d7ebf7b6bc0fce4f4","args":["/S","/STANDARD"],"signer":{"subjectO":"Open Source Developer","subjectCNContains":"Michael Maltsev","issuerCN":"Certum Code Signing 2021 CA"}},
  "mods":[
   {"id":"windows-11-file-explorer-styler","version":"1.7.2","tier":"A","default":true,"settings":{"theme":"Translucent Explorer11"}},
   {"id":"windows-11-notification-center-styler","version":"1.8","tier":"A","default":true,"settings":{"theme":"OS26 Tahoe Glass"}},
   {"id":"notifications-placement","version":"1.3","tier":"A","default":true,"settings":{"monitor":"1","horizontalPlacement":"right","horizontalDistanceFromScreenEdge":"0","verticalPlacement":"top","verticalDistanceFromScreenEdge":"0","animationDirection":"fromRight"}},
   {"id":"icon-resource-redirect","version":"1.3","tier":"A","default":false,"installDisabled":true,"settings":{"iconTheme":""}},
   {"id":"macos-enter-rename","version":"0.5.0","tier":"A-opt","default":false,"settings":{"desktopEnterRename":"true"}},
   {"id":"explorer-column-view","version":"0.57","tier":"A-opt","default":false,"settings":{"EnableByDefault":"false"}},
   {"id":"change-more-fonts","version":"1.3.0","tier":"A-opt","default":false,"requiresUserFont":true,"settings":{"General.ChangeTitleBars":"false"},"config":{"excludeCustom":["dwm.exe"]}},
   {"id":"custom-corner-radius","version":"1.4","tier":"B","default":false,"settings":{"radius":"12","smallRadius":"6","tooltipRadius":"-1","roundMaximizedAndSnapped":"none"}},
   {"id":"native-shadow-tuner","version":"0.9.4","tier":"B","default":false,"settings":{"opacityPercent":"180","sizePercent":"150","dynamicShadows":"false"}},
   {"id":"caption-buttons-customizer","version":"1.1","tier":"B","default":false,"restoreNeedsSignOut":true,"settings":{"buttons.moveButtons":"true","buttons.order":"closeMinMax","buttons.buttonTighten":"20","buttonStyle.style":"macos","buttonStyle.restartDwmOnUnload":"false","titleText.titleAlign":"center","titleText.centerOnText":"true","titleText.hideMode":"icon","titleText.iconClickable":"false"}} ] }

====================================================================
4. CHECKING THE DOWNLOAD
====================================================================
- SHA-256 must match the pinned value exactly (see 1.1).
- Authenticode, observed in the binaries (I parsed the PE security directory; no published documentation of the signer was found):
  - 1.7.3: C=IL, L=Tel Aviv, O=Open Source Developer, CN="Open Source Developer, Michael Maltsev". Issuer: Certum Code Signing 2021 CA, chained to Certum Trusted Network CA 2. Serial 01D42DD36A7E369ACC84F510FE10BB98. Valid 2025-11-06 to 2026-11-06, so it is now expired, but the signature carries an RFC3161 timestamp from about 2025-12-08. SHA-1 thumbprint 89B0B5D27CEFF2ABECD4E739BF23FD7DC7609DC9.
  - 2.0.0-beta.1: CN "Open Source Developer Michael Maltsev" (no comma), O=Open Source Developer, same issuer. Serial 1D83E252A5F525CAC3E4BA9282B92BEB. Valid 2026-11-26 to 2027-11-26. SHA-1 C0D8595F285CF020CC44336B1FD42DCD60AFB598. Timestamp about 2026-11-28.
- Steps in the Rust helper:
  1. WinVerifyTrust with WINTRUST_ACTION_GENERIC_VERIFY_V2 (windows-0.101 Win32/Security/WinTrust/mod.rs:51 and :774) must succeed.
  2. CryptQueryObject (Win32/Security/Cryptography/mod.rs:1820) gets the signer certificate.
  3. CertGetNameStringW (:916) reads the subject and issuer.
  4. Require subject O == "Open Source Developer", subject CN containing "Michael Maltsev", and issuer CN == "Certum Code Signing 2021 CA". Match the CN loosely; do not compare it exactly.
- Add these features to native/helper/Cargo.toml (missing today): "Win32_Security_WinTrust" (windows Cargo.toml:530) and "Win32_Security_Cryptography" (:517).

====================================================================
5. YOUR OWN ICONS AND ICON PACKS (requested by the user)
====================================================================
There are three levels. The UI is "Settings > Appearance > Icons": "Add icon…" and "Add icon pack…".

L1. YourMac's own overrides (no Windhawk; works on every install; covers the Dock, Launchpad, Spotlight, Mission Control and the app switcher)
- Storage:
  - %APPDATA%\YourMac\icons\overrides\<sha1 of the lowercase exe path, or of the AUMID>.png
  - %APPDATA%\YourMac\icons\icons.json = {"schema":1,"overrides":[{"match":{"exe"|"aumid"|"lnk":"..."},"file":"...","fit":"full"}],"activePack":null}
  - Packs: %APPDATA%\YourMac\IconPacks\<Name>\pack.json = {"schema":1,"name","author","license","icons":{"chrome.exe":"chrome.png","Microsoft.WindowsCalculator_8wekyb3d8bbwe!App":"calc.png"}} plus the PNG files.
- Accept PNG (1024x1024 recommended, at least 256), ICO (use its largest image) and SVG. Copy the file in; never point at the original.
- Order of precedence: the person's override, then the active pack, then native extraction (native/helper/src/apps.rs, through src/system/native.ts icon()), then the fallback.
- Render with the existing src/icons/iconFit.ts. User icons default to 'full'.
- Undo: delete the entry. Changes are entirely within YourMac's own data.
- Import/export a pack as a .zip containing pack.json. Reject paths that escape the folder, and limit file size.

L2. Windows-wide icons (Explorer, desktop, file dialogs), using Resource Redirect (A4)
- The mod reads theme folders (themePaths, lines 310-314): each is a folder containing theme.ini, or the .ini file itself.
  theme.ini format (readme lines 60-71; parser lines 2817-2851 using GetPrivateProfileSection "redirections"):
    [redirections]
    %SystemRoot%\System32\imageres.dll=imageres.dll
  The value is a path relative to the theme folder. Give "imageres.dll", never the .mui or .mun file (readme lines 94-113).
- Single files: "redirectionResourcePaths[N].original" (wildcards * and ? allowed) and "redirectionResourcePaths[N].redirect" (lines 315-325).
- YourMac's pack builder:
  - Output folder: %ProgramData%\YourMac\IconPacks\<Name>\windows\
  - For each target module the person picks (a folder or drive icon from imageres.dll, or a specific app such as C:\Program Files\Google\Chrome\Application\chrome.exe):
    1. Open the original with LoadLibraryExW (LibraryLoader/mod.rs:292) using LOAD_LIBRARY_AS_DATAFILE|LOAD_LIBRARY_AS_IMAGE_RESOURCE (:436, :438), and list its RT_GROUP_ICON entries (=14, WindowsAndMessaging/mod.rs:5947) with EnumResourceNamesW (:116).
    2. Show previews with PrivateExtractIconsW (:2050). The person picks a group and drops in a PNG or ICO.
    3. The builder copies a resource-only template.dll that YourMac ships (built in CI, with no code) to <target name>.dll and calls BeginUpdateResourceW (:21).
    4. For each size (16, 20, 24, 32, 40, 48, 64, 96, 256; the 256 image PNG-compressed) it calls UpdateResourceW (:395) with RT_ICON (=3, :5949) and new ids. Then it writes one RT_GROUP_ICON under the SAME name or id as the original group (GRPICONDIR/GRPICONDIRENTRY), and calls EndUpdateResourceW (:43).
    5. It writes theme.ini, or a redirectionResourcePaths entry for a file outside System32.
  - Then: `mod settings set icon-resource-redirect "themePaths[0]=<folder>" iconTheme=` followed by `mod enable icon-resource-redirect`.
- The mod matches icon groups by name or id, and falls back to index 0 (lines ~930-975). A code comment at line 981 suggests an .ico file can also serve as a redirect target for icon extraction (unverified).
- Third-party packs: accept any folder that contains a Resource Redirect theme.ini by pointing themePaths at it. 7TSP packs need converting first (mod readme).
- Icon cache: the mod itself offers to clear it. Its command (lines 418-433) ends Explorer and deletes %LocalAppData%\IconCache.db, Explorer\iconcache_*.db and thumbcache_*.db, then restarts Explorer. Only run it after the person agrees.
- Undo: reset themePaths to [""] and disable or remove the mod. The pack folder is YourMac's own data. No system file is ever changed.

L3. Your own images for the window buttons (Tier B only)
- caption-buttons-customizer with buttonStyle.style=custom and buttonStyle.iconFolder=<folder>.
- The folder holds files named minimize, restore, maximize and close, as .png, .jpg, .jpeg or .bmp. Optional state variants: close_hover, close_pressed, close_disabled (settings lines 201-203; readme line 71).
- A single button can be overridden with buttonStyle.minimizeIcon, maximizeIcon, restoreIcon or closeIcon (a full path).
- YourMac copies the images to %ProgramData%\YourMac\IconPacks\<Name>\caption\.

Rule shown in the UI: YourMac ships no Apple icons. Icons the person imports are their own responsibility.

====================================================================
6. SNAPSHOT, RESTORE AND UNINSTALL
====================================================================
Journal: %ProgramData%\YourMac\deep-theme\journal.json. Append each step BEFORE making it, and fsync.
{"schema":1,"createdAt","windhawk":{"preInstalled":bool,"versionBefore","installDir","installedByYourMac":bool,"setupSha256"},"engineIncludeBefore":"...","mods":[{"id","preExisting":bool,"versionBefore","enabledBefore","settingsBefore":{},"configBefore":{},"action":"installed|modified"}],"snapshots":{"dataExport","regExport64","regExport32"},"steps":[...]}

Snapshot, taken when Windhawk is already installed:
1. `windhawk-cli data export --out %ProgramData%\YourMac\deep-theme\snap-<ts>\windhawk-backup.json --force --offline --json`
2. `mod list --json`, `app settings get --json`, and for each mod `mod settings get <id> --json` and `mod config get <id> --json`, all saved into the journal.
3. From the 64-bit helper: `%SystemRoot%\System32\reg.exe export HKLM\SOFTWARE\Windhawk <snap>\windhawk-hklm64.reg /y`, and, if present, `reg export HKLM\SOFTWARE\WOW6432Node\Windhawk <snap>\windhawk-hklm32.reg /y`. The reg export syntax comes from the MicrosoftDocs windowsserverdocs page reg-export.md.
4. For 1.7.x (no CLI): step 3 plus a copy of %ProgramData%\Windhawk\ModsSource and userprofile.json.

Restore (remove the Deep theme, keep Windhawk):
1. For every mod with action "installed": `mod remove <id> --yes --json`.
2. For every mod with action "modified": `mod settings write <id> <settingsBefore.json> --dry-run --json`, then the same without --dry-run. Then `mod config set` back to configBefore, and `mod enable` or `mod disable` to match enabledBefore.
3. `app settings set engine.include "<engineIncludeBefore>" --confirm-app-restart --json`.
4. If caption-buttons-customizer was active with the macos or custom style, ask the person to sign out and back in.
- Bulk alternative: `data import <backup.json> --on-conflict overwrite --confirm-app-restart --json`. It does not remove extra mods, so run step 1 first.

Silent uninstall of Windhawk (only if installedByYourMac, and after the person confirms):
1. Read UninstallString from the Uninstall\Windhawk key, checking both views.
2. Run `"<instdir>\uninstall.exe" /S _?=<instdir>`. This is standard NSIS: the _?= form waits until it finishes; without it, the uninstaller copies itself to a temporary Un.exe and returns immediately. Afterwards, delete <instdir>\uninstall.exe and the folder.
3. What the uninstaller does, from its strings: runs "<instdir>\windhawk.exe" -exit -wait -timeout 30000; removes the "Windhawk" service; runs `schtasks /delete /tn WindhawkRunUITask /f` and `schtasks /delete /tn WindhawkUpdateTask /f` (plus WindhawkRunBrokerTask in 2.0); deletes the Uninstall key, Software\Windhawk, and the ProgramData Windhawk folder.
4. Check afterwards that all of these are gone: service "Windhawk", the scheduled tasks, HKLM\SOFTWARE\Windhawk (both views), %ProgramData%\Windhawk, and the Uninstall key.

Does dwm.exe need a restart?
- Not for custom-corner-radius: it restores instantly when disabled.
- Not for native-shadow-tuner: it restores on unload.
- Yes for caption-buttons-customizer in the macos or custom style: the glyphs stay until dwm.exe restarts, so sign out and back in.
- When Windhawk exits, all mods unload (engine/customization_session.cpp ~398).

## Ceilings
- Windhawk 1.7.3 (stable) has no CLI, so YourMac can automate the preset only on 2.0.0-beta.1, a pre-release. On 1.7.x YourMac can only guide the person to install mods by hand.
- There is no independent SHA-256 for 2.0.0-beta.1: it is not in winget, and the GitHub API is blocked here. The hash is one I computed from the GitHub release file.
- caption-buttons-customizer cannot change apps that draw their own title bars (Chrome, Edge, Brave, Word, Excel, PowerPoint, VS Code) or UWP apps, which are most of the person's daily apps. Explorer is also excluded unless configured specially. Mac-style window buttons on real windows will therefore appear mainly on classic Win32 windows.
- I found no Windhawk mod that gives Mac-style overlay scrollbars or Mac menus inside Chromium, Electron or Office apps. Those apps draw their own controls.
- No SF Pro or other Apple font can be used. Fonts are limited to OFL or similar fonts the person installs; YourMac ships none.
- Resource Redirect changes icons in Explorer and other Win32 places. YourMac's Dock and Launchpad need YourMac's own overrides (level L1).
- Symbol-based mods need internet access to msdl.microsoft.com the first time they load, and may stop working after a Windows update changes uDWM, Explorer or ShellExperienceHost.
- I could not check the Authenticode signatures cryptographically on Linux; I only parsed them. WinVerifyTrust must make the real check on Windows.

## Risks
- 2.0.0-beta.1 is beta software; its installer, engine, CLI or Tauri UI may have bugs. The safe-mode escape (`app settings set safeMode true --confirm-app-restart` or `windhawk.exe -safe-mode`) and the journal-based restore must always be available from YourMac, even if YourMac's own UI fails.
- Tier B mods run inside dwm.exe. A faulty mod can make dwm crash and restart (screen flicker, a brief black screen). caption-buttons-customizer stops loading after 4 dwm restarts within a minute. Enable one mod at a time and gate each by Windows build (the mods were tested on 26100 and 26200).
- Never set engine.injectIntoCriticalProcesses to true. Only add dwm.exe to engine.include, and always merge with the existing list, because `app settings set` replaces it.
- change-more-fonts lists dwm.exe in its @include. After Tier B adds dwm.exe to engine.include, it would enter dwm unless its excludeCustom includes dwm.exe.
- Resource Redirect (@include *) loads into almost every process, which means a memory and compatibility cost, and security or anti-cheat software may flag injection. Keep it disabled until the person adds a pack.
- Resource Redirect's icon-cache clearing ends explorer.exe and deletes cache files. It must only run after the person agrees.
- caption-buttons-customizer in the macos or custom style leaves glyphs that look wrong after it is disabled, until sign-out or a dwm restart.
- macos-enter-rename changes what Enter does in Explorer, so Enter no longer opens files. Keep it opt-in and explain it.
- translucent-windows' SysColors option is saved permanently through SetSysColors. It is kept out of the preset.
- Upgrading an existing 1.7.x install to 2.0 beta could change or migrate the person's current mods. Do it only with explicit consent and after a reg export plus a copy of ProgramData.
- The GPL-3.0 mods (Explorer Styler, Notification Center Styler, Resource Redirect, corner radius, macos-finder-explorer) must only be run through the CLI. Never copy their source or theme code into the MIT-licensed YourMac.
- Pinned mod versions could disappear from the catalog. `mod install` would then fail with exit code 5; fall back to the latest version only after asking.
- The 1.7.3 signing certificate expired on 2026-11-06. Verification depends on the RFC3161 timestamp, and offline revocation checks may produce warnings that the helper must handle explicitly.

## Unverified
- Which registry view (32-bit WOW6432Node or 64-bit) holds the Uninstall\Windhawk and SOFTWARE\Windhawk install_dir values. Likely 32-bit, since the installer is x86 NSIS; not confirmed.
- Windhawk's default installation folder (probably %ProgramFiles%\Windhawk); detect it, do not assume it.
- What happens when 2.0.0-beta.1 is installed over 1.7.3 (data migration, or installing side by side).
- What the /STANDARD, /AUTO_REINSTALL and /DEVTOOLS installer switches do (only their names were found), and whether uninstall.exe accepts /S. /S is standard NSIS behaviour, but the string was not present.
- That the Authenticode signatures are cryptographically valid (parsed only). No published documentation of the signer name was found.
- The SHA-256 of 2.0.0-beta.1 from any independent source.
- The standard winget flags (--silent, --exact, --accept-package-agreements, --accept-source-agreements); not checked against winget's source.
- That the data export archive is JSON (inferred from the test filename backup.json at cli/src/commands/data.rs:738), and the exact output format of `windhawk-cli --version`.
- What includeExcludeCustomOnly does exactly, and how a StringArray excludeCustom combines with a mod's own @include.
- How the notifications actually look once placed (the exact gap under the menu bar), and how OS26 Tahoe Glass looks in light mode.
- Which Windows 11 builds the Explorer Styler and Notification Center Styler officially support (no explicit build list recorded).
- Whether an .ico file works as a Resource Redirect target (suggested only by the code comment at line 981), and the imageres.dll icon ids for folders and drives.
- Whether temporarily setting buttonStyle.restartDwmOnUnload=true just before disabling caption-buttons-customizer restores the original glyphs without a sign-out.
- Whether each dwm mod actually downloads symbols at its first load. The code references HookSymbols, and the engine's default symbol server is msdl.microsoft.com (symbol_enum.cpp:49), but no mod was run.
- The local windhawk-mods history is shallow (3000 commits since 2025-03-01); catalog availability of the pinned versions was not checked live.
