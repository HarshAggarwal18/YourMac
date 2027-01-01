//! Hides and restores the Windows taskbar. The original state is written to the
//! crash-recovery record before anything changes.

use crate::state::{save, ShellState};
use serde_json::{json, Value};
use std::path::Path;
use windows::core::w;
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

pub const ABS_AUTOHIDE_: u32 = 1;
pub const ABS_ALWAYSONTOP_: u32 = 2;

pub fn windows() -> Vec<HWND> {
    let mut v = Vec::new();
    unsafe {
        if let Ok(h) = FindWindowW(w!("Shell_TrayWnd"), None) {
            if !h.is_invalid() {
                v.push(h);
            }
        }
        let mut after: Option<HWND> = None;
        while let Ok(h) = FindWindowExW(None, after, w!("Shell_SecondaryTrayWnd"), None) {
            if h.is_invalid() {
                break;
            }
            v.push(h);
            after = Some(h);
        }
    }
    v
}

pub fn is_taskbar_class(class: &str) -> bool {
    class == "Shell_TrayWnd" || class == "Shell_SecondaryTrayWnd"
}

pub fn get_state() -> u32 {
    let mut abd = APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        ..Default::default()
    };
    unsafe { SHAppBarMessage(ABM_GETSTATE, &mut abd) as u32 }
}

pub fn set_state(state: u32) {
    let tray = windows().first().copied().unwrap_or_default();
    let mut abd = APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        hWnd: tray,
        lParam: LPARAM(state as isize),
        ..Default::default()
    };
    unsafe {
        SHAppBarMessage(ABM_SETSTATE, &mut abd);
    }
}

pub fn any_visible() -> bool {
    windows()
        .iter()
        .any(|h| unsafe { IsWindowVisible(*h).as_bool() })
}

pub fn status() -> Value {
    let s = get_state();
    json!({ "found": !windows().is_empty(), "visible": any_visible(), "autoHide": s & ABS_AUTOHIDE_ != 0, "state": s })
}

/// Auto-hide releases the taskbar's reserved space; hiding the window stops it
/// sliding in at the screen edge.
pub fn hide(state: &mut ShellState, path: &Path, keep_at_logon: bool) -> Result<(), String> {
    if windows().is_empty() {
        return Err("no Windows taskbar found".into());
    }
    if !state.taskbar_hidden {
        state.taskbar_original_state = Some(get_state());
        state.taskbar_hidden = true;
    }
    state.keep_autohide_at_logon = keep_at_logon;
    save(path, state)
        .map_err(|e| format!("could not write the recovery record, nothing was changed: {e}"))?;
    let original = state.taskbar_original_state.unwrap_or(0);
    set_state(ABS_AUTOHIDE_ | (original & ABS_ALWAYSONTOP_));
    rehide();
    Ok(())
}

pub fn rehide() {
    for h in windows() {
        unsafe {
            let _ = ShowWindow(h, SW_HIDE);
        }
    }
}

/// Puts the taskbar back exactly as it was. Safe to call when nothing was changed.
pub fn restore(state: &mut ShellState, keep_autohide: bool) {
    if let Some(original) = state.taskbar_original_state {
        if !keep_autohide {
            set_state(original);
        }
    }
    for h in windows() {
        unsafe {
            let _ = ShowWindow(h, SW_SHOWNA);
        }
    }
    if !keep_autohide {
        state.taskbar_hidden = false;
        state.taskbar_original_state = None;
        state.keep_autohide_at_logon = false;
    }
}
