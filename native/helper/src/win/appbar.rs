//! AppBars reserve screen space the official way (SHAppBarMessage), so
//! maximised Windows apps stop at YourMac's menu bar and Dock.
//!
//! The helper owns one invisible, click-through window per bar. Electron draws
//! the visible menu bar and Dock on top of the rectangle the helper returns.

use super::util::*;
use super::{push_job, Job};
use serde_json::{json, Value};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::UI::Shell::*;
use windows::Win32::UI::WindowsAndMessaging::*;

pub const WM_APPBAR_CALLBACK: u32 = WM_APP + 40;
const CLASS: windows::core::PCWSTR = windows::core::w!("YourMacAppBar");

pub struct AppBar {
    pub id: String,
    pub hwnd: HWND,
    pub edge: u32,
    pub point: (i32, i32),
    pub thickness: i32,
    pub rect: RECT,
}

#[derive(Default)]
pub struct AppBars {
    pub bars: Vec<AppBar>,
    registered: bool,
}

unsafe extern "system" fn wndproc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if msg == WM_APPBAR_CALLBACK {
        // Explorer sends this synchronously, sometimes while we are inside our own
        // SHAppBarMessage call: queue it instead of handling it here.
        push_job(Job::AppBarNotify {
            hwnd: hwnd_to_i64(h),
            code: wp.0 as u32,
            param: lp.0,
        });
        return LRESULT(0);
    }
    unsafe { DefWindowProcW(h, msg, wp, lp) }
}

pub fn edge_from(name: &str) -> Option<u32> {
    match name {
        "top" => Some(ABE_TOP),
        "bottom" => Some(ABE_BOTTOM),
        "left" => Some(ABE_LEFT),
        "right" => Some(ABE_RIGHT),
        _ => None,
    }
}

fn data(bar: &AppBar) -> APPBARDATA {
    APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        hWnd: bar.hwnd,
        uCallbackMessage: WM_APPBAR_CALLBACK,
        uEdge: bar.edge,
        rc: bar.rect,
        lParam: LPARAM(0),
    }
}

fn clamp_to_edge(rc: &mut RECT, edge: u32, thickness: i32) {
    match edge {
        ABE_TOP => rc.bottom = rc.top + thickness,
        ABE_BOTTOM => rc.top = rc.bottom - thickness,
        ABE_LEFT => rc.right = rc.left + thickness,
        _ => rc.left = rc.right - thickness,
    }
}

