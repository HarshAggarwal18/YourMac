//! Tracks every app window on the system and acts on them.
//!
//! WinEvent hooks mark windows dirty; a short timer then re-reads each dirty
//! window and reports `window.created`, `window.changed` or `window.destroyed`.
//! A slow full pass heals anything an event missed.

use super::util::*;
use crate::filter::{is_app_window, WinAttrs};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use windows::core::BOOL;
use windows::Win32::Foundation::{HWND, LPARAM, RECT, WPARAM};
use windows::Win32::Storage::EnhancedStorage::PKEY_AppUserModel_ID;
use windows::Win32::System::Com::CoTaskMemFree;
use windows::Win32::System::Com::StructuredStorage::{PropVariantClear, PropVariantToStringAlloc};
use windows::Win32::System::Threading::{AttachThreadInput, GetCurrentThreadId};
use windows::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_MOUSE};
use windows::Win32::UI::Shell::PropertiesSystem::{IPropertyStore, SHGetPropertyStoreForWindow};
use windows::Win32::UI::WindowsAndMessaging::*;

#[derive(Clone, Debug, PartialEq)]
pub struct WindowInfo {
    pub hwnd: i64,
    pub pid: u32,
    pub title: String,
    pub exe: String,
    pub class: String,
    pub aumid: Option<String>,
    pub minimized: bool,
    pub maximized: bool,
    pub rect: (i32, i32, i32, i32),
}

impl WindowInfo {
    pub fn json(&self) -> Value {
        json!({
            "hwnd": self.hwnd,
            "pid": self.pid,
            "title": self.title,
            "exe": self.exe,
            "className": self.class,
            "aumid": self.aumid,
            "minimized": self.minimized,
            "maximized": self.maximized,
            "rect": { "x": self.rect.0, "y": self.rect.1, "w": self.rect.2, "h": self.rect.3 },
        })
    }
}

pub fn attrs(h: HWND) -> WinAttrs {
    unsafe {
        WinAttrs {
            visible: IsWindowVisible(h).as_bool(),
            style: GetWindowLongPtrW(h, GWL_STYLE) as u32,
            ex_style: GetWindowLongPtrW(h, GWL_EXSTYLE) as u32,
            has_owner: GetWindow(h, GW_OWNER)
                .map(|o| !o.is_invalid())
                .unwrap_or(false),
            cloaked: is_cloaked(h),
            title: window_text(h),
            class: class_name(h),
            pid: window_pid(h),
        }
    }
}

fn aumid(h: HWND) -> Option<String> {
    unsafe {
        let store: IPropertyStore = SHGetPropertyStoreForWindow(h).ok()?;
        let mut pv = store.GetValue(&PKEY_AppUserModel_ID).ok()?;
        let s = PropVariantToStringAlloc(&pv).ok();
        let _ = PropVariantClear(&mut pv);
        let s = s?;
        let out = s.to_string().ok();
        CoTaskMemFree(Some(s.0 as *const _));
        out.filter(|v| !v.is_empty())
    }
}

/// UWP apps draw inside ApplicationFrameHost; the real app is a child CoreWindow.
fn uwp_app_pid(frame: HWND, frame_pid: u32) -> Option<u32> {
    struct Search {
        frame_pid: u32,
        found: Option<u32>,
    }
    unsafe extern "system" fn each(child: HWND, lp: LPARAM) -> BOOL {
        let s = unsafe { &mut *(lp.0 as *mut Search) };
        if class_name(child) == "Windows.UI.Core.CoreWindow" {
            let pid = window_pid(child);
            if pid != s.frame_pid {
                s.found = Some(pid);
                return false.into();
            }
        }
        true.into()
    }
    let mut s = Search {
        frame_pid,
        found: None,
    };
    unsafe {
        let _ = EnumChildWindows(
            Some(frame),
            Some(each),
            LPARAM(&mut s as *mut Search as isize),
        );
    }
    s.found
}

