//! Installed apps as the Start menu's "All apps" list sees them: the shell's
//! Apps folder (FOLDERID_AppsFolder), which holds Store packages and desktop
//! programs alike. Backs the one-shot `--apps-list`, `--apps-icons` and
//! `--apps-launch` subcommands. They only read the shell or start an app, so
//! they never install hooks, reserve screen space or touch the taskbar.

use crate::apps::{self, AppEntry, AppKind};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::io::{BufRead, Write};
use std::path::Path;
use std::time::Instant;
use windows::core::{Interface, HSTRING, PCWSTR, PWSTR};
use windows::Win32::Foundation::{PROPERTYKEY, SIZE};
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, GetObjectW, ReleaseDC, BITMAP, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
use windows::Win32::Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_Link_TargetParsingPath};
use windows::Win32::System::Com::{
    CoInitializeEx, CoTaskMemFree, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
};
use windows::Win32::UI::Shell::PropertiesSystem::PSGetPropertyKeyFromName;
use windows::Win32::UI::Shell::{
    BHID_EnumItems, FOLDERID_AppsFolder, IEnumShellItems, IShellItem, IShellItem2,
    IShellItemImageFactory, SHCreateItemFromParsingName, SHGetKnownFolderItem, ShellExecuteExW,
    KF_FLAG_DEFAULT, SEE_MASK_FLAG_LOG_USAGE, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW,
    SIGDN_NORMALDISPLAY, SIGDN_PARENTRELATIVEPARSING, SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

/// Writes one JSON line and flushes, so a caller reading a stream sees it now.
fn print_line(v: &Value) -> std::io::Result<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "{v}")?;
    out.flush()
}

fn com_init() -> Result<(), String> {
    // STA as the shell expects; no OLE1 DDE, which ShellExecuteEx would otherwise use.
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) }
        .ok()
        .map_err(|e| format!("CoInitializeEx failed: {e}"))
}

/// Copies a string the shell allocated, frees it, and drops empty values.
fn take_pwstr(p: PWSTR) -> Option<String> {
    if p.is_null() {
        return None;
    }
    let s = unsafe { p.to_string() }.ok();
    unsafe { CoTaskMemFree(Some(p.0 as *const c_void)) };
    s.filter(|s| !s.trim().is_empty())
}

fn apps_folder_path(aumid: &str) -> HSTRING {
    HSTRING::from(format!("shell:AppsFolder\\{aumid}"))
}

/// The package properties have no constant in the Windows SDK metadata, so they
/// are looked up by their canonical names in the property system.
struct PackageKeys {
    full_name: Option<PROPERTYKEY>,
    install_path: Option<PROPERTYKEY>,
}

fn key_named(name: &str) -> Option<PROPERTYKEY> {
    let mut key = PROPERTYKEY::default();
    unsafe { PSGetPropertyKeyFromName(&HSTRING::from(name), &mut key) }
        .ok()
        .map(|_| key)
}

impl PackageKeys {
    fn lookup() -> PackageKeys {
        PackageKeys {
            full_name: key_named("System.AppUserModel.PackageFullName"),
            install_path: key_named("System.AppUserModel.PackageInstallPath"),
        }
    }
}

fn read_item(item: &IShellItem, keys: &PackageKeys) -> Option<AppEntry> {
    let name = take_pwstr(unsafe { item.GetDisplayName(SIGDN_NORMALDISPLAY) }.ok()?)?;
    let item2: Option<IShellItem2> = item.cast().ok();
    let prop = |key: &PROPERTYKEY| {
        let p = unsafe { item2.as_ref()?.GetString(key) }.ok()?;
        take_pwstr(p)
    };
    let aumid = prop(&PKEY_AppUserModel_ID).or_else(|| {
        take_pwstr(unsafe { item.GetDisplayName(SIGDN_PARENTRELATIVEPARSING) }.ok()?)
    })?;
    let target = prop(&PKEY_Link_TargetParsingPath);
    let package_full_name = keys.full_name.as_ref().and_then(prop);
    let install_path = keys.install_path.as_ref().and_then(prop);
    let kind = apps::classify(&aumid, target.as_deref(), package_full_name.as_deref());
    if apps::is_junk(&name, target.as_deref(), kind == AppKind::Packaged) {
        return None;
    }
    Some(AppEntry {
        kind,
        name,
        aumid,
        target,
        package_full_name,
        install_path,
    })
}

