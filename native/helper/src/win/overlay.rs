//! Mac-style traffic lights over real Windows app windows, and the thread that
//! also keeps the DWM corners and borders of chrome.rs applied.
//!
//! One layered, per-pixel-alpha window per app window (WS_EX_LAYERED |
//! WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE, never owned by the app window: an owner
//! link across processes joins the two threads' input queues, so a hung app
//! could freeze YourMac and the reverse). Each overlay sits directly above its
//! app window, over the app's own caption buttons (they stay at the top right:
//! only code inside each app could make room on the left), and paints a patch
//! in the sampled title-bar colour with three anti-aliased circles on it.
//! Clicks post the same WM_SYSCOMMAND the real buttons send (red SC_CLOSE,
//! yellow SC_MINIMIZE, so Phase 2's Genie plays for it as for any outside
//! minimize, green SC_MAXIMIZE / SC_RESTORE).
//!
//! The buttons are found locale-independently: WM_NCHITTEST probes
//! (SendMessageTimeoutW, SMTO_ABORTIFHUNG | SMTO_BLOCK, 50 ms, at most 80
//! messages) for Chromium, Electron and Office; File Explorer through its
//! TITLE_BAR_SCAFFOLDING_WINDOW_CLASS child; classic windows through
//! DWMWA_CAPTION_BUTTON_BOUNDS (what DWM draws), then WM_GETTITLEBARINFOEX, then the probe.
//!
//! Threading: everything here runs on ONE dedicated "lights" thread with its own
//! message loop, its own WinEvent hooks and timers. The server thread only sends
//! commands through a channel; configure and status are answered from this
//! thread, so a slow app never holds up the AppBar or menu-bar work. Win32
//! callbacks (WinEvents, window procedures) only queue events; the loop handles
//! them one at a time (same re-entrancy rule as win/mod.rs).
//!
//! Exit paths: `stop_all` (called by restore_all: shell.restore, the emergency
//! exit, stdin closed, shutdown, sign-out) destroys every overlay and resets the
//! DWM attributes of every window touched. Overlays are windows of the helper,
//! so a crash takes them with it; the DWM attributes stay on the touched windows
//! until each closes (see chrome.rs).

use super::util::*;
use super::{chrome, emit, genie, tracker};
use crate::protocol;
use crate::traffic::{self as tl, ChromeConfig, IRect};
use serde_json::{json, Value};
use std::cell::{Cell, RefCell};
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use windows::core::{w, BOOL, PCWSTR};
use windows::Win32::Foundation::{
    CloseHandle, COLORREF, HANDLE, HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM,
};
use windows::Win32::Graphics::Dwm::{
    DwmGetWindowAttribute, DwmSetWindowAttribute, DWMWA_CAPTION_BUTTON_BOUNDS,
    DWMWA_EXCLUDED_FROM_PEEK, DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_WINDOW_CORNER_PREFERENCE,
    DWMWCP_DONOTROUND,
};
use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject,
    GetDC, GetDIBits, MonitorFromWindow, ReleaseDC, SelectObject, AC_SRC_ALPHA, AC_SRC_OVER,
    BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, DIB_RGB_COLORS, HBITMAP, HDC, HGDIOBJ,
    MONITOR_DEFAULTTONEAREST, SRCCOPY,
};
use windows::Win32::Security::{
    GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TokenIntegrityLevel,
    TOKEN_MANDATORY_LABEL, TOKEN_QUERY,
};
use windows::Win32::Storage::Packaging::Appx::GetPackageFullName;
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};
use windows::Win32::System::Threading::{
    GetCurrentProcess, GetCurrentThreadId, OpenProcess, OpenProcessToken,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{
    SetWinEventHook, UnhookWinEvent, HCF_HIGHCONTRASTON, HIGHCONTRASTW, HWINEVENTHOOK,
};
use windows::Win32::UI::HiDpi::{
    LogicalToPhysicalPointForPerMonitorDPI, PhysicalToLogicalPointForPerMonitorDPI,
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetKeyState, IsWindowEnabled, ReleaseCapture, SetCapture, TrackMouseEvent, TME_LEAVE,
    TRACKMOUSEEVENT, VK_MENU,
};
use windows::Win32::UI::Shell::{
    SHQueryUserNotificationState, QUNS_BUSY, QUNS_PRESENTATION_MODE, QUNS_RUNNING_D3D_FULL_SCREEN,
};
use windows::Win32::UI::WindowsAndMessaging::*;

/// Only under UI::Controls in the crate (spec B).
const WM_MOUSELEAVE: u32 = 0x02A3;
/// A command is waiting in the channel (thread message).
const WM_LIGHTS_CMD: u32 = WM_APP + 0x51;
/// Queued events are waiting (posted to the control window).
const WM_LIGHTS_EVENTS: u32 = WM_APP + 0x52;
const TIMER_AUDIT: usize = 1;
const TIMER_SCHED: usize = 2;
const AUDIT_MS: u32 = 2000;
/// Full pass over all windows every this many audits (10 s).
const RECONCILE_EVERY: u32 = 5;
/// Per WM_NCHITTEST / WM_GETTITLEBARINFOEX.
const SEND_TIMEOUT_MS: u32 = 50;
const OVERLAY_CLASS: PCWSTR = w!("YourMacLights");
const CTL_CLASS: PCWSTR = w!("YourMacLightsControl");
/// The class of File Explorer's title-bar child that answers the hit test.
const EXPLORER_TITLE_BAR: &str = "TITLE_BAR_SCAFFOLDING_WINDOW_CLASS";

// ---- the public side (called from the server thread) ---------------------------

/// When an overlay is re-checked after its window was activated or moved by
/// YourMac (ms): soon for the common case, later for slow raises and for the
/// end of a Genie restore.
const CHECK_AFTER_MS: [u64; 5] = [0, 60, 250, 600, 1200];

enum Cmd {
    Configure {
        id: Option<u64>,
        cfg: ChromeConfig,
        excluded: Vec<u32>,
    },
    Excluded(Vec<u32>),
    Status {
        id: u64,
    },
    Off {
        done: Sender<()>,
    },
    /// YourMac itself acted on this window: re-check its overlay soon.
    Nudge(isize),
}

struct Handle {
    tx: Sender<Cmd>,
    thread: u32,
}

static ENGINE: OnceLock<Result<Handle, String>> = OnceLock::new();

fn start_thread() -> Result<Handle, String> {
    let (tx, rx) = mpsc::channel::<Cmd>();
    let (ready_tx, ready_rx) = mpsc::channel::<u32>();
    std::thread::Builder::new()
        .name("lights".into())
        .spawn(move || thread_main(rx, ready_tx))
        .map_err(|e| format!("could not start the window-buttons thread: {e}"))?;
    let thread = ready_rx
        .recv_timeout(Duration::from_secs(5))
        .map_err(|_| "the window-buttons thread did not start".to_string())?;
    Ok(Handle { tx, thread })
}

fn send(cmd: Cmd) -> Result<(), String> {
    let h = ENGINE
        .get_or_init(start_thread)
        .as_ref()
        .map_err(Clone::clone)?;
    h.tx.send(cmd)
        .map_err(|_| "the window-buttons thread has stopped".to_string())?;
    unsafe {
        let _ = PostThreadMessageW(h.thread, WM_LIGHTS_CMD, WPARAM(0), LPARAM(0));
    }
    Ok(())
}

fn running() -> bool {
    matches!(ENGINE.get(), Some(Ok(_)))
}

/// chrome.configure. Validates the arguments here; the lights thread answers.
pub fn configure(id: u64, args: &Value, excluded: &[u32]) -> Result<Option<Value>, String> {
    let cfg = ChromeConfig::from_args(args)?;
    if !cfg.any() && !running() {
        // Nothing on and nothing to undo: no need for the thread.
        return Ok(Some(json!({ "ok": true, "overlays": 0 })));
    }
    send(Cmd::Configure {
        id: Some(id),
        cfg,
        excluded: excluded.to_vec(),
    })?;
    Ok(None)
}

/// chrome.status.
pub fn status(id: u64) -> Result<Option<Value>, String> {
    if !running() {
        return Ok(Some(json!({
            "overlays": [],
            "skipped": [],
            "borders": chrome::status(),
            "config": { "trafficLights": false, "border": "default", "appearance": "light" },
        })));
    }
    send(Cmd::Status { id })?;
    Ok(None)
}

/// YourMac's own processes changed (hello): never decorate their windows.
pub fn set_excluded(excluded: &[u32]) {
    if running() {
        let _ = send(Cmd::Excluded(excluded.to_vec()));
    }
}

/// The helper itself focused, restored, zoomed, moved or minimized this window.
/// The WinEvents for such changes can be attributed to the helper's own thread,
/// or arrive before the window is raised, so the lights thread re-checks the
/// overlay's position and z-order a few times over the next second.
pub fn nudge(hwnd: isize) {
    if running() {
        let _ = send(Cmd::Nudge(hwnd));
    }
}

/// Every exit path: destroy the overlays and reset every DWM attribute set.
/// Waits up to a second for the lights thread, then resets the DWM attributes
/// from the calling thread too (idempotent), so a stuck thread cannot leave them.
pub fn stop_all() {
    if running() {
        let (tx, rx) = mpsc::channel();
        if send(Cmd::Off { done: tx }).is_ok() {
            let _ = rx.recv_timeout(Duration::from_millis(1000));
        }
    }
    chrome::reset_all();
}

// ---- events from Win32 callbacks ----------------------------------------------------

enum Ev {
    Win { event: u32, hwnd: isize },
    Reorder,
    Mouse { ov: isize, msg: u32, x: i32, y: i32 },
    Timer(usize),
    Setting,
    Display,
}

thread_local! {
    static EVENTS: RefCell<VecDeque<Ev>> = const { RefCell::new(VecDeque::new()) };
    static ENG: RefCell<Option<Engine>> = const { RefCell::new(None) };
    static CTL: Cell<isize> = const { Cell::new(0) };
    static WAKE_PENDING: Cell<bool> = const { Cell::new(false) };
}

fn push(ev: Ev) {
    EVENTS.with(|q| {
        let mut q = q.borrow_mut();
        // Coalesce bursts (drags send a location change per frame).
        let dup = match (&ev, q.back()) {
            (Ev::Reorder, Some(Ev::Reorder)) => true,
            (Ev::Win { event: a, hwnd: h }, Some(Ev::Win { event: b, hwnd: g })) => {
                a == b && h == g && *a == EVENT_OBJECT_LOCATIONCHANGE
            }
            _ => false,
        };
        if !dup {
            q.push_back(ev);
        }
    });
    // Make GetMessageW return: WinEvent callbacks run inside it without a message.
    if !WAKE_PENDING.with(|p| p.replace(true)) {
        let ctl = CTL.with(Cell::get);
        if ctl != 0 {
            unsafe {
                let _ = PostMessageW(
                    Some(HWND(ctl as *mut c_void)),
                    WM_LIGHTS_EVENTS,
                    WPARAM(0),
                    LPARAM(0),
                );
            }
        }
    }
}

unsafe extern "system" fn on_win_event(
    _: HWINEVENTHOOK,
    event: u32,
    h: HWND,
    id_object: i32,
    id_child: i32,
    _: u32,
    _: u32,
) {
    if h.is_invalid() {
        return;
    }
    if event == EVENT_OBJECT_REORDER {
        // Top-level z-order changes are reported on the desktop window.
        if h == unsafe { GetDesktopWindow() } {
            push(Ev::Reorder);
        }
        return;
    }
    if id_object != OBJID_WINDOW.0 || id_child != CHILDID_SELF as i32 {
        return;
    }
    if event != EVENT_OBJECT_DESTROY && is_own_window(h) {
        // The overlays, the Genie host and the AppBars: never decorated, and
        // their own show/hide/move must not feed back into the engine.
        return;
    }
    if event != EVENT_OBJECT_DESTROY && event != EVENT_SYSTEM_FOREGROUND {
        // Only top-level windows matter; a destroyed window can no longer be asked.
        if unsafe { GetAncestor(h, GA_ROOT) } != h {
            return;
        }
    }
    push(Ev::Win {
        event,
        hwnd: h.0 as isize,
    });
}

fn is_own_window(h: HWND) -> bool {
    let mut pid = 0u32;
    unsafe { GetWindowThreadProcessId(h, Some(&mut pid)) };
    pid != 0 && pid == std::process::id()
}

fn lparam_xy(lp: LPARAM) -> (i32, i32) {
    (
        (lp.0 & 0xFFFF) as u16 as i16 as i32,
        ((lp.0 >> 16) & 0xFFFF) as u16 as i16 as i32,
    )
}

unsafe extern "system" fn overlay_proc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_MOUSEACTIVATE => LRESULT(MA_NOACTIVATE as isize),
        WM_NCHITTEST => LRESULT(HTCLIENT as isize),
        // The overlay is placed by the lights thread; never take the suggestion.
        WM_DPICHANGED => LRESULT(0),
        WM_MOUSEMOVE | WM_LBUTTONDOWN | WM_LBUTTONUP | WM_LBUTTONDBLCLK | WM_MOUSELEAVE
        | WM_CAPTURECHANGED => {
            let (x, y) = lparam_xy(lp);
            push(Ev::Mouse {
                ov: h.0 as isize,
                msg,
                x,
                y,
            });
            LRESULT(0)
        }
        // Right clicks on the patch do nothing (they were Windows' buttons).
        WM_RBUTTONDOWN | WM_RBUTTONUP => LRESULT(0),
        _ => unsafe { DefWindowProcW(h, msg, wp, lp) },
    }
}

