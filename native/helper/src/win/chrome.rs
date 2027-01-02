//! Mac-style window corners and borders on real app windows, through DWM
//! attributes set from outside the app: DWMWA_WINDOW_CORNER_PREFERENCE =
//! DWMWCP_ROUND and a subtle DWMWA_BORDER_COLOR for the appearance.
//!
//! Every window touched is remembered here (in memory) before the attribute is
//! set, and put back to what it was (or to DWMWCP_DEFAULT / DWMWA_COLOR_DEFAULT
//! when the old value cannot be read) when the setting goes off and on every
//! exit path that runs code (shell.restore, the emergency exit, stdin closed,
//! shutdown, sign-out). The attributes belong to the window, not to Windows: a
//! crash of the helper leaves them on the windows it touched until each of those
//! windows closes. Nothing is written to disk, so the watchdog and --restore have
//! nothing to undo for them.
//!
//! A value an app chose itself (a non-default corner preference or border colour
//! that DWM reports back) is left alone. Microsoft documents both attributes
//! for DwmSetWindowAttribute only: where DwmGetWindowAttribute does not report
//! them, the app's own value is unknown (chrome.status says "unknown"), YourMac's
//! value is set anyway and the reset puts the defaults back. A round corner and
//! a border in one of YourMac's own colours were left by an earlier helper that
//! crashed (traffic::prior_dwm_values): they are reset like YourMac's own
//! changes, not kept as the app's. Windows 10 and Windows Server 2022 have
//! neither attribute: DWM refuses them there and nothing changes.
//!
//! Thread-safe: the lights thread applies, any thread may reset (exit paths).

use super::util::*;
use crate::traffic::{self as tl, Rgb};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::ffi::c_void;
use std::sync::{LazyLock, Mutex, MutexGuard};
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_DEFAULT,
    DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DEFAULT, DWMWCP_ROUND, DWMWINDOWATTRIBUTE,
};
use windows::Win32::UI::WindowsAndMessaging::IsWindow;

// traffic.rs keeps its own copies of these for its platform-independent tests.
const _: () = assert!(DWMWCP_ROUND.0 as u32 == tl::DWMWCP_ROUND_);
const _: () = assert!(DWMWCP_DEFAULT.0 as u32 == tl::DWMWCP_DEFAULT_);
const _: () = assert!(DWMWA_COLOR_DEFAULT == tl::DWMWA_COLOR_DEFAULT_);

#[derive(Clone, Copy, Debug, Default)]
struct Touched {
    /// The corner preference before YourMac set it, when DWM reports it.
    corner_before: Option<u32>,
    /// The border colour before YourMac set it, when DWM reports it.
    border_before: Option<u32>,
    corner_set: bool,
    border_set: Option<u32>,
    /// The window had YourMac's corner and border from an earlier helper.
    leftover: bool,
}

static TOUCHED: LazyLock<Mutex<HashMap<isize, Touched>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

fn touched() -> MutexGuard<'static, HashMap<isize, Touched>> {
    TOUCHED.lock().unwrap_or_else(|p| p.into_inner())
}

fn get_u32(h: HWND, attr: DWMWINDOWATTRIBUTE) -> Option<u32> {
    let mut v = 0u32;
    unsafe { DwmGetWindowAttribute(h, attr, &mut v as *mut u32 as *mut c_void, 4) }
        .ok()
        .map(|_| v)
}

fn set_u32(h: HWND, attr: DWMWINDOWATTRIBUTE, v: u32) -> Result<(), String> {
    unsafe { DwmSetWindowAttribute(h, attr, &v as *const u32 as *const c_void, 4) }
        .map_err(|e| format!("0x{:08X}", e.code().0 as u32))
}

/// What one apply did to one window: Ok(true) set, Ok(false) left alone (the
/// app chose its own value), Err(HRESULT) refused by DWM.
#[derive(Clone, Debug)]
pub struct Applied {
    pub corner: Result<bool, String>,
    pub border: Result<bool, String>,
}