pub fn list() -> Result<Vec<AppEntry>, String> {
    com_init()?;
    let keys = PackageKeys::lookup();
    let folder: IShellItem =
        unsafe { SHGetKnownFolderItem(&FOLDERID_AppsFolder, KF_FLAG_DEFAULT, None) }
            .map_err(|e| format!("could not open the Apps folder: {e}"))?;
    let items: IEnumShellItems = unsafe { folder.BindToHandler(None, &BHID_EnumItems) }
        .map_err(|e| format!("could not enumerate the Apps folder: {e}"))?;
    let mut out = Vec::new();
    let mut slot: [Option<IShellItem>; 1] = [None];
    loop {
        let mut fetched = 0u32;
        // S_FALSE with nothing fetched is the end of the list.
        unsafe { items.Next(&mut slot, Some(&mut fetched)) }
            .map_err(|e| format!("enumerating the Apps folder failed: {e}"))?;
        if fetched == 0 {
            break;
        }
        if let Some(item) = slot[0].take() {
            out.extend(read_item(&item, &keys));
        }
    }
    Ok(apps::sort_and_dedupe(out))
}

pub fn list_cli() -> i32 {
    let started = Instant::now();
    let (reply, code) = match list() {
        Ok(apps) => (
            json!({ "apps": apps, "ms": started.elapsed().as_millis() as u64 }),
            0,
        ),
        Err(e) => (json!({ "error": e }), 1),
    };
    let _ = print_line(&reply);
    code
}

/// Deletes the bitmap the image factory handed over.
struct OwnedBitmap(HBITMAP);

impl Drop for OwnedBitmap {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteObject(self.0.into());
        }
    }
}

struct Pixels {
    bgra: Vec<u8>,
    w: u32,
    h: u32,
    has_alpha: bool,
}

/// Reads any bitmap as 32 bpp top-down BGRA. A source below 32 bpp has no alpha.
fn read_bitmap(hbmp: HBITMAP) -> Result<Pixels, String> {
    let mut bm = BITMAP::default();
    let got = unsafe {
        GetObjectW(
            hbmp.into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bm as *mut BITMAP as *mut c_void),
        )
    };
    if got == 0 {
        return Err("could not read the icon bitmap".into());
    }
    let (w, h) = (bm.bmWidth, bm.bmHeight.abs());
    if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) {
        return Err(format!("the icon bitmap has an unexpected size {w}x{h}"));
    }
    let mut bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -h, // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bgra = vec![0u8; w as usize * h as usize * 4];
    let rows = unsafe {
        let dc = GetDC(None);
        let rows = GetDIBits(
            dc,
            hbmp,
            0,
            h as u32,
            Some(bgra.as_mut_ptr() as *mut c_void),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        ReleaseDC(None, dc);
        rows
    };
    if rows != h {
        return Err("GetDIBits could not copy the icon".into());
    }
    Ok(Pixels {
        bgra,
        w: w as u32,
        h: h as u32,
        has_alpha: bm.bmBitsPixel == 32,
    })
}

fn shell_icon(aumid: &str, size: u32) -> Result<Pixels, String> {
    let factory: IShellItemImageFactory =
        unsafe { SHCreateItemFromParsingName(&apps_folder_path(aumid), None) }
            .map_err(|e| format!("no such app: {e}"))?;
    let want = SIZE {
        cx: size as i32,
        cy: size as i32,
    };
    // BIGGERSIZEOK lets the shell hand over a larger native icon instead of
    // stretching one with GDI; fit_icon then shrinks it with area averaging.
    let hbmp = unsafe { factory.GetImage(want, SIIGBF_ICONONLY | SIIGBF_BIGGERSIZEOK) }
        .or_else(|_| unsafe { factory.GetImage(want, SIIGBF_ICONONLY) })
        .map_err(|e| format!("the shell has no icon for this app: {e}"))?;
    let bitmap = OwnedBitmap(hbmp);
    read_bitmap(bitmap.0)
}

fn encode_png(rgba: &[u8], size: u32) -> Result<Vec<u8>, String> {
    let mut png = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut png, size, size);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(png::Compression::Balanced);
        let mut writer = enc.write_header().map_err(|e| e.to_string())?;
        writer.write_image_data(rgba).map_err(|e| e.to_string())?;
    }
    Ok(png)
}

