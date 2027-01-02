# cursor

## Summary
The pointer scheme is practical as a per-user, registry-based cursor scheme. Nothing in it is Apple artwork and no system files change. The Rust helper draws 17 original vector designs with tiny-skia, writes multi-size .cur files and two .ani files to %LOCALAPPDATA%\YourMac\Cursors, records the original HKCU\Control Panel\Cursors values, then writes its own values and calls SystemParametersInfoW(SPI_SETCURSORS, 0, NULL, SPIF_UPDATEINIFILE|SPIF_SENDCHANGE) so the change shows at once.

I built a working prototype in the scratchpad: designs, renderer and CUR/ANI writer, clippy-clean. The generated files pass a structural parse and Pillow opens every .cur. It produced contact sheets on light, dark and blue backgrounds, and every hotspot pixel lands on visible ink. The busy pointer is an original twin-arc spinner: 24 frames at 2 jiffies each (0.8 s per loop). It does not resemble Apple's rainbow wheel or Windows' comet ring.

Adding tiny-skia 0.12.0 (BSD-3-Clause, not yet in the helper's Cargo.lock) cost about 415 KiB of binary size in a size-test build that uses the helper's release profile.

Sources used for values and APIs: MicrosoftDocs sdk-api and win32 (SPI_SETCURSORS, SetSystemCursor, LoadImage size selection, the official pointer-size-by-DPI table, the .theme [Control Panel\Cursors] names), ReactOS main.cpl (exact value types, Scheme Source 0/1/2, SPIF flags), Wine (CUR/ANI structures) and Windhawk mods (Pin/Person, CursorBaseSize, Settings overwriting custom schemes, a working Windows ANI writer).

Not verified on real Windows: Wine crashes in this sandbox, so no Windows API was run. This needs a check on the Windows CI runner or the laptop; the spec includes a selftest for it.

The user asked to be able to add their own icon pack, so the spec also defines a "pointer pack" import (pack.json or a folder of .cur/.ani/PNG files). It shares a Packs root that the app-icon-pack feature can reuse.

## Spec
# Mac-inspired pointer scheme for YourMac: implementation spec

## 0. Sources (commit or version, then file:line)
- **MS-SDK**: MicrosoftDocs/sdk-api@656e9656, sdk-api-src/content/winuser/
  - nf-winuser-systemparametersinfow.md
  - nf-winuser-setsystemcursor.md
  - nf-winuser-loadimagew.md
  - nf-winuser-lookupiconidfromdirectoryex.md
  - nf-winuser-createiconfromresourceex.md
- **MS-W32**: MicrosoftDocs/win32@bc82a65f
  - desktop-src/menurc/about-cursors.md
  - desktop-src/Controls/themesfileformat-overview.md
  - desktop-src/menurc/{resdir,cursordir,localheader,newheader}.md
- **ROS**: reactos@a94a9533, dll/cpl/main/mouse.c. This is ReactOS's clean-room copy of main.cpl's Pointers tab.
- **WINE**: wine-mirror/wine@4b6832c7
  - dlls/user32/user_private.h
  - dlls/user32/cursoricon.c
- **WH**: /home/user/ramensoftware/windhawk-mods@26109b4f, mods/*.wh.cpp
- **WIN**: windows crate 0.101.0 (~/.cargo/registry/src/*/windows-0.101.0/src/Windows/Win32/…)
- **FRDP**: FreeRDP master, include/freerdp/settings_types.h
- **YM**: /home/user/YourMac. Read only; line numbers are as read today and are shifting because another team is editing.

Prototype, ready to copy:
- /tmp/claude-0/s/878972216675/scratchpad/p3research/curgen/src/curfile.rs: CUR/ANI writer, no dependencies
- /tmp/claude-0/s/878972216675/scratchpad/p3research/curgen/src/design.rs: every shape below
- /tmp/claude-0/s/878972216675/scratchpad/p3research/curgen/src/raster.rs: halo, shadow, body
- /tmp/claude-0/s/878972216675/scratchpad/p3research/curgen/src/main.rs: generator and contact sheets

Output: /tmp/claude-0/s/878972216675/scratchpad/p3research/out/
- all 17 generated files
- sheet64.png
- sheet32x4.png (32 px cursors at 4x zoom, hotspot marked red)
- busy_strip.png

## 1. Registry, apply, restore

### 1.1 Values under `HKCU\Control Panel\Cursors`
Pointer roles: each value is a file path, REG_EXPAND_SZ. ROS writes them as REG_EXPAND_SZ (mouse.c:1184-1185).
- The 15 classic names: ROS mouse.c:120-135, and MS-W32 themesfileformat-overview.md:170-185 and :295-310:
  - `Arrow`, `Help`, `AppStarting`, `Wait`, `Crosshair`, `IBeam`, `NWPen`, `No`
  - `SizeNS`, `SizeWE`, `SizeNWSE`, `SizeNESW`, `SizeAll`, `UpArrow`, `Hand`