/// Rounds the corners and sets the border colour of `h` (re-applied on every
/// foreground/show, as some apps reset their frame). Records the window first.
pub fn apply(h: HWND, border: Rgb) -> Applied {
    let key = h.0 as isize;
    let color = border.colorref();
    let mut map = touched();
    let entry = match map.get(&key) {
        Some(t) => *t,
        None => {
            // First time: read what the window has now, and record it before any change.
            let (corner_before, border_before, leftover) = tl::prior_dwm_values(
                get_u32(h, DWMWA_WINDOW_CORNER_PREFERENCE),
                get_u32(h, DWMWA_BORDER_COLOR),
            );
            let t = Touched {
                corner_before,
                border_before,
                leftover,
                ..Default::default()
            };
            map.insert(key, t);
            t
        }
    };
    let app_corner = entry
        .corner_before
        .is_some_and(|v| v != DWMWCP_DEFAULT.0 as u32);
    let app_border = entry
        .border_before
        .is_some_and(|v| v != DWMWA_COLOR_DEFAULT);
    let mut now = entry;
    let corner = if app_corner {
        Ok(false)
    } else {
        set_u32(h, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND.0 as u32).map(|_| {
            now.corner_set = true;
            true
        })
    };
    let border_r = if app_border {
        Ok(false)
    } else {
        set_u32(h, DWMWA_BORDER_COLOR, color).map(|_| {
            now.border_set = Some(color);
            true
        })
    };
    if now.corner_set || now.border_set.is_some() {
        map.insert(key, now);
    } else {
        // Nothing was changed: nothing to put back.
        map.remove(&key);
    }
    Applied {
        corner,
        border: border_r,
    }
}

fn reset_one(key: isize, t: &Touched) {
    let h = hwnd_from_i64(key as i64);
    if unsafe { !IsWindow(Some(h)).as_bool() } {
        return;
    }
    if t.corner_set {
        let v = t.corner_before.unwrap_or(DWMWCP_DEFAULT.0 as u32);
        let _ = set_u32(h, DWMWA_WINDOW_CORNER_PREFERENCE, v);
    }
    if t.border_set.is_some() {
        let v = t.border_before.unwrap_or(DWMWA_COLOR_DEFAULT);
        let _ = set_u32(h, DWMWA_BORDER_COLOR, v);
    }
}

/// Puts one window back.
pub fn reset(h: HWND) {
    let t = touched().remove(&(h.0 as isize));
    if let Some(t) = t {
        reset_one(h.0 as isize, &t);
    }
}

/// Puts every touched window back. Safe to call from any thread, any number of
/// times (the exit paths call it after asking the lights thread to stop).
pub fn reset_all() -> usize {
    let all: Vec<(isize, Touched)> = touched().drain().collect();
    for (k, t) in &all {
        reset_one(*k, t);
    }
    all.len()
}

/// The window is gone: forget it (its attributes went with it).
pub fn forget(h: HWND) {
    touched().remove(&(h.0 as isize));
}

pub fn is_touched(h: HWND) -> bool {
    touched().contains_key(&(h.0 as isize))
}

pub fn count() -> usize {
    touched().len()
}

fn hex_of(c: u32) -> String {
    Rgb(c as u8, (c >> 8) as u8, (c >> 16) as u8).hex()
}

/// For chrome.status: which windows have YourMac's corners and border.
pub fn status() -> Value {
    let map = touched();
    let mut v: Vec<Value> = map
        .iter()
        .map(|(k, t)| {
            json!({
                "hwnd": *k as i64,
                "corner": t.corner_set,
                "border": t.border_set.map(hex_of),
                // What the reset puts back; "unknown" when DWM did not report
                // the app's own value (the reset then puts the default back).
                "cornerBefore": t.corner_before.map_or(json!("unknown"), |v| json!(v)),
                "borderBefore": match t.border_before {
                    None => json!("unknown"),
                    Some(DWMWA_COLOR_DEFAULT) => json!("default"),
                    Some(c) => json!(hex_of(c)),
                },
                "leftover": t.leftover,
            })
        })
        .collect();
    v.sort_by_key(|e| e["hwnd"].as_i64());
    Value::Array(v)
}
