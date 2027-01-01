//! The Genie (and Scale) minimize effect for real Windows windows.
//!
//! Runs on its own thread with its own message loop, so the UI thread's WinEvent
//! hooks never wait for an animation. A request comes in through a channel; the
//! thread shows a transparent, click-through host window over the area between
//! the window and its Dock tile and draws the window in it as a stack of DWM
//! thumbnails, one per strip (crate::genie says where each strip goes). DWM keeps
//! a picture of a minimized window, so the restore and the "minimized by the app
//! itself" cases can still draw it after it is gone from the screen.
//!
//! Frames are paced with DwmFlush: one update per composition pass, which is the
//! display's refresh rate.
//!
//! Windows' own minimize animation is switched off while the effect is on (see
//! `set_min_animate`); the UI thread records the original value in the
//! crash-recovery record first and every exit path puts it back.

use super::util::*;
use super::{emit, snapshot, tracker};
use crate::genie::{self as geo, Effect, Rect, Side};
use crate::protocol::{self, event};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::sync::mpsc::{self, Receiver, Sender, TryRecvError};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};
use windows::core::{w, BOOL, PCWSTR};
use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmExtendFrameIntoClientArea, DwmFlush, DwmQueryThumbnailSourceSize, DwmRegisterThumbnail,
    DwmSetWindowAttribute, DwmUnregisterThumbnail, DwmUpdateThumbnailProperties,
    DWMWA_EXCLUDED_FROM_PEEK, DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE,
    DWMWCP_DONOTROUND, DWM_THUMBNAIL_PROPERTIES, DWM_TNP_OPACITY, DWM_TNP_RECTDESTINATION,
    DWM_TNP_RECTSOURCE, DWM_TNP_SOURCECLIENTAREAONLY, DWM_TNP_VISIBLE,
};
use windows::Win32::Graphics::Gdi::{
    BeginPaint, BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateSolidBrush, DeleteDC,
    DeleteObject, EndPaint, FillRect, GetDC, GetDIBits, GetStockObject, InvalidateRect,
    MonitorFromRect, ReleaseDC, SelectObject, UpdateWindow, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    BLACK_BRUSH, CAPTUREBLT, DIB_RGB_COLORS, HBRUSH, MONITOR_DEFAULTTONEAREST, PAINTSTRUCT,
    SRCCOPY,
};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Controls::MARGINS;
use windows::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT};
use windows::Win32::UI::WindowsAndMessaging::*;

// ---- Windows' own minimize animation ---------------------------------------

/// ANIMATIONINFO.iMinAnimate: nonzero when Windows animates minimize and restore.
pub fn min_animate() -> Option<i32> {
    let mut ai = ANIMATIONINFO {
        cbSize: std::mem::size_of::<ANIMATIONINFO>() as u32,
        iMinAnimate: 0,
    };
    unsafe {
        SystemParametersInfoW(
            SPI_GETANIMATION,
            ai.cbSize,
            Some(&mut ai as *mut ANIMATIONINFO as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .ok()?;
    Some(ai.iMinAnimate)
}

/// Sets iMinAnimate for this session only. fWinIni is 0: the value is never
/// written to the user's profile, so a crash can at worst leave it changed until
/// sign-out (and the watchdog or the next start puts it back before that).
pub fn set_min_animate(value: i32) -> bool {
    let mut ai = ANIMATIONINFO {
        cbSize: std::mem::size_of::<ANIMATIONINFO>() as u32,
        iMinAnimate: value,
    };
    unsafe {
        SystemParametersInfoW(
            SPI_SETANIMATION,
            ai.cbSize,
            Some(&mut ai as *mut ANIMATIONINFO as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .is_ok()
}

// ---- geometry of a real window --------------------------------------------

/// A window's visible frame and its invisible resize borders (left, top, right,
/// bottom), in physical screen pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Geom {
    pub frame: RECT,
    pub insets: [i32; 4],
}

impl Geom {
    /// Where the window is now, or None while it is minimized.
    pub fn live(h: HWND) -> Option<Geom> {
        unsafe {
            if !IsWindow(Some(h)).as_bool() || IsIconic(h).as_bool() {
                return None;
            }
            let frame = frame_rect(h);
            let mut outer = RECT::default();
            GetWindowRect(h, &mut outer).ok()?;
            if frame.right - frame.left < 2 || frame.bottom - frame.top < 2 {
                return None;
            }
            let clamp = |v: i32| v.clamp(0, 64);
            Some(Geom {
                frame,
                insets: [
                    clamp(frame.left - outer.left),
                    clamp(frame.top - outer.top),
                    clamp(outer.right - frame.right),
                    clamp(outer.bottom - frame.bottom),
                ],
            })
        }
    }

    fn rect(&self) -> Rect {
        Rect::new(
            f64::from(self.frame.left),
            f64::from(self.frame.top),
            f64::from(self.frame.right - self.frame.left),
            f64::from(self.frame.bottom - self.frame.top),
        )
    }
}

/// The usual invisible borders of a window of this style on Windows 10/11 when
/// nothing better is known: 7 px (at 100%) left, right and bottom of a resizable
/// window. Only a first guess; the thumbnail's real size corrects it.
pub fn guess_borders(h: HWND, dpi: u32) -> [i32; 4] {
    let style = unsafe { GetWindowLongPtrW(h, GWL_STYLE) } as u32;
    if style & WS_THICKFRAME.0 == 0 {
        return [0; 4];
    }
    let b = (7.0 * f64::from(dpi.max(96)) / 96.0).round() as i32;
    [b, 0, b, b]
}

/// GetWindowPlacement's rectangles are in workspace coordinates (relative to the
/// work area) unless the window is a tool window.
pub fn workspace_to_screen(h: HWND, r: RECT) -> RECT {
    let ex = unsafe { GetWindowLongPtrW(h, GWL_EXSTYLE) } as u32;
    if ex & WS_EX_TOOLWINDOW.0 != 0 {
        return r;
    }
    let m = monitor_info(unsafe { MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST) });
    let (dx, dy) = (m.work.left - m.rect.left, m.work.top - m.rect.top);
    RECT {
        left: r.left + dx,
        top: r.top + dy,
        right: r.right + dx,
        bottom: r.bottom + dy,
    }
}

fn virtual_screen() -> Rect {
    unsafe {
        Rect::new(
            f64::from(GetSystemMetrics(SM_XVIRTUALSCREEN)),
            f64::from(GetSystemMetrics(SM_YVIRTUALSCREEN)),
            f64::from(GetSystemMetrics(SM_CXVIRTUALSCREEN).max(1)),
            f64::from(GetSystemMetrics(SM_CYVIRTUALSCREEN).max(1)),
        )
    }
}

// ---- host window candidates -------------------------------------------------

/// How the host window gets a transparent background with DWM thumbnails on it.
/// Which one works on a given Windows build is the main risk of this module, so
/// all of them are kept and the selftest probes each.
///
/// The host is topmost and covers the window and its Dock tile, so it must let
/// the mouse through: only a window that is both WS_EX_LAYERED and
/// WS_EX_TRANSPARENT is skipped by Windows' hit test (HTTRANSPARENT only helps
/// windows of the same thread). Candidates 1 and 3 are; 2 and 4 are not (the
/// Dock would lose the hover and clicks for the length of the animation), and
/// are kept as fallbacks in case a build does not draw thumbnails on a layered
/// window.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HostStyle {
    /// WS_EX_NOREDIRECTIONBITMAP: the window has no surface of its own at all;
    /// layered (LWA_ALPHA 255) so it is click-through.
    NoRedirection = 1,
    /// DwmExtendFrameIntoClientArea(-1) and a black (alpha 0) client area.
    ExtendedFrame = 2,
    /// WS_EX_LAYERED with a colour key painted everywhere.
    ColorKey = 3,
    /// Candidate 1 without WS_EX_LAYERED: no surface, but not click-through.
    NoRedirectionUnlayered = 4,
}

impl HostStyle {
    pub const ALL: [HostStyle; 4] = [
        HostStyle::NoRedirection,
        HostStyle::ExtendedFrame,
        HostStyle::ColorKey,
        HostStyle::NoRedirectionUnlayered,
    ];

    pub fn number(self) -> u8 {
        self as u8
    }

    pub fn name(self) -> &'static str {
        match self {
            HostStyle::NoRedirection => "noRedirectionBitmap",
            HostStyle::ExtendedFrame => "extendedFrame",
            HostStyle::ColorKey => "layeredColorKey",
            HostStyle::NoRedirectionUnlayered => "noRedirectionBitmapUnlayered",
        }
    }

    /// Whether the mouse goes through the host to the windows below it.
    pub fn click_through(self) -> bool {
        matches!(self, HostStyle::NoRedirection | HostStyle::ColorKey)
    }

    fn from_number(n: isize) -> HostStyle {
        match n {
            2 => HostStyle::ExtendedFrame,
            3 => HostStyle::ColorKey,
            4 => HostStyle::NoRedirectionUnlayered,
            _ => HostStyle::NoRedirection,
        }
    }

    /// Candidate 1 unless YOURMAC_GENIE_HOST=2, 3 or 4 says otherwise.
    pub fn from_env() -> HostStyle {
        match std::env::var("YOURMAC_GENIE_HOST")
            .ok()
            .as_deref()
            .map(str::trim)
        {
            Some("2") => HostStyle::ExtendedFrame,
            Some("3") => HostStyle::ColorKey,
            Some("4") => HostStyle::NoRedirectionUnlayered,
            _ => HostStyle::NoRedirection,
        }
    }
}

/// Magenta: the colour the layered host paints and Windows keys out.
const KEY: COLORREF = COLORREF(0x00FF_00FF);
const HOST_CLASS: PCWSTR = w!("YourMacGenieHost");
const BACKDROP_CLASS: PCWSTR = w!("YourMacGenieProbeBackdrop");
/// The probe's backdrop colour, RGB(32, 160, 96) (COLORREF is 0x00BBGGRR).
const BACKDROP: COLORREF = COLORREF(0x0060_A020);

unsafe extern "system" fn host_proc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        // Only helps windows of this thread: the layered hosts (1, 3) are skipped
        // by Windows' own hit test, so the mouse goes to whatever is below them.
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_ERASEBKGND => LRESULT(1),
        WM_PAINT => {
            let mut ps = PAINTSTRUCT::default();
            unsafe {
                let dc = BeginPaint(h, &mut ps);
                let style = HostStyle::from_number(GetWindowLongPtrW(h, GWLP_USERDATA));
                match style {
                    HostStyle::NoRedirection | HostStyle::NoRedirectionUnlayered => {}
                    HostStyle::ExtendedFrame => {
                        FillRect(dc, &ps.rcPaint, HBRUSH(GetStockObject(BLACK_BRUSH).0));
                    }
                    HostStyle::ColorKey => {
                        let brush = CreateSolidBrush(KEY);
                        FillRect(dc, &ps.rcPaint, brush);
                        let _ = DeleteObject(brush.into());
                    }
                }
                let _ = EndPaint(h, &ps);
            }
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(h, msg, wp, lp) },
    }
}