unsafe extern "system" fn ctl_proc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_LIGHTS_EVENTS => {
            WAKE_PENDING.with(|p| p.set(false));
            LRESULT(0)
        }
        WM_TIMER => {
            push(Ev::Timer(wp.0));
            LRESULT(0)
        }
        WM_SETTINGCHANGE | WM_DWMCOLORIZATIONCOLORCHANGED | WM_THEMECHANGED => {
            push(Ev::Setting);
            LRESULT(0)
        }
        WM_DISPLAYCHANGE => {
            push(Ev::Display);
            LRESULT(0)
        }
        _ => unsafe { DefWindowProcW(h, msg, wp, lp) },
    }
}

fn register_classes() {
    static ONCE: OnceLock<()> = OnceLock::new();
    ONCE.get_or_init(|| unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        let cursor = LoadCursorW(None, IDC_ARROW).unwrap_or_default();
        let ov = WNDCLASSW {
            style: CS_DBLCLKS,
            lpfnWndProc: Some(overlay_proc),
            hInstance: hinst.into(),
            hCursor: cursor,
            lpszClassName: OVERLAY_CLASS,
            ..Default::default()
        };
        RegisterClassW(&ov);
        let ctl = WNDCLASSW {
            lpfnWndProc: Some(ctl_proc),
            hInstance: hinst.into(),
            lpszClassName: CTL_CLASS,
            ..Default::default()
        };
        RegisterClassW(&ctl);
    });
}

// ---- small Win32 helpers -------------------------------------------------------------

fn key(h: HWND) -> isize {
    h.0 as isize
}

fn hwnd(k: isize) -> HWND {
    HWND(k as *mut c_void)
}

fn irect(r: RECT) -> IRect {
    IRect::new(r.left, r.top, r.right, r.bottom)
}

fn win_rect(r: &IRect) -> RECT {
    RECT {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
    }
}

fn rect_value(r: &IRect) -> Value {
    json!({ "x": r.left, "y": r.top, "w": r.w(), "h": r.h() })
}

fn style_of(h: HWND) -> u32 {
    unsafe { GetWindowLongPtrW(h, GWL_STYLE) as u32 }
}

fn ex_style_of(h: HWND) -> u32 {
    unsafe { GetWindowLongPtrW(h, GWL_EXSTYLE) as u32 }
}

fn prev_window(h: HWND) -> Option<HWND> {
    unsafe { GetWindow(h, GW_HWNDPREV) }
        .ok()
        .filter(|w| !w.is_invalid())
}

/// Whether the app's own close button works: not with the CS_NOCLOSE class
/// style, and, for windows with Windows' own caption, not when the window
/// manager reports it unavailable (GetTitleBarInfo asks win32k, not the app,
/// so a hung app cannot hold it up). A close greyed only inside the system menu
/// is not seen: reading that would need GetSystemMenu, which gives the app's
/// window its own copy of the menu.
fn close_available(h: HWND, classic: bool) -> bool {
    if unsafe { GetClassLongW(h, GCL_STYLE) } & CS_NOCLOSE.0 != 0 {
        return false;
    }
    if !classic {
        return true;
    }
    let mut ti = TITLEBARINFO {
        cbSize: std::mem::size_of::<TITLEBARINFO>() as u32,
        ..Default::default()
    };
    match unsafe { GetTitleBarInfo(h, &mut ti) } {
        // rgstate[5] is the close button.
        Ok(()) => ti.rgstate[5] & tl::STATE_SYSTEM_UNAVAILABLE == 0,
        Err(_) => true,
    }
}

/// What a click on the caption buttons of a window disabled by its modal
/// dialog does in Windows: nothing to the window, but the dialog (the enabled
/// pop-up it owns) comes forward and flashes.
fn bring_modal_forward(target: HWND) {
    let popup = unsafe { GetWindow(target, GW_ENABLEDPOPUP) }
        .ok()
        .filter(|p| !p.is_invalid() && *p != target);
    let Some(p) = popup else { return };
    unsafe {
        // Allowed: the click on the overlay was this process's input.
        let _ = SetForegroundWindow(p);
        let fi = FLASHWINFO {
            cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
            hwnd: p,
            dwFlags: FLASHW_CAPTION,
            uCount: 2,
            dwTimeout: 0,
        };
        let _ = FlashWindowEx(&fi);
    }
}

/// Copies a screen rectangle as top-down BGRA rows, without CAPTUREBLT: with
/// it, Windows hides a software-drawn pointer (a large or coloured
/// accessibility pointer, some drivers) for the copy, so the pointer would
/// blink at every sample. The strip is checked to show the target itself
/// (WindowFromPoint), so windows layered over it need not be in the copy.
fn capture_plain(r: &IRect) -> Option<Vec<u8>> {
    let (w, h) = (r.w(), r.h());
    if w <= 0 || h <= 0 || w > 4096 || h > 4096 {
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
        let blt = BitBlt(mem, 0, 0, w, h, Some(screen), r.left, r.top, SRCCOPY);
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

fn set_dwm_u32(h: HWND, attr: windows::Win32::Graphics::Dwm::DWMWINDOWATTRIBUTE, v: u32) {
    unsafe {
        let _ = DwmSetWindowAttribute(h, attr, &v as *const u32 as *const c_void, 4);
    }
}

/// The DPI of the monitor the window is on: the physical size its caption
/// buttons have on screen, whatever the app's own DPI awareness.
fn monitor_of(h: HWND) -> Monitor {
    monitor_info(unsafe { MonitorFromWindow(h, MONITOR_DEFAULTTONEAREST) })
}

fn windows_build() -> u32 {
    let mut buf = [0u16; 32];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(
            HKEY_LOCAL_MACHINE,
            w!("SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion"),
            w!("CurrentBuildNumber"),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr() as *mut c_void),
            Some(&mut len),
        )
    };
    if r.0 != 0 {
        return 0;
    }
    let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..n])
        .trim()
        .parse()
        .unwrap_or(0)
}