- `Pin` and `Person` (Windows 10 and later): WH cursor-scheme-preservation.wh.cpp:51-55, cursor-theme-sync.wh.cpp:144-145, cursor-scheme-extension.wh.cpp:3965-3966.
- An empty string means "Windows built-in pointer for this role". The official Aero.theme has `Crosshair=` and `IBeam=` (themesfileformat-overview.md:298, :302).

Other values:
- **`(Default)`** (REG_SZ): the scheme name (ROS :1175). In .theme files it is `DefaultValue=` (themes doc :311, `DefaultValue=Windows Aero`).
- **`Scheme Source`** (REG_DWORD): 0 = none/default, 1 = user scheme (HKCU), 2 = system scheme (HKLM). See ROS :1147, :1159, :1165 and :1178.
- **`CursorBaseSize`** (REG_DWORD): the Settings pointer size. Default 32; 32 px at size 1, +16 per step, maximum 256. Sources: WH multi-dpi-cursor.wh.cpp:73-80 and animated-dynamic-cursor.wh.cpp:1463. YourMac reads it and never writes it.

Named schemes:
- User schemes: `HKCU\Control Panel\Cursors\Schemes`.
- Built-in schemes: `HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Control Panel\Cursors\Schemes`.
- Sources: ROS :480 and :522; WH cursor-theme-sync.wh.cpp:150-151.
- Each value is named after its scheme. Its data is REG_EXPAND_SZ holding comma-separated paths (ROS :796-805).
- Path order: Arrow, Help, AppStarting, Wait, Crosshair, IBeam, NWPen, No, SizeNS, SizeWE, SizeNWSE, SizeNESW, SizeAll, UpArrow, Hand, Pin, Person (WH cursor-theme-sync.wh.cpp:121-146).
- The Windows default scheme is the HKLM value `Windows Aero` (cursor-theme-sync.wh.cpp:30-35).

System cursor ids, for SetSystemCursor and checks:
- OCR_NORMAL 32512, IBEAM 32513, WAIT 32514, CROSS 32515, UP 32516
- SIZENWSE 32642, SIZENESW 32643, SIZEWE 32644, SIZENS 32645, SIZEALL 32646
- NO 32648, HAND 32649, APPSTARTING 32650, HELP 32651
- PIN 32671, PERSON 32672, NWPEN 32631
- Sources: MS-W32 about-cursors.md:14-29 and :35; WIN WindowsAndMessaging/mod.rs:4413-4431 and :5656-5672. SYSTEM_CURSOR_ID is a newtype over u32 (:6722), so Pin is `SYSTEM_CURSOR_ID(32671)`.

### 1.2 Live apply
- **Call**: `SystemParametersInfoW(SPI_SETCURSORS, 0, None, SPIF_UPDATEINIFILE | SPIF_SENDCHANGE)`.
  - SPI_SETCURSORS is 0x0057: "Reloads the system cursors. Set uiParam to zero and pvParam to NULL" (MS-SDK systemparametersinfow.md:772-779).
  - The flags match ROS :1192. SPIF_SENDCHANGE broadcasts WM_SETTINGCHANGE (md:2960-2966).
  - WIN: SystemParametersInfoW is at mod.rs:2593, SPI_SETCURSORS=87 at :6521, SPIF_UPDATEINIFILE=1 and SPIF_SENDCHANGE=2 at :6385-6387. BitOr is implemented at :6770.
  - The md:2999 DPI caveat does not apply to SPI_SETCURSORS, which carries no metric.
- **Shadow**:
  - Read with `SPI_GETCURSORSHADOW` (0x101A) into a BOOL.
  - Set with `SPI_SETCURSORSHADOW` (0x101B); pvParam is the BOOL itself, cast to a pointer. Sources: md:2056-2062 and :2183-2189; ROS :1257 uses UlongToPtr(b) with SPIF_SENDCHANGE|SPIF_UPDATEINIFILE.
  - WIN has them at :6404 and :6522.
- **SetSystemCursor**: in memory and session-wide only, not persisted. It destroys hcur, and `SystemParametersInfo(SPI_SETCURSORS,0,NULL,0)` undoes it (setsystemcursor.md:99-102; WIN :2439). Use it only for the optional Pin/Person repair (§5).

### 1.3 Apply algorithm (Rust helper, worker thread)
1. **Pre-checks.**
   - High contrast: `SPI_GETHIGHCONTRAST` with `HIGHCONTRASTW`, then test `dwFlags & HCF_HIGHCONTRASTON` (WIN WindowsAndMessaging :6427; Accessibility :1098, :1113). If set, refuse unless the user confirmed.
   - Accessibility style: if any current role path ends in `_eoa.cur`, a Settings accessibility pointer style is active (WH cursor-scheme-preservation.wh.cpp:156, 242). Ask first.
