//! Selftest checks for the Mac window buttons (traffic-light overlays,
//! win/overlay.rs) and the DWM corners/borders (win/chrome.rs), end to end:
//! chrome.configure / chrome.status over the protocol, real Notepad windows,
//! real screen pixels and real mouse clicks (SendInput).
//!
//! Two fresh, empty Notepads are opened side by side so neither covers the
//! other's title bar; the second one is closed with the red button (it is
//! unmodified, so no save prompt can appear). Microsoft Edge and Google Chrome
//! are opened once each, if installed, and only reported on (EDGE_OVERLAY= /
//! CHROME_OVERLAY= found|not-found): whether Chromium's caption buttons were
//! found by hit-test on this Windows build.

use super::super::genie;
use super::super::util::{class_name, frame_rect, hwnd_from_i64, window_pid};
use super::{press, sleep, Helper, Report};
use crate::traffic::{IRect, Rgb};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::process::{Child, Command};
use std::time::{Duration, Instant};
use windows::core::{HSTRING, PCWSTR};
use windows::Win32::Foundation::{LPARAM, RECT, WPARAM};
use windows::Win32::System::Registry::{
    RegGetValueW, HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    EnableWindow, IsWindowEnabled, SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEINPUT, MOUSE_EVENT_FLAGS,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindow, IsIconic, IsWindow, IsZoomed, PostMessageW, SetCursorPos,
    GW_HWNDPREV, GW_OWNER, WM_CLOSE,
};

const LISTED: &str =
    "chrome.status lists a traffic-light overlay for Notepad, its buttons in Notepad's top-right caption area";
const RED_ACTIVE: &str =
    "the overlay's close button is red on screen while Notepad is active (R>200, G<120)";
const GREY_INACTIVE: &str = "the close button turns grey when another window is active";
const ON_TOP: &str = "after window.focus raises Notepad again, its overlay is back directly above it within 1 s and red on screen";
const HOVER: &str = "hovering the buttons shows their symbols (the close button's pixels change)";
const YELLOW: &str = "clicking the yellow button (SendInput) minimizes Notepad";
const GREEN: &str = "clicking the green button maximizes Notepad, clicking it again restores it";
const DISABLED: &str = "while a modal dialog disables Notepad, its buttons show as disabled and the red one closes nothing";
const RED: &str = "clicking the red button closes a second, unmodified Notepad";
const BORDER: &str =
    "border mac sets DWM round corners and the border colour on Notepad (Windows 11 only)";
const OFF: &str = "chrome.configure off removes every overlay and resets the DWM attributes";
const CHECKS: [&str; 11] = [
    LISTED,
    RED_ACTIVE,
    GREY_INACTIVE,
    ON_TOP,
    HOVER,
    YELLOW,
    GREEN,
    DISABLED,
    RED,
    BORDER,
    OFF,
];

fn skip_all(r: &mut Report, from: usize, why: &str) {
    for t in &CHECKS[from..] {
        r.skip(t, why);
    }
}

fn num(v: &Value, k: &str) -> i32 {
    v[k].as_f64().unwrap_or(0.0).round() as i32
}

fn rect_of(v: &Value) -> IRect {
    let (x, y) = (num(v, "x"), num(v, "y"));
    IRect::new(x, y, x + num(v, "w"), y + num(v, "h"))
}

fn centre(r: &IRect) -> (i32, i32) {
    ((r.left + r.right) / 2, (r.top + r.bottom) / 2)
}

fn win_rect(r: &IRect) -> RECT {
    RECT {
        left: r.left,
        top: r.top,
        right: r.right,
        bottom: r.bottom,
    }
}

/// The colour on screen at a point.
fn pixel_at(x: i32, y: i32) -> Option<Rgb> {
    let buf = genie::capture(RECT {
        left: x,
        top: y,
        right: x + 1,
        bottom: y + 1,
    })?;
    Some(Rgb(buf[2], buf[1], buf[0]))
}

fn capture(r: &IRect) -> Option<Vec<u8>> {
    genie::capture(win_rect(r))
}

fn differing(a: &[u8], b: &[u8]) -> usize {
    a.chunks(4)
        .zip(b.chunks(4))
        .filter(|(p, q)| (0..3).any(|i| p[i].abs_diff(q[i]) > 40))
        .count()
}

fn reddish(c: Rgb) -> bool {
    c.0 > 200 && c.1 < 120
}

fn greyish(c: Rgb) -> bool {
    let (mx, mn) = (c.0.max(c.1).max(c.2), c.0.min(c.1).min(c.2));
    mx - mn < 24 && !reddish(c)
}