fn high_contrast() -> bool {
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
        && hc.dwFlags.0 & HCF_HIGHCONTRASTON.0 != 0
}

fn screen_reader() -> bool {
    let mut on = BOOL(0);
    unsafe {
        SystemParametersInfoW(
            SPI_GETSCREENREADER,
            0,
            Some(&mut on as *mut BOOL as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .is_ok()
        && on.as_bool()
}

/// Something full screen (a D3D game, a presentation, "busy" mode): hide all.
fn notification_busy() -> bool {
    match unsafe { SHQueryUserNotificationState() } {
        Ok(s) => s == QUNS_BUSY || s == QUNS_RUNNING_D3D_FULL_SCREEN || s == QUNS_PRESENTATION_MODE,
        Err(_) => false,
    }
}

/// The mandatory integrity level (the last sub-authority of the label SID).
fn integrity(process: HANDLE) -> Option<u32> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(process, TOKEN_QUERY, &mut token).ok()?;
        let mut len = 0u32;
        let _ = GetTokenInformation(token, TokenIntegrityLevel, None, 0, &mut len);
        let words = (len as usize).div_ceil(8).max(4);
        let mut buf = vec![0u64; words];
        let r = GetTokenInformation(
            token,
            TokenIntegrityLevel,
            Some(buf.as_mut_ptr() as *mut c_void),
            (words * 8) as u32,
            &mut len,
        );
        let _ = CloseHandle(token);
        r.ok()?;
        let label = &*(buf.as_ptr() as *const TOKEN_MANDATORY_LABEL);
        let sid = label.Label.Sid;
        if sid.is_invalid() {
            return None;
        }
        let count = *GetSidSubAuthorityCount(sid);
        if count == 0 {
            return None;
        }
        Some(*GetSidSubAuthority(sid, u32::from(count) - 1))
    }
}

#[derive(Clone, Debug, Default)]
struct Facts {
    exe: String,
    elevated: bool,
    packaged: bool,
}

fn process_facts(pid: u32, own_il: Option<u32>) -> Facts {
    let exe = exe_path(pid)
        .map(|p| p.rsplit('\\').next().unwrap_or("").to_lowercase())
        .unwrap_or_default();
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) else {
            // Cannot even be queried: treat as more privileged, leave it alone.
            return Facts {
                exe,
                elevated: true,
                packaged: false,
            };
        };
        let il = integrity(h);
        let mut len = 0u32;
        // ERROR_INSUFFICIENT_BUFFER (122): it has a package; 15700: it has none.
        let pkg = GetPackageFullName(h, &mut len, None);
        let _ = CloseHandle(h);
        let elevated = match (il, own_il) {
            (Some(t), Some(o)) => t > o,
            (None, _) => true,
            (Some(_), None) => false,
        };
        Facts {
            exe,
            elevated,
            packaged: pkg.0 == 122 || pkg.0 == 0,
        }
    }
}

// ---- finding the caption buttons --------------------------------------------------------

struct Found {
    rects: tl::ButtonRects,
    method: &'static str,
    max_enabled: bool,
    messages: usize,
}

fn make_lparam(x: i32, y: i32) -> LPARAM {
    LPARAM(((y as i16 as u16 as u32) << 16 | (x as i16 as u16 as u32)) as i32 as isize)
}

/// WM_NCHITTEST to `dest` at a physical point (converted to the app's logical
/// coordinates when it is not per-monitor DPI aware).
fn hit_test(root: HWND, dest: HWND, x: i32, y: i32) -> Option<u32> {
    let mut pt = POINT { x, y };
    unsafe {
        let _ = PhysicalToLogicalPointForPerMonitorDPI(Some(root), &mut pt);
        let mut result = 0usize;
        let r = SendMessageTimeoutW(
            dest,
            WM_NCHITTEST,
            WPARAM(0),
            make_lparam(pt.x, pt.y),
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            SEND_TIMEOUT_MS,
            Some(&mut result),
        );
        if r.0 == 0 {
            return None;
        }
        let code = result as isize;
        Some(if code < 0 { 0 } else { code as u32 })
    }
}

fn probe_by_hit_test(root: HWND, dest: HWND, frame: &IRect, scale: f64) -> Result<Found, String> {
    let mut hit = |x: i32, y: i32| hit_test(root, dest, x, y);
    let (rects, messages) = tl::probe_hit_test(frame, scale, tl::PROBE_BUDGET, &mut hit)?;
    Ok(Found {
        rects,
        method: "hitTest",
        max_enabled: true,
        messages,
    })
}

fn probe_titlebar_info(h: HWND, frame: &IRect, scale: f64) -> Result<Found, String> {
    let mut ti = TITLEBARINFOEX {
        cbSize: std::mem::size_of::<TITLEBARINFOEX>() as u32,
        ..Default::default()
    };
    let mut result = 0usize;
    let r = unsafe {
        SendMessageTimeoutW(
            h,
            WM_GETTITLEBARINFOEX,
            WPARAM(0),
            LPARAM(&mut ti as *mut TITLEBARINFOEX as isize),
            SMTO_ABORTIFHUNG | SMTO_BLOCK,
            SEND_TIMEOUT_MS * 2,
            Some(&mut result),
        )
    };
    if r.0 == 0 {
        return Err("WM_GETTITLEBARINFOEX got no answer".into());
    }
    let mut rects = [IRect::default(); 6];
    for (i, r) in ti.rgrect.iter().enumerate() {
        let mut a = POINT {
            x: r.left,
            y: r.top,
        };
        let mut b = POINT {
            x: r.right,
            y: r.bottom,
        };
        unsafe {
            let _ = LogicalToPhysicalPointForPerMonitorDPI(Some(h), &mut a);
            let _ = LogicalToPhysicalPointForPerMonitorDPI(Some(h), &mut b);
        }
        rects[i] = IRect::new(a.x, a.y, b.x, b.y);
    }
    let (rects, max_enabled) = tl::from_titlebar_info(&rects, &ti.rgstate, frame, scale)?;
    Ok(Found {
        rects,
        method: "titleBarInfo",
        max_enabled,
        messages: 1,
    })
}

fn probe_dwm_bounds(h: HWND, frame: &IRect, scale: f64, trim_dip: f64) -> Result<Found, String> {
    let mut r = RECT::default();
    unsafe {
        DwmGetWindowAttribute(
            h,
            DWMWA_CAPTION_BUTTON_BOUNDS,
            &mut r as *mut RECT as *mut c_void,
            std::mem::size_of::<RECT>() as u32,
        )
    }
    .map_err(|e| format!("DWMWA_CAPTION_BUTTON_BOUNDS: {e}"))?;
    let mut outer = RECT::default();
    unsafe { GetWindowRect(h, &mut outer) }.map_err(|e| e.to_string())?;
    // Window-relative: make it screen coordinates.
    let b = IRect::new(r.left, r.top, r.right, r.bottom).offset(outer.left, outer.top);
    let rects = tl::from_dwm_bounds(&b, frame, scale, trim_dip)?;
    Ok(Found {
        rects,
        method: "dwmBounds",
        max_enabled: true,
        messages: 0,
    })
}

/// File Explorer's visible TITLE_BAR_SCAFFOLDING_WINDOW_CLASS child (walked with
/// GW_CHILD / GW_HWNDNEXT, as explorer-new-look does).
fn explorer_title_bar(root: HWND) -> Option<HWND> {
    unsafe {
        let mut c = GetWindow(root, GW_CHILD).ok()?;
        let mut guard = 0;
        while !c.is_invalid() && guard < 256 {
            if IsWindowVisible(c).as_bool() && class_name(c) == EXPLORER_TITLE_BAR {
                return Some(c);
            }
            c = GetWindow(c, GW_HWNDNEXT).unwrap_or_default();
            guard += 1;
        }
        None
    }
}

fn find_buttons(h: HWND, kind: tl::Kind, frame: &IRect, scale: f64) -> Result<Found, String> {
    let mut errors: Vec<String> = Vec::new();
    let mut attempt = |r: Result<Found, String>, what: &str| match r {
        Ok(f) => Some(f),
        Err(e) => {
            errors.push(format!("{what}: {e}"));
            None
        }
    };
    let found = match kind {
        tl::Kind::Chromium | tl::Kind::Office => {
            attempt(probe_by_hit_test(h, h, frame, scale), "hit test")
        }
        tl::Kind::Explorer => explorer_title_bar(h)
            .and_then(|c| {
                attempt(probe_by_hit_test(h, c, frame, scale), "title-bar child").map(|mut f| {
                    f.method = "explorerTitleBar";
                    f
                })
            })
            .or_else(|| attempt(probe_by_hit_test(h, h, frame, scale), "hit test"))
            .or_else(|| attempt(probe_dwm_bounds(h, frame, scale, 8.0), "DWM bounds")),
        // DWM draws a classic window's caption buttons, and on Windows 10/11 it draws
        // them wider than the old metrics that WM_NCHITTEST and WM_GETTITLEBARINFOEX
        // still report (Windows CI, classic Notepad: drawn minimize 745..793, hit
        // test 789..817). Clicks follow the drawn buttons, so the drawn bounds come
        // first. They hold three equal buttons only when a minimize or maximize box
        // exists; a close-only caption uses the title-bar info.
        tl::Kind::Classic => {
            let three = style_of(h) & (tl::WS_MINIMIZEBOX | tl::WS_MAXIMIZEBOX) != 0;
            (if three {
                attempt(probe_dwm_bounds(h, frame, scale, 0.0), "DWM bounds")
            } else {
                None
            })
            .or_else(|| attempt(probe_titlebar_info(h, frame, scale), "title-bar info"))
            .or_else(|| attempt(probe_by_hit_test(h, h, frame, scale), "hit test"))
        }
    };
    found.ok_or_else(|| errors.join("; "))
}