impl AppBars {
    fn ensure_class(&mut self) {
        if self.registered {
            return;
        }
        unsafe {
            let hinst = GetModuleHandleW(None).unwrap_or_default();
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wndproc),
                hInstance: hinst.into(),
                lpszClassName: CLASS,
                ..Default::default()
            };
            RegisterClassW(&wc);
        }
        self.registered = true;
    }

    fn create_window(&mut self) -> Result<HWND, String> {
        self.ensure_class();
        unsafe {
            let hinst = GetModuleHandleW(None).map_err(|e| e.to_string())?;
            let h = CreateWindowExW(
                WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_LAYERED | WS_EX_TRANSPARENT,
                CLASS,
                windows::core::w!("YourMac reserved space"),
                WS_POPUP,
                0,
                0,
                1,
                1,
                None,
                None,
                Some(hinst.into()),
                None,
            )
            .map_err(|e| format!("CreateWindowEx: {e}"))?;
            // Fully transparent and click-through: it only exists to own the reservation.
            let _ = SetLayeredWindowAttributes(h, COLORREF(0), 0, LWA_ALPHA);
            Ok(h)
        }
    }

    fn position(bar: &mut AppBar) {
        let m = monitor_at(bar.point.0, bar.point.1);
        let mut rc = m.rect;
        clamp_to_edge(&mut rc, bar.edge, bar.thickness);
        bar.rect = rc;
        let mut abd = data(bar);
        unsafe {
            SHAppBarMessage(ABM_QUERYPOS, &mut abd);
        }
        clamp_to_edge(&mut abd.rc, bar.edge, bar.thickness);
        unsafe {
            SHAppBarMessage(ABM_SETPOS, &mut abd);
            let r = abd.rc;
            let _ = SetWindowPos(
                bar.hwnd,
                Some(HWND_BOTTOM),
                r.left,
                r.top,
                r.right - r.left,
                r.bottom - r.top,
                SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
        }
        bar.rect = abd.rc;
    }

    /// Creates or moves a bar. Returns the rectangle Windows granted, in physical pixels.
    pub fn set(
        &mut self,
        id: &str,
        edge: u32,
        point: (i32, i32),
        thickness: i32,
    ) -> Result<RECT, String> {
        if thickness <= 0 || thickness > 2000 {
            return Err("thickness out of range".into());
        }
        if let Some(i) = self.bars.iter().position(|b| b.id == id) {
            let bar = &mut self.bars[i];
            bar.edge = edge;
            bar.point = point;
            bar.thickness = thickness;
            Self::position(bar);
            return Ok(bar.rect);
        }
        let hwnd = self.create_window()?;
        let mut bar = AppBar {
            id: id.to_string(),
            hwnd,
            edge,
            point,
            thickness,
            rect: RECT::default(),
        };
        let mut abd = data(&bar);
        let ok = unsafe { SHAppBarMessage(ABM_NEW, &mut abd) } != 0;
        if !ok {
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
            return Err("Windows refused to register the AppBar".into());
        }
        Self::position(&mut bar);
        let rect = bar.rect;
        self.bars.push(bar);
        Ok(rect)
    }

    pub fn remove(&mut self, id: &str) -> bool {
        let Some(i) = self.bars.iter().position(|b| b.id == id) else {
            return false;
        };
        let bar = self.bars.remove(i);
        remove_raw(hwnd_to_i64(bar.hwnd));
        unsafe {
            let _ = DestroyWindow(bar.hwnd);
        }
        true
    }

    pub fn remove_all(&mut self) {
        let ids: Vec<String> = self.bars.iter().map(|b| b.id.clone()).collect();
        for id in ids {
            self.remove(&id);
        }
    }

    /// After Explorer restarts, every AppBar has to be registered again.
    pub fn reregister(&mut self) {
        for bar in &mut self.bars {
            let mut abd = data(bar);
            unsafe {
                SHAppBarMessage(ABM_NEW, &mut abd);
            }
            Self::position(bar);
        }
    }

    /// Re-applies every bar (after a display change or ABN_POSCHANGED). Returns the bars whose rectangle moved.
    pub fn refresh(&mut self) -> Vec<Value> {
        let mut changed = Vec::new();
        for bar in &mut self.bars {
            let before = bar.rect;
            Self::position(bar);
            if before != bar.rect {
                changed.push(json!({ "id": bar.id, "rect": rect_json(&bar.rect) }));
            }
        }
        changed
    }

    pub fn by_hwnd(&self, hwnd: i64) -> Option<&AppBar> {
        self.bars.iter().find(|b| hwnd_to_i64(b.hwnd) == hwnd)
    }

    pub fn hwnds(&self) -> Vec<i64> {
        self.bars.iter().map(|b| hwnd_to_i64(b.hwnd)).collect()
    }

    pub fn list(&self) -> Value {
        Value::Array(
            self.bars
                .iter()
                .map(|b| json!({ "id": b.id, "rect": rect_json(&b.rect) }))
                .collect(),
        )
    }
}

/// Unregisters a bar by handle. Works even when the window (or the helper that
/// owned it) is already gone, which is what the watchdog relies on.
pub fn remove_raw(hwnd: i64) {
    let mut abd = APPBARDATA {
        cbSize: std::mem::size_of::<APPBARDATA>() as u32,
        hWnd: hwnd_from_i64(hwnd),
        ..Default::default()
    };
    unsafe {
        SHAppBarMessage(ABM_REMOVE, &mut abd);
    }
}