2. **Sizes.**
   - `dpi` = primary monitor DPI (YM util::primary_monitor().dpi; the helper is PMv2 aware, win/mod.rs:936).
   - `nominal = GetSystemMetricsForDpi(SM_CXCURSOR, dpi)` (WIN HiDpi :80). The official table is 32 below 150%, 48 for 150-199%, 64 for 200-299%, 96 for 300-399%, 128 at 400% and above (about-cursors.md:103-115).
   - `effective = nominal * CursorBaseSize / 32`. This formula is from WH animated-dynamic-cursor.wh.cpp:1477-1484 and is unverified.
   - `sizes = {32,48,64,96,128} ∪ {effective}`, capped at 256. Optionally drop sizes above max(64, 2×effective) to keep .ani files small.
   - Why exact sizes matter: LoadImage picks the best match and otherwise does a "basic stretch… may look soft" (loadimagew.md:314-318). Ties prefer the larger image (lookupiconidfromdirectoryex.md:57).
3. **Render** every role (§3) and write the files to a fresh folder `%LOCALAPPDATA%\YourMac\Cursors\g<N>\`. File names are `arrow.cur`, `help.cur`, `appstarting.ani`, `wait.ani` and so on.
4. **Validate each file**: `LoadImageW(None, path, IMAGE_CURSOR, s, s, LR_LOADFROMFILE)` (WIN :1597, :4459, :4698), then GetIconInfo (:961). The bitmap must be s×s with the expected hotspot. Then DestroyCursor (:544). Abort on any failure: nothing has been written yet.
5. **Snapshot**, only if no snapshot exists yet (same rule as YM taskbar.rs hide() keeping the first original).
   - Record the original type and raw bytes of `(Default)`, `Scheme Source` and the 17 roles; absent values are recorded as null.
   - Record `Schemes\YourMac` (usually null) and the SPI_GETCURSORSHADOW value.
   - Write atomically with temp file + rename, like YM state.rs:48 `save`, to `%LOCALAPPDATA%\YourMac\appearance-state.json`. Keep it separate from shell-state.json so the watchdog's crash restore stays unchanged.
   - If this write fails, change nothing (same message style as taskbar.rs:83).
6. **Write the registry**, with RegOpenKeyExW/RegSetValueExW (WIN Registry :420, :694; REG_SZ=1, REG_EXPAND_SZ=2, REG_DWORD=4 at :1877, :1682, :1679).
   - `Schemes\YourMac` = REG_EXPAND_SZ, the 17 absolute paths comma-joined. If a path contains ',', use GetShortPathNameW (Storage_FileSystem :1461, already a feature) or skip this optional value.
   - The 17 roles = REG_EXPAND_SZ absolute paths (no %VAR%, so nothing depends on expansion at logon).
   - `(Default)` = REG_SZ "YourMac"; `Scheme Source` = REG_DWORD 1.
7. **Shadow**: if "soft shadow" is on, `SPI_SETCURSORSHADOW` FALSE. The baked shadow replaces Windows'.
8. **Reload**: `SPI_SETCURSORS` with flags 3.
9. **Verify**: `LoadCursorW(None, IDC_ARROW)` (WIN :1557) then GetIconInfo. The hotspot must equal (floor(6·e/32), floor(4·e/32)) at the effective size e. Return the result.
10. **Clean up**: delete older g* folders that no role value references.

### 1.4 Restore (`cursors.restore` and the new CLI flag `--restore-appearance`)
- **If the registry is still ours** (current `(Default)`=="YourMac", or any role path lies inside our Cursors dir):
  - rewrite each snapshotted value byte-exactly with RegSetValueExW, or RegDeleteValueW (:231) where it was null;
  - restore the shadow BOOL;
  - call SPI_SETCURSORS with flags 3.
- **If not** (the user picked another scheme since): leave their choice alone.
- **In both cases**:
  - delete `Schemes\YourMac` if we created it;
  - delete the snapshot;
  - delete the Cursors dirs once no value references them.
- **Corrupt or missing snapshot**: copy HKLM `...Schemes\Windows Aero` into the 17 roles, set `(Default)`="Windows Aero", `Scheme Source`=2, then SPI_SETCURSORS.
- **Installer**: YM build/installer.nsh currently runs `--restore` also on updates. Call `--restore-appearance` only inside its `${ifNot} ${isUpdated}` block, so updates do not flash the Windows pointers.
- **Watchdog and emergency exit**: do not undo pointers. The files stay valid after a helper crash, and Windows keeps working.

### 1.5 Watching for overwrites
Windows Settings pointer size and colour, Mouse Properties, and applying a .theme all rewrite this key. A theme without the section "uses default cursors" (themes doc :162). Settings writes `_eoa.cur` paths (WH cursor-scheme-preservation.wh.cpp:17-29).

Watch in two ways:
- RegNotifyChangeKeyValue(HKCU\Control Panel\Cursors, false, REG_NOTIFY_CHANGE_LAST_SET|REG_NOTIFY_CHANGE_NAME, event, true) on a worker thread (WIN Registry :390, :1692-1693).
- WM_SETTINGCHANGE with wParam==0x57 in server_wndproc (YM win/mod.rs already routes WM_DISPLAYCHANGE to Job::DisplayChange at :897; the window is a real hidden top-level window, :967-969).

On a change:
- Ignore events caused by our own writes (generation token plus about 1 s window).
- If the scheme is no longer ours, emit the event `cursors.changed {ours:false, scheme}`. The UI offers "Re-apply Mac pointers" at the new size.
- Never fight automatically.
- On DPI or CursorBaseSize change while ours: regenerate the exact size and re-apply.

### 1.6 Protocol (JSON lines, same style as YM protocol.rs)
- `cursors.status` returns: `{applied, ours, scheme, cursorBaseSize, dpi, effectiveSize, highContrast, eoaActive, systemShadow, snapshot}`.
- `cursors.preview {size, variant}` returns `{roles:[{name, hotspot:[x,y], png: base64, frames?:[base64]}]}`. It uses the existing png and base64 helpers.
- `cursors.apply {variant:"graphite"|"snow", shadow:bool, pack?:string}` returns `{ok, generation, verified}`.
- `cursors.restore` returns `{restored, reason}`.
- Pack commands: `cursors.importPack {path}`, `cursors.listPacks`, `cursors.removePack {id}`.
- Event: `cursors.changed`.

## 2. File formats (written from Rust with no extra crate; verified layout in curfile.rs)

### 2.1 .cur (ICO container, type 2)
All fields little-endian. Sources: WINE user_private.h:140-157; a working Windows writer in WH cursor-scheme-extension.wh.cpp:2189-2230.

- **Header** (6 bytes): `u16 reserved=0`, `u16 type=2`, `u16 count`.
- **Entry** (16 bytes, one per image):
  - `u8 width` (0 means 256), `u8 height` (0 means 256), `u8 colorCount=0`, `u8 reserved=0`
  - `u16 xHotspot`, `u16 yHotspot` (these are the icon planes/bitcount slots)
  - `u32 bytesInRes`, `u32 imageOffset` (the first offset is 6+16·count)
- **Image**:
  - BITMAPINFOHEADER (40 bytes): `{40, w, 2h, planes 1, bitcount 32, BI_RGB 0, sizeImage = w·h·4 + stride·h, 0, 0, 0, 0}`.
  - XOR pixels: BGRA, bottom-up, straight (non-premultiplied) alpha. Wine premultiplies on load (cursoricon.c:753-759), so files store straight alpha. tiny-skia is premultiplied; convert with `PremultipliedColorU8::demultiply()`.
  - AND mask: 1 bpp, bottom-up, stride `((w+31)/32)*4`, bit = 1 (MSB first) where alpha==0.
- **Hotspot per size**: `floor(design · size/32)`.
- **Measured sizes** with 5 images (32/48/64/96/128): 136,606 bytes per .cur.
- **PNG-compressed entries**: Wine accepts them (cursoricon.c:646). For Windows cursors this is unverified, so use BI_RGB everywhere.

### 2.2 .ani (RIFF "ACON")
Sources: WINE cursoricon.c:1003-1026 (ids, anih struct, flags), :1100-1111 (layout), :1174 (jiffies), :1078/:1089 (word alignment), :1321 (LoadImage detects "RIFF"); WH cursor-scheme-extension.wh.cpp:2146-2176 and :2270-2301 (a Windows-accepted writer).

Layout:
```
RIFF <u32 size = file-8> 'ACON'
  'anih' <36> { u32 cbSize=36, nFrames, nSteps, iWidth=0, iHeight=0, iBitCount=0, nPlanes=0, iDispRate(jiffies), flags }
  'rate' <4*nSteps> u32 jiffies per step          (optional; we always write it)
  'seq ' <4*nSteps> u32 frame index per step      (only if flags & AF_SEQUENCE)
  'LIST' <size> 'fram'  { 'icon' <len> <complete .cur file> } x nFrames