// ---- one overlay ---------------------------------------------------------------------------

struct Dib {
    dc: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    w: i32,
    h: i32,
}

impl Dib {
    fn new(w: i32, h: i32) -> Option<Dib> {
        unsafe {
            let screen = GetDC(None);
            let dc = CreateCompatibleDC(Some(screen));
            ReleaseDC(None, screen);
            if dc.is_invalid() {
                return None;
            }
            let bmi = BITMAPINFO {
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
            let mut bits: *mut c_void = std::ptr::null_mut();
            let Ok(bmp) = CreateDIBSection(Some(dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0)
            else {
                let _ = DeleteDC(dc);
                return None;
            };
            if bits.is_null() {
                let _ = DeleteObject(bmp.into());
                let _ = DeleteDC(dc);
                return None;
            }
            let old = SelectObject(dc, bmp.into());
            Some(Dib {
                dc,
                bmp,
                old,
                bits: bits as *mut u8,
                w,
                h,
            })
        }
    }
}

impl Drop for Dib {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            let _ = DeleteObject(self.bmp.into());
            let _ = DeleteDC(self.dc);
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
struct Hidden {
    minimized: bool,
    cloaked: bool,
    moving: bool,
    full_screen: bool,
    hung: bool,
    /// The last probe failed (a retry is scheduled).
    lost: bool,
}

impl Hidden {
    fn any(&self) -> bool {
        self.minimized || self.cloaked || self.moving || self.full_screen || self.hung || self.lost
    }
    fn reason(&self) -> Option<&'static str> {
        if self.minimized {
            Some("minimized")
        } else if self.cloaked {
            Some("cloaked")
        } else if self.moving {
            Some("moving")
        } else if self.full_screen {
            Some("fullScreen")
        } else if self.hung {
            Some("notResponding")
        } else if self.lost {
            Some("probing")
        } else {
            None
        }
    }
}

struct Overlay {
    target: HWND,
    ov: HWND,
    pid: u32,
    exe: String,
    class: String,
    kind: tl::Kind,
    method: &'static str,
    messages: usize,
    frame: IRect,
    rects: tl::ButtonRects,
    patch: IRect,
    layout: tl::Layout,
    scale: f64,
    dpi: u32,
    zoomed: bool,
    /// The buttons the window has (its styles, at creation and re-probe).
    enabled: [bool; 3],
    /// The buttons that worked when last painted (tl::live_enabled).
    live: [bool; 3],
    fill: Option<tl::Fill>,
    ui: tl::Interaction,
    tracking: bool,
    shown: bool,
    topmost: bool,
    hidden: Hidden,
    lost_tries: u8,
    dib: Option<Dib>,
}

impl Overlay {
    fn update_patch(&mut self) {
        self.patch = tl::patch_rect(&self.rects, &self.frame);
        self.layout = tl::layout(self.patch.w(), self.patch.h(), self.scale);
    }

    fn circle_screen(&self, b: tl::Button) -> IRect {
        self.layout
            .circle(b)
            .offset(self.patch.left, self.patch.top)
    }

    /// The buttons that work now: none while a modal dialog disables the
    /// window, no close when the app made it unavailable.
    fn live_enabled(&self) -> [bool; 3] {
        let window_enabled = unsafe { IsWindowEnabled(self.target).as_bool() };
        let classic = self.kind == tl::Kind::Classic;
        tl::live_enabled(
            self.enabled,
            window_enabled,
            close_available(self.target, classic),
        )
    }

    fn paint(&mut self, dark: bool, round: bool) {
        let (w, h) = (self.patch.w(), self.patch.h());
        if w <= 0 || h <= 0 || w > 2048 || h > 512 {
            return;
        }
        self.live = self.live_enabled();
        if self.dib.as_ref().is_none_or(|d| d.w != w || d.h != h) {
            self.dib = None;
            self.dib = Dib::new(w, h);
        }
        let Some(dib) = self.dib.as_ref() else { return };
        let look = tl::Look {
            active: unsafe { GetForegroundWindow() } == self.target,
            hover: self.ui.hover,
            pressed: self.ui.shown_pressed(&self.layout),
            alt: self.ui.alt,
            zoomed: self.zoomed,
            enabled: self.live,
            round_corner: round && !self.zoomed,
        };
        let fill = self
            .fill
            .clone()
            .unwrap_or(tl::Fill::Flat(tl::default_patch(dark)));
        let px = tl::render(w, h, self.scale, &fill, &look);
        unsafe {
            std::ptr::copy_nonoverlapping(px.as_ptr(), dib.bits, px.len());
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };
            let pos = POINT {
                x: self.patch.left,
                y: self.patch.top,
            };
            let size = SIZE { cx: w, cy: h };
            let src = POINT { x: 0, y: 0 };
            let _ = UpdateLayeredWindow(
                self.ov,
                None,
                Some(&pos),
                Some(&size),
                Some(dib.dc),
                Some(&src),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            );
        }
    }

    /// Puts the overlay directly above its target (spec B, option 2), moving and
    /// sizing it to the patch, and showing it when `show`.
    fn place(&mut self, show: bool) {
        let t_topmost = ex_style_of(self.target) & tl::WS_EX_TOPMOST != 0;
        unsafe {
            if t_topmost != self.topmost {
                let band = if t_topmost {
                    HWND_TOPMOST
                } else {
                    HWND_NOTOPMOST
                };
                let _ = SetWindowPos(
                    self.ov,
                    Some(band),
                    0,
                    0,
                    0,
                    0,
                    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
                );
                self.topmost = t_topmost;
            }
        }
        for attempt in 0..2 {
            let above = prev_window(self.target);
            let above_topmost = above.is_some_and(|a| ex_style_of(a) & tl::WS_EX_TOPMOST != 0);
            let decision = tl::z_after(above.map(key), key(self.ov), t_topmost, above_topmost);
            let mut flags = SWP_NOACTIVATE | SWP_NOOWNERZORDER;
            if show {
                flags |= SWP_SHOWWINDOW;
            }
            let after = match decision {
                tl::After::Keep => {
                    flags |= SWP_NOZORDER;
                    None
                }
                tl::After::Top => Some(HWND_TOP),
                tl::After::Below(a) => Some(hwnd(a)),
            };
            unsafe {
                let _ = SetWindowPos(
                    self.ov,
                    after,
                    self.patch.left,
                    self.patch.top,
                    self.patch.w(),
                    self.patch.h(),
                    flags,
                );
            }
            if decision == tl::After::Keep
                || prev_window(self.target) == Some(self.ov)
                || attempt == 1
            {
                break;
            }
        }
    }

    fn hide(&mut self) {
        if self.shown {
            unsafe {
                let _ = ShowWindow(self.ov, SW_HIDE);
            }
            self.shown = false;
        }
        if self.ui.pressed.is_some() {
            unsafe {
                let _ = ReleaseCapture();
            }
        }
        self.ui = tl::Interaction::default();
        self.tracking = false;
    }

    /// Reads the target's frame again. Returns (moved, resized).
    fn refresh_geometry(&mut self) -> (bool, bool) {
        let f = irect(frame_rect(self.target));
        let zoomed = unsafe { IsZoomed(self.target).as_bool() };
        let mon = monitor_of(self.target);
        let dpi = mon.dpi.max(96);
        if f == self.frame && zoomed == self.zoomed && dpi == self.dpi {
            return (false, false);
        }
        let same_size = f.w() == self.frame.w() && f.h() == self.frame.h();
        if same_size && zoomed == self.zoomed && dpi == self.dpi {
            let (dx, dy) = (f.left - self.frame.left, f.top - self.frame.top);
            self.rects = self.rects.offset(dx, dy);
            self.frame = f;
            self.patch = self.patch.offset(dx, dy);
            return (true, false);
        }
        // Resized: the buttons stay anchored to the top right until the re-probe.
        let (dx, dy) = (f.right - self.frame.right, f.top - self.frame.top);
        self.rects = self.rects.offset(dx, dy);
        self.frame = f;
        self.zoomed = zoomed;
        if dpi != self.dpi {
            self.dpi = dpi;
            self.scale = f64::from(dpi) / 96.0;
        }
        self.hidden.full_screen = tl::is_full_screen(&f, &irect(mon.rect), style_of(self.target));
        self.update_patch();
        (true, true)
    }

    fn json(&self) -> Value {
        let mut buttons = serde_json::Map::new();
        for b in tl::Button::ALL {
            buttons.insert(b.name().into(), rect_value(&self.circle_screen(b)));
        }
        json!({
            "hwnd": key(self.target) as i64,
            "overlay": key(self.ov) as i64,
            "buttons": buttons,
            "active": unsafe { GetForegroundWindow() } == self.target,
            "patchColor": self.fill.as_ref().map(|f| f.representative().hex()),
            "visible": self.shown,
            "hiddenBecause": self.hidden.reason(),
            "patch": rect_value(&self.patch),
            "windowsButtons": {
                "minimize": rect_value(&self.rects.minimize),
                "maximize": rect_value(&self.rects.maximize),
                "close": rect_value(&self.rects.close),
            },
            "method": self.method,
            "probeMessages": self.messages,
            "kind": self.kind.name(),
            "exe": self.exe,
            "className": self.class,
            "dpi": self.dpi,
            "enabled": self.enabled,
            "liveEnabled": self.live_enabled(),
            "sampled": self.fill.is_some(),
        })
    }
}

fn create_overlay_window() -> Result<HWND, String> {
    unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        let ov = CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE,
            OVERLAY_CLASS,
            w!(""),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None, // never owned by the app window
            None,
            Some(hinst.into()),
            None,
        )
        .map_err(|e| format!("CreateWindowEx: {e}"))?;
        set_dwm_u32(ov, DWMWA_EXCLUDED_FROM_PEEK, 1);
        set_dwm_u32(ov, DWMWA_TRANSITIONS_FORCEDISABLED, 1);
        set_dwm_u32(
            ov,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            DWMWCP_DONOTROUND.0 as u32,
        );
        Ok(ov)
    }
}