/// Writes `<path>` as a size x size PNG and returns the shell bitmap's own size.
fn write_icon(aumid: &str, size: u32, path: &Path) -> Result<(u32, u32), String> {
    let px = shell_icon(aumid, size)?;
    if px.bgra.iter().all(|&b| b == 0) {
        return Err("the shell returned an empty image".into());
    }
    let rgba = apps::rgba_from_bgra(&px.bgra, px.has_alpha);
    let png = encode_png(&apps::fit_icon(&rgba, px.w, px.h, size), size)?;
    // Temp file + rename: a reader never sees half a PNG, even if we are killed.
    let tmp = path.with_extension("png.tmp");
    std::fs::write(&tmp, &png).map_err(|e| format!("could not write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("could not write {}: {e}", path.display())
    })?;
    Ok((px.w, px.h))
}

/// `--apps-icons <size> <outdir>`, then `<key>\t<aumid>` lines on stdin.
pub fn icons_cli(args: &[String]) -> i32 {
    let size = args.first().and_then(|s| apps::parse_icon_size(s));
    let (Some(size), Some(dir)) = (size, args.get(1).map(Path::new)) else {
        let _ = print_line(&json!({
            "error": "usage: --apps-icons <size 16..512> <outdir>, then <key>\\t<aumid> lines on stdin"
        }));
        return 2;
    };
    if let Err(e) = std::fs::create_dir_all(dir) {
        let _ = print_line(&json!({ "error": format!("could not create {}: {e}", dir.display()) }));
        return 1;
    }
    if let Err(e) = com_init() {
        let _ = print_line(&json!({ "error": e }));
        return 1;
    }
    for raw in std::io::stdin().lock().split(b'\n') {
        let Ok(raw) = raw else { break };
        let line = String::from_utf8_lossy(&raw);
        let line = line.trim_end_matches('\r');
        if line.trim().is_empty() {
            continue;
        }
        let reply = match apps::parse_icon_line(line) {
            Ok(req) => {
                let path = dir.join(format!("{}.png", req.key));
                match write_icon(req.aumid, size, &path) {
                    Ok((src_w, src_h)) => json!({
                        "key": req.key, "ok": true, "w": size, "h": size,
                        "srcW": src_w, "srcH": src_h,
                    }),
                    Err(e) => json!({ "key": req.key, "ok": false, "error": e }),
                }
            }
            Err(e) => {
                let key = line.split('\t').next().unwrap_or("");
                json!({ "key": key, "ok": false, "error": e })
            }
        };
        if print_line(&reply).is_err() {
            return 1; // nobody is reading any more
        }
    }
    0
}

pub fn launch(aumid: &str) -> Result<(), String> {
    if !apps::valid_aumid(aumid) {
        return Err("invalid app id".into());
    }
    com_init()?;
    let file = apps_folder_path(aumid);
    // An id the Apps folder does not know would make ShellExecuteEx show a modal
    // error box; report it to the caller instead.
    unsafe { SHCreateItemFromParsingName::<_, _, IShellItem>(&file, None) }
        .map_err(|e| format!("no such app: {e}"))?;
    let mut info = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        // LOG_USAGE counts the launch for Start's "most used" list; NOASYNC because
        // this process exits right after the call.
        fMask: SEE_MASK_FLAG_LOG_USAGE | SEE_MASK_NOASYNC,
        lpFile: PCWSTR(file.as_ptr()),
        nShow: SW_SHOWNORMAL.0,
        ..Default::default()
    };
    unsafe { ShellExecuteExW(&mut info) }.map_err(|e| format!("could not start the app: {e}"))
}

pub fn launch_cli(aumid: Option<&str>) -> i32 {
    let result = match aumid {
        Some(a) => launch(a),
        None => Err("usage: --apps-launch <aumid>".into()),
    };
    let (reply, code) = match result {
        Ok(()) => (json!({ "ok": true }), 0),
        Err(e) => (json!({ "ok": false, "error": e }), 1),
    };
    let _ = print_line(&reply);
    code
}

/// The ids that do not resolve as "shell:AppsFolder\<aumid>", which is how icons
/// and launches find an app. Runs on its own thread with its own COM apartment.
pub fn unresolved(aumids: Vec<String>) -> Result<Vec<String>, String> {
    std::thread::spawn(move || {
        com_init()?;
        Ok(aumids
            .into_iter()
            .filter(|a| {
                unsafe {
                    SHCreateItemFromParsingName::<_, _, IShellItem>(&apps_folder_path(a), None)
                }
                .is_err()
            })
            .collect())
    })
    .join()
    .map_err(|_| "the resolver thread panicked".to_string())?
}