```
- Flags: AF_ICON=0x1, which is required because Wine rejects raw frames; AF_SEQUENCE=0x2.
- 1 jiffy = 1/60 s.
- Each chunk: 4-byte id, u32 size (excluding the pad byte), data, then one pad byte if size is odd.
- Each frame holds all sizes, because each `icon` chunk is a full multi-image .cur. Wine picks the best image per frame; Windows is unverified (§ unverified).
- Measured: 24 frames × 5 sizes = 3,278,908 bytes per .ani. With sizes 32/48/64 only it is about 0.73 MB.

## 3. Designs: 32×32 design grid, drawn at scale s=size/32 (exact numbers in design.rs)

### Rendering model
A design is a list of layers, painted in order. Per layer:
1. Halo in the outline colour: every body primitive grown by halo width hw.
   - Fill primitive: fill, plus a stroke of width `round + 2·hw`.
   - Line primitive: stroke of width `w + 2·hw`.
   - Round caps and joins throughout.
   - Plus `halo_only` discs.
2. Body in the body colour:
   - Fill primitive: fill, plus a same-colour stroke of width `round` to soften corners.
   - Line primitive: stroke of width w.
3. Details: glyphs in the outline colour, then details in the body colour.

Before all layers, a shadow is drawn:
- Union of all halos.
- Gaussian blur with σ = 1.0 unit (at least 0.6 px).
- Moved down by max(1, round(0.8·s)) px.
- Black at 30% opacity.

### Style "graphite" (default)
- Body #000000, outline #FFFFFF.
- hw = 1.5 unless noted.
- Variant "snow" swaps the two colours.
- The hand layer is always inverted: white body, black outline.

### Shapes and hotspots (polygons are closed; numbers are design units)
- **Arrow**: polygon (6,4) (6,22.5) (10.3,18.6) (13.2,25.0) (16.1,23.8) (13.3,17.6) (19.0,17.6); round 0.8. Hotspot (6,4), so 32→(6,4), 48→(9,6), 64→(12,8), 96→(18,12), 128→(24,16).
  - Own proportions: vertical left edge, right edge about 46°, tail 3.1 units wide at about 66°. Not traced from any OS.
- **Help**: arrow, plus a badge layer (hw 1.25).
  - Black disc, centre (22.5,22.5), r 5.5.
  - White "?" stroke, width 1.55: M20.6,20.9 C20.6,19.3 21.5,18.5 22.6,18.5 C23.8,18.5 24.6,19.3 24.6,20.3 C24.6,21.4 23.8,21.8 23.2,22.2 C22.7,22.6 22.6,23.0 22.6,23.8.
  - Dot: (22.6,26.0), r 0.95.
  - Hotspot (6,4).
- **No**: arrow, plus a badge: white `halo_only` disc (22.5,22.5) r 6.7; black ring r 4.6, width 1.7; slash (19.25,19.25)→(25.75,25.75), width 1.7. Hotspot (6,4). This is "operation not allowed": arrow plus badge.
- **Crosshair**: lines (16,5)-(16,12.5), (16,19.5)-(16,27), (5,16)-(12.5,16), (19.5,16)-(27,16), width 1.5; centre dot r 1.1; hw 1.25. Hotspot (16,16).
- **IBeam**: width 1.5, hw 1.25: M12.5,6 Q16,6 16,9 L16,23 Q16,26 12.5,26; M19.5,6 Q16,6 16,9; M19.5,26 Q16,26 16,23. Hotspot (16,16).
- **SizeWE**: polygon (5,16) (10.5,11) (10.5,14.4) (21.5,14.4) (21.5,11) (27,16) (21.5,21) (21.5,17.6) (10.5,17.6) (10.5,21); round 0.6.
  - SizeNS: the same rotated 90° about (16,16).
  - SizeNWSE: rotated +45° and scaled 0.92.
  - SizeNESW: rotated −45° and scaled 0.92. Rotation is clockwise on screen.
  - Hotspot (16,16) for all four.
- **SizeAll**: 4-way polygon with c=16, shaft half-width a=1.4, tip distance L=11.8, head length h=4.6, head half-width w=3.5; hw 1.25; round 0.6. Vertex order is in design.rs. Hotspot (16,16).
  - These values keep the arrow heads from merging into a diamond; this was checked visually.
- **UpArrow**: polygon (16,4) (23,11.5) (18,11.5) (18,27) (14,27) (14,11.5) (9,11.5); round 0.6. Hotspot (16,4).
- **NWPen**:
  - Nib triangle (5,5) (11.6,8) (8,11.6), round 0.6.
  - Body line (11.6,11.6)-(24.5,24.5), width 5, round cap.
  - White band (11.6,8.6)-(8.6,11.6), width 0.9.
  - Hotspot (5,5).
- **Hand** (inverted, hw 1.3):
  - Index finger (13.1,5.6)-(13.1,17), width 4.2.
  - Middle finger (17.3,12.6)-(17.3,17.5), width 4.0.
  - Ring finger (21.2,13.6)-(21.2,18), width 3.8.
  - Little finger (24.6,15.2)-(24.6,19.5), width 3.3.
  - Thumb (12.2,21.6)-(7.4,16.9), width 3.8.
  - Palm polygon (11,15.5) (26.2,16) (26.2,21.5) (23.6,27.5) (13.4,27.5) (11,23), round 2.0.
  - Finger gaps in black, width 0.9: x=15.25 for y 12.2-17.2; x=19.3 for y 13.4-17.6; x=23 for y 15-18.4.
  - Hotspot (13,4).
- **Pin**: arrow, plus badge (hw 1.25): disc (23,19.6) r 3.6 and triangle (23,28) (26.253,21.143) (19.747,21.143), the tangent points; white dot r 1.3. Hotspot (6,4).
- **Person**: arrow, plus badge (hw 1.25): head (23,18.6) r 2.5; upper half-disc, centre (23,27.6), r 4.8. Hotspot (6,4).
- **Wait** (original "twin-arc" busy pointer, not a rainbow wheel and not a comet ring):
  - Two opposing arcs around (16,16), r 8.0, width 3.4, round caps; centre dot r 1.6; hw 1.25.
  - Frame k of 24, t=k/24:
    - rot = 180°·(t − 0.35·sin(2πt)/(2π)), which eases and loops every 180°;
    - len = 100° + 40°·sin(2πt), so each arc breathes between 60° and 140°;
    - arc i (base 0° and 180°) starts at a0 = −90° + base + rot − len/2 and spans len. Angles are clockwise from +x.
  - 2 jiffies per frame, so 0.8 s per loop.
  - Hotspot (16,16).
- **AppStarting**: arrow, plus twin arcs at (24,24), r 3.9, width 2.0, no dot, hw 1.1. Same 24 frames at 2 jiffies. Hotspot (6,4).

Measured on this container: all 17 roles × 5 sizes, including 2×24 animated frames, render and encode in about 0.25 s (release build). Every hotspot pixel has alpha 255.

## 4. Crates and cost
- **tiny-skia 0.12.0** (crates.io max_stable 0.12.0, 2026-02-02; licence BSD-3-Clause; repo linebender/tiny-skia).
  - Use: `tiny-skia = { version = "0.12", default-features = false, features = ["std", "simd"] }`.
  - Its optional png dependency is ^0.18, which is the same as the helper's png 0.18.1; keep png-format off anyway.
  - New lockfile entries: tiny-skia, tiny-skia-path (BSD-3-Clause), arrayref (BSD-2-Clause), arrayvec (MIT OR Apache-2.0), bytemuck (Zlib OR Apache-2.0 OR MIT), log (MIT OR Apache-2.0), strict-num (MIT). cfg-if is already present.
  - It is **not** in YM native/helper/Cargo.lock today.
  - CI uses `--locked`, so commit the updated Cargo.lock.
  - API used: Pixmap, PathBuilder (move_to, line_to, quad_to, cubic_to, from_circle), Paint, Stroke {LineCap::Round, LineJoin::Round}, Transform (from_scale, pre_rotate), FillRule::Winding, PremultipliedColorU8::demultiply.
  - SweepGradient exists in 0.12 if an accent glint is ever wanted.
- **Placement**: put the renderer and encoder under the target-independent `[dependencies]` so `cargo test` covers them. Registry and SPI code go in `src/win/cursors.rs`.
- **Measured cost** (x86_64-pc-windows-gnu, helper release profile: opt-level "s", lto, codegen-units 1, panic abort, strip):
  - baseline with the encoder only: 258,560 bytes; with tiny-skia and all designs: 683,008 bytes, so **+424,448 bytes (about 415 KiB)**;
  - with "std" only and no simd: 830,976 bytes, so keep simd;
  - Linux build: +417,024 bytes;
  - the current helper is 801,792 bytes (gnu build), against a 154 MB app zip.
- **Licence notice**: BSD-3 and BSD-2 require the licence text in binary distributions. Add these to the README licence list (YM README.md:199-205) and ship a THIRD_PARTY_NOTICES file.
- **Alternative with zero cost in the helper**: draw with Canvas2D in the Electron renderer (it has shadowBlur built in) and send the RGBA to the helper, which only encodes. The trade-off: the helper then cannot regenerate on its own when DPI or size changes.

## 5. Pitfalls
- **Settings overwrites the scheme.**
  - Changing Settings › Accessibility › Mouse pointer size or style replaces a custom scheme with `_eoa.cur` files and writes CursorSize, CursorBaseSize, CursorType and CursorColor (WH cursor-scheme-preservation.wh.cpp:17-29, :216-224).
  - Applying any .theme or contrast theme writes its [Control Panel\Cursors] section (themes doc :159-186).
  - Mouse Properties "Scheme" does the same.
  - Handling: watch (§1.5), re-apply only on user consent, and re-render at the new CursorBaseSize.
  - Do **not** use the undocumented `SystemParametersInfo(0x2029)` that Settings uses (WH multi-dpi-cursor.wh.cpp:34-37, :57).
- **Accessibility and high contrast**: if HCF_HIGHCONTRASTON is set or an `_eoa.cur` style is active, do not auto-apply; ask. Magnifier enlarges the pointer, so the 96/128 px images matter. The sign-in and lock screens use the default profile, and YourMac never touches HKLM or .DEFAULT.
- **High DPI**:
  - Sizes step with DPI (about-cursors.md:103-113). The user size multiplies on top.
  - Windows uses one cursor size for all monitors (WH multi-dpi-cursor.wh.cpp:17-20); the user has one screen.
  - Missing exact sizes are stretched (loadimagew.md:318).
  - Re-render on WM_DPICHANGED, WM_DISPLAYCHANGE, and WM_SETTINGCHANGE/registry changes to CursorBaseSize.
- **Pin and Person**: a Windhawk mod reports that Windows sometimes falls back to Aero for these two, and that "SPI_SETCURSORS can reset a cursor without a broadcast or a registry write" (WH cursor-scheme-extension.wh.cpp:59, :3971). Optional fix: after each SPI_SETCURSORS, LoadImageW our pin/person files and call SetSystemCursor(h, SYSTEM_CURSOR_ID(32671/32672)), which is in memory only.
- **Shadow**: Windows' own pointer shadow may stack with the baked one. Record and turn off SPI_SETCURSORSHADOW while ours is active, and restore it afterwards. Expose this as a user toggle.
- **App-drawn cursors**: cursors that apps draw themselves (Chrome/Edge grab/zoom/copy, Office cell cursors) do not follow the scheme. The optional Windhawk mod `cursor-scheme-extension` (MIT, `@include *`) extends the **selected Windows scheme** into Office and Chromium (readme :24-31 and the Family table). Because ours is a real scheme, it is picked up automatically. Its injection into every process is a compatibility cost.
- **SPIF_SENDCHANGE**: broadcasts reach our own hidden window (no re-entrancy loop); call from a worker thread so a hung app cannot stall the helper's message loop.
- **RDP**: pointers are sent to the client as bitmaps. Large sizes depend on client capability: FRDP settings_types.h:223-224 has LARGE_POINTER_FLAG_96x96=0x1 and LARGE_POINTER_FLAG_384x384=0x2. The per-user scheme applies in this user's RDP sessions into this PC, and never to remote PCs.
- **Registry value format**:
  - A comma inside a path breaks the Schemes list; handled in step 6.
  - Use absolute paths, not %LOCALAPPDATA%, so logon-time expansion cannot break them.
  - Build files in a new g<N> folder, then switch the registry, so no half-written file is ever live.
  - Missing files fall back to Windows pointers (unverified, but harmless).

## 6. Tests
- **Unit tests** (pure Rust):
  - CUR header and entries; width byte 0 for 256; biHeight=2h; AND stride and bits where alpha==0.
  - ANI: RIFF size = len−8; odd chunks padded; anih = [36,n,n,0,0,0,0,j0,1]; rate length = n; each frame parses as a CUR.
  - Hotspot scaling, and that the hotspot pixel alpha is above 0 for all roles and sizes.
  - Snapshot JSON round trip.
  - Restore decision table: ours vs not ours.
- **Selftest** (extend YM win/selftest.rs; CI runs it on windows-latest):
  - Generate into a temp dir; LoadImageW at 32/48/64/40 and check the size and hotspot from GetIconInfo.
  - Snapshot, apply, SPI_SETCURSORS, then LoadCursorW(IDC_ARROW) hotspot equals the expected value.
  - Restore, and check the registry equals the snapshot byte for byte.
  - Also log what Windows picks for CursorBaseSize 48 and 64, to settle the open size questions.

## 7. Custom pointer packs (the user asked to be able to add their own icon pack)
- **Location**: shared Packs root `%LOCALAPPDATA%\YourMac\Packs\<id>\`. Use `"type":"pointers"` here; the app-icon pack feature can reuse the same root with `"type":"icons"`.
- **pack.json**:
```json
{ "type":"pointers", "name":"My pointers", "author":"", "license":"",
  "roles": {
    "Arrow": "arrow.cur",
    "Wait":  "busy.ani",
    "Hand":  { "png": ["hand32.png","hand64.png"], "hotspot": [13,4], "grid": 32 },
    "AppStarting": { "frames": ["f00.png","f01.png"], "jiffies": 3, "hotspot": [6,4], "grid": 32 } },
  "fallback": "yourmac" }