// ---- the engine (lights thread only) ---------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Task {
    Evaluate(isize),
    Probe(isize),
    Sample(isize),
    Show(isize),
    /// Re-read the target's frame and put the overlay back directly above it.
    Check(isize),
    ProbeAll,
}

struct Skip {
    reason: &'static str,
    detail: Option<String>,
    exe: String,
    class: String,
    tries: u8,
    /// Not retried by the periodic pass (only on foreground or size change).
    settled: bool,
    size: (i32, i32),
}

struct Engine {
    rx: Receiver<Cmd>,
    ctl: HWND,
    cfg: ChromeConfig,
    excluded: Vec<u32>,
    own_pid: u32,
    own_il: Option<u32>,
    build: u32,
    overlays: HashMap<isize, Overlay>,
    by_ov: HashMap<isize, isize>,
    skipped: HashMap<isize, Skip>,
    hooks: Vec<HWINEVENTHOOK>,
    loc_hooks: HashMap<u32, (HWINEVENTHOOK, usize)>,
    schedule: Vec<(Instant, Task)>,
    z_dirty: bool,
    foreground: isize,
    lights_blocked: Option<&'static str>,
    border_blocked: bool,
    busy: bool,
    audits: u32,
    facts: HashMap<u32, Facts>,
    chrome_errors: HashMap<isize, String>,
}

struct Cand {
    h: HWND,
    pid: u32,
    frame: IRect,
    monitor: Monitor,
    info: tl::Candidate,
}

impl Engine {
    fn new(rx: Receiver<Cmd>, ctl: HWND) -> Engine {
        Engine {
            rx,
            ctl,
            cfg: ChromeConfig::default(),
            excluded: Vec::new(),
            own_pid: std::process::id(),
            own_il: integrity(unsafe { GetCurrentProcess() }),
            build: windows_build(),
            overlays: HashMap::new(),
            by_ov: HashMap::new(),
            skipped: HashMap::new(),
            hooks: Vec::new(),
            loc_hooks: HashMap::new(),
            schedule: Vec::new(),
            z_dirty: false,
            foreground: 0,
            lights_blocked: None,
            border_blocked: false,
            busy: false,
            audits: 0,
            facts: HashMap::new(),
            chrome_errors: HashMap::new(),
        }
    }

    fn round_corners(&self) -> bool {
        self.build >= 22000
    }

    // ---- commands ----

    fn command(&mut self, c: Cmd) {
        match c {
            Cmd::Configure { id, cfg, excluded } => {
                let v = self.configure(cfg, excluded);
                if let Some(id) = id {
                    emit(protocol::ok(id, v));
                }
            }
            Cmd::Excluded(list) => {
                self.excluded = list;
                let gone: Vec<isize> = self
                    .overlays
                    .iter()
                    .filter(|(_, o)| self.excluded.contains(&o.pid))
                    .map(|(k, _)| *k)
                    .collect();
                for k in gone {
                    self.destroy_overlay(k);
                    chrome::reset(hwnd(k));
                }
            }
            Cmd::Status { id } => emit(protocol::ok(id, self.status())),
            Cmd::Off { done } => {
                self.off();
                let _ = done.send(());
            }
            Cmd::Nudge(k) => {
                let fg = key(unsafe { GetForegroundWindow() });
                if fg != self.foreground {
                    self.win_event(EVENT_SYSTEM_FOREGROUND, fg);
                }
                if self.overlays.contains_key(&k) {
                    for ms in CHECK_AFTER_MS {
                        self.later(ms, Task::Check(k));
                    }
                } else if self.cfg.traffic_lights {
                    self.later(150, Task::Evaluate(k));
                }
            }
        }
    }

    fn configure(&mut self, cfg: ChromeConfig, excluded: Vec<u32>) -> Value {
        let was = self.cfg;
        self.cfg = cfg;
        self.excluded = excluded;
        self.refresh_accessibility();
        if !cfg.traffic_lights || self.lights_blocked.is_some() {
            self.destroy_all();
        }
        if !cfg.border || self.border_blocked {
            chrome::reset_all();
            self.chrome_errors.clear();
        }
        if cfg.any() {
            self.install_hooks();
            unsafe {
                SetTimer(Some(self.ctl), TIMER_AUDIT, AUDIT_MS, None);
            }
            self.foreground = key(unsafe { GetForegroundWindow() });
            self.busy = notification_busy();
            // A new appearance re-colours every border already set.
            let recolour = cfg.border && was.border && was.dark != cfg.dark;
            self.skipped.clear();
            self.reconcile(recolour);
            let keys: Vec<isize> = self.overlays.keys().copied().collect();
            for k in keys {
                self.repaint(k);
            }
        } else {
            self.off();
        }
        json!({
            "ok": true,
            "overlays": self.overlays.len(),
            "skipped": self.skipped.len(),
            "borders": chrome::count(),
            "suppressed": self.lights_blocked,
        })
    }

    fn off(&mut self) {
        self.destroy_all();
        self.uninstall_hooks();
        unsafe {
            let _ = KillTimer(Some(self.ctl), TIMER_AUDIT);
            let _ = KillTimer(Some(self.ctl), TIMER_SCHED);
        }
        chrome::reset_all();
        self.chrome_errors.clear();
        self.schedule.clear();
        self.skipped.clear();
        self.facts.clear();
        self.cfg = ChromeConfig::default();
    }

    fn status(&self) -> Value {
        let mut overlays: Vec<Value> = self.overlays.values().map(Overlay::json).collect();
        overlays.sort_by_key(|o| o["hwnd"].as_i64());
        let mut skipped: Vec<Value> = self
            .skipped
            .iter()
            .map(|(k, s)| {
                json!({
                    "hwnd": *k as i64,
                    "reason": s.reason,
                    "detail": s.detail,
                    "tries": s.tries,
                    "exe": s.exe,
                    "className": s.class,
                })
            })
            .collect();
        skipped.sort_by_key(|o| o["hwnd"].as_i64());
        let chrome_errors: Vec<Value> = self
            .chrome_errors
            .iter()
            .map(|(k, e)| json!({ "hwnd": *k as i64, "error": e }))
            .collect();
        json!({
            "overlays": overlays,
            "skipped": skipped,
            "borders": chrome::status(),
            "borderErrors": chrome_errors,
            "config": {
                "trafficLights": self.cfg.traffic_lights,
                "border": if self.cfg.border { "mac" } else { "default" },
                "appearance": if self.cfg.dark { "dark" } else { "light" },
            },
            "suppressed": self.lights_blocked,
            "borderSuppressed": self.border_blocked,
            "busy": self.busy,
            "windowsBuild": self.build,
        })
    }

    // ---- hooks ----