fn register_classes() {
    static ONCE: OnceLock<()> = OnceLock::new();
    ONCE.get_or_init(|| unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        let host = WNDCLASSW {
            lpfnWndProc: Some(host_proc),
            hInstance: hinst.into(),
            lpszClassName: HOST_CLASS,
            ..Default::default()
        };
        RegisterClassW(&host);
        let backdrop = WNDCLASSW {
            lpfnWndProc: Some(host_proc_backdrop),
            hInstance: hinst.into(),
            lpszClassName: BACKDROP_CLASS,
            hbrBackground: CreateSolidBrush(BACKDROP),
            ..Default::default()
        };
        RegisterClassW(&backdrop);
    });
}

unsafe extern "system" fn host_proc_backdrop(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_NCHITTEST => LRESULT(HTTRANSPARENT as isize),
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        _ => unsafe { DefWindowProcW(h, msg, wp, lp) },
    }
}

fn set_dwm_bool(h: HWND, attr: windows::Win32::Graphics::Dwm::DWMWINDOWATTRIBUTE, on: bool) {
    let v = BOOL::from(on);
    unsafe {
        let _ = DwmSetWindowAttribute(h, attr, &v as *const BOOL as *const c_void, 4);
    }
}

struct Host {
    hwnd: HWND,
    style: HostStyle,
    rect: RECT,
}

