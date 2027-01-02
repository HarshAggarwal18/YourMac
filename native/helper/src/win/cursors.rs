//! Applies YourMac's Mac-style pointers on Windows: cursors.status,
//! cursors.preview, cursors.apply, cursors.restore and cursors.validatePack,
//! and the event cursors.changed. crate::cursors draws the pointers, writes
//! the files and decides what to put back; this module touches Windows.
//!
//! - Per user only: values under HKEY_CURRENT_USER\Control Panel\Cursors
//!   (the 17 pointer roles, the scheme name, Scheme Source) and the value
//!   `YourMac` under its Schemes key. No admin rights, no system files; the
//!   sign-in screen and UAC keep Windows' pointers.
//! - The files are made at the pointer size Windows uses now and go to
//!   %LOCALAPPDATA%\YourMac\Cursors\<style>-<size>\ (pack pointers are copied
//!   or converted into pack-<id>-<size>\): the registry never points at a
//!   pack folder or any file the person picked. Each file is test-loaded with
//!   LoadImageW before the registry is touched.
//! - Every original value (absent ones as absent) and Windows' own pointer
//!   shadow are stored in the crash-recovery record (ShellState.cursors)
//!   before anything is written; if the record cannot be saved nothing
//!   changes. The server thread records; a worker thread makes the files,
//!   writes, and calls SystemParametersInfo(SPI_SETCURSORS). The
//!   WM_SETTINGCHANGE broadcast that follows goes out from a worker with
//!   SendMessageTimeoutW(SMTO_ABORTIFHUNG), so a hung app never stalls the
//!   helper.
//! - Restore (cursors.restore, quitting, shell.restore, the emergency exit,
//!   the end of the session, the watchdog after a crash, the next start,
//!   `--restore`) puts a value back only while it still holds what YourMac
//!   wrote. A scheme the person picked since (Settings, Mouse Properties, a
//!   theme) stays theirs.
//! - Nothing is applied while high contrast is on or a Settings accessibility
//!   pointer style is active. A watcher thread notices when Windows or the
//!   person replaces YourMac's scheme and says so once (cursors.changed); it
//!   never writes it back by itself. When the pointer size or display scale
//!   changes while YourMac's scheme is on, it makes the files again at the
//!   new size.

use super::util::{local_app_data, primary_monitor};
use super::{emit, watchdog, Job};
use crate::cursors::design::{Role, ROLES};
use crate::cursors::pack::{self, Built, Decoded, Fallback, PointerPack, Source};
use crate::cursors::scheme::{self, Choice, CursorRecord, RegValue, Values};
use crate::cursors::{self as model, curfile, Builtin};
use crate::protocol::{self, arg_bool, arg_i64, arg_str, event, Request};
use crate::state::{save, ShellState};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use windows::core::{BOOL, PCWSTR};
use windows::Win32::Foundation::{
    CloseHandle, ERROR_FILE_NOT_FOUND, ERROR_MORE_DATA, ERROR_SUCCESS, LPARAM, WAIT_OBJECT_0,
    WPARAM,
};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetObjectW,
    SelectObject, BITMAP, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HBITMAP,
};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteKeyValueW, RegNotifyChangeKeyValue, RegOpenKeyExW,
    RegQueryValueExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_NOTIFY, KEY_QUERY_VALUE,
    KEY_SET_VALUE, REG_NOTIFY_CHANGE_LAST_SET, REG_NOTIFY_CHANGE_NAME, REG_NOTIFY_FILTER,
    REG_OPTION_NON_VOLATILE, REG_SAM_FLAGS, REG_VALUE_TYPE,
};
use windows::Win32::System::Threading::{CreateEventW, WaitForSingleObject};
use windows::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows::Win32::UI::HiDpi::GetSystemMetricsForDpi;
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyCursor, DrawIconEx, GetIconInfo, LoadCursorW, LoadImageW, PeekMessageW,
    SendMessageTimeoutW, SystemParametersInfoW, DI_NORMAL, HCURSOR, HWND_BROADCAST, ICONINFO,
    IDC_ARROW, IMAGE_CURSOR, LR_LOADFROMFILE, MSG, PM_NOREMOVE, PM_QS_SENDMESSAGE,
    SMTO_ABORTIFHUNG, SM_CXCURSOR, SPIF_UPDATEINIFILE, SPI_GETCURSORSHADOW, SPI_GETHIGHCONTRAST,
    SPI_SETCURSORS, SPI_SETCURSORSHADOW, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS, WM_SETTINGCHANGE,
};

/// How long an exit path waits for the pointer broadcast before it goes on.
const EXIT_BROADCAST_WAIT: Duration = Duration::from_millis(2000);
const BROADCAST_TIMEOUT_MS: u32 = 1000;
/// How long a restore waits for a running apply to stop.
const BUSY_WAIT: Duration = Duration::from_millis(3000);
/// How often the watcher re-reads the pointer size and display scale.
const WATCH_POLL_MS: u32 = 3000;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn wide_path(p: &Path) -> Vec<u16> {
    p.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

/// %LOCALAPPDATA%\YourMac\Cursors: the only folder the registry ever points into.
pub fn root() -> PathBuf {
    local_app_data().join("YourMac").join("Cursors")
}

/// %LOCALAPPDATA%\YourMac\Packs: where Electron keeps imported packs.
pub fn packs_root() -> PathBuf {
    local_app_data().join("YourMac").join("Packs")
}

fn root_text() -> String {
    root().to_string_lossy().into_owned()
}

// ---- the registry ----------------------------------------------------------

struct Key(HKEY);

impl Drop for Key {
    fn drop(&mut self) {
        unsafe {
            let _ = RegCloseKey(self.0);
        }
    }
}

fn open(key: &str, access: REG_SAM_FLAGS) -> Result<Option<Key>, String> {
    let k = wide(key);
    let mut hk = HKEY::default();
    let r = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()), None, access, &mut hk) };
    if r == ERROR_SUCCESS {
        Ok(Some(Key(hk)))
    } else if r == ERROR_FILE_NOT_FOUND {
        Ok(None)
    } else {
        Err(format!(r"could not open HKCU\{key} (error {})", r.0))
    }
}