pub fn read_info(h: HWND, a: &WinAttrs) -> WindowInfo {
    let mut pid = a.pid;
    if a.class == "ApplicationFrameWindow" {
        if let Some(p) = uwp_app_pid(h, pid) {
            pid = p;
        }
    }
    let r = frame_rect(h);
    unsafe {
        WindowInfo {
            hwnd: hwnd_to_i64(h),
            pid,
            title: a.title.clone(),
            exe: exe_path(pid).unwrap_or_default(),
            class: a.class.clone(),
            aumid: aumid(h),
            minimized: IsIconic(h).as_bool(),
            maximized: IsZoomed(h).as_bool(),
            rect: (r.left, r.top, r.right - r.left, r.bottom - r.top),
        }
    }
}

pub fn top_level_windows() -> Vec<HWND> {
    unsafe extern "system" fn each(h: HWND, lp: LPARAM) -> BOOL {
        let v = unsafe { &mut *(lp.0 as *mut Vec<HWND>) };
        v.push(h);
        true.into()
    }
    let mut v: Vec<HWND> = Vec::with_capacity(256);
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut v as *mut Vec<HWND> as isize));
    }
    v
}

pub enum Change {
    Created(WindowInfo),
    Changed(WindowInfo),
    Destroyed(i64),
}

#[derive(Default)]
pub struct Tracker {
    pub known: HashMap<i64, WindowInfo>,
    pub dirty: HashSet<i64>,
    pub excluded_pids: Vec<u32>,
}

impl Tracker {
    fn evaluate(&self, h: HWND) -> Option<WindowInfo> {
        unsafe {
            if !IsWindow(Some(h)).as_bool() {
                return None;
            }
        }
        let a = attrs(h);
        if !is_app_window(&a, &self.excluded_pids) {
            return None;
        }
        Some(read_info(h, &a))
    }

    pub fn info(&self, hwnd: i64) -> Option<WindowInfo> {
        self.evaluate(hwnd_from_i64(hwnd))
    }

    /// Re-reads every dirty window and returns what changed.
    pub fn flush(&mut self) -> Vec<Change> {
        let dirty: Vec<i64> = self.dirty.drain().collect();
        let mut out = Vec::new();
        for hwnd in dirty {
            self.apply(hwnd, self.evaluate(hwnd_from_i64(hwnd)), &mut out);
        }
        out
    }

    fn apply(&mut self, hwnd: i64, now: Option<WindowInfo>, out: &mut Vec<Change>) {
        match (self.known.get(&hwnd), now) {
            (None, Some(info)) => {
                self.known.insert(hwnd, info.clone());
                out.push(Change::Created(info));
            }
            (Some(old), Some(info)) => {
                if *old != info {
                    self.known.insert(hwnd, info.clone());
                    out.push(Change::Changed(info));
                }
            }
            (Some(_), None) => {
                self.known.remove(&hwnd);
                out.push(Change::Destroyed(hwnd));
            }
            (None, None) => {}
        }
    }

    /// Full pass over every top-level window, in z-order (front first).
    pub fn reconcile(&mut self) -> (Vec<Change>, Vec<i64>) {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        let mut order = Vec::new();
        for h in top_level_windows() {
            let hwnd = hwnd_to_i64(h);
            let now = self.evaluate(h);
            if now.is_some() {
                seen.insert(hwnd);
                order.push(hwnd);
            }
            self.apply(hwnd, now, &mut out);
        }
        let gone: Vec<i64> = self
            .known
            .keys()
            .filter(|k| !seen.contains(k))
            .copied()
            .collect();
        for hwnd in gone {
            self.apply(hwnd, None, &mut out);
        }
        (out, order)
    }
}

// ---- actions -------------------------------------------------------------

fn send_dummy_input() {
    // An empty mouse input makes this process "the one that received the last
    // input", which lets SetForegroundWindow pass the foreground lock.
    let input = [INPUT {
        r#type: INPUT_MOUSE,
        ..Default::default()
    }];
    unsafe {
        SendInput(&input, std::mem::size_of::<INPUT>() as i32);
    }
}