impl Host {
    fn create(style: HostStyle) -> Result<Host, String> {
        register_classes();
        let mut ex = WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TRANSPARENT;
        match style {
            HostStyle::NoRedirection => ex |= WS_EX_NOREDIRECTIONBITMAP | WS_EX_LAYERED,
            HostStyle::NoRedirectionUnlayered => ex |= WS_EX_NOREDIRECTIONBITMAP,
            HostStyle::ColorKey => ex |= WS_EX_LAYERED,
            HostStyle::ExtendedFrame => {}
        }
        let hwnd = unsafe {
            let hinst = GetModuleHandleW(None).unwrap_or_default();
            CreateWindowExW(
                ex,
                HOST_CLASS,
                w!("YourMac Genie"),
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
        }
        .map_err(|e| format!("could not create the animation window: {e}"))?;
        unsafe {
            SetWindowLongPtrW(hwnd, GWLP_USERDATA, style.number() as isize);
        }
        // No fade when it is shown or hidden, no rounded corners, not in Peek.
        set_dwm_bool(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED, true);
        set_dwm_bool(hwnd, DWMWA_EXCLUDED_FROM_PEEK, true);
        let corner = DWMWCP_DONOTROUND;
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &corner as *const _ as *const c_void,
                std::mem::size_of_val(&corner) as u32,
            );
        }
        let setup = match style {
            HostStyle::NoRedirection => unsafe {
                // Fully opaque: only the thumbnails are drawn (there is no surface).
                if SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA).is_err() {
                    // Still a working host, only not click-through: better than none.
                    let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) & !(WS_EX_LAYERED.0 as isize);
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex);
                }
                Ok(())
            },
            HostStyle::NoRedirectionUnlayered => Ok(()),
            HostStyle::ExtendedFrame => unsafe {
                let m = MARGINS {
                    cxLeftWidth: -1,
                    cxRightWidth: -1,
                    cyTopHeight: -1,
                    cyBottomHeight: -1,
                };
                DwmExtendFrameIntoClientArea(hwnd, &m).map_err(|e| e.to_string())
            },
            HostStyle::ColorKey => unsafe {
                SetLayeredWindowAttributes(hwnd, KEY, 255, LWA_COLORKEY).map_err(|e| e.to_string())
            },
        };
        if let Err(e) = setup {
            unsafe {
                let _ = DestroyWindow(hwnd);
            }
            return Err(format!(
                "could not set up the animation window ({}): {e}",
                style.name()
            ));
        }
        Ok(Host {
            hwnd,
            style,
            rect: RECT::default(),
        })
    }

    fn place(&mut self, r: RECT) {
        self.rect = r;
        unsafe {
            let _ = SetWindowPos(
                self.hwnd,
                Some(HWND_TOPMOST),
                r.left,
                r.top,
                (r.right - r.left).max(1),
                (r.bottom - r.top).max(1),
                SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            );
        }
    }

    fn show(&self) {
        unsafe {
            let _ = SetWindowPos(
                self.hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
            );
            if !matches!(
                self.style,
                HostStyle::NoRedirection | HostStyle::NoRedirectionUnlayered
            ) {
                let _ = InvalidateRect(Some(self.hwnd), None, true);
                let _ = UpdateWindow(self.hwnd);
            }
        }
    }

    fn hide(&self) {
        unsafe {
            let _ = ShowWindow(self.hwnd, SW_HIDE);
        }
    }

    fn destroy(self) {
        unsafe {
            let _ = DestroyWindow(self.hwnd);
        }
    }
}

// ---- DWM thumbnails -----------------------------------------------------------

/// Registered thumbnails; unregistered when dropped.
struct Thumbs(Vec<isize>);

impl Thumbs {
    fn register(host: HWND, source: HWND, n: usize) -> Result<Thumbs, String> {
        let mut t = Thumbs(Vec::with_capacity(n));
        for _ in 0..n {
            let id = unsafe { DwmRegisterThumbnail(host, source) }
                .map_err(|e| format!("DwmRegisterThumbnail failed: {e}"))?;
            t.0.push(id);
        }
        Ok(t)
    }

    fn source_size(&self) -> Option<SIZE> {
        let s = unsafe { DwmQueryThumbnailSourceSize(*self.0.first()?) }.ok()?;
        (s.cx >= 2 && s.cy >= 2).then_some(s)
    }
}

impl Drop for Thumbs {
    fn drop(&mut self) {
        for id in self.0.drain(..) {
            unsafe {
                let _ = DwmUnregisterThumbnail(id);
            }
        }
    }
}

fn update_thumb(id: isize, src: RECT, dst: RECT, opacity: u8, visible: bool) -> Result<(), String> {
    let p = DWM_THUMBNAIL_PROPERTIES {
        dwFlags: DWM_TNP_RECTSOURCE
            | DWM_TNP_RECTDESTINATION
            | DWM_TNP_VISIBLE
            | DWM_TNP_OPACITY
            | DWM_TNP_SOURCECLIENTAREAONLY,
        rcDestination: dst,
        rcSource: src,
        opacity,
        fVisible: visible.into(),
        fSourceClientAreaOnly: false.into(),
    };
    unsafe { DwmUpdateThumbnailProperties(id, &p) }
        .map_err(|e| format!("DwmUpdateThumbnailProperties failed: {e}"))
}

/// Maps frame-relative source pixels to the thumbnail's own coordinates, which
/// start at the window's outer corner (invisible borders included).
#[derive(Clone, Copy, Debug)]
struct SrcMap {
    left: f64,
    top: f64,
    sx: f64,
    sy: f64,
}

impl SrcMap {
    fn new(frame_w: i32, frame_h: i32, insets: [i32; 4], full: SIZE) -> SrcMap {
        let fits = (full.cx - (frame_w + insets[0] + insets[2])).abs() <= 2
            && (full.cy - (frame_h + insets[1] + insets[3])).abs() <= 2;
        // The window is not the size we thought (it changed while minimized, or
        // the borders were a guess): trust what DWM has.
        let ins = if fits {
            insets
        } else {
            geo::guess_insets(frame_w, frame_h, full.cx, full.cy)
        };
        let cw = (full.cx - ins[0] - ins[2]).max(1);
        let ch = (full.cy - ins[1] - ins[3]).max(1);
        SrcMap {
            left: f64::from(ins[0]),
            top: f64::from(ins[1]),
            sx: f64::from(cw) / f64::from(frame_w.max(1)),
            sy: f64::from(ch) / f64::from(frame_h.max(1)),
        }
    }

    fn rect(&self, r: &Rect) -> RECT {
        RECT {
            left: (self.left + r.x * self.sx).round() as i32,
            top: (self.top + r.y * self.sy).round() as i32,
            right: (self.left + r.right() * self.sx).round() as i32,
            bottom: (self.top + r.bottom() * self.sy).round() as i32,
        }
    }
}

// ---- requests --------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// window.minimize from YourMac.
    Minimize,
    /// window.restore from YourMac.
    Restore,
    /// The window was minimized by something else (its own button, Win+Down).
    External,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Kind::Minimize | Kind::External => "minimize",
            Kind::Restore => "restore",
        }
    }
    fn source(self) -> &'static str {
        match self {
            Kind::External => "external",
            _ => "yourmac",
        }
    }
}

pub struct Request {
    pub kind: Kind,
    pub hwnd: i64,
    /// The protocol request to answer (window.minimize / window.restore).
    pub id: Option<u64>,
    pub effect: Effect,
    pub duration_ms: u32,
    pub side: Side,
    /// The Dock tile, in physical screen pixels.
    pub dock: Rect,
    /// Where the window was (External) or will be (Restore). Minimize reads it live.
    pub geom: Option<Geom>,
    /// How to show the window at the end of a restore.
    pub show_cmd: SHOW_WINDOW_CMD,
}

const WM_GENIE_WAKE: u32 = WM_APP + 80;
/// How long a minimize from YourMac waits for the Dock tile's picture before the
/// window goes. The host already covers the window with an identical picture,
/// so the wait is not seen; it runs alongside the other animations. PrintWindow
/// can take well over 100 ms when DWM renders in software.
const SNAPSHOT_WAIT: Duration = Duration::from_millis(500);
const MAX_EXTERNAL_AT_ONCE: usize = 4;

// ---- restores not yet handed to Windows ---------------------------------------

/// Restores from YourMac whose ShowWindowAsync has not been issued yet (it comes
/// at the end of the animation): hwnd and how to show it, one entry per request.
/// Shared with the UI thread, which cancels them when the window is minimized
/// again, and shows them all when the helper exits mid-animation.
static PENDING_RESTORES: Mutex<Vec<(i64, SHOW_WINDOW_CMD)>> = Mutex::new(Vec::new());