fn move_mouse(x: i32, y: i32) {
    unsafe {
        let _ = SetCursorPos(x, y);
    }
}

fn mouse(flags: MOUSE_EVENT_FLAGS) -> u32 {
    let input = [INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT {
                dx: 0,
                dy: 0,
                mouseData: 0,
                dwFlags: flags,
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }];
    unsafe { SendInput(&input, std::mem::size_of::<INPUT>() as i32) }
}

/// A real left click at a screen point: the cursor moves there, then a button
/// down and up go through SendInput like a person's click.
fn click(x: i32, y: i32) -> u32 {
    move_mouse(x, y);
    sleep(150);
    let down = mouse(MOUSEEVENTF_LEFTDOWN);
    sleep(60);
    let up = mouse(MOUSEEVENTF_LEFTUP);
    down + up
}

fn wait_until(ms: u64, mut f: impl FnMut() -> bool) -> bool {
    let end = Instant::now() + Duration::from_millis(ms);
    loop {
        if f() {
            return true;
        }
        if Instant::now() >= end {
            return false;
        }
        sleep(50);
    }
}

fn is_window(hwnd: i64) -> bool {
    unsafe { IsWindow(Some(hwnd_from_i64(hwnd))).as_bool() }
}

fn status(h: &mut Helper) -> Value {
    h.call("chrome.status", json!({})).unwrap_or(Value::Null)
}

fn overlay_of(st: &Value, hwnd: i64) -> Option<Value> {
    st["overlays"]
        .as_array()?
        .iter()
        .find(|o| o["hwnd"] == hwnd)
        .cloned()
}

fn skipped_of(st: &Value, hwnd: i64) -> Option<Value> {
    st["skipped"]
        .as_array()?
        .iter()
        .find(|o| o["hwnd"] == hwnd)
        .cloned()
}

/// Polls chrome.status until `hwnd` has a visible overlay matching `pred`.
fn wait_overlay(
    h: &mut Helper,
    hwnd: i64,
    ms: u64,
    pred: impl Fn(&Value) -> bool,
) -> (Option<Value>, Value) {
    let end = Instant::now() + Duration::from_millis(ms);
    loop {
        let st = status(h);
        if let Some(o) = overlay_of(&st, hwnd) {
            if o["visible"] == true && pred(&o) {
                return (Some(o), st);
            }
        }
        if Instant::now() >= end {
            return (None, st);
        }
        sleep(200);
    }
}

fn button(o: &Value, name: &str) -> IRect {
    rect_of(&o["buttons"][name])
}

