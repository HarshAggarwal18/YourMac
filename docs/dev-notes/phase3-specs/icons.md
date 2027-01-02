# icons

## Summary
I read the current YourMac tree and wrote an implementation-ready design for user icons: per-app custom icons and importable icon packs. Another team is editing it right now. AppIcon.tsx, Dock.tsx, main.cjs and preload.cjs changed while I worked, and the new iconFit code is in them. I aligned the design with it and cite code by function name, not line number. I tested the risky parts of the pipeline in Electron 45.8.3 itself (Node 24.24.0, Chrome 156) under Xvfb. The image converter is a hidden, sandboxed window with its own in-memory session and no preload. It decoded PNG, JPEG, WebP, GIF, BMP, ICO and SVG into a 512 px canvas. An SVG containing a script, an onload fetch and an external image made no network requests. Electron's own nativeImage cannot read WebP (the result came back empty), so the converter window is required. An ICO holding a 512 px PNG entry looks like it decodes but draws completely blank. So YourMac must pull that PNG out of the ICO itself, and the check for a fully transparent result is load-bearing. The main process can load the shared .mjs helper file, and zlib.crc32 is available. Pure-JS pieces (type sniffing, header sizes, ICNS picking, a ZIP reader and writer on node:zlib, glob scoring) passed a scratch prototype against Python-made fixtures, including a zip bomb and a zero-length ICNS element. Electron 45 has no clipboard.readImage; only the async clipboard.read() exists, so paste must use that. The design needs no new npm dependencies and nothing in it changes Windows itself.

## Spec
SPEC: USER ICONS AND ICON PACKS FOR YOURMAC
(Code moves fast right now. Anchors are function names plus line numbers from my read; re-anchor by name when implementing. Apply after the current Phase 2 edits are merged: they touch the same files, src/icons/AppIcon.tsx, src/shell/Dock.tsx, electron/main.cjs and electron/preload.cjs.)

==================================================================
0. FACTS THIS DESIGN RELIES ON (checked)
==================================================================
How icons are drawn today
- Built-in apps: AppIcon({id,size,className,look}) draws SVG artwork from the ICONS table on the squircle TILE. TILE = squircle(50,49,41) (src/icons/shapes.ts:31). Looks come from useLook/lookPaint; iconStyle is 'default'|'dark'|'clear'|'tinted' (src/system/themes.ts:24).
- Windows apps: NativeAppIcon({src,size}) (AppIcon.tsx ~570) now uses the iconFit rules (src/icons/iconFit.ts):
  - parseIconMeta reads "?s=WxH&box=x,y,w,h&oc=0|1" from the icon URL.
  - iconFitOf picks 'squircle' if the corners are opaque, 'full' if the visible content is at least 96/256 of the picture, else 'plate'.
  - fullIconPlacement puts the content's longest side at 80% of the icon, centred on (50,49).
  - electron/iconmeta.cjs: analyzeAlpha (ALPHA_VISIBLE=16, CORNER=8, CORNER_OPAQUE=200), validMeta, iconQuery. main.cjs serves the PNG and ignores the query.
- The main process caches Windows app icons as 256 px PNGs under userData/app-icons. It serves them as yourmac-file://app-icon/<24 hex>.png via serveAppIcon. Branch: `if (url.host === 'app-icon')` in registerProtocols (main.cjs ~1366). CSP img-src already allows `yourmac-file:` (main.cjs CSP ~1342).
- IPC: handle(channel, fn) (main.cjs ~137) checks trustedSender (app origin only, no subframes) and returns {ok,value}/{ok:false,error}. The preload's call() turns that back into a value or an Error. The preload uses ipcRenderer.sendSync('yourmac:config') for a synchronous snapshot (preload.cjs:9).
- One JS realm in shell mode: every shell window is opened with window.open by the host page (src/system/surface.tsx header). So one zustand store is shared everywhere. Never use `instanceof File` across windows. main.cjs toRenderer sends events to the classic window and the shell host page.

Where app icons appear (all call sites)
- Dock.tsx:
  - `it.kind==='app'` → <AppIcon id=... className="dock-svg">
  - 'external' → <NativeAppIcon src={it.ext.icon}>
  - 'extapp' → src={iconOf(it.app)}
  - ExtMiniWindow and MiniWindow badges; folder and trash tiles
  - Menus: appMenu, externalMenu, installedMenu
- Launchpad.tsx:50 builds ext tiles; the .lp-tile button has no context menu yet.
- Spotlight.tsx:206/211
- native/switcher.tsx:151
- native/mission.tsx:85 (Card.icon = iconOf(app)) and :202
- DesktopIcons.tsx:19-20, entryIcon, which Finder views also use
- AppIcon by appId: NotificationCenter, Hosts, Window, Activity Monitor, settings content, ControlCenter, ShellIntro

Identity
- ExternalApp {name,target,icon,exe,aumid,kind} (src/system/native.ts)
- ExtApp {key = aumid||exe||pid, lowercased (external.ts appKeyOf); name; exe; windows; shortcut?: ExternalApp}
- programPathOf excludes web apps and ApplicationFrameHost.exe (external.ts ~203)
- realApps.ts exports REPLACED_BY (~83), replacementFor (~156) and findRealApp

Persistence
- useSettings is persisted by zustand as 'yourmac.settings', version 1. merge = {...current, ...persisted} (settings.ts:171), so new keys fall back to their defaults without a migration.
- "Erase all content and settings" deletes every localStorage key starting with 'yourmac.', plus the idb keys yourmac.fs and yourmac.wallpaper.custom (content.tsx ~164-186).
- idb-keyval 6.3.0 exports createStore, get, set, del, clear and keys.

Electron 45.8.3 APIs
- nativeImage.createFromBuffer tries PNG or JPEG only (electron.d.ts ~10649). The docs list ICO only for file paths on Windows (native-image.md "Supported Formats").
- dialog.showOpenDialog: on Windows and Linux, ['openFile','openDirectory'] shows a directory picker (electron.d.ts ~8320).
- The Clipboard interface in 45 has only async has/read/readText/write/writeText/clear. read() returns ClipboardItem[] with .types (MIME) and getType(mime) → Blob (electron.d.ts 7462-7546). There is NO clipboard.readImage.
- webUtils.getPathForFile (electron.d.ts ~20968)
- WebPreferences.partition without "persist:" gives an in-memory session (~20571)
- webContents.executeJavaScript(code) returns a Promise (~19170)
- Ran in Electron: process.versions.node 24.24.0, chrome 156.0.8078.159, zlib.crc32 is a function, process.getBuiltinModule exists, require() of an .mjs file works.