fn pending() -> MutexGuard<'static, Vec<(i64, SHOW_WINDOW_CMD)>> {
    PENDING_RESTORES.lock().unwrap_or_else(|e| e.into_inner())
}

/// Why a restore animation stopped without showing the window itself.
const RESTORE_DROPPED: &str = "stopped: the window was minimized again before it was back (or the helper showed it at once because it is leaving)";

fn restore_pending(hwnd: i64) -> bool {
    pending().iter().any(|(h, _)| *h == hwnd)
}

/// Takes one pending restore of the window, to hand it to Windows now. False
/// when it was cancelled.
fn take_pending_restore(hwnd: i64) -> bool {
    let mut p = pending();
    match p.iter().position(|(h, _)| *h == hwnd) {
        Some(i) => {
            p.remove(i);
            true
        }
        None => false,
    }
}

/// The window was minimized (or hidden) again while it was coming out of the
/// Dock: its restore is dropped, and it simply stays minimized. Returns whether
/// there was a restore to cancel. One already handed to Windows is not.
pub fn cancel_restore(hwnd: i64) -> bool {
    let mut p = pending();
    let before = p.len();
    p.retain(|(h, _)| *h != hwnd);
    p.len() != before
}

/// The helper is exiting: shows every window whose restore animation has not
/// finished, as the person asked, since the animation thread will not get to it.
pub fn finish_pending_restores() {
    let list: Vec<(i64, SHOW_WINDOW_CMD)> = pending().drain(..).collect();
    for (hwnd, cmd) in list {
        unsafe {
            let _ = ShowWindowAsync(hwnd_from_i64(hwnd), cmd);
        }
    }
}

/// A minimize the UI thread counted as the helper's own did not happen: the
/// window's next minimize is external again (and gets its animation).
fn unmark(hwnd: i64) {
    super::push_job_remote(super::Job::Unmark(hwnd));
}

/// Brings a window that is being restored to the front, on a short-lived thread:
/// SetForegroundWindow's fallback (BringWindowToTop) sends messages to the
/// window's thread and waits while that app is hung, and the animation thread
/// must never wait for another app. It never restores the window itself (the
/// caller has already asked Windows to, with ShowWindowAsync), and leaves a
/// window that is still minimized or not responding alone.
fn focus_detached(hwnd: i64) {
    let _ = std::thread::Builder::new()
        .name("genie-focus".into())
        .spawn(move || {
            unsafe {
                // A message queue of its own, for activate's AttachThreadInput fallback.
                let mut msg = MSG::default();
                let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
            }
            let h = hwnd_from_i64(hwnd);
            if !wait_iconic(h, false, Duration::from_millis(400)) {
                return;
            }
            if unsafe { IsHungAppWindow(h).as_bool() } {
                return;
            }
            tracker::activate(h);
        });
}

struct EngineHandle {
    tx: Sender<Request>,
    thread: u32,
}

static ENGINE: OnceLock<Result<EngineHandle, String>> = OnceLock::new();

fn start_thread() -> Result<EngineHandle, String> {
    let (tx, rx) = mpsc::channel::<Request>();
    let (ready_tx, ready_rx) = mpsc::channel::<u32>();
    std::thread::Builder::new()
        .name("genie".into())
        .spawn(move || thread_main(rx, ready_tx))
        .map_err(|e| format!("could not start the animation thread: {e}"))?;
    let thread = ready_rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "the animation thread did not start".to_string())?;
    Ok(EngineHandle { tx, thread })
}

/// Starts the animation thread ahead of the first animation.
pub fn warm_up() -> Result<(), String> {
    ENGINE
        .get_or_init(start_thread)
        .as_ref()
        .map(|_| ())
        .map_err(Clone::clone)
}

/// Hands a request to the animation thread, which answers it (and emits
/// genie.done / genie.failed) itself.
pub fn submit(req: Request) -> Result<(), String> {
    let engine = ENGINE
        .get_or_init(start_thread)
        .as_ref()
        .map_err(Clone::clone)?;
    let hwnd = req.hwnd;
    let restore = req.kind == Kind::Restore;
    if restore {
        // Pending from now on, so a minimize that comes before the animation
        // thread picks the request up still cancels it.
        pending().push((hwnd, req.show_cmd));
    }
    if engine.tx.send(req).is_err() {
        if restore {
            take_pending_restore(hwnd);
        }
        return Err("the animation thread has stopped".to_string());
    }
    unsafe {
        let _ = PostThreadMessageW(engine.thread, WM_GENIE_WAKE, WPARAM(0), LPARAM(0));
    }
    Ok(())
}

fn reply(id: Option<u64>, ok: bool, animated: bool) {
    if let Some(id) = id {
        emit(protocol::ok(id, json!({ "ok": ok, "animated": animated })));
    }
}

fn failed(hwnd: i64, kind: Kind, error: &str) {
    emit(event(
        "genie.failed",
        json!({ "hwnd": hwnd, "kind": kind.name(), "source": kind.source(), "error": error }),
    ));
}

/// Tells the renderer that an animation could not run (the window still minimizes
/// or restores plainly). Also used by the UI thread when it cannot start one.
pub fn report_failure(hwnd: i64, minimize: bool, error: &str) {
    failed(
        hwnd,
        if minimize {
            Kind::Minimize
        } else {
            Kind::Restore
        },
        error,
    );
}

/// Starts a PrintWindow of the window as it is now, for the Dock tile, on its own
/// thread (it can be slow, and it must not hold up the animations).
fn start_snapshot(hwnd: i64) -> Receiver<Result<String, String>> {
    let (tx, rx) = mpsc::channel();
    let _ = std::thread::Builder::new()
        .name("genie-snapshot".into())
        .spawn(move || {
            let shot = snapshot::snapshot(hwnd, 256, 256)
                .map(|s| format!("data:image/png;base64,{}", protocol::base64(&s.png)));
            let _ = tx.send(shot);
        });
    rx
}