/// Brings a window to the front and gives it keyboard focus. Returns whether it
/// really became the foreground window.
pub fn focus(h: HWND) -> bool {
    unsafe {
        if !IsWindow(Some(h)).as_bool() {
            return false;
        }
        if IsIconic(h).as_bool() {
            let _ = ShowWindow(h, SW_RESTORE);
        }
    }
    activate(h)
}

/// Brings a window to the front without restoring it (see `focus`).
pub fn activate(h: HWND) -> bool {
    unsafe {
        if !IsWindow(Some(h)).as_bool() {
            return false;
        }
        if GetForegroundWindow() == h {
            return true;
        }
        send_dummy_input();
        let _ = SetForegroundWindow(h);
        if GetForegroundWindow() == h {
            return true;
        }
        // Fallback: join the foreground thread's input queue for a moment.
        let fg = GetForegroundWindow();
        let fg_thread = if fg.is_invalid() {
            0
        } else {
            window_thread(fg)
        };
        let me = GetCurrentThreadId();
        let attached =
            fg_thread != 0 && fg_thread != me && AttachThreadInput(me, fg_thread, true).as_bool();
        let _ = BringWindowToTop(h);
        let _ = SetForegroundWindow(h);
        if attached {
            let _ = AttachThreadInput(me, fg_thread, false);
        }
        GetForegroundWindow() == h
    }
}

pub fn minimize(h: HWND) -> bool {
    unsafe { ShowWindowAsync(h, SW_MINIMIZE).as_bool() || IsIconic(h).as_bool() }
}

pub fn restore(h: HWND) -> bool {
    unsafe { ShowWindowAsync(h, SW_RESTORE).as_bool() || !IsIconic(h).as_bool() }
}

pub fn zoom(h: HWND) -> bool {
    unsafe {
        let cmd = if IsZoomed(h).as_bool() {
            SW_RESTORE
        } else {
            SW_MAXIMIZE
        };
        ShowWindowAsync(h, cmd).as_bool()
    }
}

/// Asks the window to close, exactly like clicking its close button.
pub fn close(h: HWND) -> bool {
    unsafe { PostMessageW(Some(h), WM_CLOSE, WPARAM(0), LPARAM(0)).is_ok() }
}

pub fn set_bounds(h: HWND, x: i32, y: i32, w: i32, hgt: i32) -> bool {
    unsafe {
        if IsZoomed(h).as_bool() || IsIconic(h).as_bool() {
            let _ = ShowWindow(h, SW_RESTORE);
        }
        // Callers give the visible frame; add back the invisible borders.
        let mut outer = RECT::default();
        let _ = GetWindowRect(h, &mut outer);
        let frame = frame_rect(h);
        let (dl, dt) = (frame.left - outer.left, frame.top - outer.top);
        let (dr, db) = (outer.right - frame.right, outer.bottom - frame.bottom);
        SetWindowPos(
            h,
            None,
            x - dl,
            y - dt,
            w + dl + dr,
            hgt + dt + db,
            SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
        )
        .is_ok()
    }
}

/// Puts one of our own windows directly above the Windows desktop layer
/// (Progman and any WorkerW windows), so it sits under every app window but is
/// still visible. Works with both the classic and the Windows 11 24H2 layout.
pub fn place_above_desktop(h: HWND) -> bool {
    unsafe {
        let Ok(mut cur) = GetWindow(h, GW_HWNDLAST) else {
            return false;
        };
        let mut guard = 0;
        while !cur.is_invalid() && guard < 4096 {
            let class = class_name(cur);
            if cur != h && class != "Progman" && class != "WorkerW" {
                break;
            }
            cur = GetWindow(cur, GW_HWNDPREV).unwrap_or_default();
            guard += 1;
        }
        let after = if cur.is_invalid() { HWND_TOP } else { cur };
        SetWindowPos(
            h,
            Some(after),
            0,
            0,
            0,
            0,
            SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
        )
        .is_ok()
    }
}