```
  - `fallback` is "yourmac" or "windows"; it applies to roles the pack does not list.
  - Role keys are the 17 value names in §1.1.
  - PNG inputs are converted by the same encoder; hotspot scales by size/grid.
- **Import**:
  - `cursors.importPack {path}` accepts a folder containing pack.json, or a plain folder of .cur/.ani files.
  - For a plain folder, auto-map by filename, then the UI confirms the mapping:
    - arrow/normal → Arrow; help → Help; working/appstart → AppStarting; busy/wait → Wait
    - cross/precision → Crosshair; text/beam → IBeam; pen/handwriting → NWPen; unavail/no → No
    - ns/vert → SizeNS; ew/we/horz → SizeWE; nwse/dgn1 → SizeNWSE; nesw/dgn2 → SizeNESW
    - move → SizeAll; up/alternate → UpArrow; link/hand → Hand; pin/location → Pin; person → Person
  - Validate each file:
    - size ≤ 8 MB;
    - CUR: type==2, count 1-16, sizes ≤ 256, offsets inside the file;
    - ANI: RIFF/ACON/anih present, ≤ 256 frames (same limit as WH cursor-scheme-extension.wh.cpp kMaxAnimationSteps), every frame a valid CUR;
    - then a test-load with LoadImageW.
  - Copy files into the managed folder; never reference the source path.
  - Apply through the same snapshot/apply/restore path, with `(Default)` = "YourMac – <pack name>".
- **Installed Windows schemes**: also offer them, by listing the HKCU and HKLM Schemes values as cursor-theme-sync does.
- **Content**: packs are the user's own content. YourMac ships no third-party or Apple artwork.

## Ceilings
- No Windows API was executed: Wine 9.0 crashes at startup in this sandbox ('free(): invalid pointer'). Apply, restore and LoadImage behaviour still have to be confirmed on the Windows CI runner or the laptop; §6 of the spec has the selftest for this.
- Microsoft does not document the .cur or .ani file layouts. The layouts come from Wine and from a Windhawk mod whose in-memory ANI/CUR writer Windows accepts through CreateIconFromResourceEx; Microsoft documents only the .res forms (RESDIR/CURSORDIR/LOCALHEADER).
- The pointer roles live only in the HKCU scheme. The sign-in and lock screens and the UAC secure desktop keep Windows pointers unless HKLM or .DEFAULT is changed, which the hard rules forbid.
- Pointers that apps draw themselves (some Chrome/Edge CSS cursors, Excel cell cursors) are not covered by a Windows scheme. Covering them needs an injected Windhawk mod such as cursor-scheme-extension.
- When the user changes pointer size or style in Settings, or applies a Windows theme, Windows overwrites the scheme. YourMac can only detect this and offer to re-apply; it should not fight Settings, and it must not use the undocumented SPI 0x2029.
- The binary-size figure was measured with the x86_64-pc-windows-gnu target and a minimal crate, not the MSVC helper build.

## Risks
- Whether Windows picks the best size inside each frame of a multi-size .ani is unverified. If it does not, animated pointers may be stretched; the fallback is to write single-size .ani files at the exact effective size and regenerate them when size or DPI changes.
- The effective pointer size (nominal × CursorBaseSize/32) comes from a third-party mod comment; other mods say Windows scales the bitmap when drawing. Either way the generated sizes still work, but the 'exact size' optimisation could miss.
- Writing SPI_SETCURSORS with SPIF_SENDCHANGE broadcasts WM_SETTINGCHANGE. Other cursor mods (cursor-theme-sync and others) react to it and can override each other.
- Turning off the system pointer shadow changes a user preference (it is recorded and restored). If the snapshot file is lost, the fallback resets pointers to 'Windows Aero' but cannot know the previous shadow state.
- tiny-skia adds BSD-licensed code that needs a shipped licence notice. Skipping it would be a licence-compliance gap.
- A cursor scheme can be synced to other PCs through Windows settings sync, where the referenced files do not exist. Windows would likely fall back to default pointers there; this is unverified.
- The designs are original and do not trace Apple's artwork, but the arrow and hand follow shapes common to every desktop OS. This is low risk legally, but a reviewer should still check the arrow proportions against Apple's before release.
- The .ani files are large (3.28 MB each at 5 sizes × 24 frames). Limiting the sizes to those the machine actually needs brings this down to about 0.7 MB.

## Unverified
- Windows acceptance of PNG-compressed images inside .cur files or .ani frames. Wine accepts them (cursoricon.c:646); the spec avoids them.
- Windows best-size selection for each frame of a multi-image .ani (Wine does it in CURSORICON_CreateIconFromANI).
- Whether writing CursorBaseSize and then calling SPI_SETCURSORS reloads pointers at the new size. This is claimed by cursor-scheme-preservation.wh.cpp:26-29, but the spec never writes CursorBaseSize.
- The exact formula that maps CursorBaseSize and DPI to the displayed pixel size. Third-party mods disagree: animated-dynamic-cursor.wh.cpp:1477-1484, cursor-trail.wh.cpp:1264-1282 and shake-to-find-cursor.wh.cpp:1085-1099 each describe it differently.
- The key path that holds CursorType, CursorColor and CursorSize. Only the value names were seen (cursor-scheme-preservation.wh.cpp:216-224); the spec detects an accessibility style by `_eoa.cur` paths instead.
- Whether Windows' own pointer shadow (SPI_SETCURSORSHADOW) is drawn on 32-bit alpha cursors, which would double the baked shadow.
- The Pin/Person fallback-to-Aero behaviour. It is reported only by the cursor-scheme-extension mod (:59, :3971).
- RDP behaviour for pointers larger than 96 px and for animated pointers. Only FreeRDP's capability flags were read.
- That Windows interprets 'Scheme Source' 0/1/2 exactly as ReactOS main.cpl writes it.
- Whether SystemParametersInfo with SPIF_SENDCHANGE can block on a hung window. The spec assumes it can and calls it from a worker thread.
- Whether a missing or corrupt referenced .cur file falls back cleanly to the Windows pointer for that role.