/// Waits (briefly) until a window is, or is no longer, minimized.
fn wait_iconic(h: HWND, iconic: bool, limit: Duration) -> bool {
    let end = Instant::now() + limit;
    loop {
        if unsafe { IsIconic(h).as_bool() } == iconic {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

// ---- the animation thread ------------------------------------------------------

#[derive(Clone, Copy, Debug)]
enum Phase {
    /// A minimize from YourMac: the host covers the window while its picture for
    /// the Dock tile is taken; the window is minimized when that is done.
    Capturing {
        since: Instant,
    },
    Running,
    /// A restore has ended and the window was told to show; the last frame stays
    /// up until the real window is back, so nothing flickers.
    Settling {
        since: Instant,
        focused: bool,
        frames: u8,
    },
    Done,
}

struct Anim {
    kind: Kind,
    hwnd: i64,
    effect: Effect,
    side: Side,
    dock: Rect,
    show_cmd: SHOW_WINDOW_CMD,
    host: Host,
    thumbs: Thumbs,
    win: Rect,
    map: SrcMap,
    start: Instant,
    duration: Duration,
    frames: u32,
    ran_ms: u64,
    snapshot: Option<String>,
    /// Why there is no snapshot (a minimize from YourMac only).
    snapshot_error: Option<String>,
    /// The picture being taken while Capturing.
    shot: Option<Receiver<Result<String, String>>>,
    /// The window.minimize request to answer once the window really goes.
    id: Option<u64>,
    phase: Phase,
    error: Option<String>,
    /// What each thumbnail was last set to, so unchanged strips are not re-sent.
    last: Vec<Option<(RECT, RECT, u8, bool)>>,
}

impl Anim {
    fn reverse(&self) -> bool {
        self.kind == Kind::Restore
    }

    /// Draws the effect at progress t (0 = at rest, 1 = in the Dock). Returns
    /// whether any thumbnail changed.
    fn draw(&mut self, t: f64) -> Result<bool, String> {
        let f = geo::frame(self.effect, self.win, self.dock, self.side, t, false);
        let opacity = (f.opacity * 255.0).round().clamp(0.0, 255.0) as u8;
        let (ox, oy) = (self.host.rect.left, self.host.rect.top);
        let mut changed = false;
        for (i, (id, s)) in self.thumbs.0.iter().zip(&f.strips).enumerate() {
            let dst = RECT {
                left: s.dst.x.round() as i32 - ox,
                top: s.dst.y.round() as i32 - oy,
                right: s.dst.right().round() as i32 - ox,
                bottom: s.dst.bottom().round() as i32 - oy,
            };
            let src = self.map.rect(&s.src);
            let visible = opacity > 0
                && dst.right > dst.left
                && dst.bottom > dst.top
                && src.right > src.left
                && src.bottom > src.top;
            let now = Some((src, dst, opacity, visible));
            let slot = &mut self.last[i];
            // A hidden strip stays hidden whatever its rectangles say.
            let same = *slot == now || (!visible && slot.is_some_and(|l| !l.3));
            if !same {
                update_thumb(*id, src, dst, opacity, visible)?;
                *slot = now;
                changed = true;
            }
        }
        Ok(changed)
    }

    fn progress(&self, now: Instant) -> f64 {
        let raw =
            now.duration_since(self.start).as_secs_f64() / self.duration.as_secs_f64().max(1e-3);
        raw.min(1.0)
    }

    /// One frame. Returns whether the frame drew something new (so DwmFlush has a
    /// composition pass to wait for).
    fn tick(&mut self, now: Instant) -> bool {
        let h = hwnd_from_i64(self.hwnd);
        match self.phase {
            Phase::Capturing { since } => {
                if unsafe { !IsWindow(Some(h)).as_bool() } {
                    self.error = Some("the window closed before it was minimized".into());
                    reply(self.id.take(), false, false);
                    self.phase = Phase::Done;
                    return false;
                }
                let shot = match self.shot.as_ref().map(Receiver::try_recv) {
                    Some(Err(TryRecvError::Empty)) if now.duration_since(since) < SNAPSHOT_WAIT => {
                        return false
                    }
                    Some(Ok(r)) => r,
                    Some(Err(TryRecvError::Empty)) => Err(format!(
                        "the picture took longer than {} ms",
                        SNAPSHOT_WAIT.as_millis()
                    )),
                    Some(Err(TryRecvError::Disconnected)) | None => {
                        Err("the picture could not be taken".into())
                    }
                };
                self.shot = None;
                match shot {
                    Ok(s) => self.snapshot = Some(s),
                    Err(e) => self.snapshot_error = Some(e),
                }
                self.begin_minimize(now, true);
                false
            }
            Phase::Running => {
                if unsafe { !IsWindow(Some(h)).as_bool() } {
                    self.error = Some("the window closed during the animation".into());
                    if self.kind == Kind::Restore {
                        take_pending_restore(self.hwnd);
                    }
                    self.phase = Phase::Done;
                    return false;
                }
                if self.kind == Kind::Restore && !restore_pending(self.hwnd) {
                    // Minimized again before it was back (it stays in the Dock), or
                    // already shown by finish_pending_restores.
                    self.ran_ms = now.duration_since(self.start).as_millis() as u64;
                    self.error = Some(RESTORE_DROPPED.into());
                    self.phase = Phase::Done;
                    return false;
                }
                let p = self.progress(now);
                let t = if self.reverse() { 1.0 - p } else { p };
                let changed = match self.draw(t) {
                    Ok(c) => c,
                    Err(e) => {
                        self.error = Some(e);
                        self.end_running(now);
                        return false;
                    }
                };
                self.frames += 1;
                if p >= 1.0 {
                    self.end_running(now);
                }
                changed
            }
            Phase::Settling {
                since,
                focused,
                frames,
            } => {
                if unsafe { !IsWindow(Some(h)).as_bool() } {
                    self.phase = Phase::Done;
                } else if unsafe { !IsIconic(h).as_bool() } {
                    if !focused {
                        focus_detached(self.hwnd);
                    }
                    self.phase = if frames >= 2 {
                        Phase::Done
                    } else {
                        Phase::Settling {
                            since,
                            focused: true,
                            frames: frames + 1,
                        }
                    };
                } else if now.duration_since(since) > Duration::from_millis(600) {
                    self.error = Some(
                        "Windows did not restore the window (it may be running as administrator)"
                            .into(),
                    );
                    self.phase = Phase::Done;
                }
                false
            }
            Phase::Done => false,
        }
    }

    fn end_running(&mut self, now: Instant) {
        self.ran_ms = now.duration_since(self.start).as_millis() as u64;
        if self.kind == Kind::Restore {
            if !take_pending_restore(self.hwnd) {
                self.error = Some(RESTORE_DROPPED.into());
                self.phase = Phase::Done;
                return;
            }
            unsafe {
                let _ = ShowWindowAsync(hwnd_from_i64(self.hwnd), self.show_cmd);
            }
            self.phase = Phase::Settling {
                since: now,
                focused: false,
                frames: 0,
            };
        } else {
            self.phase = Phase::Done;
        }
    }

    /// The picture is taken (or given up on): the window goes, and the animation
    /// starts. `animated` is what the window.minimize reply says.
    fn begin_minimize(&mut self, now: Instant, animated: bool) {
        let h = hwnd_from_i64(self.hwnd);
        let ok = unsafe { ShowWindowAsync(h, SW_MINIMIZE).as_bool() || IsIconic(h).as_bool() };
        if !ok {
            self.error = Some(
                "Windows refused to minimize this window (it may be running as administrator)"
                    .into(),
            );
            unmark(self.hwnd);
            reply(self.id.take(), false, false);
            self.phase = Phase::Done;
            return;
        }
        reply(self.id.take(), true, animated);
        self.start = now;
        self.phase = Phase::Running;
    }

    /// Jumps to the end: a new request for the same window arrived. Nothing here
    /// waits for the window's app (it may be hung): only ShowWindowAsync, IsIconic
    /// and a focus on its own thread.
    fn finish_now(&mut self) {
        let h = hwnd_from_i64(self.hwnd);
        match (self.kind, self.phase) {
            (Kind::Restore, Phase::Running) => {
                self.ran_ms = self.start.elapsed().as_millis() as u64;
                if take_pending_restore(self.hwnd) {
                    unsafe {
                        let _ = ShowWindowAsync(h, self.show_cmd);
                    }
                    if wait_iconic(h, false, Duration::from_millis(200)) {
                        focus_detached(self.hwnd);
                    }
                }
            }
            (Kind::Restore, Phase::Settling { focused, .. }) => {
                if wait_iconic(h, false, Duration::from_millis(200)) && !focused {
                    focus_detached(self.hwnd);
                }
            }
            (_, Phase::Capturing { .. }) => {
                // The person's minimize still happens, without the animation.
                self.shot = None;
                self.snapshot_error = Some("interrupted by a new request".into());
                self.begin_minimize(Instant::now(), false);
                if matches!(self.phase, Phase::Running) {
                    self.error = Some(
                        "interrupted by a new request for the window before it started".into(),
                    );
                    wait_iconic(h, true, Duration::from_millis(200));
                }
            }
            (_, Phase::Running) => {
                self.ran_ms = self.start.elapsed().as_millis() as u64;
                wait_iconic(h, true, Duration::from_millis(200));
            }
            _ => {}
        }
        self.phase = Phase::Done;
    }

    fn done_json(&self) -> Value {
        let mut v = json!({
            "hwnd": self.hwnd,
            "kind": self.kind.name(),
            "source": self.kind.source(),
            "effect": self.effect.name(),
            "frames": self.frames,
            "ms": self.ran_ms,
        });
        if let Some(s) = &self.snapshot {
            v["snapshot"] = Value::String(s.clone());
        } else if let Some(e) = &self.snapshot_error {
            // Not part of the contract's fields: says why the Dock tile has no picture.
            v["snapshotError"] = Value::String(e.clone());
        }
        v
    }
}

struct Engine {
    style: HostStyle,
    idle: Vec<Host>,
    active: Vec<Anim>,
    last_frame: Instant,
}

impl Engine {
    fn take_host(&mut self) -> Result<Host, String> {
        match self.idle.pop() {
            Some(h) => Ok(h),
            None => Host::create(self.style),
        }
    }

    /// Sets up the host and thumbnails for one window. Nothing is visible yet.
    fn prepare(&mut self, req: &Request, geom: Geom) -> Result<Anim, String> {
        let h = hwnd_from_i64(req.hwnd);
        let win = geom.rect();
        if win.w < 2.0 || win.h < 2.0 {
            return Err("the window has no size".into());
        }
        let area = win
            .union(&req.dock)
            .intersect(&virtual_screen())
            .ok_or("the window and its Dock tile are off screen")?;
        let rect = RECT {
            left: area.x.floor() as i32,
            top: area.y.floor() as i32,
            right: area.right().ceil() as i32,
            bottom: area.bottom().ceil() as i32,
        };
        let mut host = self.take_host()?;
        host.place(rect);
        let n = geo::strips_needed(req.effect, &win, req.side);
        let thumbs = match Thumbs::register(host.hwnd, h, n) {
            Ok(t) => t,
            Err(e) => {
                self.idle.push(host);
                return Err(e);
            }
        };
        let (fw, fh) = (
            geom.frame.right - geom.frame.left,
            geom.frame.bottom - geom.frame.top,
        );
        let full = match thumbs.source_size() {
            // Much smaller both ways than the window: DWM only has the minimized
            // caption bar, not the window's picture.
            Some(s) if s.cx * 2 < fw && s.cy * 2 < fh => None,
            other => other,
        };
        let Some(full) = full else {
            drop(thumbs);
            self.idle.push(host);
            return Err("DWM has no picture of this window".into());
        };
        let map = SrcMap::new(fw, fh, geom.insets, full);
        let slow = unsafe { GetAsyncKeyState(i32::from(VK_SHIFT.0)) } < 0;
        let ms = u64::from(req.duration_ms) * if slow { u64::from(geo::SLOW_FACTOR) } else { 1 };
        Ok(Anim {
            kind: req.kind,
            hwnd: req.hwnd,
            effect: req.effect,
            side: req.side,
            dock: req.dock,
            show_cmd: req.show_cmd,
            host,
            thumbs,
            win,
            map,
            start: Instant::now(),
            duration: Duration::from_millis(ms),
            frames: 0,
            ran_ms: 0,
            snapshot: None,
            snapshot_error: None,
            shot: None,
            id: None,
            phase: Phase::Running,
            error: None,
            last: vec![None; n],
        })
    }

    /// Hides the host, releases the thumbnails and reports the result.
    fn retire(&mut self, a: Anim) {
        a.host.hide();
        let Anim { host, thumbs, .. } = a;
        drop(thumbs);
        self.idle.push(host);
    }

    fn report(&mut self, a: Anim) {
        match &a.error {
            Some(e) => failed(a.hwnd, a.kind, e),
            None => emit(event("genie.done", a.done_json())),
        }
        self.retire(a);
    }

    fn pace(&mut self, drew: bool) {
        let before = Instant::now();
        let ok = drew && unsafe { DwmFlush() }.is_ok();
        // DwmFlush waits for the composition pass that shows this frame, which
        // paces the loop at the display's refresh rate. If it did not wait (DWM
        // idle or not composing) or there was nothing new to show, keep to a
        // sane rate instead of spinning.
        let floor = if ok && before.elapsed() >= Duration::from_millis(2) {
            Duration::from_millis(4)
        } else if ok {
            Duration::from_millis(8)
        } else {
            Duration::from_millis(16)
        };
        let since = self.last_frame.elapsed();
        if since < floor {
            std::thread::sleep(floor - since);
        }
        self.last_frame = Instant::now();
    }

    fn finish_same_window(&mut self, hwnd: i64) {
        while let Some(i) = self.active.iter().position(|a| a.hwnd == hwnd) {
            let mut a = self.active.remove(i);
            a.finish_now();
            self.report(a);
        }
    }

    fn start(&mut self, req: Request) {
        self.finish_same_window(req.hwnd);
        let h = hwnd_from_i64(req.hwnd);
        if unsafe { !IsWindow(Some(h)).as_bool() } {
            if req.kind == Kind::Restore {
                take_pending_restore(req.hwnd);
            }
            if let Some(id) = req.id {
                emit(protocol::err(id, "that window no longer exists"));
            }
            return;
        }
        match req.kind {
            Kind::Minimize => self.start_minimize(req),
            Kind::Restore => self.start_restore(req),
            // Win+M and the like minimize every window at once; a few Genies at a
            // time look right, dozens would only cost frames.
            Kind::External if self.active.len() >= MAX_EXTERNAL_AT_ONCE => failed(
                req.hwnd,
                req.kind,
                "too many windows are minimizing at once",
            ),
            Kind::External => self.start_external(req),
        }
    }

    fn start_minimize(&mut self, req: Request) {
        let h = hwnd_from_i64(req.hwnd);
        if unsafe { IsIconic(h).as_bool() } {
            // Already minimized: no minimize follows, so it was not ours.
            unmark(req.hwnd);
            reply(req.id, true, false);
            return;
        }
        let prepared = Geom::live(h)
            .ok_or_else(|| "the window has no size".to_string())
            .and_then(|g| self.prepare(&req, g))
            .and_then(|mut a| match a.draw(0.0) {
                Ok(_) => Ok(a),
                Err(e) => {
                    self.retire(a);
                    Err(e)
                }
            });
        let mut anim = match prepared {
            Ok(a) => a,
            Err(e) => {
                failed(req.hwnd, req.kind, &e);
                let ok = tracker::minimize(h);
                if !ok {
                    unmark(req.hwnd);
                }
                reply(req.id, ok, false);
                return;
            }
        };
        // The strips now cover the window exactly; put them on screen.
        anim.host.show();
        self.pace(true);
        // The Dock tile's picture is taken while the window is still there; the
        // window goes (and the reply is sent) when it is done, see Phase::Capturing.
        anim.shot = Some(start_snapshot(req.hwnd));
        anim.id = req.id;
        anim.phase = Phase::Capturing {
            since: Instant::now(),
        };
        self.active.push(anim);
    }

    fn start_restore(&mut self, req: Request) {
        let h = hwnd_from_i64(req.hwnd);
        if !restore_pending(req.hwnd) {
            // Minimized again before the animation could start: it stays put.
            reply(req.id, true, false);
            return;
        }
        if unsafe { !IsIconic(h).as_bool() } {
            take_pending_restore(req.hwnd);
            focus_detached(req.hwnd);
            reply(req.id, true, false);
            return;
        }
        let prepared = req
            .geom
            .ok_or_else(|| "no restored position is known for this window".to_string())
            .and_then(|g| self.prepare(&req, g))
            .and_then(|mut a| match a.draw(1.0) {
                Ok(_) => Ok(a),
                Err(e) => {
                    self.retire(a);
                    Err(e)
                }
            });
        let mut anim = match prepared {
            Ok(a) => a,
            Err(e) => {
                failed(req.hwnd, req.kind, &e);
                // A plain restore instead; ShowWindowAsync, so a hung app cannot
                // hold up this thread.
                let ok = !take_pending_restore(req.hwnd)
                    || unsafe {
                        ShowWindowAsync(h, req.show_cmd).as_bool() || !IsIconic(h).as_bool()
                    };
                focus_detached(req.hwnd);
                reply(req.id, ok, false);
                return;
            }
        };
        anim.host.show();
        anim.start = Instant::now();
        reply(req.id, true, true);
        self.active.push(anim);
    }

    fn start_external(&mut self, req: Request) {
        let prepared = req
            .geom
            .ok_or_else(|| "the window's last position is not known".to_string())
            .and_then(|g| self.prepare(&req, g))
            .and_then(|mut a| match a.draw(0.0) {
                Ok(_) => Ok(a),
                Err(e) => {
                    self.retire(a);
                    Err(e)
                }
            });
        match prepared {
            Ok(mut anim) => {
                anim.host.show();
                anim.start = Instant::now();
                self.active.push(anim);
            }
            Err(e) => failed(req.hwnd, req.kind, &e),
        }
    }

    fn step(&mut self) {
        let now = Instant::now();
        let mut drew = false;
        for a in &mut self.active {
            drew |= a.tick(now);
        }
        self.pace(drew);
        let mut i = 0;
        while i < self.active.len() {
            if matches!(self.active[i].phase, Phase::Done) {
                let a = self.active.remove(i);
                self.report(a);
            } else {
                i += 1;
            }
        }
    }
}

fn pump() -> bool {
    let mut msg = MSG::default();
    unsafe {
        while PeekMessageW(&mut msg, None, 0, 0, PM_REMOVE).as_bool() {
            if msg.message == WM_QUIT {
                return false;
            }
            if !msg.hwnd.is_invalid() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        }
    }
    true
}

fn thread_main(rx: Receiver<Request>, ready: Sender<u32>) {
    unsafe {
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        // Make sure this thread has a message queue before anyone posts to it.
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
    }
    register_classes();
    let _ = ready.send(unsafe { GetCurrentThreadId() });
    let mut engine = Engine {
        style: HostStyle::from_env(),
        idle: Vec::new(),
        active: Vec::new(),
        last_frame: Instant::now(),
    };
    loop {
        if engine.active.is_empty() {
            // Idle: sleep until a request (or a window message) arrives.
            let mut msg = MSG::default();
            let r = unsafe { GetMessageW(&mut msg, None, 0, 0) };
            if r.0 <= 0 {
                break;
            }
            if !msg.hwnd.is_invalid() {
                unsafe {
                    let _ = TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
        }
        if !pump() {
            break;
        }
        while let Ok(req) = rx.try_recv() {
            engine.start(req);
        }
        if !engine.active.is_empty() {
            engine.step();
        }
    }
    for h in engine.idle.drain(..) {
        h.destroy();
    }
}

// ---- screen capture and the host probe (selftest) ------------------------------

/// The screen inside `r` as top-down BGRA rows (what the user sees, DWM
/// composition included).
pub fn capture(r: RECT) -> Option<Vec<u8>> {
    let (w, h) = (r.right - r.left, r.bottom - r.top);
    if w <= 0 || h <= 0 || w > 16384 || h > 16384 {
        return None;
    }
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return None;
        }
        let mem = CreateCompatibleDC(Some(screen));
        let bmp = CreateCompatibleBitmap(screen, w, h);
        let old = SelectObject(mem, bmp.into());
        let blt = BitBlt(
            mem,
            0,
            0,
            w,
            h,
            Some(screen),
            r.left,
            r.top,
            SRCCOPY | CAPTUREBLT,
        );
        SelectObject(mem, old);
        let mut bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h,
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut buf = vec![0u8; (w * h * 4) as usize];
        let rows = GetDIBits(
            screen,
            bmp,
            0,
            h as u32,
            Some(buf.as_mut_ptr() as *mut c_void),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        let _ = DeleteObject(bmp.into());
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        (blt.is_ok() && rows == h).then_some(buf)
    }
}

fn pump_for(d: Duration) {
    let end = Instant::now() + d;
    loop {
        pump();
        if Instant::now() >= end {
            break;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
}

fn close(a: [u8; 3], b: [u8; 3], tol: u8) -> bool {
    a.iter().zip(b.iter()).all(|(x, y)| x.abs_diff(*y) <= tol)
}

fn px(buf: &[u8], w: i32, x: i32, y: i32) -> [u8; 3] {
    let i = ((y * w + x) * 4) as usize;
    [buf[i], buf[i + 1], buf[i + 2]]
}

/// One host candidate, probed.
pub struct Probe {
    pub style: HostStyle,
    pub thumbnail_visible: bool,
    pub transparent_elsewhere: bool,
    /// The mouse goes through the host to the window below it.
    pub click_through: bool,
    pub detail: Value,
}

/// The window the mouse would reach at `pt`, asked from another thread:
/// WindowFromPoint sends WM_NCHITTEST (and honours HTTRANSPARENT) only for
/// windows of the calling thread, so this is Windows' own hit test, as a click
/// from the person gets it. Keeps this thread's messages flowing meanwhile.
fn window_under(pt: POINT) -> Option<isize> {
    let (tx, rx) = mpsc::channel();
    std::thread::Builder::new()
        .name("genie-hittest".into())
        .spawn(move || {
            let h = unsafe { WindowFromPoint(pt) };
            let _ = tx.send(h.0 as isize);
        })
        .ok()?;
    let end = Instant::now() + Duration::from_secs(2);
    loop {
        pump();
        match rx.try_recv() {
            Ok(h) => return Some(h),
            Err(TryRecvError::Disconnected) => return None,
            Err(TryRecvError::Empty) if Instant::now() >= end => return None,
            Err(TryRecvError::Empty) => std::thread::sleep(Duration::from_millis(5)),
        }
    }
}

/// For every host candidate: shows three 1:1 strips of `source` over `area` (a
/// part of the screen the source does not cover, with a solid backdrop window
/// under it), captures the screen, and checks that the strips show the source's
/// pixels and everything else shows the backdrop. The source must be visible and
/// unobscured, because its on-screen pixels are the reference.
pub fn probe(source: i64, area: RECT) -> Result<Vec<Probe>, String> {
    unsafe {
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    register_classes();
    let src = hwnd_from_i64(source);
    let geom = Geom::live(src).ok_or("the source window is not visible")?;
    let (fw, fh) = (
        geom.frame.right - geom.frame.left,
        geom.frame.bottom - geom.frame.top,
    );
    let (aw, ah) = (area.right - area.left, area.bottom - area.top);
    if fw < 120 || fh < 120 || aw < 300 || ah < 240 {
        return Err(format!(
            "too small to probe: source {fw}x{fh}, area {aw}x{ah}"
        ));
    }
    let reference = capture(geom.frame).ok_or("could not capture the source window")?;

    // Three strips, 1:1, 12 px in from the frame's edges (away from rounded corners).
    let sw = (fw - 24).min(aw - 100).min(240);
    let sh = 48;
    let rows: Vec<(i32, i32)> = (0..3)
        .map(|i| (12, 12 + i * ((fh - 24 - sh) / 2)))
        .collect();
    let dests: Vec<RECT> = (0..3)
        .map(|i| RECT {
            left: 20,
            top: 20 + i * 70,
            right: 20 + sw,
            bottom: 20 + i * 70 + sh,
        })
        .collect();

    let backdrop = unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        CreateWindowExW(
            WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            BACKDROP_CLASS,
            w!("YourMac Genie probe"),
            WS_POPUP,
            area.left,
            area.top,
            aw,
            ah,
            None,
            None,
            Some(hinst.into()),
            None,
        )
    }
    .map_err(|e| format!("could not create the backdrop: {e}"))?;
    unsafe {
        let _ = ShowWindow(backdrop, SW_SHOWNOACTIVATE);
        let _ = UpdateWindow(backdrop);
    }
    pump_for(Duration::from_millis(250));

    let mut out = Vec::new();
    for style in HostStyle::ALL {
        let result = (|| -> Result<Probe, String> {
            let mut host = Host::create(style)?;
            host.place(area);
            let thumbs = match Thumbs::register(host.hwnd, src, dests.len()) {
                Ok(t) => t,
                Err(e) => {
                    host.destroy();
                    return Err(e);
                }
            };
            let full = thumbs.source_size().unwrap_or(SIZE { cx: 0, cy: 0 });
            let map = SrcMap::new(fw, fh, geom.insets, full);
            let mut update_error = None;
            for (i, id) in thumbs.0.iter().enumerate() {
                let (sx, sy) = rows[i];
                let s = map.rect(&Rect::new(
                    f64::from(sx),
                    f64::from(sy),
                    f64::from(sw),
                    f64::from(sh),
                ));
                if let Err(e) = update_thumb(*id, s, dests[i], 255, true) {
                    update_error = Some(e);
                }
            }
            host.show();
            pump_for(Duration::from_millis(300));
            let shot = capture(area);
            // A point of the host away from the strips, over the backdrop.
            let under = window_under(POINT {
                x: area.right - 24,
                y: area.bottom - 24,
            });
            let click_through = under.is_some_and(|h| h != host.hwnd.0 as isize);
            let under_is_backdrop = under == Some(backdrop.0 as isize);
            host.hide();
            drop(thumbs);
            host.destroy();
            pump_for(Duration::from_millis(80));
            let shot = shot.ok_or("could not capture the screen")?;

            // Strips: compare with the source's own pixels, every other pixel.
            let (mut hit, mut total) = (0u32, 0u32);
            for (i, d) in dests.iter().enumerate() {
                let (sx, sy) = rows[i];
                for y in (d.top + 2..d.bottom - 2).step_by(2) {
                    for x in (d.left + 2..d.right - 2).step_by(2) {
                        let want = px(&reference, fw, sx + x - d.left, sy + y - d.top);
                        total += 1;
                        if close(px(&shot, aw, x, y), want, 40) {
                            hit += 1;
                        }
                    }
                }
            }
            // Elsewhere: the backdrop colour, at least 4 px away from any strip.
            let bg = [0x60, 0xA0, 0x20]; // BGR of BACKDROP
            let near = |x: i32, y: i32| {
                dests.iter().any(|d| {
                    x >= d.left - 4 && x < d.right + 4 && y >= d.top - 4 && y < d.bottom + 4
                })
            };
            let (mut clear, mut others) = (0u32, 0u32);
            let mut seen = std::collections::BTreeMap::<String, u32>::new();
            for y in (4..ah - 4).step_by(3) {
                for x in (4..aw - 4).step_by(3) {
                    if near(x, y) {
                        continue;
                    }
                    others += 1;
                    let p = px(&shot, aw, x, y);
                    if close(p, bg, 24) {
                        clear += 1;
                    } else if seen.len() < 4 || seen.contains_key(&hex(p)) {
                        *seen.entry(hex(p)).or_default() += 1;
                    }
                }
            }
            let strip_ratio = f64::from(hit) / f64::from(total.max(1));
            let clear_ratio = f64::from(clear) / f64::from(others.max(1));
            Ok(Probe {
                style,
                thumbnail_visible: strip_ratio >= 0.8,
                transparent_elsewhere: clear_ratio >= 0.95,
                click_through,
                detail: json!({
                    "candidate": style.number(),
                    "name": style.name(),
                    "clickThrough": click_through,
                    "clickThroughExpected": style.click_through(),
                    "windowUnderIsBackdrop": under_is_backdrop,
                    "stripMatch": (strip_ratio * 1000.0).round() / 1000.0,
                    "backdropMatch": (clear_ratio * 1000.0).round() / 1000.0,
                    "otherColours": seen,
                    "thumbnailSourceSize": [full.cx, full.cy],
                    "updateError": update_error,
                }),
            })
        })();
        out.push(result.unwrap_or_else(|e| Probe {
            style,
            thumbnail_visible: false,
            transparent_elsewhere: false,
            click_through: false,
            detail: json!({ "candidate": style.number(), "name": style.name(), "error": e }),
        }));
    }
    unsafe {
        let _ = DestroyWindow(backdrop);
    }
    pump_for(Duration::from_millis(50));
    Ok(out)
}

fn hex(p: [u8; 3]) -> String {
    format!("#{:02x}{:02x}{:02x}", p[2], p[1], p[0])
}