Chromium decoder behaviour
- ICO: Blink sorts entries largest area first, then by bit depth (ico_image_decoder.cc CompareEntries ~107-114, sort ~297). It fails a PNG frame whose decoded size differs from the directory size (DecodeAtIndex "Fail if the size the PNGImageDecoder calculated does not match"). In the prototype, an ICO with a 512 px PNG entry (directory width byte 0 = 256) gave naturalWidth 256 and a fully transparent canvas (centre alpha 0).
- SVG as an image: IsolatedSVGDocumentHost sets SetScriptEnabled(false) and SetPluginsEnabled(false). Its URL loader factory is NOTREACHED: "prevent all subresource requests except for data urls" (isolated_svg_document_host.cc ~66-76, ~121). Prototype: script.svg rendered, and webRequest.onBeforeRequest saw zero requests.
- SVG sizing (prototype): an SVG with only a viewBox gets natural size 300x150 (at its aspect ratio) and scales crisply. width/height without a viewBox also scales. With neither, it lays out at 300x150 and does NOT scale, so reject those.
- Undecodable bytes: img.decode() rejects. The rejection crosses executeJavaScript as a non-Error object, so catch it inside the page.

Other
- AUMID examples from windhawk-mods: 'MSEdge' (ubuntu-unity-desktop.wh.cpp:970), 'Microsoft.Office.WINWORD.EXE.15' (windows-11-taskbar-styler.wh.cpp:10689). POWERPNT and ONENOTE use the same pattern. 'Microsoft.Windows.Explorer' and Notepad 'Microsoft.WindowsNotepad_8wekyb3d8bbwe!App' are in realApps.ts.
- The packaged app has zero runtime npm dependencies (package.json: everything is a devDependency; build.files = dist/**, electron/**, package.json). Keep it that way.
- npm alternatives I checked and do NOT need:
  - @fiahfy/icns 0.0.7 (MIT; deps pngjs, @fiahfy/packbits)
  - icns-lib 1.0.1 (MIT). Its parser loops forever on an element length of 0.
  - fflate 0.8.4 (MIT, 0 deps)
  - yauzl 3.4.0 (MIT)
  - dompurify 3.5.3 (MPL-2.0 OR Apache-2.0)
  - @resvg/resvg-wasm 2.6.2 (MPL-2.0, 2.5 MB)
  - sharp 0.35.6 (Apache-2.0 + LGPL libvips binaries; native)
  The ICNS type-size table is taken from @fiahfy/icns dist/icns.js supportedIconTypes.

==================================================================
1. ARCHITECTURE
==================================================================
main process (only place that writes files)
  electron/icons-core.cjs   pure and unit-tested: sniff, header sizes, ICO/ICNS pickers, ZIP read/write, manifest validation, key validation
  electron/icon-raster.mjs  page functions: convertInPage and analyzeRgba (+ icon-raster.d.mts for TypeScript)
  electron/icons.cjs        Electron wiring: converter window, IPC handlers, index files, GC, protocol serving
  main.cjs                  creates it; protocol branches; sync 'icons:initial'
preload.cjs                 window.yourmac.icons
renderer
  src/icons/custom/subject.ts   which app an icon is for (keys)
  src/icons/custom/resolve.ts   pure: custom icon → packs → default
  src/icons/custom/store.ts     useIcons (snapshot + rev), useIconOverride(subject)
  src/icons/custom/backend-electron.ts / backend-browser.ts
  src/icons/custom/actions.ts   openInfo, changeIcon, useDefaultIcon, iconMenuItems
  src/apps/info/                the Get Info window (new hidden app 'info')
  src/apps/settings/icons.tsx   Settings > Appearance > Icons
  src/icons/AppIcon.tsx         AppIcon and NativeAppIcon take overrides

Rule: the main process never decodes an untrusted image.
- It parses headers and containers in pure JS with bounds checks, and inflates zips with size limits.
- All pixel decoding happens in a throwaway sandboxed renderer that has no bridge.
- It returns a 512x512 PNG plus alpha measurements.
- The main process checks the PNG header (signature, IHDR 512x512, bit depth 8, colour type 6, at most 4 MiB), checks the measurements with iconmeta.validMeta, then stores the PNG content-addressed.

==================================================================
2. DATA MODEL AND PERSISTENCE (userData)
==================================================================
custom-icons/<sha1 40 hex>.png    normalised icons (sha1 of the output PNG bytes)
custom-icons/meta.json            { "<sha1>": {w:512,h:512,content:{x,y,w,h}|null,opaqueCorners:bool} }
                                  Same record shape as app-icons/meta.json; written tmp + rename, like main.cjs saveIconMetaSoon.
custom-icons/index.json           { "version":1, "overrides": { "<key>": {"h":"<sha1>","label":"Google Chrome","at":1767225600000} | {"default":true,"label":...,"at":...} } }
custom-icons/history.jsonl        one line per change {key, from, to, at}; capped at 500 lines. This is the record made before each change.
icon-packs/index.json             { "version":1, "order":["p0123456789ab",...], "disabled":["..."] }   (order = priority, first wins)
icon-packs/<packId>/pack.json     normalised manifest (section 7)
icon-packs/<packId>/<sha1>.png    normalised icons
icon-packs/<packId>/LICENSE.txt   optional, at most 64 KiB of UTF-8 text

- packId = "p" + the first 12 hex characters of sha1(canonical JSON of the normalised entries plus name). Re-importing the same pack is detected ("already installed") and offers Replace.
- {"default":true} means "ignore icon packs for this app". It is what "Use Default Icon" sets when the current icon came from a pack.
- If the index version is newer than supported: load nothing, write nothing, and log a warning (never overwrite newer data).

Keys for the app an icon is for (renderer builds them; main re-checks them)
- app:<id>        id /^[a-z][a-z0-9-]{0,39}$/. Built-in YourMac apps, plus the pack-only ids 'trash', 'trash-full', 'downloads', 'launchpad', 'mission'.
- aumid:<aumid>   lowercased. The original must pass main.cjs validAumid (~387).
- exe:<path>      lowercased absolute path: /^exe:([a-z]:\\|\\\\)[^\u0000-\u001f"<>|?*]{1,1024}\.exe$/ on Windows; /^exe:\/[^\u0000-\u001f]{1,1024}$/ in a Linux dev build.
- name:<name>     cleanName (NFKC, trim, lowercase, runs of spaces collapsed), 1–200 characters, no control characters.

- Limits: at most 2000 overrides and 20 packs.
- Settings: add `customIconsFollowLook: boolean` (default false) to SettingsState and defaultSettings in src/system/settings.ts. No migration is needed (merge at :171).
- Browser build: images go in idb createStore('yourmac-icons','images') keyed by sha1 (Blob). The index goes in the same store under key 'index'. Packs are unsupported there; the UI says "Icon packs need the desktop app."

==================================================================
3. MAIN PROCESS
==================================================================
3.1 electron/icons-core.cjs (pure; no Electron import, like paths.cjs and iconmeta.cjs)

LIMITS = { rasterBytes: 10 MiB, svgBytes: 1 MiB, containerBytes (ico/icns): 16 MiB, maxSide: 4096, minSide: 16, outPngBytes: 4 MiB,
           zipBytes: 200 MiB, zipEntries: 2000, zipEntryBytes: 16 MiB, zipTotalBytes: 300 MiB, manifestBytes: 256 KiB,
           manifestEntries: 2000, licenseBytes: 64 KiB, maxPacks: 20, maxOverrides: 2000 }

sniff(buf) → 'png'|'jpeg'|'webp'|'gif'|'bmp'|'ico'|'icns'|'svg'|null. By content only, never by extension or MIME:
- png  = 89 50 4E 47 0D 0A 1A 0A
- jpeg = FF D8 FF
- webp = 'RIFF' .... 'WEBP'
- gif  = GIF87a or GIF89a
- bmp  = 'BM'
- ico  = u16le 0,1,count>0 (type 2, cursors, is refused)
- icns = 'icns' plus a big-endian length equal to the file length
- svg  = after an optional BOM, XML declaration and comments, the text starts with <svg

svgProblem(buf): refuse /<!DOCTYPE|<!ENTITY/i and /<\?xml-stylesheet/i. Require the root <svg …> tag to have a viewBox, or both width and height.

headerSize(buf,type) → {w,h}:
- PNG: IHDR at offsets 16/20
- JPEG: scan to SOFn (skip C4/C8/CC)
- WebP: VP8X at 24/27 (+1), VP8L bits, 'VP8 ' at 26/28
- GIF: 6/8
- BMP: 18/22
Refuse a side above 4096 or below 16; below 128, return a "may look blurry" warning. This stops decompression bombs before the sandbox.

pickIcoPng(buf):
- Walk the 6-byte header and 16-byte entries (width/height byte 0 means 256).
- Choose the largest w*h, then the highest bitCount (the same order as Blink).
- If that entry's data (offset/size bounds-checked) starts with the PNG signature, return those PNG bytes. This avoids the blank-render bug above.
- Otherwise return null and hand the whole ICO to the sandbox as image/x-icon.

pickIcnsPng(buf):
- Element lengths must be at least 8 and within the file length. An element length of 0 is refused: icns-lib loops forever on it.
- PNG element types and sizes: icp4 16, icp5 32, icp6 64, ic07 128, ic08 256, ic09 512, ic10 1024, ic11 32, ic12 64, ic13 256, ic14 512. Take the largest payload with the PNG signature.
- JPEG 2000 payloads (00 00 00 0C 'jP  ') → error "older format (JPEG 2000)". Legacy RLE types (is32/il32/ih32/it32, masks) are ignored.

readZip(buf,{want}):
- EOCD 0x06054b50 found in the last 22+65535 bytes; central directory entries 0x02014b50 (46 bytes); local headers 0x04034b50 (30 bytes).
- Name is UTF-8 if flag bit 11 is set, otherwise latin1; backslashes become '/'.
- Skip folders. Refuse: encryption (flag bit 0), any method other than 0 or 8, ZIP64 (0xFFFF or 0xFFFFFFFF), more than 2000 entries, an entry over 16 MiB, more than 300 MiB in total.
- Inflate with zlib.inflateRawSync(raw,{maxOutputLength: 16 MiB}) (it throws ERR_BUFFER_TOO_LARGE on a bomb), then check length and zlib.crc32.
- Entry names are used only for matching, never as disk paths, so zip-slip cannot happen. Names with '..' segments, a leading '/' or a drive letter are skipped anyway.

writeZip(files): stored method, UTF-8 flag 0x800, zlib.crc32 (used for Export).
stripCommonRoot(names), filenameEntries(files), normaliseManifest(json, fileSet) (section 7), validOverrideKey(key), slug(label).

3.2 electron/icon-raster.mjs (+ icon-raster.d.mts)
Both functions must be self-contained: they are injected with Function.prototype.toString().

- analyzeRgba(data, w, h, visible, corner, opaque): the same algorithm as iconmeta.analyzeAlpha, with the constants passed in as arguments.
- convertInPage(b64, mime, size, rules):

  async function convertInPage(b64, mime, size, rules) {
    let url = '';
    try {
      const bin = atob(b64); const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      url = URL.createObjectURL(new Blob([bytes], { type: mime }));
      const img = new Image(); img.decoding = 'async'; img.src = url; await img.decode();
      const sw = img.naturalWidth || size, sh = img.naturalHeight || size;
      const k = Math.min(size / sw, size / sh), w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
      const c = document.createElement('canvas'); c.width = c.height = size;
      const g = c.getContext('2d'); g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(img, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
      const meta = window.__analyzeRgba(g.getImageData(0, 0, size, size).data, size, size, rules.visible, rules.corner, rules.opaque);
      return { ok: true, png: c.toDataURL('image/png').slice(22), srcW: img.naturalWidth, srcH: img.naturalHeight, meta };
    } catch (err) { return { ok: false, error: String((err && err.name) || err) }; }
    finally { if (url) URL.revokeObjectURL(url); }
  }

  A version of this without meta was run in Electron 45 (scratch: electron-proto/raster2.mjs). Contain-fit keeps every pixel; cropping and masking happen at render time through iconFit.
- Unit test: analyzeRgba must equal iconmeta.analyzeAlpha on fixtures. Export CORNER from iconmeta.cjs (today only ALPHA_VISIBLE and CORNER_OPAQUE are exported).

3.3 electron/icons.cjs: createIcons({ app, handle, ipcMain, dialog, clipboard, shell, BrowserWindow, session, toHost, toRenderer, log })

Converter
- Create lazily:
  new BrowserWindow({ show:false, width:64, height:64, skipTaskbar:true, webPreferences:{ sandbox:true, contextIsolation:true, nodeIntegration:false, partition:'yourmac-icon-convert', javascript:true, images:true, webgl:false, plugins:false, spellcheck:false, devTools:false, backgroundThrottling:false } })
- Then loadURL('about:blank'), then executeJavaScript(`window.__analyzeRgba=${analyzeRgba}; window.__convert=${convertInPage}; true`).
- Session setup:
  - webRequest.onBeforeRequest(cancel unless /^(blob|data|about):/)
  - setPermissionRequestHandler(cb(false))
  - setSpellCheckerEnabled(false)
  - no preload; will-navigate and setWindowOpenHandler deny everything
- One conversion at a time (a queue). 15 s timeout each.
- On 'render-process-gone' or a timeout: destroy the window and fail that image.
- Destroy after 30 s idle.
- It is never shown; the helper's filter ignores invisible windows (native/helper/src/filter.rs:46).

importBytes(buf, name)
1. Size and type checks:
   - t = sniff(buf); if null → "This file isn’t a picture YourMac can use. Use a PNG, JPEG, WebP, SVG, ICO or ICNS file."
   - byte limits per type
   - svgProblem → specific message
   - ico → pickIcoPng (a PNG result is treated as png)
   - icns → pickIcnsPng
   - headerSize limits
2. __convert(b64, mime, 512, {visible:16, corner:8, opaque:200}); ok:false → "The picture couldn’t be read."
3. Check the PNG header (512x512, 8-bit RGBA) and size; m = validMeta({w:512,h:512,...meta}). If m is invalid or m.content is null → "The picture is empty."
4. h = sha1(png). Write custom-icons/<h>.png (tmp + rename) and add m to meta.json.
5. Return {h, m: iconQuery(m), srcW, srcH, warning?}.

IPC handlers (all through handle(); arguments validated; errors are readable sentences)
- 'icons:state' () → IconsSnapshot
- ipcMain.on('icons:initial') sync → same snapshot, or null if the sender is not trusted (same pattern as 'yourmac:config')
- 'icons:importImage' ({bytes?: Uint8Array, path?: string, name?: string}) → ImportedIcon
  - Exactly one of bytes or path.
  - bytes: ArrayBuffer.isView, at most 16 MiB.
  - path: a YourMac path → toHost (paths.cjs); must be a file; stat size within limits.
- 'icons:pickImage' () → ImportedIcon|null
  dialog.showOpenDialog(BrowserWindow.getFocusedWindow() ?? undefined, { title:'Choose an Icon', properties:['openFile'], filters:[{name:'Images', extensions:['png','jpg','jpeg','webp','svg','ico','icns','gif','bmp']}] })
- 'icons:fromClipboard' () → ImportedIcon|null
  await clipboard.read(); the first item whose types include image/png, image/jpeg, image/webp or image/svg+xml → Buffer.from(await (await item.getType(t)).arrayBuffer()) → importBytes
- 'icons:setOverride' (key: string, value: string|null|'default', label?: string) → IconsSnapshot
  - validOverrideKey(key)
  - value: a /^[a-f0-9]{40}$/ hash whose file exists, or 'default', or null (remove)
  - label: at most 200 characters, control characters stripped
  - Append to history.jsonl BEFORE writing index.json (tmp + rename), then toRenderer('icons:changed', snapshot)
- 'icons:importPack' ({kind:'folder'|'zip'} | {path: string}) → PackSummary|null
  - kind 'folder' → openDirectory dialog; kind 'zip' → openFile with filter zip; path → drag and drop
  - Folder walk: depth at most 4, at most 2000 files, skip hidden files, keep allowed extensions plus icon-pack.json, LICENSE*, COPYING*, README*
  - Progress: toRenderer('icons:progress', {done,total})
  - Build in icon-packs/.tmp-<random>/, then rename to <packId> (atomic); new packs go to the front of order, enabled
- 'icons:removePack' (id /^p[a-f0-9]{12}$/) → snapshot. Moves the folder to the Recycle Bin with shell.trashItem, so it can be undone.
- 'icons:setPackOrder' (ids: string[], a permutation of the installed packs) → snapshot
- 'icons:setPackEnabled' (id, on: boolean) → snapshot
- 'icons:exportPack' ({name, author?, license?}) → {path}|null
  - showSaveDialog, default `${slug(name)}.zip`
  - Writes icon-pack.json plus icons/<slug(label)>.png for every custom icon only (never other people's pack icons)
  - Match keys: aumid → {aumid}, exe → {exe: file name} (portable), name → {name}, app → {app}
- 'icons:reset' () → snapshot. Moves custom-icons and icon-packs to the Recycle Bin and recreates them empty. Called from Erase all.
- GC at startup (deferred about 10 s): delete custom-icons PNGs that no override references, are not named in history within 30 days, and have an mtime older than 30 days.

Protocol (main.cjs registerProtocols, next to the 'app-icon' branch)
- `if (url.host === 'custom-icon' || url.host === 'icon-pack') return icons.serve(url, request);`
- custom-icon: pathname /^\/([a-f0-9]{40})\.png$/ → custom-icons/<h>.png
- icon-pack: /^\/(p[a-f0-9]{12})\/([a-f0-9]{40})\.png$/ → icon-packs/<id>/<h>.png
- Use serveFile(file, request, { 'Cache-Control':'max-age=31536000, immutable', 'Access-Control-Allow-Origin': same as serveAppIcon }). The query is ignored.

==================================================================
4. PRELOAD AND TYPES
==================================================================
preload.cjs: add to the exposed object
  icons: {
    initial: ipcRenderer.sendSync('icons:initial'),
    state, importImage, pickImage, fromClipboard, setOverride, importPack, removePack, setPackOrder, setPackEnabled, exportPack, reset   (all call('icons:<name>')),
    onChanged: (cb) => listener on 'icons:changed',
    onProgress: (cb) => listener on 'icons:progress'
  }
The sync snapshot avoids a flash of default icons at startup, the same reason 'yourmac:config' is sync.

src/system/native.ts: add `icons?: IconsBridge` to NativeBridge.
  export interface IconRef { h: string; m: string }
  export interface ImportedIcon extends IconRef { srcW: number; srcH: number; warning?: string }
  export type IconOverride = (IconRef & { label?: string; at: number }) | { default: true; label?: string; at: number };
  export interface PackEntry { match: { aumid?: string[]; exe?: string[]; name?: string[]; app?: string[] }; literal?: boolean; icon: IconRef; variants?: Partial<Record<'dark'|'clear'|'tinted', IconRef>>; file: string }
  export interface IconPackInfo { id: string; name: string; author?: string; license?: string; homepage?: string; description?: string; looks: 'keep'|'follow'; enabled: boolean; importedAt: number; source: string; bytes: number; entries: PackEntry[]; skipped: { file: string; reason: string }[]; hasLicenseText: boolean }
  export interface IconsSnapshot { version: 1; overrides: Record<string, IconOverride>; packs: IconPackInfo[] }   // packs listed in priority order

==================================================================
5. RENDERER
==================================================================
5.1 subject.ts
  export type IconSubject = { kind: 'builtin'; appId: string; name?: string } | { kind: 'windows'; name: string; aumid?: string; exe?: string; target?: string; web?: boolean };
  builtinSubject(appId); fromExternal(a: ExternalApp) (web = a.kind==='web');
  fromExtApp(x: ExtApp) = x.shortcut ? fromExternal(x.shortcut) : { kind:'windows', name:x.name, aumid:x.windows[0]?.aumid ?? undefined, exe:x.exe };
  fromEntry(e: FsEntry): e.app → builtin; e.external → the externalApps entry with that target, else { name: e.name without .lnk/.url/.exe };
  subjectKeys(s): builtin → ['app:'+id];
    windows → [aumid && 'aumid:'+lower(aumid), exe && !web && !/applicationframehost\.exe$/i.test(exe) && 'exe:'+lower(exe), 'name:'+cleanName(name)], falsy values dropped;
  primaryKey(s) = subjectKeys(s)[0].

5.2 resolve.ts (pure)
resolve(subject, snap, ctx:{ look, followLook, roleIds(target)→string[] }) → { src, meta: IconMeta, origin:'custom'|'pack', packId?, follow } | null
1. Custom: for each key in subjectKeys order, if overrides[key] exists:
   - {default:true} → return null and skip packs
   - IconRef → src customIconUrl(h), meta parseIconMeta('?'+m), follow = followLook
2. Packs, for enabled packs in order: e = bestEntry(pack, input). The first pack with a match wins.
   - If e.variants[look] exists, use it and set follow = false.
   - Otherwise follow = followLook || pack.looks==='follow'.
   - src = packIconUrl(packId, h).
3. Otherwise null, and the default icon is drawn.

Match input
- builtin: { appIds:[id] } plus filename stems equal to the id or the built-in's display name.
- windows: { aumid, exe: file name (not for web apps or ApplicationFrameHost), name, appIds: roleIds(target) }
  roleIds = the built-in ids whose replacementFor(...).app.target equals this target. So a pack entry {app:'finder'} or a file "Finder.png" themes File Explorer, and {app:'browser'} themes the default browser. Cache per app list.

Scores (higher wins; a tie goes to the entry listed first)
| Match          | Score |
|----------------|-------|
| aumid exact    | 60    |
| aumid glob     | 50    |
| app id         | 45    |
| exe exact      | 40    |
| exe glob       | 30    |
| name exact     | 20    |
| name glob      | 10    |

- Globs: only * and ?, case-insensitive, whole string, compared after cleanName. Entries with literal:true (filename mode) never treat * or ? as special.
- Compile each pack once into exact maps (aumid, exe, name, app → entry) plus a list of glob entries. Memoise results by (primaryKey, roleIds, snapshot rev, look, followLook).

customIconUrl(h) = `yourmac-file://custom-icon/${h}.png`, built only if /^[a-f0-9]{40}$/. packIconUrl checks the id regex. Never build a URL from free text. The browser backend returns blob: URLs with meta passed separately.

5.3 store.ts
- useIcons = create<{ snap: IconsSnapshot; rev: number; progress?: {done,total}; set(snap) }>
- Initialised from native.icons.initial. Subscribed to onChanged and onProgress.
- Browser: hydrated from idb.
- useIconOverride(subject|null) reads s.rev, useSettings(s=>s.iconStyle), useTheme and customIconsFollowLook, then resolve().
- In dev, expose `icons: useIcons` in __yourmacDebug (host.tsx ~137).

5.4 AppIcon.tsx changes (hooks stay unconditional because the switch happens in thin wrappers)
- Rename the current AppIcon body to DrawnAppIcon. New wrapper:
  export function AppIcon(p: { id; size?; className?; look?: IconStyle; custom?: boolean }) { const r = useIconOverride(p.custom === false ? null : builtinSubject(p.id)); const [bad, setBad] = useState<string|null>(null); if (r && r.src !== bad) return <NativeIconBody src={r.src} meta={r.meta} custom follow={r.follow} size={p.size} className={p.className} onFail={() => setBad(r.src)} iconKey={primaryKey(builtinSubject(p.id))} />; return <DrawnAppIcon {...p} />; }
- Rename the current NativeAppIcon body to NativeIconBody and add props meta?, custom?, follow?, className?, onFail?, iconKey?:
  - const meta = metaProp ?? (shown ? parseIconMeta(shown) : null);
  - const fit = !shown ? 'plate' : custom ? (meta?.opaqueCorners ? 'squircle' : meta?.content ? 'full' : 'plate') : iconFitOf(meta);
    So custom icons never get a plate: "full size, no plate", Mac-like. A content box of any size is scaled to 80%. Opaque square pictures are clipped to the squircle.
  - const mono = custom && !follow ? undefined : (fit === 'full' ? bare : paint.mono);
  - onError → onFail?.() ?? setFailed(...), so a missing custom file falls back to the default icon.
  - Root svg gets data-custom-icon={custom ? 'true' : undefined} and data-icon-key={iconKey}.
- New NativeAppIcon wrapper: NativeAppIcon({ src, size, app?: IconSubject, className? }) → useIconOverride(app ?? null) → custom body or the current behaviour.

Call-site edits
- Dock: 'external' app={fromExternal(it.ext)}; 'extapp' app={fromExtApp(it.app)}; ExtMiniWindow gets an `app` prop for the large tile and the badge.
- Launchpad: ext tiles app={fromExternal(a)}.
- Spotlight (both sizes): app={fromExternal(a)}.
- switcher:151: app={fromExtApp(it.app)}.
- mission: add `ext?: ExtApp` to Card (~85); use app={c.ext && fromExtApp(c.ext)} at ~202.
- DesktopIcons.entryIcon: app={fromEntry(e)}.
- Appearance look thumbnails: <AppIcon … custom={false}>.
- Built-in AppIcon call sites need no change.

==================================================================
6. USER INTERFACE
==================================================================
6.1 Get Info window
- Registry: { id:'info', name:'Info', load:()=>import('./info'), titleBar:'standard', size:{w:300,h:440}, resizable:false, hidden:true }. hidden keeps it out of Launchpad and Spotlight and out of the Dock's running section.
- openInfo(subject) focuses an existing info window whose props.key === primaryKey(subject), else sys().openWindow('info', { subject, key }). Window title: `${name} Info`.
- Layout:
  - Header: a 64 px icon well (button, tabIndex 0, focus ring when selected) on the left. Right of it: name; kind line ("YourMac app", "Microsoft Store app", "Windows app", "Web app", "Shortcut"); "Where:" (programPathOf, AUMID or shortcut path; selectable).
  - Icon section, source line: "Default", "Custom", or "From the “<pack>” icon pack".
  - Buttons: Change Icon…, Paste, Use Default Icon (disabled when already default).
  - A blurry warning when srcW < 128.
- Mac behaviours:
  - Drag an image onto the well: the ring highlights; on drop, file → native.fs.pathForFile(file) → importImage({path}), falling back to importImage({bytes: new Uint8Array(await file.arrayBuffer())}). Internal 'application/x-yourmac-paths' drags use the path.
  - Select the well and press ⌘V (matches(e,'⌘V') from src/system/shortcuts.ts): first clipboardData.files, then native.icons.fromClipboard().
  - ⌫ or Delete → Use Default Icon.
  - Double-click the well → Change Icon….
  - Each step then calls setOverride(primaryKey(subject), icon.h, name).

6.2 Context menus (actions.ts iconMenuItems(subject) → [Get Info, Change Icon…, Use Default Icon (only when not default)])
- Dock: add these to the Options submenu in appMenu, externalMenu (the `options` array) and installedMenu. Not for Trash or Downloads (packs can theme them through app:'trash' and the other pack-only ids).
- Launchpad: new onContextMenu on .lp-tile → [Open, separator, …iconMenuItems]. Close Launchpad before opening a dialog or Info window. Position: sys().openContextMenu(toScreen(winOf(e.currentTarget), e.clientX, e.clientY)).
- DesktopIcons: app entries get the same items.
- Finder getInfo (finder/index.tsx ~227): for entries with e.app or e.external, openInfo(fromEntry(e)) instead of the alert. This is the browser build; on Windows, Finder is File Explorer.
- changeIcon(subject): native.icons.pickImage(), then setOverride. In the browser build: a hidden <input type=file accept="image/png,image/jpeg,image/webp,image/svg+xml,.ico,.icns,image/gif,image/bmp"> created in the surface document.

6.3 Settings > Appearance > Icons
- New component src/apps/settings/icons.tsx, placed after the "Icon & widget style" group (content.tsx ~332). Add keywords 'icons','icon pack','custom icon' to the appearance pane (panes.ts:38).
- Group "Icons". Footer: "Your own icons come first, then icon packs from top to bottom. Only use icons you have the right to use."
  - Row "Custom icons" — sub "N apps" — [Manage…] opens a sheet listing each override (icon, label, "Use Default") — [Export…] opens a sheet for name, author (default userName), licence, then exportPack.
  - Row "Apply icon style to custom icons" — Toggle bound to customIconsFollowLook.
  - Pack list, one row per pack: strip of the first 4 icons; name; "by <author> · <n> icons · <licence>"; enabled Toggle; ⋯ menu with Preview…, Move Up, Move Down, Show Licence…, Remove… (confirm alert; "The pack is moved to the Recycle Bin.").
  - Buttons [Import Icon Pack…] with a menu: "Folder…", "Zip File…". Dropping a folder or .zip on the group imports it too. Show a progress bar from icons:progress, then a result alert: "Imported <n> icons; <k> skipped" with details.
- Preview sheet:
  - Segmented control: "Your apps" (installed apps this pack matches, drawn through resolve with only this pack) / "All icons" (every entry with its file stem).
  - Footer counts matched and unmatched entries.
- Help note: "Any folder of PNG files named after apps works, for example “Google Chrome.png”." Add a link to docs/icon-packs.md (new; documents section 7).
- Erase all (content.tsx ~178): add `await native?.icons?.reset().catch(() => undefined)` before location.reload(). In the browser build, clear(createStore('yourmac-icons','images')).

==================================================================
7. ICON PACK FORMAT (icon-pack.json, at the pack root, case-insensitive)
==================================================================
{
  "format": "yourmac-icon-pack", "version": 1,
  "name": "Soft Glass", "author": "Jane Doe", "license": "CC-BY-4.0", "licenseFile": "LICENSE.txt",
  "homepage": "https://example.org", "description": "…",
  "looks": "keep",
  "filenameMatching": false,
  "entries": [
    { "match": { "aumid": "MSEdge", "exe": "msedge.exe" }, "file": "icons/edge.png" },
    { "match": { "exe": ["chrome.exe"], "name": "Google Chrome" }, "file": "icons/chrome.png" },
    { "match": { "aumid": "Microsoft.Office.WINWORD.EXE.15", "exe": "winword.exe" }, "file": "icons/word.png", "variants": { "dark": "icons/word-dark.png", "tinted": "icons/word-mono.png" } },
    { "match": { "aumid": "Microsoft.Office.*" }, "file": "icons/office.png" },
    { "match": { "app": "finder" }, "file": "icons/finder.png" },
    { "match": { "app": ["trash"] }, "file": "icons/trash.png" },
    { "match": { "name": "Microsoft *" }, "file": "icons/ms.png" }
  ]
}
Field rules
- looks: "keep" or "follow"; default keep.
- filenameMatching: default true when entries is absent, otherwise false.

Validation (normaliseManifest)
- Size at most 256 KiB. format must equal the value above. version must be 1; higher → "made for a newer YourMac".
- name 1–80 characters after stripping control characters; author and license at most 80; homepage must be http(s) and is shown as text (opened only through the existing shell:openExternal on click); description at most 500.
- At most 2000 entries. match keys: aumid, exe, name, app; each a string or an array of at most 16 strings, each at most 260 characters. Unknown keys are ignored. An entry with no usable key is skipped with a reason.
- file and variants paths: relative POSIX only; no '..', no leading '/', no drive letter; must exist in the pack; must be an image type.
- Within one entry the keys are OR'ed; across entries and packs the section 5.2 rules apply.
- Filename mode: every image file (after the common root folder is stripped; folders up to depth 4) becomes {match:{name:[stem], exe:[stem+'.exe'], app:[stem], aumid:[stem]}, literal:true}. The stem is the cleanName of the file name without its extension, so "Google Chrome.png", "chrome.png", "finder.png" and "MSEdge.png" all work.
- Normalised pack.json stores id, name, author, license, homepage, description, looks, importedAt, source (file or folder name), bytes, entries (lowercased match arrays plus icon {h,m} and variants) and skipped [{file,reason}].

==================================================================
8. LOOKS (RECOMMENDATION)
==================================================================
- Default and Dark: custom and pack icons are shown as they are. NativeIconBody already leaves 'full' and 'squircle' alone under Dark. A pack's "dark" variant wins when present.
- Clear and Tinted: as they are by default. The person chose those pictures, and the existing luminance "mono" filter, built for glyph-on-tile artwork, turns full-bleed bitmaps into flat silhouettes.
- The Settings toggle "Apply icon style to custom icons", or pack "looks":"follow", enables the same mono treatment NativeAppIcon gives Windows icons. Pack "clear" and "tinted" variants always win.

==================================================================
9. SECURITY CHECKLIST
==================================================================
- Only trusted app pages can call these handlers, through handle(). The converter page has no preload, so it has no IPC.
- Every file type is checked by content, with size and pixel limits, before any decoding. DTD and entity SVGs are refused. ICO and ICNS are parsed in pure JS.
- All decoding happens in the sandboxed, in-memory-partition, network-blocked hidden window (checked: no requests). There is a timeout, and a crash only loses that one conversion.
- The main process never decodes untrusted pixels. Its only outputs are PNGs named by their own hash. The SVG source is never stored or placed in the DOM.
- Zip names are never used as paths. Inflation is capped. Writes are temp-file-then-rename.
- Remote URLs are never loaded: override URLs are built only from hashes and ids. CSP stays as it is.
- Removals go to the Recycle Bin. Override changes are logged in history.jsonl first. Nothing touches Windows files or the registry.
- Residual risk: the app renderer decodes converter-produced PNGs. A second-stage exploit would need bugs in two decoders. Accepted.

==================================================================
10. MIGRATION
==================================================================
- There is no existing data. New files start at version 1. customIconsFollowLook falls back to its default through the settings merge. Dock keys and app-icons are untouched.
- Readers refuse newer versions without writing.
- No re-keying: an override saved under a name: or exe: key still applies after the app gains an AUMID, because lookup walks every key. Re-keying could cause collisions.

==================================================================
11. TESTS
==================================================================
Unit tests (vitest, node environment; .cjs modules loaded through createRequire, as in tests/unit/electron-paths.test.ts)

tests/unit/icons-core.test.ts
- sniff for every type, plus HTML, garbage and a BOM or comment before <svg
- headerSize: PNG, JPEG (SOF0/SOF2), WebP VP8/VP8L/VP8X, GIF, BMP, ICO; limits for 4097 px and 8 px
- svgProblem: DOCTYPE, ENTITY, xml-stylesheet, no size
- pickIcoPng: largest PNG chosen; BMP-only ICO returns null; out-of-bounds offset throws
- pickIcnsPng: ic10 wins over ic08; JPEG 2000 only → specific error; element length 0 → error; file length mismatch → error
- readZip:
  - deflate and stored entries; UTF-8 names; folders skipped
  - encrypted flag, method 14, ZIP64 markers, more than 2000 entries → errors
  - a lying uncompressed size with a 50 MB bomb → ERR_BUFFER_TOO_LARGE turned into a readable sentence
  - CRC mismatch → error
  - writeZip → readZip round trip
- normaliseManifest: the example; version 2; '..', absolute and drive paths; missing file; more than 2000 entries; a string as well as an array; unknown keys ignored
- filename mode, stripCommonRoot, packId stability, validOverrideKey (good and bad aumid, exe, name, app keys)

tests/unit/icon-raster.test.ts
- analyzeRgba equals iconmeta.analyzeAlpha on synthetic bitmaps: empty, opaque corners, centred blob

tests/unit/icon-resolve.test.ts
- key order; custom beats pack; {default:true} hides packs; pack priority; disabled packs
- every score tier and tie order; literal filename entries; cleanName (NFKC, case, spaces)
- web apps ignore exe; ApplicationFrameHost ignored
- roleIds: 'finder' themes File Explorer
- variants per look, with follow false
- URL builders refuse anything that is not a hash or id

tests/unit/iconfit.test.ts (exists)
- add cases for the custom fit: never 'plate' when content exists

Browser e2e (tests/e2e/desktop.spec.ts)
- Right-click Finder in the Dock → Options → Change Icon…; page.setInputFiles on the hidden input.
- Expect the .dock-item[data-key="app:finder"] svg[data-custom-icon] to appear; then Use Default Icon removes it.

Windows e2e (tests/windows/shell-e2e.cjs), right after 'Notepad has a Dock icon with a running dot' (~859), using npKey, surface('dock'), H() and until()
(a) `a custom icon set for Notepad shows on its Dock tile`:
  1. In the host page:
     const c = new OffscreenCanvas(512,512), g = c.getContext('2d'); g.fillStyle = '#ff00ff'; g.fillRect(64,64,384,384);
     const bytes = new Uint8Array(await (await c.convertToBlob({type:'image/png'})).arrayBuffer());
     return window.yourmac.icons.importImage({ bytes, name: 'e2e.png' })
  2. Read data-icon-key from the Notepad tile's svg, then H → window.yourmac.icons.setOverride(key, icon.h, 'Notepad').
  3. until the tile's svg has data-custom-icon="true" and its <image> href starts with `yourmac-file://custom-icon/${icon.h}.png`. In the dock window: new Image(); src = that href; decode(); naturalWidth === 512.
  4. Capture the screen with the existing desktopCapturer helper. The tile's centre pixel should be magenta (R>200, G<90, B>200).
  5. fetch(that URL) from the host returns 200 and image/png. app.evaluate with process.getBuiltinModule('node:fs') checks that userData/custom-icons/index.json contains the key.
  6. setOverride(key, null): data-custom-icon disappears and the href becomes yourmac-file://app-icon/… or the data: fallback.
  7. Screenshot '0x-notepad-custom-icon'.
(b) Not Windows-only, also runs on Linux: the converter blanks-guard and formats.
  - importImage of an ICO with a 512 px PNG entry → a non-empty icon with meta box covering 384/512.
  - An SVG with <script> and an external <image> imports.
  - A DOCTYPE SVG is refused with its sentence.
  - 'hello' bytes are refused.
  - An icon set for app:finder shows on .dock-item[data-key="app:finder"] on Linux.

==================================================================
12. IMPLEMENTATION ORDER
==================================================================
1. icons-core.cjs and icon-raster.mjs, with unit tests.
2. icons.cjs, the main.cjs wiring and protocol branches, preload and types.
3. subject/resolve/store, with unit tests.
4. AppIcon wrappers and call sites.
5. Context menus and the Get Info window.
6. Settings Icons group, import, preview, export.
7. Browser backend.
8. e2e checks, then docs/icon-packs.md and a CHANGELOG line.

Scratch prototypes (may be cleared):
- /tmp/claude-0/s/878972216675/scratchpad/p3research/icons/proto/icons-core.cjs and run.cjs (sniff, headerSize, ICNS, zip, scoring)
- /tmp/claude-0/s/878972216675/scratchpad/p3research/icons/electron-proto/main.cjs, main2.cjs, raster2.mjs (the converter in Electron 45 under xvfb-run)
- /tmp/claude-0/s/878972216675/scratchpad/p3research/icons/fixtures/
- Sources read: /tmp/claude-0/s/878972216675/scratchpad/p3research/icons/ico_image_decoder.cc, svg_image.cc, isolated_svg_document_host.cc, native-image.md

## Ceilings
- Custom icons change only YourMac's own surfaces: Dock, Launchpad, Spotlight, app switcher, Mission Control, desktop, Get Info, Settings and built-in notifications. Windows' own icons stay as they are: title bars, Windows' Alt+Tab, Start, File Explorer's file list, the hidden taskbar and the .exe. Changing those would mean editing shortcut IconLocation or registry DefaultIcon values, which conflicts with the no-system-change rule.
- ICNS files that hold only JPEG 2000 images (old Mac OS X 10.5-era files) or legacy RLE images (is32, il32, ih32, it32) cannot be read: Chromium has no decoder for them. The user gets a 'save it as PNG first' message.
- An SVG with neither a viewBox nor width and height is refused. I confirmed Chromium lays it out at 300x150 and does not scale it.
- Small sources (for example a 32 px ICO) are scaled up to 512 and look soft. The UI warns below 128 px but cannot add detail.
- Animated GIF or WebP: only the first frame is used.
- Icon packs (folder or .zip import) work only in the desktop app. The browser build supports per-app custom icons only.
- No online pack gallery or downloads: that would break 'no network calls home' and invite Apple-asset packs. YourMac ships no packs with third-party or Apple artwork. Licence compliance for imported packs is the user's responsibility. Export includes only the user's own custom icons, never other people's pack icons.
- Under the Clear and Tinted looks, a custom bitmap can only be approximated with the existing luminance filter, which is off by default. Real look-specific art exists only if a pack supplies dark, clear or tinted variants.
- The 80% content rule only approximates Apple's 824/1024 icon grid. Icons with intentionally small bodies are scaled up to the same visual size.
- Packaged builds have zero runtime npm dependencies, so the ZIP reader is a minimal custom implementation. It deliberately refuses ZIP64, encryption and compression methods other than store and deflate.

## Risks
- Another team is editing src/icons/AppIcon.tsx, src/shell/Dock.tsx, Launchpad, Spotlight, mission.tsx, electron/main.cjs and preload.cjs right now, and the iconFit code is still changing (TILE_BOX keys changed while I was reading). Expect merge conflicts. Land this after Phase 2 and re-anchor by function name.
- The hidden converter window costs roughly 30-60 MB while alive (an estimate, not measured). It is created lazily and destroyed after 30 s idle. A 1000-icon pack import runs conversions one after another and may take tens of seconds, so progress must be shown.
- Disk use: a detailed 512 px RGBA PNG is roughly 50-250 KB (an estimate), so a 2000-icon pack can reach a few hundred MB. Show each pack's size in Settings and cap packs at 2000 icons.
- The app renderer, which holds the privileged bridge, decodes PNGs produced by the sandboxed converter. An attacker would need a decoder bug in the converter and then a second PNG decoder bug. Accepted as defence in depth.
- In shell mode, a parentless file dialog may open partly under the topmost menu bar or Dock AppBars. Close Launchpad before opening it, and check the z-order on Windows.
- Rules of hooks: overrides must be chosen in thin wrapper components (AppIcon → DrawnAppIcon or NativeIconBody). Returning early inside the current bodies would break React when an override appears or disappears.
- Without the synchronous 'icons:initial' snapshot, default icons flash before custom ones at startup. It is a sendSync, so keep the snapshot compact: entries only, no licence texts.
- Exe-path keys break for apps whose program path changes with each version (for example Squirrel-installed apps). These usually have an AUMID in the Apps folder, which is tried first, and the name: key is the last fallback.
- Pack matching by exe file name would wrongly theme browser web apps (PWAs), which run chrome.exe or msedge.exe. The design skips the exe tier for kind 'web' apps and for ApplicationFrameHost; this needs unit tests.

## Unverified
- I could not confirm whether Chromium on Windows exposes files copied in File Explorer (CF_HDROP) as clipboardData.files in a paste event. The design falls back to the main process calling clipboard.read().
- I did not check which MIME types Electron 45's clipboard.read() reports on Windows for images copied from Chrome, Office or Paint. I expect image/png.
- webUtils.getPathForFile (via fs.pathForFile) has not been tested with a File object dropped in a shell-mode child window. The Dock's new drop-to-open-with code relies on the same path, and the arrayBuffer() fallback covers failures.
- require() of electron/icon-raster.mjs was checked with ELECTRON_RUN_AS_NODE (same Node 24.24.0), not inside a packaged asar main process.
- The ZIP reader's field offsets are written from knowledge of the PKWARE APPNOTE, not the spec text. The prototype passed with archives made by Python's zipfile (deflate, stored, UTF-8, folder entry), but not yet with Windows 'Compressed (zipped) folder' or 7-Zip archives. Add those as fixtures.
- WebP header parsing was checked on one ImageMagick file only (123x77, correct). The VP8, VP8L and VP8X branches each need their own fixture.
- Excel's AUMID 'Microsoft.Office.EXCEL.EXE.15' is inferred from the verified WINWORD, POWERPNT and ONENOTE pattern. It is used only in illustrative globs.
- Electron-builder's automatic inclusion of node_modules is irrelevant as long as the zero-dependency design is kept. It was not verified.
- The converter's memory use and conversion speed were not measured; the figures in Risks are estimates.
- The z-order of the file dialog relative to shell-mode AppBars on Windows was not tested.
- Chromium behaviour was read from the chromium/chromium main branch (svg_image.cc, isolated_svg_document_host.cc, ico_image_decoder.cc). Electron 45.8.3 bundles Chrome 156. The SVG-isolation and ICO findings were also observed in that build, but only under Linux and Xvfb, not on Windows.