/// One value exactly as stored (type and bytes), or None when absent.
pub fn read_value(key: &str, name: &str) -> Result<Option<RegValue>, String> {
    let Some(k) = open(key, KEY_QUERY_VALUE)? else {
        return Ok(None);
    };
    let n = wide(name);
    let fail = |r: u32| format!(r"could not read HKCU\{key}\{name} (error {r})");
    for _ in 0..4 {
        let mut ty = REG_VALUE_TYPE(0);
        let mut size = 0u32;
        let r = unsafe {
            RegQueryValueExW(
                k.0,
                PCWSTR(n.as_ptr()),
                None,
                Some(&mut ty),
                None,
                Some(&mut size),
            )
        };
        if r == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if r != ERROR_SUCCESS {
            return Err(fail(r.0));
        }
        if size > 64 * 1024 {
            return Err(format!(r"HKCU\{key}\{name} is unexpectedly large"));
        }
        if size == 0 {
            return Ok(Some(RegValue {
                kind: ty.0,
                data: Vec::new(),
            }));
        }
        let mut buf = vec![0u8; size as usize];
        let mut got = size;
        let r = unsafe {
            RegQueryValueExW(
                k.0,
                PCWSTR(n.as_ptr()),
                None,
                Some(&mut ty),
                Some(buf.as_mut_ptr()),
                Some(&mut got),
            )
        };
        if r == ERROR_MORE_DATA {
            continue; // it grew in between: ask again
        }
        if r == ERROR_FILE_NOT_FOUND {
            return Ok(None);
        }
        if r != ERROR_SUCCESS {
            return Err(fail(r.0));
        }
        buf.truncate(got as usize);
        return Ok(Some(RegValue {
            kind: ty.0,
            data: buf,
        }));
    }
    Err(format!(
        r"HKCU\{key}\{name} kept changing while it was read"
    ))
}

fn write_value(key: &str, name: &str, v: &RegValue) -> Result<(), String> {
    let (k, n) = (wide(key), wide(name));
    let mut hk = HKEY::default();
    let r = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(k.as_ptr()),
            None,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            None,
            &mut hk,
            None,
        )
    };
    if r != ERROR_SUCCESS {
        return Err(format!(r"could not open HKCU\{key} (error {})", r.0));
    }
    let hk = Key(hk);
    let r = unsafe {
        RegSetValueExW(
            hk.0,
            PCWSTR(n.as_ptr()),
            None,
            REG_VALUE_TYPE(v.kind),
            Some(&v.data),
        )
    };
    if r == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(format!(
            r"could not write HKCU\{key}\{name} (error {})",
            r.0
        ))
    }
}

fn delete_value(key: &str, name: &str) -> Result<(), String> {
    let (k, n) = (wide(key), wide(name));
    let r =
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr())) };
    if r == ERROR_SUCCESS || r == ERROR_FILE_NOT_FOUND {
        Ok(())
    } else {
        Err(format!(
            r"could not delete HKCU\{key}\{name} (error {})",
            r.0
        ))
    }
}

/// Writes one recorded name; None deletes the value.
pub fn put(name: &str, v: Option<&RegValue>) -> Result<(), String> {
    let (key, value) = scheme::location(name);
    match v {
        Some(v) => write_value(key, value, v),
        None => delete_value(key, value),
    }
}

/// Every recorded value as Windows has it now; fails if one cannot be read.
pub fn read_all() -> Result<Values, String> {
    let mut v = Values::new();
    for name in scheme::recorded_names() {
        let (key, value) = scheme::location(name);
        v.insert(name.to_string(), read_value(key, value)?);
    }
    Ok(v)
}

fn base_size() -> Option<u32> {
    read_value(scheme::CURSORS_KEY, scheme::BASE_SIZE)
        .ok()
        .flatten()
        .and_then(|v| v.as_dword())
}

// ---- SystemParametersInfo ----------------------------------------------------