/// A fresh Notepad, as reported by the helper's window tracking.
fn open_notepad(h: &mut Helper, not: &[i64]) -> Option<(Child, i64)> {
    h.clear_events();
    let child = Command::new("notepad.exe").spawn().ok()?;
    let ev = h.wait_event("window.created", 15, |d| {
        d["exe"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .ends_with("notepad.exe")
            && d["hwnd"].as_i64().is_some_and(|w| !not.contains(&w))
    });
    match ev.and_then(|d| d["hwnd"].as_i64()) {
        Some(hwnd) => Some((child, hwnd)),
        None => {
            let mut child = child;
            let _ = child.kill();
            None
        }
    }
}

fn close_window(hwnd: i64) {
    unsafe {
        let _ = PostMessageW(Some(hwnd_from_i64(hwnd)), WM_CLOSE, WPARAM(0), LPARAM(0));
    }
}

/// A save prompt owned by `hwnd` (a #32770 dialog), if one is in front.
fn owned_dialog(hwnd: i64) -> Option<i64> {
    let fg = unsafe { GetForegroundWindow() };
    let owner = unsafe { GetWindow(fg, GW_OWNER) }.ok()?;
    (owner == hwnd_from_i64(hwnd) && class_name(fg) == "#32770").then_some(fg.0 as isize as i64)
}

pub fn run(r: &mut Report, h: &mut Helper, primary: &Value) {
    let work = rect_of(&primary["workArea"]);
    let Some((mut child_a, a)) = open_notepad(h, &[]) else {
        skip_all(r, 0, "Notepad could not be started or was not detected");
        return;
    };
    let second = open_notepad(h, &[a]);
    // Side by side, neither covering the other's title bar.
    let half = work.w() / 2;
    let height = (work.h() - 40).clamp(200, 420);
    let _ = h.call(
        "window.setBounds",
        json!({ "hwnd": a, "x": work.left + 10, "y": work.top + 10, "w": half - 20, "h": height }),
    );
    if let Some((_, b)) = &second {
        let _ = h.call(
            "window.setBounds",
            json!({ "hwnd": b, "x": work.left + half + 10, "y": work.top + 10, "w": half - 20, "h": height }),
        );
    }
    sleep(600);
    let _ = h.call("window.focus", json!({ "hwnd": a }));
    sleep(400);

    let started = Instant::now();
    let configured = h.call(
        "chrome.configure",
        json!({ "trafficLights": true, "border": "mac", "appearance": "light" }),
    );
    let configure_ms = started.elapsed().as_millis() as u64;
    let (ov, st) = wait_overlay(h, a, 5000, |_| true);
    let Some(ov) = ov else {
        let skipped = skipped_of(&st, a);
        let packaged = skipped.as_ref().is_some_and(|s| s["reason"] == "packaged");
        if packaged {
            // Windows 11's new Notepad is a packaged app: no overlay by design.
            skip_all(
                r,
                0,
                "this Notepad is the packaged (Store) app, which gets no overlay by design",
            );
        } else {
            r.check(
                LISTED,
                false,
                json!({ "configure": configured, "configureMs": configure_ms, "skipped": skipped, "status": st }),
            );
            skip_all(r, 1, "no overlay for Notepad");
        }
        cleanup(h, &mut child_a, a, second);
        return;
    };

    // ---- the overlay sits in Notepad's top-right caption area ----------------
    let frame = {
        let f = frame_rect(hwnd_from_i64(a));
        IRect::new(f.left, f.top, f.right, f.bottom)
    };
    let s = ov["dpi"].as_f64().unwrap_or(96.0) / 96.0;
    let caption = IRect::new(
        frame.right - (220.0 * s) as i32,
        frame.top,
        frame.right,
        frame.top + (60.0 * s) as i32,
    );
    let (close, min, max) = (
        button(&ov, "close"),
        button(&ov, "minimize"),
        button(&ov, "maximize"),
    );
    let inside = [close, min, max]
        .iter()
        .all(|b| !b.is_empty() && caption.contains_rect(b));
    let ordered = close.left < min.left && min.left < max.left;
    r.check(
        LISTED,
        inside && ordered && ov["overlay"].as_i64().is_some_and(is_window),
        json!({
            "overlay": ov,
            "frame": [frame.left, frame.top, frame.right, frame.bottom],
            "patchLuminance": ov["patchColor"].as_str().and_then(Rgb::from_hex).map(Rgb::luminance),
            "configure": configured,
            "configureMs": configure_ms,
        }),
    );

    // ---- red while active ----------------------------------------------------
    let away = (frame.left + 60, frame.bottom - 60);
    move_mouse(away.0, away.1);
    let _ = h.call("window.focus", json!({ "hwnd": a }));
    sleep(500);
    let (cx, cy) = centre(&close);
    let active_px = pixel_at(cx, cy);
    let fg_a = unsafe { GetForegroundWindow() }.0 as isize as i64 == a;
    r.check(
        RED_ACTIVE,
        active_px.is_some_and(reddish),
        json!({ "pixel": active_px.map(Rgb::hex), "at": [cx, cy], "notepadActive": fg_a }),
    );

    // ---- grey while another window is active -----------------------------------
    match &second {
        Some((_, b)) => {
            let _ = h.call("window.focus", json!({ "hwnd": b }));
            sleep(600);
            let px = pixel_at(cx, cy);
            let fg = unsafe { GetForegroundWindow() }.0 as isize as i64;
            r.check(
                GREY_INACTIVE,
                fg != a && px.is_some_and(greyish),
                json!({ "pixel": px.map(Rgb::hex), "foreground": fg, "foregroundClass": class_name(hwnd_from_i64(fg)) }),
            );
        }
        None => r.skip(GREY_INACTIVE, "a second Notepad could not be opened"),
    }

    // ---- back on top when raised by the helper (a Dock click) --------------------
    // The second Notepad is in front; raising Notepad again through window.focus
    // must bring its overlay back over it at once (Windows CI once showed the
    // helper's own raise was not reported, leaving Windows' buttons visible).
    match &second {
        Some(_) => {
            let ov = overlay_of(&status(h), a)
                .map(|o| o.get("overlay").and_then(Value::as_i64).unwrap_or(0))
                .unwrap_or(0);
            let start = Instant::now();
            let _ = h.call("window.focus", json!({ "hwnd": a }));
            let above = |ov: i64| unsafe {
                GetWindow(hwnd_from_i64(a), GW_HWNDPREV)
                    .map(|w| w.0 as isize as i64 == ov)
                    .unwrap_or(false)
            };
            let on_top = ov != 0 && wait_until(1000, || above(ov));
            let ms = start.elapsed().as_millis() as u64;
            sleep(150);
            let px = pixel_at(cx, cy);
            r.check(
                ON_TOP,
                on_top && px.is_some_and(reddish),
                json!({ "overlay": ov, "onTop": on_top, "ms": ms, "pixel": px.map(Rgb::hex), "at": [cx, cy] }),
            );
        }
        None => r.skip(ON_TOP, "a second Notepad could not be opened"),
    }

    // ---- symbols on hover ------------------------------------------------------
    let _ = h.call("window.focus", json!({ "hwnd": a }));
    sleep(400);
    let plain = capture(&close);
    move_mouse(cx, cy);
    sleep(400);
    let hovered = capture(&close);
    let changed = match (&plain, &hovered) {
        (Some(p), Some(q)) if p.len() == q.len() => differing(p, q),
        _ => 0,
    };
    r.check(
        HOVER,
        changed >= 4,
        json!({ "changedPixels": changed, "box": [close.left, close.top, close.w(), close.h()], "hoverCentre": pixel_at(cx, cy).map(Rgb::hex) }),
    );
    move_mouse(away.0, away.1);
    sleep(200);

    // ---- yellow minimizes ------------------------------------------------------
    let ah = hwnd_from_i64(a);
    let (ov_now, _) = wait_overlay(h, a, 2000, |_| true);
    let yellow = ov_now
        .as_ref()
        .map(|o| button(o, "minimize"))
        .unwrap_or(min);
    let (yx, yy) = centre(&yellow);
    let sent = click(yx, yy);
    let minimized = wait_until(3000, || unsafe { IsIconic(ah).as_bool() });
    r.check(
        YELLOW,
        minimized,
        json!({ "at": [yx, yy], "inputsSent": sent, "minimized": minimized }),
    );
    move_mouse(away.0, away.1);
    let _ = h.call("window.restore", json!({ "hwnd": a }));
    let restored = wait_until(3000, || unsafe { !IsIconic(ah).as_bool() });
    sleep(600);

    // ---- green maximizes and restores ------------------------------------------
    let (ov_now, st_now) = wait_overlay(h, a, 4000, |_| true);
    match ov_now {
        Some(o) => {
            let before = o["patch"].clone();
            let (gx, gy) = centre(&button(&o, "maximize"));
            let sent1 = click(gx, gy);
            let zoomed = wait_until(3000, || unsafe { IsZoomed(ah).as_bool() });
            move_mouse(away.0, away.1);
            // The overlay follows to the maximized window's buttons (re-probed).
            let (moved, _) = wait_overlay(h, a, 4000, |o| o["patch"] != before);
            let o2 = if moved.is_some() {
                sleep(400);
                wait_overlay(h, a, 2000, |_| true).0
            } else {
                None
            };
            let mut back = false;
            let mut at2 = Value::Null;
            if let Some(o2) = &o2 {
                let (gx2, gy2) = centre(&button(o2, "maximize"));
                at2 = json!([gx2, gy2]);
                click(gx2, gy2);
                back = wait_until(3000, || unsafe { !IsZoomed(ah).as_bool() });
                move_mouse(away.0, away.1);
            }
            r.check(
                GREEN,
                zoomed && back,
                json!({ "restoredAfterYellow": restored, "at": [gx, gy], "inputsSent": sent1, "maximized": zoomed, "overlayFollowed": o2.is_some(), "at2": at2, "restored": back }),
            );
        }
        None => r.check(
            GREEN,
            false,
            json!({ "restoredAfterYellow": restored, "error": "no visible overlay after the restore", "status": st_now }),
        ),
    }

    // ---- DWM corners and border ------------------------------------------------
    let st = status(h);
    let build = st["windowsBuild"].as_u64().unwrap_or(0);
    let border = st["borders"]
        .as_array()
        .and_then(|v| v.iter().find(|b| b["hwnd"] == a).cloned());
    if build >= 22000 {
        r.check(
            BORDER,
            border
                .as_ref()
                .is_some_and(|b| b["corner"] == true && b["border"].is_string()),
            json!({ "border": border, "errors": st["borderErrors"], "build": build }),
        );
    } else {
        r.skip(BORDER, "Windows 10 DWM has no corner or border attributes");
    }

    // ---- red closes the second Notepad -----------------------------------------
    let mut second = second;
    match second.take() {
        Some((mut child_b, b)) => {
            let (ob, stb) = wait_overlay(h, b, 4000, |_| true);
            match ob {
                Some(o) => {
                    let (rx, ry) = centre(&button(&o, "close"));
                    // A modal dialog (File > Save As) disables its owner: Windows'
                    // own buttons do nothing then, and neither may these. Disabled
                    // here the way the dialog does it, then enabled again.
                    let bh = hwnd_from_i64(b);
                    unsafe {
                        let _ = EnableWindow(bh, false);
                    }
                    let was_disabled = unsafe { !IsWindowEnabled(bh).as_bool() };
                    let (shown_off, _) = wait_overlay(h, b, 3000, |o| {
                        o["liveEnabled"] == json!([false, false, false])
                    });
                    click(rx, ry);
                    move_mouse(away.0, away.1);
                    sleep(1200);
                    let survived = is_window(b);
                    unsafe {
                        let _ = EnableWindow(bh, true);
                    }
                    r.check(
                        DISABLED,
                        was_disabled && shown_off.is_some() && survived,
                        json!({ "disabled": was_disabled, "liveEnabled": shown_off.map(|o| o["liveEnabled"].clone()), "stillOpen": survived, "at": [rx, ry] }),
                    );
                    if survived {
                        sleep(300);
                        click(rx, ry);
                        move_mouse(away.0, away.1);
                        let closed = wait_until(4000, || !is_window(b));
                        let mut prompt = None;
                        if !closed {
                            prompt = owned_dialog(b);
                            if prompt.is_some() {
                                // Dismiss it with Escape (it is in front).
                                press(&[(0x1B, true), (0x1B, false)]);
                                sleep(300);
                            }
                        }
                        r.check(
                            RED,
                            closed,
                            json!({ "at": [rx, ry], "closed": closed, "savePromptAppeared": prompt.is_some() }),
                        );
                    } else {
                        r.skip(RED, "the red button already closed the disabled Notepad");
                    }
                }
                None => {
                    r.skip(DISABLED, "no visible overlay on the second Notepad");
                    r.check(
                        RED,
                        false,
                        json!({ "error": "no visible overlay on the second Notepad", "skipped": skipped_of(&stb, b) }),
                    );
                }
            }
            if is_window(b) {
                close_window(b);
            }
            let _ = child_b.kill();
        }
        None => {
            r.skip(DISABLED, "a second Notepad could not be opened");
            r.skip(RED, "a second Notepad could not be opened");
        }
    }

    // ---- Chromium: report only ---------------------------------------------------
    browser_report(r, h, "EDGE", "Microsoft Edge", "msedge.exe", EDGE_PATHS);
    browser_report(r, h, "CHROME", "Google Chrome", "chrome.exe", CHROME_PATHS);

    // ---- off ---------------------------------------------------------------------
    let before = status(h);
    let overlay_hwnds: Vec<i64> = before["overlays"]
        .as_array()
        .map(|v| v.iter().filter_map(|o| o["overlay"].as_i64()).collect())
        .unwrap_or_default();
    let reply = h.call(
        "chrome.configure",
        json!({ "trafficLights": false, "border": "default" }),
    );
    sleep(300);
    let after = status(h);
    let none_left = after["overlays"].as_array().is_some_and(|v| v.is_empty())
        && after["borders"].as_array().is_some_and(|v| v.is_empty());
    let destroyed = overlay_hwnds.iter().all(|w| !is_window(*w));
    r.check(
        OFF,
        reply.as_ref().is_ok_and(|v| v["overlays"] == 0) && none_left && destroyed,
        json!({ "reply": reply, "overlaysBefore": overlay_hwnds.len(), "destroyed": destroyed, "after": after }),
    );

    cleanup(h, &mut child_a, a, None);
}

fn cleanup(h: &mut Helper, child_a: &mut Child, a: i64, second: Option<(Child, i64)>) {
    let _ = h.call(
        "chrome.configure",
        json!({ "trafficLights": false, "border": "default" }),
    );
    close_window(a);
    if let Some((mut c, b)) = second {
        close_window(b);
        sleep(300);
        let _ = c.kill();
    }
    sleep(300);
    let _ = child_a.kill();
}

const EDGE_PATHS: &[&str] = &[
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
];
const CHROME_PATHS: &[&str] = &[
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
];

fn app_path(exe: &str) -> Option<String> {
    let sub = HSTRING::from(format!(
        r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe}"
    ));
    for root in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        if let Some(p) = reg_default(root, &sub) {
            let p = p.trim().trim_matches('"').to_string();
            if std::path::Path::new(&p).is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn reg_default(root: HKEY, sub: &HSTRING) -> Option<String> {
    let mut buf = vec![0u16; 1024];
    let mut len = (buf.len() * 2) as u32;
    let r = unsafe {
        RegGetValueW(
            root,
            sub,
            PCWSTR::null(),
            RRF_RT_REG_SZ,
            None,
            Some(buf.as_mut_ptr() as *mut c_void),
            Some(&mut len),
        )
    };
    if r.0 != 0 {
        return None;
    }
    let n = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    Some(String::from_utf16_lossy(&buf[..n]))
}

/// Opens a Chromium browser with a throw-away profile and reports whether its
/// caption buttons were found by hit-test and an overlay placed. Passes either
/// way: this is evidence for the spec's open question, not a requirement.
fn browser_report(
    r: &mut Report,
    h: &mut Helper,
    tag: &str,
    name: &str,
    exe: &str,
    paths: &[&str],
) {
    let test = format!(
        "{name}: caption buttons found by hit-test and an overlay placed (report only: {tag}_OVERLAY=found|not-found)"
    );
    let path = app_path(exe).or_else(|| {
        paths
            .iter()
            .find(|p| std::path::Path::new(p).is_file())
            .map(|p| p.to_string())
    });
    let Some(path) = path else {
        println!(
            "{}",
            json!({ "info": format!("{tag}_OVERLAY=not-found"), "reason": format!("{name} is not installed") })
        );
        r.skip(&test, &format!("{name} is not installed"));
        return;
    };
    let _ = h.call(
        "chrome.configure",
        json!({ "trafficLights": true, "border": "mac", "appearance": "light" }),
    );
    let profile = std::env::temp_dir().join(format!(
        "yourmac-selftest-{}-{}",
        exe.trim_end_matches(".exe"),
        std::process::id()
    ));
    h.clear_events();
    let child = Command::new(&path)
        .arg(format!("--user-data-dir={}", profile.display()))
        .args([
            "--no-first-run",
            "--no-default-browser-check",
            "--disable-sync",
            "--new-window",
            "about:blank",
        ])
        .spawn();
    let Ok(mut child) = child else {
        println!(
            "{}",
            json!({ "info": format!("{tag}_OVERLAY=not-found"), "reason": "could not start", "path": path })
        );
        r.check(
            &test,
            true,
            json!({ format!("{tag}_OVERLAY"): "not-found", "reason": "could not start", "path": path }),
        );
        return;
    };
    let lower = exe.to_lowercase();
    let created = h.wait_event("window.created", 20, |d| {
        d["exe"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .ends_with(&lower)
    });
    let hwnd = created.as_ref().and_then(|d| d["hwnd"].as_i64());
    let mut detail = json!({ "path": path, "window": created });
    let mut found = false;
    if let Some(w) = hwnd {
        let _ = h.call("window.focus", json!({ "hwnd": w }));
        // Evaluated on show and retried at +0.3, +1 and +2.5 s.
        let end = Instant::now() + Duration::from_secs(7);
        loop {
            let st = status(h);
            if let Some(o) = overlay_of(&st, w) {
                found = true;
                detail["overlay"] = o;
                break;
            }
            let sk = skipped_of(&st, w);
            // Settled: a final reason, or the hit-test probe failed three times.
            let settled = sk.as_ref().is_some_and(|s| {
                s["reason"] != "buttonsNotFound" || s["tries"].as_u64().unwrap_or(0) >= 3
            });
            if settled || Instant::now() >= end {
                detail["skipped"] = sk.unwrap_or(Value::Null);
                break;
            }
            sleep(300);
        }
        detail["className"] = json!(class_name(hwnd_from_i64(w)));
        detail["pid"] = json!(window_pid(hwnd_from_i64(w)));
        close_window(w);
    } else {
        detail["error"] = json!("no browser window was reported within 20 s");
    }
    let verdict = if found { "found" } else { "not-found" };
    println!(
        "{}",
        json!({ "info": format!("{tag}_OVERLAY={verdict}"), "detail": detail })
    );
    detail[format!("{tag}_OVERLAY")] = json!(verdict);
    r.check(&test, true, detail);
    sleep(1500);
    let _ = child.kill();
    let _ = child.wait();
    sleep(500);
    let _ = std::fs::remove_dir_all(&profile);
}