    fn install_hooks(&mut self) {
        if !self.hooks.is_empty() {
            return;
        }
        // Not WINEVENT_SKIPOWNPROCESS: when the helper itself activates or
        // raises a window (window.focus from a Dock click), Windows can report the
        // z-order change as the helper's own event, and skipping it left the
        // overlay under its window (Windows CI). Our own windows are filtered in
        // on_win_event instead.
        let flags = WINEVENT_OUTOFCONTEXT;
        for (lo, hi) in [
            (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
            (EVENT_SYSTEM_MOVESIZESTART, EVENT_SYSTEM_MOVESIZEEND),
            (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
            // DESTROY, SHOW, HIDE and REORDER are 0x8001..0x8004.
            (EVENT_OBJECT_DESTROY, EVENT_OBJECT_REORDER),
            (EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED),
        ] {
            let h = unsafe { SetWinEventHook(lo, hi, None, Some(on_win_event), 0, 0, flags) };
            if !h.is_invalid() {
                self.hooks.push(h);
            }
        }
    }

    fn uninstall_hooks(&mut self) {
        for h in self.hooks.drain(..) {
            unsafe {
                let _ = UnhookWinEvent(h);
            }
        }
        for (_, (h, _)) in self.loc_hooks.drain() {
            unsafe {
                let _ = UnhookWinEvent(h);
            }
        }
    }

    /// Location changes only from the processes that have an overlay (not the
    /// caret traffic of every process).
    fn hook_location(&mut self, pid: u32) {
        if let Some(e) = self.loc_hooks.get_mut(&pid) {
            e.1 += 1;
            return;
        }
        let flags = WINEVENT_OUTOFCONTEXT | WINEVENT_SKIPOWNPROCESS;
        let h = unsafe {
            SetWinEventHook(
                EVENT_OBJECT_LOCATIONCHANGE,
                EVENT_OBJECT_LOCATIONCHANGE,
                None,
                Some(on_win_event),
                pid,
                0,
                flags,
            )
        };
        if !h.is_invalid() {
            self.loc_hooks.insert(pid, (h, 1));
        }
    }

    fn unhook_location(&mut self, pid: u32) {
        let drop_it = match self.loc_hooks.get_mut(&pid) {
            Some(e) => {
                e.1 = e.1.saturating_sub(1);
                e.1 == 0
            }
            None => false,
        };
        if drop_it {
            if let Some((h, _)) = self.loc_hooks.remove(&pid) {
                unsafe {
                    let _ = UnhookWinEvent(h);
                }
            }
        }
    }

    // ---- scheduling ----

    fn later(&mut self, ms: u64, t: Task) {
        let due = Instant::now() + Duration::from_millis(ms);
        if matches!(t, Task::Probe(_) | Task::ProbeAll) {
            // Debounced: the last size change wins.
            self.schedule.retain(|(_, x)| *x != t);
        } else if self.schedule.iter().any(|(d, x)| {
            *x == t && (d.max(&due).duration_since(*d.min(&due))) < Duration::from_millis(50)
        }) {
            return;
        }
        self.schedule.push((due, t));
    }

    fn run_due(&mut self) {
        let now = Instant::now();
        let mut due: Vec<(Instant, Task)> = Vec::new();
        self.schedule.retain(|e| {
            if e.0 <= now {
                due.push(*e);
                false
            } else {
                true
            }
        });
        due.sort_by_key(|e| e.0);
        for (_, t) in due {
            match t {
                Task::Evaluate(k) => self.evaluate(hwnd(k), false),
                Task::Probe(k) => self.reprobe(k),
                Task::Sample(k) => self.sample(k),
                Task::Show(k) => {
                    if let Some(o) = self.overlays.get_mut(&k) {
                        o.hidden.minimized = unsafe { IsIconic(o.target).as_bool() };
                        let (_, resized) = o.refresh_geometry();
                        if resized {
                            self.reprobe(k);
                        }
                        self.update_visibility(k);
                        self.later(120, Task::Sample(k));
                    }
                }
                Task::Check(k) => self.check(k),
                Task::ProbeAll => {
                    let keys: Vec<isize> = self.overlays.keys().copied().collect();
                    for k in keys {
                        self.reprobe(k);
                        self.later(120, Task::Sample(k));
                    }
                }
            }
        }
    }

    fn rearm(&mut self) {
        let next = self.schedule.iter().map(|e| e.0).min();
        unsafe {
            match next {
                Some(t) => {
                    let ms = t
                        .saturating_duration_since(Instant::now())
                        .as_millis()
                        .clamp(10, 60_000) as u32;
                    SetTimer(Some(self.ctl), TIMER_SCHED, ms, None);
                }
                None => {
                    let _ = KillTimer(Some(self.ctl), TIMER_SCHED);
                }
            }
        }
    }

    // ---- candidates ----

    fn facts(&mut self, pid: u32) -> Facts {
        if let Some(f) = self.facts.get(&pid) {
            return f.clone();
        }
        let f = process_facts(pid, self.own_il);
        self.facts.insert(pid, f.clone());
        f
    }

    /// A visible, uncloaked, titled, unowned top-level window of another process
    /// (what Alt+Tab shows), or a visible captioned tool window (listed as skipped).
    fn candidate(&mut self, h: HWND) -> Option<Cand> {
        unsafe {
            if !IsWindow(Some(h)).as_bool() || !IsWindowVisible(h).as_bool() {
                return None;
            }
        }
        let a = tracker::attrs(h);
        if a.pid == self.own_pid || self.excluded.contains(&a.pid) {
            return None;
        }
        let captioned_tool = a.ex_style & tl::WS_EX_TOOLWINDOW != 0
            && a.style & tl::WS_CAPTION == tl::WS_CAPTION
            && !a.cloaked
            && !a.title.trim().is_empty()
            && a.style & crate::filter::WS_CHILD == 0;
        if !captioned_tool && !crate::filter::is_app_window(&a, &self.excluded) {
            return None;
        }
        let f = self.facts(a.pid);
        let frame = irect(frame_rect(h));
        let monitor = monitor_of(h);
        let info = tl::Candidate {
            class: a.class.clone(),
            exe: f.exe,
            style: a.style,
            ex_style: a.ex_style,
            elevated: f.elevated,
            packaged: f.packaged,
            full_screen: tl::is_full_screen(&frame, &irect(monitor.rect), a.style),
            hung: unsafe { IsHungAppWindow(h).as_bool() },
        };
        Some(Cand {
            h,
            pid: a.pid,
            frame,
            monitor,
            info,
        })
    }

    fn apply_chrome(&mut self, c: &Cand) {
        if !self.cfg.border || self.border_blocked || !tl::chrome_eligible(&c.info) {
            return;
        }
        let r = chrome::apply(c.h, tl::border_color(self.cfg.dark));
        match (&r.corner, &r.border) {
            (Err(a), Err(b)) => {
                self.chrome_errors
                    .insert(key(c.h), format!("corner {a}, border {b}"));
            }
            (Err(a), _) => {
                self.chrome_errors.insert(key(c.h), format!("corner {a}"));
            }
            (_, Err(b)) => {
                self.chrome_errors.insert(key(c.h), format!("border {b}"));
            }
            _ => {
                self.chrome_errors.remove(&key(c.h));
            }
        }
    }

    /// Full pass over all top-level windows: new candidates are evaluated, gone
    /// overlays removed. `rechrome` re-applies the border to every candidate.
    fn reconcile(&mut self, rechrome: bool) {
        let dead: Vec<isize> = self
            .overlays
            .iter()
            .filter(|(_, o)| unsafe {
                !IsWindow(Some(o.target)).as_bool() || !IsWindowVisible(o.target).as_bool()
            })
            .map(|(k, _)| *k)
            .collect();
        for k in dead {
            self.destroy_overlay(k);
        }
        self.skipped
            .retain(|k, _| unsafe { IsWindow(Some(hwnd(*k))).as_bool() });
        self.chrome_errors
            .retain(|k, _| unsafe { IsWindow(Some(hwnd(*k))).as_bool() });
        for h in tracker::top_level_windows() {
            let k = key(h);
            if self.overlays.contains_key(&k) {
                if rechrome || (self.cfg.border && !chrome::is_touched(h)) {
                    if let Some(c) = self.candidate(h) {
                        self.apply_chrome(&c);
                    }
                }
                continue;
            }
            if let Some(s) = self.skipped.get(&k) {
                if s.settled && !rechrome {
                    continue;
                }
            }
            self.evaluate(h, rechrome);
        }
    }

    /// Decides whether `h` gets an overlay, finds its buttons and creates it.
    fn evaluate(&mut self, h: HWND, rechrome: bool) {
        let k = key(h);
        if self.overlays.contains_key(&k) || !self.cfg.any() {
            return;
        }
        let Some(c) = self.candidate(h) else {
            self.skipped.remove(&k);
            return;
        };
        if rechrome || !chrome::is_touched(h) {
            self.apply_chrome(&c);
        }
        if !self.cfg.traffic_lights || unsafe { IsIconic(h).as_bool() } {
            // A minimized window is evaluated when it comes back (MINIMIZEEND).
            return;
        }
        let size = (c.frame.w(), c.frame.h());
        let skip = |reason: &'static str, detail: Option<String>, settled: bool, tries: u8| Skip {
            reason,
            detail,
            exe: c.info.exe.clone(),
            class: c.info.class.clone(),
            tries,
            settled,
            size,
        };
        if let Some(reason) = self.lights_blocked {
            self.skipped.insert(k, skip(reason, None, true, 0));
            return;
        }
        let kind = match tl::eligibility(&c.info) {
            Ok(kind) => kind,
            Err(reason) => {
                let transient = matches!(reason, "fullScreen" | "notResponding");
                self.skipped.insert(k, skip(reason, None, !transient, 0));
                return;
            }
        };
        let scale = f64::from(c.monitor.dpi.max(96)) / 96.0;
        match find_buttons(h, kind, &c.frame, scale) {
            Ok(found) => {
                self.skipped.remove(&k);
                self.create_overlay(c, kind, found);
            }
            Err(e) => {
                let tries = self.skipped.get(&k).map_or(0, |s| s.tries) + 1;
                // Apps lay out their title bar after showing: retry a few times.
                let settled = tries >= 3;
                self.skipped
                    .insert(k, skip("buttonsNotFound", Some(e), settled, tries));
                if !settled {
                    let ms = [300, 1000, 2500][usize::from(tries - 1).min(2)];
                    self.later(ms, Task::Evaluate(k));
                }
            }
        }
    }

    fn create_overlay(&mut self, c: Cand, kind: tl::Kind, found: Found) {
        let k = key(c.h);
        let ov = match create_overlay_window() {
            Ok(ov) => ov,
            Err(e) => {
                self.skipped.insert(
                    k,
                    Skip {
                        reason: "overlayFailed",
                        detail: Some(e),
                        exe: c.info.exe,
                        class: c.info.class,
                        tries: 0,
                        settled: true,
                        size: (c.frame.w(), c.frame.h()),
                    },
                );
                return;
            }
        };
        let dpi = c.monitor.dpi.max(96);
        let scale = f64::from(dpi) / 96.0;
        let is_classic = kind == tl::Kind::Classic;
        let style = c.info.style;
        let enabled = [
            true,
            !is_classic || style & tl::WS_MINIMIZEBOX != 0,
            found.max_enabled && (!is_classic || style & tl::WS_MAXIMIZEBOX != 0),
        ];
        let mut o = Overlay {
            target: c.h,
            ov,
            pid: c.pid,
            exe: c.info.exe,
            class: c.info.class,
            kind,
            method: found.method,
            messages: found.messages,
            frame: c.frame,
            rects: found.rects,
            patch: IRect::default(),
            layout: tl::layout(0, 0, scale),
            scale,
            dpi,
            zoomed: unsafe { IsZoomed(c.h).as_bool() },
            enabled,
            live: enabled,
            fill: None,
            ui: tl::Interaction::default(),
            tracking: false,
            shown: false,
            topmost: false,
            hidden: Hidden {
                cloaked: is_cloaked(c.h),
                hung: c.info.hung,
                ..Default::default()
            },
            lost_tries: 0,
            dib: None,
        };
        o.update_patch();
        self.hook_location(c.pid);
        self.by_ov.insert(key(ov), k);
        self.overlays.insert(k, o);
        self.sample(k);
        self.update_visibility(k);
        self.later(400, Task::Sample(k));
    }

    fn destroy_overlay(&mut self, k: isize) {
        if let Some(mut o) = self.overlays.remove(&k) {
            o.hide();
            o.dib = None;
            self.by_ov.remove(&key(o.ov));
            unsafe {
                let _ = DestroyWindow(o.ov);
            }
            self.unhook_location(o.pid);
        }
        self.schedule.retain(
            |(_, t)| !matches!(t, Task::Probe(x) | Task::Sample(x) | Task::Show(x) if *x == k),
        );
    }

    fn destroy_all(&mut self) {
        let keys: Vec<isize> = self.overlays.keys().copied().collect();
        for k in keys {
            self.destroy_overlay(k);
        }
    }

    // ---- per-overlay work ----

    fn repaint(&mut self, k: isize) {
        let (dark, round) = (self.cfg.dark, self.round_corners());
        if let Some(o) = self.overlays.get_mut(&k) {
            if o.shown {
                o.paint(dark, round);
            }
        }
    }

    fn update_visibility(&mut self, k: isize) {
        let (dark, round, busy) = (self.cfg.dark, self.round_corners(), self.busy);
        let Some(o) = self.overlays.get_mut(&k) else {
            return;
        };
        let visible = unsafe { IsWindowVisible(o.target).as_bool() };
        let show = visible && !o.hidden.any() && !busy;
        if show {
            o.paint(dark, round);
            o.place(!o.shown);
            o.shown = true;
        } else {
            o.hide();
        }
    }

    fn reprobe(&mut self, k: isize) {
        let Some(o) = self.overlays.get_mut(&k) else {
            return;
        };
        if o.hidden.moving || o.hidden.minimized || o.hidden.cloaked {
            return;
        }
        o.refresh_geometry();
        if o.hidden.full_screen {
            self.update_visibility(k);
            return;
        }
        let (target, kind, frame, scale) = (o.target, o.kind, o.frame, o.scale);
        match find_buttons(target, kind, &frame, scale) {
            Ok(found) => {
                let o = self.overlays.get_mut(&k).expect("still there");
                o.rects = found.rects;
                o.method = found.method;
                o.messages = found.messages;
                o.hidden.lost = false;
                o.lost_tries = 0;
                if o.kind == tl::Kind::Classic {
                    o.enabled[2] = found.max_enabled && style_of(target) & tl::WS_MAXIMIZEBOX != 0;
                }
                o.update_patch();
                self.update_visibility(k);
            }
            Err(e) => {
                let o = self.overlays.get_mut(&k).expect("still there");
                o.hidden.lost = true;
                o.lost_tries += 1;
                let tries = o.lost_tries;
                self.update_visibility(k);
                if tries >= 3 {
                    self.destroy_overlay(k);
                    if let Some(c) = self.candidate(target) {
                        self.skipped.insert(
                            k,
                            Skip {
                                reason: "buttonsNotFound",
                                detail: Some(e),
                                exe: c.info.exe,
                                class: c.info.class,
                                tries,
                                settled: true,
                                size: (c.frame.w(), c.frame.h()),
                            },
                        );
                    }
                } else {
                    self.later(500, Task::Probe(k));
                }
            }
        }
    }

    /// Samples the title bar just left of the patch and fills the patch with it.
    fn sample(&mut self, k: isize) {
        let Some(o) = self.overlays.get_mut(&k) else {
            return;
        };
        if o.hidden.moving || o.hidden.minimized || o.hidden.cloaked || o.hidden.hung {
            return;
        }
        let target = o.target;
        if unsafe { IsHungAppWindow(target).as_bool() } {
            return;
        }
        let s = o.scale;
        let strip = IRect::new(
            o.patch.left - tl::dip(6.0, s),
            o.patch.top,
            o.patch.left - tl::dip(1.0, s) + 1,
            o.patch.bottom,
        );
        if strip.is_empty() || strip.left < o.frame.left {
            return;
        }
        // Only when the strip really shows this window...
        let mx = (strip.left + strip.right) / 2;
        for y in [
            strip.top + 2,
            (strip.top + strip.bottom) / 2,
            strip.bottom - 3,
        ] {
            let under = unsafe { WindowFromPoint(POINT { x: mx, y }) };
            if under.is_invalid() || unsafe { GetAncestor(under, GA_ROOT) } != target {
                return;
            }
        }
        // ...and the pointer is not making something there light up.
        let mut cur = POINT::default();
        if unsafe { GetCursorPos(&mut cur) }.is_ok() {
            let far = i64::from(tl::dip(40.0, s));
            if strip.dist2(cur.x, cur.y) <= far * far {
                return;
            }
        }
        let layered = ex_style_of(target) & WS_EX_LAYERED.0 != 0;
        let buf = if layered {
            genie::capture(win_rect(&strip))
        } else {
            capture_plain(&strip)
        };
        let Some(buf) = buf else {
            return;
        };
        let rows = tl::row_medians(&buf, strip.w() as usize, strip.h() as usize);
        let Some(fill) = tl::choose_fill(&rows, o.kind.sample_rule()) else {
            return;
        };
        if o.fill.as_ref() != Some(&fill) {
            o.fill = Some(fill);
            self.repaint(k);
        }
    }

    fn act(&mut self, k: isize, b: tl::Button) {
        let Some(o) = self.overlays.get_mut(&k) else {
            return;
        };
        if unsafe { !IsWindowEnabled(o.target).as_bool() } {
            // A modal dialog is open (File > Save As, a file picker): Windows'
            // own buttons do nothing then, so neither do these.
            let target = o.target;
            bring_modal_forward(target);
            self.repaint(k);
            return;
        }
        if !o.live_enabled()[b.index()] {
            return;
        }
        let zoomed = unsafe { IsZoomed(o.target).as_bool() };
        let code = tl::syscommand(b, zoomed);
        unsafe {
            let _ = PostMessageW(
                Some(o.target),
                WM_SYSCOMMAND,
                WPARAM(code as usize),
                LPARAM(0),
            );
        }
        if b == tl::Button::Minimize {
            // MINIMIZESTART follows; hide now so the patch does not linger.
            o.hidden.minimized = true;
            self.update_visibility(k);
        }
    }

    // ---- events ----

    fn event(&mut self, e: Ev) {
        match e {
            Ev::Reorder => self.z_dirty = true,
            Ev::Win { event, hwnd: k } => self.win_event(event, k),
            Ev::Mouse { ov, msg, x, y } => self.mouse(ov, msg, x, y),
            Ev::Timer(TIMER_AUDIT) => self.audit(),
            Ev::Timer(_) => {} // TIMER_SCHED: run_due follows every turn
            Ev::Setting => {
                let before = (self.lights_blocked, self.border_blocked);
                self.refresh_accessibility();
                if before != (self.lights_blocked, self.border_blocked) && self.cfg.any() {
                    let (cfg, ex) = (self.cfg, self.excluded.clone());
                    self.configure(cfg, ex);
                } else {
                    let keys: Vec<isize> = self.overlays.keys().copied().collect();
                    for k in keys {
                        self.later(150, Task::Sample(k));
                        self.later(600, Task::Sample(k));
                    }
                }
            }
            Ev::Display => self.later(500, Task::ProbeAll),
        }
    }

    fn refresh_accessibility(&mut self) {
        let hc = high_contrast();
        self.border_blocked = hc;
        self.lights_blocked = if hc {
            Some("highContrast")
        } else if screen_reader() {
            Some("screenReader")
        } else {
            None
        };
    }

    fn win_event(&mut self, event: u32, k: isize) {
        let h = hwnd(k);
        let ours = self.overlays.contains_key(&k);
        match event {
            EVENT_SYSTEM_FOREGROUND => {
                let old = std::mem::replace(&mut self.foreground, k);
                for x in [old, k] {
                    if self.overlays.contains_key(&x) {
                        self.repaint(x);
                        self.later(120, Task::Sample(x));
                        self.later(400, Task::Sample(x));
                    }
                }
                // The foreground event can come before the window is raised, and
                // the raise itself may not be reported to us (see `nudge`).
                if self.overlays.contains_key(&k) {
                    for ms in CHECK_AFTER_MS {
                        self.later(ms, Task::Check(k));
                    }
                }
                self.z_dirty = true;
                if let Some(c) = self.candidate(h) {
                    self.apply_chrome(&c);
                    let retry = match self.skipped.get(&k) {
                        None => !ours,
                        Some(s) => {
                            s.reason == "buttonsNotFound" && s.size != (c.frame.w(), c.frame.h())
                                || matches!(s.reason, "fullScreen" | "notResponding")
                        }
                    };
                    if retry && self.cfg.traffic_lights {
                        if let Some(s) = self.skipped.get_mut(&k) {
                            s.tries = 0;
                        }
                        self.later(60, Task::Evaluate(k));
                    }
                }
            }
            EVENT_SYSTEM_MOVESIZESTART if ours => {
                if let Some(o) = self.overlays.get_mut(&k) {
                    o.hidden.moving = true;
                }
                self.update_visibility(k);
            }
            EVENT_SYSTEM_MOVESIZEEND if ours => {
                let resized = match self.overlays.get_mut(&k) {
                    Some(o) => {
                        o.hidden.moving = false;
                        o.refresh_geometry().1
                    }
                    None => false,
                };
                if resized {
                    self.reprobe(k);
                }
                self.update_visibility(k);
                self.later(120, Task::Sample(k));
            }
            EVENT_SYSTEM_MINIMIZESTART if ours => {
                if let Some(o) = self.overlays.get_mut(&k) {
                    o.hidden.minimized = true;
                }
                self.update_visibility(k);
            }
            EVENT_SYSTEM_MINIMIZEEND => {
                // Show once the restore animation has settled.
                if ours {
                    self.later(300, Task::Show(k));
                } else {
                    self.later(300, Task::Evaluate(k));
                }
            }
            EVENT_OBJECT_SHOW => {
                if ours {
                    self.update_visibility(k);
                } else {
                    self.later(150, Task::Evaluate(k));
                }
                if self.cfg.border && chrome::is_touched(h) {
                    if let Some(c) = self.candidate(h) {
                        self.apply_chrome(&c);
                    }
                }
            }
            EVENT_OBJECT_HIDE => {
                if ours {
                    self.destroy_overlay(k);
                }
                self.skipped.remove(&k);
            }
            EVENT_OBJECT_DESTROY => {
                if ours {
                    self.destroy_overlay(k);
                }
                self.skipped.remove(&k);
                self.chrome_errors.remove(&k);
                chrome::forget(h);
            }
            EVENT_OBJECT_CLOAKED if ours => {
                if let Some(o) = self.overlays.get_mut(&k) {
                    o.hidden.cloaked = true;
                }
                self.update_visibility(k);
            }
            EVENT_OBJECT_UNCLOAKED => {
                if ours {
                    if let Some(o) = self.overlays.get_mut(&k) {
                        o.hidden.cloaked = false;
                        o.refresh_geometry();
                    }
                    self.update_visibility(k);
                    self.z_dirty = true;
                } else {
                    self.later(150, Task::Evaluate(k));
                }
            }
            EVENT_OBJECT_LOCATIONCHANGE if ours => self.location(k),
            _ => {}
        }
    }

    /// After an activation or one of YourMac's own window actions: follow the
    /// frame, show or hide as needed, and restore "directly above the target".
    fn check(&mut self, k: isize) {
        if !self.overlays.contains_key(&k) {
            return;
        }
        self.location(k);
        let Some(o) = self.overlays.get_mut(&k) else {
            return;
        };
        if o.shown && prev_window(o.target) != Some(o.ov) {
            o.place(false);
        } else if !o.shown && !o.hidden.any() {
            self.update_visibility(k);
        }
    }

    fn location(&mut self, k: isize) {
        let Some(o) = self.overlays.get_mut(&k) else {
            return;
        };
        if unsafe { IsIconic(o.target).as_bool() } {
            o.hidden.minimized = true;
            self.update_visibility(k);
            return;
        }
        o.hidden.minimized = false;
        let (moved, resized) = o.refresh_geometry();
        if !moved {
            if !o.shown {
                self.update_visibility(k);
            }
            return;
        }
        if resized {
            if !o.hidden.moving {
                self.later(80, Task::Probe(k));
                self.later(160, Task::Sample(k));
            }
            self.update_visibility(k);
        } else if o.shown {
            unsafe {
                let _ = SetWindowPos(
                    o.ov,
                    None,
                    o.patch.left,
                    o.patch.top,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
                );
            }
        } else {
            self.update_visibility(k);
        }
    }

    fn mouse(&mut self, ov: isize, msg: u32, x: i32, y: i32) {
        let Some(&k) = self.by_ov.get(&ov) else {
            return;
        };
        let (dark, round) = (self.cfg.dark, self.round_corners());
        let Some(o) = self.overlays.get_mut(&k) else {
            return;
        };
        let mut action = None;
        match msg {
            WM_MOUSEMOVE => {
                let alt = unsafe { GetKeyState(i32::from(VK_MENU.0)) } < 0;
                if o.ui.mouse_move(&o.layout, x, y, alt) {
                    o.paint(dark, round);
                }
                if !o.tracking {
                    let mut t = TRACKMOUSEEVENT {
                        cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32,
                        dwFlags: TME_LEAVE,
                        hwndTrack: o.ov,
                        dwHoverTime: 0,
                    };
                    o.tracking = unsafe { TrackMouseEvent(&mut t) }.is_ok();
                }
            }
            WM_MOUSELEAVE => {
                o.tracking = false;
                if o.ui.leave() {
                    o.paint(dark, round);
                }
            }
            WM_LBUTTONDOWN | WM_LBUTTONDBLCLK => {
                if o.ui.down(&o.layout, x, y) {
                    unsafe {
                        SetCapture(o.ov);
                    }
                    o.paint(dark, round);
                } else if msg == WM_LBUTTONDBLCLK {
                    // The dead part of the patch was caption: double-click zooms.
                    action = Some(tl::Button::Zoom);
                }
            }
            WM_LBUTTONUP => {
                action = o.ui.up(&o.layout, x, y);
                unsafe {
                    let _ = ReleaseCapture();
                }
                o.paint(dark, round);
            }
            WM_CAPTURECHANGED if o.ui.cancel() => o.paint(dark, round),
            _ => {}
        }
        if let Some(b) = action {
            self.act(k, b);
        }
    }

    fn audit(&mut self) {
        let busy = notification_busy();
        let busy_changed = busy != self.busy;
        self.busy = busy;
        let before = (self.lights_blocked, self.border_blocked);
        self.refresh_accessibility();
        if before != (self.lights_blocked, self.border_blocked) {
            let (cfg, ex) = (self.cfg, self.excluded.clone());
            self.configure(cfg, ex);
            return;
        }
        let keys: Vec<isize> = self.overlays.keys().copied().collect();
        for k in keys {
            let Some(o) = self.overlays.get_mut(&k) else {
                continue;
            };
            if unsafe { !IsWindow(Some(o.target)).as_bool() } {
                self.destroy_overlay(k);
                continue;
            }
            let hung = unsafe { IsHungAppWindow(o.target).as_bool() };
            let minimized = unsafe { IsIconic(o.target).as_bool() };
            let changed = hung != o.hidden.hung || minimized != o.hidden.minimized;
            o.hidden.hung = hung;
            o.hidden.minimized = minimized;
            let misplaced = o.shown && prev_window(o.target) != Some(o.ov);
            // A modal dialog opened or closed without a focus change reaching us.
            let live_changed = o.shown && o.live_enabled() != o.live;
            if changed || busy_changed {
                self.update_visibility(k);
            } else if live_changed {
                self.repaint(k);
            } else if misplaced {
                o.place(false);
            }
        }
        // Re-sample the window in front (Office and VS Code change their title
        // bar colour with their own theme). Not for a layered window: its copy
        // needs CAPTUREBLT, which blinks a software-drawn pointer; it is still
        // sampled on focus, size and theme changes.
        let fg = unsafe { GetForegroundWindow() };
        if self.overlays.contains_key(&key(fg)) && ex_style_of(fg) & WS_EX_LAYERED.0 == 0 {
            self.sample(key(fg));
        }
        self.audits += 1;
        if self.audits.is_multiple_of(RECONCILE_EVERY) {
            self.facts.clear();
            self.reconcile(false);
        }
    }

    /// One z-order pass per loop turn, for every visible overlay.
    fn z_pass(&mut self) {
        if !self.z_dirty {
            return;
        }
        self.z_dirty = false;
        for o in self.overlays.values_mut() {
            if o.shown && prev_window(o.target) != Some(o.ov) {
                o.place(false);
            }
        }
    }
}

// ---- the thread ---------------------------------------------------------------------------------

fn process() {
    ENG.with(|cell| {
        let Ok(mut guard) = cell.try_borrow_mut() else {
            return;
        };
        let Some(eng) = guard.as_mut() else { return };
        for _ in 0..64 {
            let mut worked = false;
            while let Ok(c) = eng.rx.try_recv() {
                eng.command(c);
                worked = true;
            }
            while let Some(e) = EVENTS.with(|q| q.borrow_mut().pop_front()) {
                eng.event(e);
                worked = true;
            }
            eng.run_due();
            if !worked && EVENTS.with(|q| q.borrow().is_empty()) {
                break;
            }
        }
        eng.z_pass();
        eng.rearm();
    });
}

fn thread_main(rx: Receiver<Cmd>, ready: Sender<u32>) {
    unsafe {
        // Physical pixels everywhere, like the rest of the helper.
        let _ = SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let mut msg = MSG::default();
        let _ = PeekMessageW(&mut msg, None, WM_USER, WM_USER, PM_NOREMOVE);
    }
    register_classes();
    let ctl = unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        // A hidden top-level window (message-only windows miss the setting and
        // display broadcasts). Never shown, so never an app window.
        CreateWindowExW(
            WS_EX_TOOLWINDOW,
            CTL_CLASS,
            w!("YourMac window buttons"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(hinst.into()),
            None,
        )
    };
    let ctl = match ctl {
        Ok(h) => h,
        Err(_) => return, // the ready channel closes: start_thread reports it
    };
    CTL.with(|c| c.set(key(ctl)));
    ENG.with(|c| *c.borrow_mut() = Some(Engine::new(rx, ctl)));
    let _ = ready.send(unsafe { GetCurrentThreadId() });
    let mut msg = MSG::default();
    loop {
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
        process();
    }
    ENG.with(|c| {
        if let Some(e) = c.borrow_mut().as_mut() {
            e.off();
        }
    });
}