pub fn high_contrast() -> bool {
    let mut hc = HIGHCONTRASTW {
        cbSize: std::mem::size_of::<HIGHCONTRASTW>() as u32,
        ..Default::default()
    };
    unsafe {
        SystemParametersInfoW(
            SPI_GETHIGHCONTRAST,
            hc.cbSize,
            Some(&mut hc as *mut HIGHCONTRASTW as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .is_ok()
        && hc.dwFlags.contains(HCF_HIGHCONTRASTON)
}

/// Windows' own pointer shadow (SPI_GETCURSORSHADOW).
pub fn system_shadow() -> Option<bool> {
    let mut on = BOOL(0);
    unsafe {
        SystemParametersInfoW(
            SPI_GETCURSORSHADOW,
            0,
            Some(&mut on as *mut BOOL as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .ok()
    .map(|_| on.as_bool())
}

/// Sets Windows' own pointer shadow for this session only (never written to
/// the profile, like the Genie's minimize animation): pvParam is the BOOL.
pub fn set_system_shadow(on: bool) -> bool {
    unsafe {
        SystemParametersInfoW(
            SPI_SETCURSORSHADOW,
            0,
            Some(usize::from(on) as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .is_ok()
}

/// Makes Windows load the pointers from the registry again, then tells apps
/// from a worker thread. The reload itself sends no messages, so it cannot
/// wait on a hung window.
pub fn reload() -> Result<(), String> {
    let r = unsafe { SystemParametersInfoW(SPI_SETCURSORS, 0, None, SPIF_UPDATEINIFILE) }
        .map_err(|e| format!("SystemParametersInfo(SPI_SETCURSORS) failed: {e}"));
    broadcast();
    r
}

static BROADCASTS: AtomicU64 = AtomicU64::new(0);

/// WM_SETTINGCHANGE(SPI_SETCURSORS) to every top-level window, from a
/// short-lived worker, 1 s at most per window.
fn broadcast() {
    BROADCASTS.fetch_add(1, Ordering::SeqCst);
    let spawned = std::thread::Builder::new()
        .name("cursor-broadcast".into())
        .spawn(|| {
            let mut result = 0usize;
            unsafe {
                SendMessageTimeoutW(
                    HWND_BROADCAST,
                    WM_SETTINGCHANGE,
                    WPARAM(SPI_SETCURSORS.0 as usize),
                    LPARAM(0),
                    SMTO_ABORTIFHUNG,
                    BROADCAST_TIMEOUT_MS,
                    Some(&mut result),
                );
            }
            BROADCASTS.fetch_sub(1, Ordering::SeqCst);
        });
    if spawned.is_err() {
        // Windows already has the new pointers; only the notice to apps is skipped.
        BROADCASTS.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Waits (bounded) for running broadcasts, for exit paths and the watchdog.
/// While waiting it answers messages sent to this thread's own windows.
pub fn flush_for_exit() -> bool {
    let start = Instant::now();
    loop {
        if BROADCASTS.load(Ordering::SeqCst) == 0 {
            return true;
        }
        if start.elapsed() >= EXIT_BROADCAST_WAIT {
            return false;
        }
        unsafe {
            let mut msg = MSG::default();
            let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE | PM_QS_SENDMESSAGE);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

// ---- sizes -----------------------------------------------------------------------

#[derive(Clone, Copy, Debug)]
pub struct Sizes {
    pub dpi: u32,
    pub nominal: u32,
    pub base: Option<u32>,
    pub effective: u32,
}

pub fn sizes() -> Sizes {
    let dpi = primary_monitor().dpi.max(96);
    let nominal = unsafe { GetSystemMetricsForDpi(SM_CXCURSOR, dpi) }.max(0) as u32;
    let base = base_size();
    Sizes {
        dpi,
        nominal,
        base,
        effective: scheme::effective_size(nominal, base),
    }
}

// ---- loading pointers the way Windows does ----------------------------------

struct Loaded(HCURSOR);

impl Drop for Loaded {
    fn drop(&mut self) {
        unsafe {
            let _ = DestroyCursor(self.0);
        }
    }
}

/// LoadImageW(LR_LOADFROMFILE) at `size` (0 = the file's own size).
fn load_file(path: &Path, size: u32) -> Result<Loaded, String> {
    let w = wide_path(path);
    let h = unsafe {
        LoadImageW(
            None,
            PCWSTR(w.as_ptr()),
            IMAGE_CURSOR,
            size as i32,
            size as i32,
            LR_LOADFROMFILE,
        )
    }
    .map_err(|e| format!("Windows could not load it: {e}"))?;
    Ok(Loaded(HCURSOR(h.0)))
}

fn bitmap_width(b: HBITMAP) -> u32 {
    let mut bm = BITMAP::default();
    let got = unsafe {
        GetObjectW(
            b.into(),
            std::mem::size_of::<BITMAP>() as i32,
            Some(&mut bm as *mut BITMAP as *mut c_void),
        )
    };
    if got == 0 {
        0
    } else {
        bm.bmWidth.max(0) as u32
    }
}

/// (hotspot x, hotspot y, width) of a pointer, from GetIconInfo.
pub fn cursor_info(h: HCURSOR) -> Result<(u32, u32, u32), String> {
    let mut ii = ICONINFO::default();
    unsafe { GetIconInfo(h.into(), &mut ii) }.map_err(|e| format!("GetIconInfo failed: {e}"))?;
    let width = if !ii.hbmColor.is_invalid() {
        bitmap_width(ii.hbmColor)
    } else {
        bitmap_width(ii.hbmMask)
    };
    unsafe {
        if !ii.hbmColor.is_invalid() {
            let _ = DeleteObject(ii.hbmColor.into());
        }
        if !ii.hbmMask.is_invalid() {
            let _ = DeleteObject(ii.hbmMask.into());
        }
    }
    Ok((ii.xHotspot, ii.yHotspot, width))
}

/// Test-loads a pointer file: Windows must load it, with a picture.
pub fn test_load(path: &Path, size: u32) -> Result<(u32, u32, u32), String> {
    let c = load_file(path, size)?;
    let info = cursor_info(c.0)?;
    if info.2 == 0 {
        return Err("Windows loaded it without a picture".into());
    }
    Ok(info)
}

/// Draws a pointer the way Windows does (the first frame of an animated one)
/// into straight RGBA, from two drawings on black and on white.
fn draw(h: HCURSOR, size: u32) -> Option<Vec<u8>> {
    let n = size as usize;
    let bmi = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: size as i32,
            biHeight: -(size as i32), // top-down
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    unsafe {
        let dc = CreateCompatibleDC(None);
        if dc.is_invalid() {
            return None;
        }
        let mut bits: *mut c_void = std::ptr::null_mut();
        let Ok(bmp) = CreateDIBSection(Some(dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) else {
            let _ = DeleteDC(dc);
            return None;
        };
        let old = SelectObject(dc, bmp.into());
        let px = std::slice::from_raw_parts_mut(bits as *mut u8, n * n * 4);
        let mut shot = |fill: u8| -> Option<Vec<u8>> {
            px.fill(fill);
            let _ = GdiFlush();
            DrawIconEx(
                dc,
                0,
                0,
                h.into(),
                size as i32,
                size as i32,
                0,
                None,
                DI_NORMAL,
            )
            .ok()?;
            let _ = GdiFlush();
            Some(px.to_vec())
        };
        let on_black = shot(0);
        let on_white = shot(255);
        SelectObject(dc, old);
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(dc);
        let (b, w) = (on_black?, on_white?);
        let mut out = vec![0u8; n * n * 4];
        for i in 0..n * n {
            let (pb, pw) = (&b[i * 4..i * 4 + 4], &w[i * 4..i * 4 + 4]);
            // white - black = 255 - alpha, per channel; take the mean.
            let diff: u32 = (0..3)
                .map(|c| u32::from(pw[c].saturating_sub(pb[c])))
                .sum::<u32>()
                / 3;
            let a = 255 - diff.min(255);
            if a == 0 {
                continue;
            }
            let un = |v: u8| ((u32::from(v) * 255 + a / 2) / a).min(255) as u8;
            // DIB bytes are BGRA.
            out[i * 4..i * 4 + 4].copy_from_slice(&[un(pb[2]), un(pb[1]), un(pb[0]), a as u8]);
        }
        Some(out)
    }
}

fn encode_png(rgba: &[u8], size: u32) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, size, size);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        let mut w = enc.write_header().map_err(|e| e.to_string())?;
        w.write_image_data(rgba).map_err(|e| e.to_string())?;
    }
    Ok(out)
}

/// Decodes a PNG from a pack to straight RGBA (at most 256 x 256).
pub fn decode_png(b: &[u8]) -> Result<Decoded, String> {
    let mut dec = png::Decoder::new_with_limits(
        std::io::Cursor::new(b),
        png::Limits {
            bytes: 4 * 1024 * 1024,
        },
    );
    dec.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = dec
        .read_info()
        .map_err(|e| format!("not a readable PNG ({e})"))?;
    let (w, h) = (reader.info().width, reader.info().height);
    if w == 0 || h == 0 || w > curfile::MAX_SIZE || h > curfile::MAX_SIZE {
        return Err(format!(
            "the picture is {w}x{h} px; pointers can be at most {} px",
            curfile::MAX_SIZE
        ));
    }
    let mut buf = vec![
        0u8;
        reader
            .output_buffer_size()
            .ok_or("the picture is too large")?
    ];
    let frame = reader
        .next_frame(&mut buf)
        .map_err(|e| format!("not a readable PNG ({e})"))?;
    let data = &buf[..frame.buffer_size()];
    let px = (w * h) as usize;
    let rgba: Vec<u8> = match frame.color_type {
        png::ColorType::Rgba => data.to_vec(),
        png::ColorType::Rgb => data
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[1], p[2], 255])
            .collect(),
        png::ColorType::GrayscaleAlpha => data
            .as_chunks::<2>()
            .0
            .iter()
            .flat_map(|p| [p[0], p[0], p[0], p[1]])
            .collect(),
        png::ColorType::Grayscale => data.iter().flat_map(|g| [*g, *g, *g, 255]).collect(),
        png::ColorType::Indexed => return Err("the picture could not be converted".into()),
    };
    if rgba.len() != px * 4 {
        return Err("the picture could not be converted".into());
    }
    Ok(Decoded {
        width: w,
        height: h,
        rgba,
    })
}

// ---- packs -------------------------------------------------------------------

/// Reads a file of the pack in `dir` by its relative path: inside the folder,
/// a plain file (no link), at most 8 MB.
fn pack_reader(dir: PathBuf) -> impl Fn(&str) -> Result<Vec<u8>, String> {
    move |rel: &str| {
        let parts = pack::safe_rel_path(rel)?;
        let mut p = dir.clone();
        for part in parts {
            p.push(part);
        }
        let meta =
            std::fs::symlink_metadata(&p).map_err(|_| format!("{rel} is missing from the pack"))?;
        if !meta.is_file() {
            return Err(format!("{rel} is not a plain file"));
        }
        if meta.len() > curfile::MAX_FILE_BYTES as u64 {
            return Err(format!("{rel} is larger than 8 MB"));
        }
        std::fs::read(&p).map_err(|e| format!("{rel} could not be read: {e}"))
    }
}

fn pack_dir(id: &str) -> Result<PathBuf, String> {
    if !scheme::valid_pack_id(id) {
        return Err("not a pack id".into());
    }
    Ok(packs_root().join(id))
}

fn read_pack(id: &str) -> Result<(PathBuf, PointerPack), String> {
    let dir = pack_dir(id)?;
    let manifest = dir.join(pack::MANIFEST);
    let meta = std::fs::metadata(&manifest)
        .map_err(|_| "the pack is not installed (no pack.json)".to_string())?;
    if meta.len() > 1024 * 1024 {
        return Err("pack.json is larger than 1 MB".into());
    }
    let text = std::fs::read_to_string(&manifest)
        .map_err(|e| format!("pack.json could not be read: {e}"))?;
    match pack::parse_manifest(&text)? {
        Some(p) => Ok((dir, p)),
        None => Err("the pack has no pointers".into()),
    }
}

static CHECKS: AtomicU64 = AtomicU64::new(0);

/// A scratch folder for test-loading made files, removed on drop. Its name
/// starts with a dot so the clean-up of old pointer folders leaves it alone.
struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Result<Scratch, String> {
        let n = CHECKS.fetch_add(1, Ordering::SeqCst);
        let p = root().join(format!(".check-{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).map_err(|e| format!("could not make a scratch folder: {e}"))?;
        Ok(Scratch(p))
    }
    fn load(&self, name: &str, b: &Built, size: u32) -> Result<(u32, u32, u32), String> {
        let p = self.0.join(format!("{name}.{}", b.ext));
        std::fs::write(&p, &b.bytes).map_err(|e| format!("could not write a test copy: {e}"))?;
        let r = test_load(&p, size);
        let _ = std::fs::remove_file(&p);
        r
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// `cursors.validatePack` {id}: every pointer the pack lists is checked (paths,
/// the section 7 limits, then Windows' own LoadImageW test-load).
/// Answers {ok, name, fallback, roles: [{name, ok, reason?}], reason?}.
pub fn validate_pack(id: &str) -> Value {
    let (dir, p) = match read_pack(id) {
        Ok(v) => v,
        Err(e) => return json!({ "ok": false, "roles": [], "reason": e }),
    };
    let scratch = match Scratch::new() {
        Ok(s) => s,
        Err(e) => return json!({ "ok": false, "roles": [], "reason": e }),
    };
    let read = pack_reader(dir);
    let checks = pack::check(&p, &read, &decode_png, &mut |name, b| {
        scratch.load(name, b, 0).map(|_| ())
    });
    let ok = !checks.is_empty() && checks.iter().all(|c| c.ok);
    let roles: Vec<Value> = checks
        .iter()
        .map(|c| match &c.reason {
            Some(r) => json!({ "name": c.name, "ok": c.ok, "reason": r }),
            None => json!({ "name": c.name, "ok": c.ok }),
        })
        .collect();
    let reason = if checks.is_empty() {
        Some("the pack lists no pointers".to_string())
    } else {
        checks
            .iter()
            .find(|c| !c.ok)
            .map(|c| format!("{}: {}", c.name, c.reason.clone().unwrap_or_default()))
    };
    let mut v = json!({
        "ok": ok,
        "name": p.name,
        "fallback": if p.fallback == Fallback::Windows { "windows" } else { "yourmac" },
        "roles": roles,
    });
    if let Some(r) = reason {
        v["reason"] = json!(r);
    }
    v
}

// ---- planning an apply ---------------------------------------------------------

/// What an apply makes: the folder and each role's file there (None =
/// Windows' own pointer for that role).
#[derive(Clone, Debug)]
struct Plan {
    choice: Choice,
    shadow: bool,
    size: u32,
    folder: PathBuf,
    files: Vec<(Role, Option<String>)>,
    pack: Option<(PathBuf, PointerPack)>,
}

fn ext_of(role: Role) -> &'static str {
    if role.animated() {
        "ani"
    } else {
        "cur"
    }
}

fn plan(choice: Choice, shadow: bool, size: u32) -> Result<Plan, String> {
    let folder = root().join(choice.folder(size, shadow));
    let (files, pack) = match &choice {
        Choice::Graphite | Choice::Snow => (
            ROLES
                .iter()
                .map(|r| (*r, Some(model::file_name(*r, ext_of(*r)))))
                .collect(),
            None,
        ),
        Choice::Pack(id) => {
            let (dir, p) = read_pack(id)?;
            if let Some(bad) = p.entries.iter().find(|e| e.source.is_err()) {
                return Err(format!(
                    "{}: {}",
                    bad.key,
                    bad.source.clone().err().unwrap_or_default()
                ));
            }
            let files = ROLES
                .iter()
                .map(|r| {
                    let f = match p.source(*r) {
                        Some(Source::File(f)) => {
                            Some(if f.to_ascii_lowercase().ends_with(".ani") {
                                "ani"
                            } else {
                                "cur"
                            })
                        }
                        Some(Source::Png { .. }) => Some("cur"),
                        Some(Source::Frames { .. }) => Some("ani"),
                        None if p.fallback == Fallback::YourMac => Some(ext_of(*r)),
                        None => None,
                    };
                    (*r, f.map(|ext| model::file_name(*r, ext)))
                })
                .collect();
            (files, Some((dir, p)))
        }
    };
    Ok(Plan {
        choice,
        shadow,
        size,
        folder,
        files,
        pack,
    })
}

fn written_values(p: &Plan) -> Values {
    let files: Vec<(&str, Option<String>)> = p
        .files
        .iter()
        .map(|(r, f)| (r.value_name(), f.clone()))
        .collect();
    scheme::plan_values(&p.folder.to_string_lossy(), &files)
}

/// Whether every file of the plan is already in place and loads.
fn folder_ready(p: &Plan) -> bool {
    p.files.iter().all(|(_, f)| match f {
        Some(f) => test_load(&p.folder.join(f), p.size).is_ok(),
        None => true,
    })
}

/// Makes the plan's files in a temporary folder, test-loads each, then moves
/// the folder into place (so no half-written file is ever live).
fn make_files(p: &Plan) -> Result<(), String> {
    if folder_ready(p) {
        return Ok(());
    }
    let name = p
        .folder
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_default();
    let tmp = root().join(format!(".make-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    std::fs::create_dir_all(&tmp).map_err(|e| format!("could not make the pointer folder: {e}"))?;
    let result = (|| -> Result<(), String> {
        let builtin = match p.choice {
            Choice::Snow => Builtin::Snow,
            _ => Builtin::Graphite,
        };
        let st = builtin.style(p.shadow);
        let read = p.pack.as_ref().map(|(dir, _)| pack_reader(dir.clone()));
        for (role, file) in &p.files {
            let Some(file) = file else { continue };
            let from_pack = p.pack.as_ref().and_then(|(_, pk)| pk.source(*role));
            let bytes = match (from_pack, &read) {
                (Some(src), Some(read)) => {
                    let b = pack::build(src, read, &decode_png)
                        .map_err(|e| format!("{}: {e}", role.value_name()))?;
                    if !file.ends_with(b.ext) {
                        return Err(format!(
                            "{}: the file is {} but its name says otherwise",
                            role.value_name(),
                            if b.ext == "ani" {
                                "animated (.ani)"
                            } else {
                                "a still pointer (.cur)"
                            }
                        ));
                    }
                    b.bytes
                }
                _ => model::role_file(*role, &st, p.size).1,
            };
            let path = tmp.join(file);
            std::fs::write(&path, &bytes).map_err(|e| format!("could not write {file}: {e}"))?;
            test_load(&path, p.size).map_err(|e| format!("{}: {e}", role.value_name()))?;
        }
        if p.folder.exists() {
            std::fs::remove_dir_all(&p.folder)
                .map_err(|e| format!("could not replace the old pointer folder: {e}"))?;
        }
        std::fs::rename(&tmp, &p.folder)
            .map_err(|e| format!("could not move the pointer folder into place: {e}"))
    })();
    if result.is_err() {
        let _ = std::fs::remove_dir_all(&tmp);
    }
    result
}

/// Removes pointer folders nothing points at any more (older sizes and
/// styles, leftovers of an interrupted apply). Dot-folders belong to running
/// checks and are left alone.
fn clean_up(keep: Option<&Path>) {
    let Ok(now) = read_all() else { return };
    let Ok(dir) = std::fs::read_dir(root()) else {
        return;
    };
    let texts: Vec<String> = now.values().flatten().filter_map(RegValue::text).collect();
    for e in dir.flatten() {
        let p = e.path();
        let name = e.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') && !name.starts_with(".make-") {
            continue;
        }
        if !p.is_dir() || keep.is_some_and(|k| k == p) {
            continue;
        }
        let used = texts.iter().any(|t| {
            t.split(',')
                .any(|one| scheme::under(one, &p.to_string_lossy()))
        });
        if !used {
            let _ = std::fs::remove_dir_all(&p);
        }
    }
}

// ---- apply, on the server thread and a worker ----------------------------------

/// Changes with every apply and restore: a worker whose apply is no longer
/// the latest stops before it writes.
static GEN: AtomicU64 = AtomicU64::new(0);
/// Held by a worker while it makes files and writes the registry.
static BUSY: Mutex<()> = Mutex::new(());

/// What the watcher compares Windows' values against.
#[derive(Clone)]
struct Live {
    gen: u64,
    record: CursorRecord,
}

static LIVE: Mutex<Option<Live>> = Mutex::new(None);
static WATCHING: AtomicBool = AtomicBool::new(false);

fn live() -> MutexGuard<'static, Option<Live>> {
    LIVE.lock().unwrap_or_else(|e| e.into_inner())
}

/// Waits (bounded) until no worker is writing; after this, a worker that
/// started earlier sees the new GEN and stops before it writes.
fn quiesce() -> Option<MutexGuard<'static, ()>> {
    GEN.fetch_add(1, Ordering::SeqCst);
    let start = Instant::now();
    loop {
        match BUSY.try_lock() {
            Ok(g) => return Some(g),
            Err(std::sync::TryLockError::Poisoned(p)) => return Some(p.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => {}
        }
        if start.elapsed() >= BUSY_WAIT {
            return None;
        }
        std::thread::sleep(Duration::from_millis(10));
    }
}

/// Messages from the worker and the watcher to the server thread (Job::Cursors).
pub enum Msg {
    /// An apply finished (or failed: then nothing was written).
    Applied(Box<Applied>),
    /// The pointer size or display scale changed while YourMac's scheme was on.
    Resized { gen: u64 },
}

pub struct Applied {
    id: Option<u64>,
    gen: u64,
    result: Result<Value, String>,
    /// The record before this apply, put back if it failed.
    prev: Option<CursorRecord>,
    record: CursorRecord,
}

fn arg_choice(a: &Value) -> Result<Choice, String> {
    Choice::parse(arg_str(a, "style").ok_or("style is required")?)
}

/// `cursors.apply` {style, shadow?}: records, then a worker makes the files and
/// writes. Answers later with {ok, verified, warnings, style, size}; or at
/// once {ok:false, skipped, reason} while high contrast or an accessibility
/// pointer style is on (nothing changes then).
pub fn apply(
    state: &mut ShellState,
    path: &Path,
    watchdog_started: &mut bool,
    id: Option<u64>,
    a: &Value,
) -> Result<Option<Value>, String> {
    let choice = arg_choice(a)?;
    let shadow = arg_bool(a, "shadow").unwrap_or(true);
    let current = read_all()?;
    let skip = if high_contrast() {
        Some((
            "highContrast",
            "High contrast is on, so Windows keeps its own pointers.",
        ))
    } else if scheme::eoa_active(&current) {
        Some((
            "accessibilityPointers",
            "A pointer size or colour from Windows' accessibility settings is in use, so Windows keeps it.",
        ))
    } else {
        None
    };
    if let Some((what, why)) = skip {
        // Whatever YourMac had applied gives way too (values the person or
        // Windows changed stay theirs).
        if state.cursors.is_some() {
            let _ = restore_command(state, path);
        }
        return Ok(Some(
            json!({ "ok": false, "skipped": what, "reason": why, "verified": false, "warnings": [] }),
        ));
    }
    let size = sizes().effective;
    let p = plan(choice, shadow, size)?;

    // Record every original value (and the shadow) before anything changes.
    watchdog::ensure_running(watchdog_started, state, path)?;
    let prev = state.cursors.clone();
    let mut rec = prev.clone().unwrap_or_else(|| CursorRecord {
        original: current.clone(),
        ..Default::default()
    });
    rec.written = written_values(&p);
    rec.style = p.choice.name();
    rec.shadow = shadow;
    rec.size = size;
    rec.folder = p.folder.to_string_lossy().into_owned();
    let mut shadow_change = None;
    if shadow {
        if rec.shadow_original.is_none() && system_shadow() == Some(true) {
            // Windows' shadow would double YourMac's soft one.
            rec.shadow_original = Some(true);
            shadow_change = Some(false);
        }
    } else if let Some(orig) = rec.shadow_original.take() {
        shadow_change = Some(orig);
    }
    state.cursors = Some(rec.clone());
    state.cursors_kept = false;
    state.helper_pid = std::process::id();
    if let Err(e) = save(path, state) {
        state.cursors = prev;
        return Err(format!(
            "could not write the recovery record, nothing was changed: {e}"
        ));
    }
    let gen = GEN.fetch_add(1, Ordering::SeqCst) + 1;
    let spawned = std::thread::Builder::new()
        .name("cursors-apply".into())
        .spawn({
            let rec = rec.clone();
            let prev = prev.clone();
            move || {
                let result = work(&p, gen, &rec, shadow_change);
                super::push_job_remote(Job::Cursors(Msg::Applied(Box::new(Applied {
                    id,
                    gen,
                    result,
                    prev,
                    record: rec,
                }))));
            }
        });
    if let Err(e) = spawned {
        state.cursors = prev;
        let _ = save(path, state);
        return Err(format!("could not start the pointer worker: {e}"));
    }
    Ok(None)
}

/// The worker: files, registry, shadow, reload, check.
fn work(
    p: &Plan,
    gen: u64,
    rec: &CursorRecord,
    shadow_change: Option<bool>,
) -> Result<Value, String> {
    let busy = BUSY.lock().unwrap_or_else(|e| e.into_inner());
    if GEN.load(Ordering::SeqCst) != gen {
        return Err("a newer pointer change replaced this one".into());
    }
    make_files(p)?;
    if GEN.load(Ordering::SeqCst) != gen {
        return Err("a newer pointer change replaced this one".into());
    }
    let before = read_all()?;
    let mut done: Vec<&str> = Vec::new();
    for name in scheme::recorded_names() {
        let Some(v) = rec.written.get(name) else {
            continue; // not part of this scheme (the Schemes entry with a comma)
        };
        if let Err(e) = put(name, v.as_ref()) {
            for n in done {
                let _ = put(n, before.get(n).and_then(Option::as_ref));
            }
            let _ = reload();
            return Err(e);
        }
        done.push(name);
    }
    if let Some(on) = shadow_change {
        set_system_shadow(on);
    }
    drop(busy);
    reload()?;

    // Check: what Windows now has, and the arrow it hands out.
    let mut warnings: Vec<String> = Vec::new();
    let now = read_all().unwrap_or_default();
    let verified = scheme::recorded_names()
        .iter()
        .all(|n| match rec.written.get(*n) {
            Some(w) => match (now.get(*n).and_then(Option::as_ref), w.as_ref()) {
                (Some(a), Some(b)) => a.same(b),
                (None, None) => true,
                _ => false,
            },
            None => true,
        });
    if !verified {
        warnings.push("Windows did not keep every pointer value (a policy may set them)".into());
    }
    if matches!(p.choice, Choice::Graphite | Choice::Snow) {
        match unsafe { LoadCursorW(None, IDC_ARROW) }
            .map_err(|e| e.to_string())
            .and_then(cursor_info)
        {
            Ok((hx, hy, w)) => {
                // Windows may hand out the pointer at another size (K2): the
                // hotspot is checked against the picture it returned.
                let want = model::hotspot(Role::Arrow, w.max(1));
                if (hx, hy) != (u32::from(want.0), u32::from(want.1)) {
                    warnings.push(format!(
                        "the arrow Windows hands out has its hotspot at ({hx}, {hy}) in a {w} px picture; expected ({}, {})",
                        want.0, want.1
                    ));
                }
            }
            Err(e) => warnings.push(format!("could not read back the arrow: {e}")),
        }
    }
    clean_up(Some(&p.folder));
    Ok(json!({
        "ok": true,
        "verified": verified,
        "warnings": warnings,
        "style": p.choice.name(),
        "size": p.size,
        "folder": p.folder.to_string_lossy(),
    }))
}

/// Job::Cursors on the server thread.
pub fn on_message(state: &mut ShellState, path: &Path, watchdog_started: &mut bool, msg: Msg) {
    match msg {
        Msg::Applied(m) => {
            let Applied {
                id,
                gen,
                result,
                prev,
                record,
            } = *m;
            match result {
                Ok(v) => {
                    *live() = Some(Live { gen, record });
                    start_watcher();
                    if let Some(id) = id {
                        emit(protocol::ok(id, v));
                    }
                }
                Err(e) => {
                    // Nothing was written: the record goes back to what it was,
                    // unless a newer apply or a restore has changed it since.
                    if GEN.load(Ordering::SeqCst) == gen && state.cursors.as_ref() == Some(&record)
                    {
                        state.cursors = prev;
                        let _ = save(path, state);
                    }
                    if let Some(id) = id {
                        emit(protocol::err(id, e));
                    }
                }
            }
        }
        Msg::Resized { gen } => {
            let Some(rec) = state.cursors.clone() else {
                return;
            };
            if GEN.load(Ordering::SeqCst) != gen {
                return;
            }
            let args = json!({ "style": rec.style, "shadow": rec.shadow });
            if let Err(e) = apply(state, path, watchdog_started, None, &args) {
                emit(event(
                    "cursors.changed",
                    json!({ "reason": "resizeFailed", "message": e }),
                ));
            } else {
                emit(event(
                    "cursors.changed",
                    json!({ "reason": "resized", "size": sizes().effective }),
                ));
            }
        }
    }
}

// ---- restore --------------------------------------------------------------------

/// What a restore did.
#[derive(Debug, Default)]
pub struct Restored {
    /// A record was there and is gone now.
    pub restored: bool,
    /// Values the person (or Windows) changed since YourMac wrote them.
    pub kept: Vec<String>,
    /// Windows refused a write: still recorded, so a later restore retries.
    pub failed: Option<String>,
}

/// Puts the recorded pointer values back where Windows still has what
/// YourMac wrote, and Windows' shadow, then forgets the record. Does not
/// save the record: callers do. With `wait`, waits (bounded) for the
/// broadcast, for exit paths. Used by every exit path and the watchdog.
pub fn restore_recorded(state: &mut ShellState, wait: bool) -> Restored {
    let _quiet = quiesce();
    *live() = None;
    let mut out = Restored::default();
    let Some(rec) = state.cursors.clone() else {
        return out;
    };
    let root = root_text();
    let now = match read_all() {
        Ok(v) => v,
        Err(e) => {
            out.failed = Some(e);
            return out;
        }
    };
    let plan = scheme::plan_restore(&rec, &now, &root);
    for (name, v) in &plan.writes {
        if let Err(e) = put(name, v.as_ref()) {
            out.failed = Some(e);
            let _ = reload();
            return out;
        }
    }
    if let Some(orig) = rec.shadow_original {
        // Only if Windows still has what YourMac set (off).
        if system_shadow() == Some(false) {
            set_system_shadow(orig);
        }
    }
    if !plan.writes.is_empty() {
        let _ = reload();
    }
    state.cursors = None;
    if !plan.kept.iter().all(|n| !scheme::is_role(n)) {
        state.cursors_kept = true;
    }
    out.restored = true;
    out.kept = plan.kept;
    clean_up(None);
    if wait {
        flush_for_exit();
    }
    out
}

/// `cursors.restore`: {ok, restored, kept, reason?}.
pub fn restore_command(state: &mut ShellState, path: &Path) -> Value {
    if state.cursors.is_none() {
        let _quiet = quiesce();
        *live() = None;
        return json!({ "ok": true, "restored": false, "kept": [], "reason": "YourMac has not changed the pointers" });
    }
    let r = restore_recorded(state, false);
    let _ = save(path, state);
    match r.failed {
        Some(e) => json!({ "ok": false, "restored": false, "kept": r.kept, "reason": e }),
        None => json!({ "ok": true, "restored": r.restored, "kept": r.kept }),
    }
}

// ---- status and preview ---------------------------------------------------------

/// `cursors.status`.
pub fn status(state: &ShellState) -> Value {
    let root = root_text();
    let now = read_all().unwrap_or_default();
    let s = sizes();
    let ours = match &state.cursors {
        Some(rec) => scheme::still_ours(rec, &now, &root),
        None => scheme::any_role_under(&now, &root),
    };
    let applied = state
        .cursors
        .as_ref()
        .filter(|_| ours)
        .map(|r| r.style.clone());
    let scheme_name = now
        .get(scheme::DEFAULT_NAME)
        .and_then(Option::as_ref)
        .and_then(RegValue::text);
    json!({
        "applied": applied,
        "ours": ours,
        "scheme": scheme_name,
        "cursorBaseSize": s.base,
        "dpi": s.dpi,
        "nominalSize": s.nominal,
        "effectiveSize": s.effective,
        "highContrast": high_contrast(),
        "eoaActive": scheme::eoa_active(&now),
        "systemShadow": system_shadow(),
        "recorded": state.cursors.is_some(),
        "shadow": state.cursors.as_ref().map(|r| r.shadow),
        "size": state.cursors.as_ref().map(|r| r.size),
        "keptByPerson": state.cursors_kept,
    })
}

fn role_json(role: Role, hot: (u32, u32), png: Option<Vec<u8>>) -> Value {
    json!({
        "name": role.value_name(),
        "hotspot": [hot.0, hot.1],
        "png": png.map(|b| protocol::base64(&b)),
    })
}

/// `cursors.preview` {style, size?}: every role's picture (the first frame of
/// animated ones) as a PNG, drawn by YourMac for its own styles and by
/// Windows for pack pointers. Runs on a worker.
fn preview(choice: &Choice, size: u32, shadow: bool) -> Result<Value, String> {
    let mut roles = Vec::new();
    match choice {
        Choice::Graphite | Choice::Snow => {
            let b = if *choice == Choice::Snow {
                Builtin::Snow
            } else {
                Builtin::Graphite
            };
            let st = b.style(shadow);
            for role in ROLES {
                let img = model::image(role, &st, size, model::PREVIEW_PHASE);
                roles.push(role_json(
                    role,
                    (u32::from(img.hot_x), u32::from(img.hot_y)),
                    encode_png(&img.rgba, size).ok(),
                ));
            }
        }
        Choice::Pack(id) => {
            let (dir, p) = read_pack(id)?;
            let read = pack_reader(dir);
            let scratch = Scratch::new()?;
            let st = Builtin::Graphite.style(shadow);
            for role in ROLES {
                let built = match p.source(role) {
                    Some(src) => pack::build(src, &read, &decode_png).ok(),
                    None if p.fallback == Fallback::YourMac => {
                        let (ext, bytes) = model::role_file(role, &st, size);
                        Some(Built { ext, bytes })
                    }
                    None => None,
                };
                let Some(b) = built else {
                    roles.push(json!({ "name": role.value_name(), "hotspot": [0, 0], "png": null, "windows": true }));
                    continue;
                };
                let file = scratch.0.join(format!("{}.{}", role.value_name(), b.ext));
                let drawn = std::fs::write(&file, &b.bytes).ok().and_then(|_| {
                    let c = load_file(&file, size).ok()?;
                    let (hx, hy, w) = cursor_info(c.0).ok()?;
                    let rgba = draw(c.0, size)?;
                    let scale = |v: u32| v.saturating_mul(size).checked_div(w).unwrap_or(v);
                    Some(((scale(hx), scale(hy)), encode_png(&rgba, size).ok()))
                });
                let _ = std::fs::remove_file(&file);
                match drawn {
                    Some((hot, png)) => roles.push(role_json(role, hot, png)),
                    None => roles
                        .push(json!({ "name": role.value_name(), "hotspot": [0, 0], "png": null })),
                }
            }
        }
    }
    Ok(json!({ "roles": roles, "size": size }))
}

// ---- the command entry point ------------------------------------------------------

/// Every `cursors.*` command (win/mod.rs routes them here).
pub fn command(
    state: &mut ShellState,
    path: &Path,
    watchdog_started: &mut bool,
    req: &Request,
) -> Result<Option<Value>, String> {
    let a = &req.args;
    let id = req.id;
    match req.cmd.as_str() {
        "cursors.status" => Ok(Some(status(state))),
        "cursors.apply" => apply(state, path, watchdog_started, Some(id), a),
        "cursors.restore" => Ok(Some(restore_command(state, path))),
        "cursors.preview" => {
            let choice = arg_choice(a)?;
            let size = arg_i64(a, "size").unwrap_or(64).clamp(16, 128) as u32;
            let shadow = arg_bool(a, "shadow").unwrap_or(true);
            spawn_answer(id, "cursors-preview", move || {
                preview(&choice, size, shadow)
            })
        }
        "cursors.validatePack" => {
            let pack = arg_str(a, "id").ok_or("id is required")?.to_string();
            if !scheme::valid_pack_id(&pack) {
                return Err("not a pack id".into());
            }
            spawn_answer(id, "cursors-validate", move || Ok(validate_pack(&pack)))
        }
        other => Err(format!("unknown command {other}")),
    }
}

fn spawn_answer(
    id: u64,
    name: &str,
    f: impl FnOnce() -> Result<Value, String> + Send + 'static,
) -> Result<Option<Value>, String> {
    std::thread::Builder::new()
        .name(name.into())
        .spawn(move || {
            emit(match f() {
                Ok(v) => protocol::ok(id, v),
                Err(e) => protocol::err(id, e),
            })
        })
        .map_err(|e| format!("could not start a worker: {e}"))?;
    Ok(None)
}

// ---- watching for changes -----------------------------------------------------------

/// Starts the watcher once: it waits for changes under HKCU\Control
/// Panel\Cursors (RegNotifyChangeKeyValue) and re-reads the sizes every few
/// seconds. It only reports; it never writes.
fn start_watcher() {
    if WATCHING.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("cursors-watch".into())
        .spawn(watch);
    if spawned.is_err() {
        WATCHING.store(false, Ordering::SeqCst);
    }
}

fn watch() {
    let key = match open(scheme::CURSORS_KEY, KEY_NOTIFY) {
        Ok(Some(k)) => k,
        _ => {
            WATCHING.store(false, Ordering::SeqCst);
            return;
        }
    };
    let Ok(ev) = (unsafe { CreateEventW(None, false, false, PCWSTR::null()) }) else {
        WATCHING.store(false, Ordering::SeqCst);
        return;
    };
    let filter = REG_NOTIFY_FILTER(REG_NOTIFY_CHANGE_LAST_SET.0 | REG_NOTIFY_CHANGE_NAME.0);
    let mut told_gen = 0u64;
    let mut resize_gen = 0u64;
    loop {
        let armed = unsafe { RegNotifyChangeKeyValue(key.0, false, filter, Some(ev), true) }
            == ERROR_SUCCESS;
        let signalled =
            unsafe { WaitForSingleObject(ev, if armed { WATCH_POLL_MS } else { 10_000 }) }
                == WAIT_OBJECT_0;
        let Some(l) = live().clone() else { continue };
        if signalled {
            // Let Settings or a theme finish writing all the values.
            std::thread::sleep(Duration::from_millis(500));
        }
        let Some(l2) = live().clone() else { continue };
        if l2.gen != l.gen {
            continue;
        }
        let Ok(now) = read_all() else { continue };
        if !scheme::still_ours(&l.record, &now, &root_text()) {
            if told_gen != l.gen {
                told_gen = l.gen;
                emit(event(
                    "cursors.changed",
                    json!({
                        "reason": "overwritten",
                        "scheme": now.get(scheme::DEFAULT_NAME).and_then(Option::as_ref).and_then(RegValue::text),
                        "highContrast": high_contrast(),
                        "eoaActive": scheme::eoa_active(&now),
                    }),
                ));
            }
            continue;
        }
        let s = sizes();
        if s.effective != l.record.size && resize_gen != l.gen {
            resize_gen = l.gen;
            super::push_job_remote(Job::Cursors(Msg::Resized { gen: l.gen }));
        }
    }
    #[allow(unreachable_code)]
    unsafe {
        let _ = CloseHandle(ev);
    }
}
