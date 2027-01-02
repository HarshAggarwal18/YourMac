//! The Windows helper server.
//!
//! Threads:
//! - UI thread: hidden window, WinEvent hooks, AppBars, all Win32 window calls.
//! - stdin reader: parses requests and wakes the UI thread.
//! - stdout writer: the only thread that writes to stdout.
//! - keyboard hook thread (hook.rs), started on demand.
//! - animation thread (genie.rs), started on demand: the Genie for real windows.
//! - window-buttons thread (overlay.rs), started on demand: Mac traffic lights
//!   over real app windows and their DWM corners/borders (chrome.rs).
//! - short-lived workers for slow calls (snapshots, process lists).
//!
//! Re-entrancy rule: Win32 callbacks (WinEvents, AppBar notifications, sent
//! messages) never touch server state directly. They push a `Job`, and jobs run
//! one at a time from the message loop.

pub mod appbar;
pub mod apps;
pub mod chrome;
pub mod cursors;
pub mod deep_theme;
pub mod genie;
pub mod hook;
pub mod overlay;
pub mod power;
pub mod procs;
pub mod selftest;
pub mod snapshot;
pub mod taskbar;
pub mod tracker;
pub mod tweaks;
pub mod util;
pub mod watchdog;

use crate::keys::Hotkey;
use crate::protocol::{self, arg_bool, arg_i64, arg_str, event, Request};
use crate::state::{load, save, ShellState};
use serde_json::{json, Value};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, Write};
use std::sync::atomic::{AtomicIsize, Ordering};
use std::sync::mpsc;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use util::*;
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::Graphics::Gdi::{EnumDisplayMonitors, HDC, HMONITOR};
use windows::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::RemoteDesktop::{
    WTSRegisterSessionNotification, NOTIFY_FOR_THIS_SESSION,
};
use windows::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::*;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const PROTOCOL: u32 = 1;

pub const WM_APP_RUN: u32 = WM_APP + 1;
pub const WM_APP_EMERGENCY: u32 = WM_APP + 2;
const WM_APP_REMOTE: u32 = WM_APP + 3;
const TIMER_FLUSH: usize = 1;
const TIMER_RECONCILE: usize = 2;
const TIMER_REHIDE: usize = 3;
/// While the Genie is on: re-read the foreground window's position, so a window
/// minimized by its own button starts its Genie from where it really was.
const TIMER_GEOM: usize = 4;
/// How long a minimize the helper asked for counts as "ours", not external.
const SELF_MINIMIZE_WINDOW: Duration = Duration::from_secs(5);

static OUT: OnceLock<mpsc::Sender<String>> = OnceLock::new();
static SERVER_HWND: AtomicIsize = AtomicIsize::new(0);

pub fn emit(line: String) {
    if let Some(tx) = OUT.get() {
        let _ = tx.send(line);
    }
}

pub fn post_server(msg: u32) {
    let h = SERVER_HWND.load(Ordering::SeqCst);
    if h != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(h as *mut _)), msg, WPARAM(0), LPARAM(0));
        }
    }
}

pub enum Job {
    Command(Request),
    WinEvent { event: u32, hwnd: i64 },
    AppBarNotify { hwnd: i64, code: u32, param: isize },
    Timer(usize),
    TaskbarCreated,
    DisplayChange,
    Session(u32),
    Emergency,
    StdinClosed,
    // From the animation thread: a minimize counted as the helper's own did not
    // happen (the window was already minimized, or Windows refused).
    Unmark(i64),
    // From the pointer worker and watcher (win/cursors.rs).
    Cursors(cursors::Msg),
}

thread_local! {
    static JOBS: RefCell<VecDeque<Job>> = const { RefCell::new(VecDeque::new()) };
    static SERVER: RefCell<Option<Server>> = const { RefCell::new(None) };
}

pub fn push_job(job: Job) {
    JOBS.with(|q| q.borrow_mut().push_back(job));
    post_server(WM_APP_RUN);
}

fn drain() {
    SERVER.with(|cell| {
        // Already draining further up the stack: the outer loop will pick jobs up.
        let Ok(mut guard) = cell.try_borrow_mut() else {
            return;
        };
        let Some(server) = guard.as_mut() else { return };
        while let Some(job) = JOBS.with(|q| q.borrow_mut().pop_front()) {
            server.run(job);
        }
    });
}

struct Server {
    hwnd: HWND,
    tracker: tracker::Tracker,
    bars: appbar::AppBars,
    state: ShellState,
    state_path: std::path::PathBuf,
    watchdog: bool,
    hooks: Vec<HWINEVENTHOOK>,
    recovered: bool,
    flush_pending: bool,
    last_foreground: i64,
    genie: crate::genie::Config,
    /// The last on-screen position of each app window (while the Genie is on).
    geom: HashMap<i64, genie::Geom>,
    /// Windows the helper minimized itself, so their minimize is not "external".
    self_minimized: HashMap<i64, Instant>,
}

fn foreground_json(t: &tracker::Tracker, h: HWND) -> Value {
    let hwnd = hwnd_to_i64(h);
    let pid = window_pid(h);
    let app = t.known.get(&hwnd).map(|i| i.json());
    json!({ "hwnd": hwnd, "pid": pid, "own": t.excluded_pids.contains(&pid), "className": class_name(h), "app": app })
}

impl Server {
    fn run(&mut self, job: Job) {
        match job {
            Job::Command(req) => {
                let id = req.id;
                match self.command(&req) {
                    Ok(Some(v)) => emit(protocol::ok(id, v)),
                    Ok(None) => {} // answered later by a worker thread
                    Err(e) => emit(protocol::err(id, e)),
                }
            }
            Job::WinEvent { event: ev, hwnd } => self.win_event(ev, hwnd),
            Job::AppBarNotify { hwnd, code, param } => self.appbar_notify(hwnd, code, param),
            Job::Timer(TIMER_FLUSH) => {
                unsafe {
                    let _ = KillTimer(Some(self.hwnd), TIMER_FLUSH);
                }
                self.flush_pending = false;
                let changes = self.tracker.flush();
                self.report(changes);
            }
            Job::Timer(TIMER_RECONCILE) => {
                let (changes, _) = self.tracker.reconcile();
                self.report(changes);
            }
            Job::Timer(TIMER_REHIDE) => {
                unsafe {
                    let _ = KillTimer(Some(self.hwnd), TIMER_REHIDE);
                }
                if self.state.taskbar_hidden {
                    taskbar::rehide();
                }
            }
            Job::Timer(TIMER_GEOM) => {
                let fg = hwnd_to_i64(unsafe { GetForegroundWindow() });
                if self.tracker.known.contains_key(&fg) {
                    self.remember_geom(fg);
                }
            }
            Job::Timer(_) => {}
            Job::TaskbarCreated => {
                // Explorer restarted: it forgot our AppBars and shows its taskbar again.
                self.bars.reregister();
                if self.state.taskbar_hidden {
                    let original = self.state.taskbar_original_state.unwrap_or(0);
                    taskbar::set_state(
                        taskbar::ABS_AUTOHIDE_ | (original & taskbar::ABS_ALWAYSONTOP_),
                    );
                    taskbar::rehide();
                }
                self.sync_state();
                emit(event(
                    "explorer.restarted",
                    json!({ "appbars": self.bars.list() }),
                ));
            }
            Job::DisplayChange => {
                let changed = self.bars.refresh();
                emit(event(
                    "displays.changed",
                    json!({ "displays": displays(), "appbars": changed }),
                ));
            }
            Job::Session(code) => {
                // 7 = WTS_SESSION_LOCK, 8 = WTS_SESSION_UNLOCK. Key-ups during a lock go
                // to the secure desktop, so forget held keys either way.
                hook::reset();
                let name = match code {
                    7 => "lock",
                    8 => "unlock",
                    5 => "logon",
                    6 => "logoff",
                    1 => "consoleConnect",
                    2 => "consoleDisconnect",
                    _ => "other",
                };
                emit(event("session", json!({ "state": name, "code": code })));
            }
            Job::Emergency => {
                self.restore_all(false);
                emit(event("emergency", json!({ "restored": true })));
                flush_and_exit(0);
            }
            Job::StdinClosed => {
                // Electron is gone (quit or crashed): undo everything and leave.
                self.restore_all(false);
                flush_and_exit(0);
            }
            Job::Unmark(hwnd) => {
                self.self_minimized.remove(&hwnd);
            }
            Job::Cursors(m) => {
                cursors::on_message(&mut self.state, &self.state_path, &mut self.watchdog, m)
            }
        }
    }

    fn report(&mut self, changes: Vec<tracker::Change>) {
        for c in changes {
            match c {
                tracker::Change::Created(i) => {
                    if !i.minimized && self.genie.effect.is_some() {
                        self.remember_geom(i.hwnd);
                    }
                    emit(event("window.created", i.json()))
                }
                tracker::Change::Changed(i) => {
                    if !i.minimized && self.genie.effect.is_some() {
                        self.remember_geom(i.hwnd);
                    }
                    emit(event("window.changed", i.json()))
                }
                tracker::Change::Destroyed(h) => {
                    self.geom.remove(&h);
                    self.self_minimized.remove(&h);
                    emit(event("window.destroyed", json!({ "hwnd": h })))
                }
            }
        }
    }

    // ---- Genie ------------------------------------------------------------

    fn remember_geom(&mut self, hwnd: i64) {
        if let Some(g) = genie::Geom::live(hwnd_from_i64(hwnd)) {
            self.geom.insert(hwnd, g);
        }
    }

    fn mark_self_minimized(&mut self, hwnd: i64) {
        let now = Instant::now();
        self.self_minimized
            .retain(|_, at| now.duration_since(*at) < SELF_MINIMIZE_WINDOW);
        self.self_minimized.insert(hwnd, now);
    }

    fn take_self_minimized(&mut self, hwnd: i64) -> bool {
        self.self_minimized
            .remove(&hwnd)
            .is_some_and(|at| at.elapsed() < SELF_MINIMIZE_WINDOW)
    }

    /// Where a minimized window was on screen, which is also where Windows will
    /// put it back, and how to show it: the last position seen (this also covers
    /// snapped windows), else GetWindowPlacement's normal position, or the work
    /// area when it restores to maximized.
    fn resting_place(&self, h: HWND) -> Option<(genie::Geom, SHOW_WINDOW_CMD)> {
        let hwnd = hwnd_to_i64(h);
        let mut wp = WINDOWPLACEMENT {
            length: std::mem::size_of::<WINDOWPLACEMENT>() as u32,
            ..Default::default()
        };
        let have_wp = unsafe { GetWindowPlacement(h, &mut wp) }.is_ok();
        let to_max = have_wp && wp.flags.0 & WPF_RESTORETOMAXIMIZED.0 != 0;
        let cmd = if to_max { SW_SHOWMAXIMIZED } else { SW_RESTORE };
        let cached = self.geom.get(&hwnd).copied();
        let work_of = |r: &windows::Win32::Foundation::RECT| {
            monitor_at((r.left + r.right) / 2, (r.top + r.bottom) / 2).work
        };
        if let Some(c) = cached {
            let w = work_of(&c.frame);
            let is_max = (c.frame.left - w.left).abs() <= 2
                && (c.frame.top - w.top).abs() <= 2
                && (c.frame.right - w.right).abs() <= 2
                && (c.frame.bottom - w.bottom).abs() <= 2;
            if to_max == is_max || !have_wp {
                return Some((c, cmd));
            }
        }
        if !have_wp {
            return None;
        }
        let normal = genie::workspace_to_screen(h, wp.rcNormalPosition);
        if to_max {
            // The maximized frame is the work area; DWM's size of the window fixes the borders.
            let base = cached.map(|c| c.frame).unwrap_or(normal);
            return Some((
                genie::Geom {
                    frame: work_of(&base),
                    insets: [0; 4],
                },
                cmd,
            ));
        }
        let insets = cached.map(|c| c.insets).unwrap_or_else(|| {
            let dpi = monitor_at(
                (normal.left + normal.right) / 2,
                (normal.top + normal.bottom) / 2,
            )
            .dpi;
            genie::guess_borders(h, dpi)
        });
        let frame = windows::Win32::Foundation::RECT {
            left: normal.left + insets[0],
            top: normal.top + insets[1],
            right: normal.right - insets[2],
            bottom: normal.bottom - insets[3],
        };
        (frame.right - frame.left >= 2 && frame.bottom - frame.top >= 2)
            .then_some((genie::Geom { frame, insets }, cmd))
    }

    /// EVENT_SYSTEM_MINIMIZESTART for a window the helper did not minimize itself:
    /// its own minimize button, Win+Down, or another program.
    fn external_minimize(&mut self, hwnd: i64) {
        if self.take_self_minimized(hwnd) {
            return;
        }
        let Some(effect) = self.genie.effect else {
            return;
        };
        // Only app windows the tracker knows, and only if they were on screen.
        match self.tracker.known.get(&hwnd) {
            Some(info) if !info.minimized => {}
            _ => return,
        }
        let Some(dock) = self.genie.external_destination(hwnd) else {
            return;
        };
        let h = hwnd_from_i64(hwnd);
        let geom = genie::Geom::live(h).or_else(|| self.resting_place(h).map(|(g, _)| g));
        let req = genie::Request {
            kind: genie::Kind::External,
            hwnd,
            id: None,
            effect,
            duration_ms: self.genie.duration_ms,
            side: self.genie.side,
            dock,
            geom,
            show_cmd: SW_MINIMIZE,
        };
        if let Err(e) = genie::submit(req) {
            genie::report_failure(hwnd, true, &e);
        }
    }

    fn set_geom_tracking(&mut self, on: bool) {
        unsafe {
            if on {
                SetTimer(Some(self.hwnd), TIMER_GEOM, 250, None);
            } else {
                let _ = KillTimer(Some(self.hwnd), TIMER_GEOM);
            }
        }
        if on {
            let known: Vec<(i64, bool)> = self
                .tracker
                .known
                .iter()
                .map(|(h, i)| (*h, i.minimized))
                .collect();
            for (hwnd, minimized) in known {
                if !minimized {
                    self.remember_geom(hwnd);
                }
            }
        }
    }

    fn configure_genie(&mut self, a: &Value) -> Result<Value, String> {
        let mut cfg = self.genie.clone();
        cfg.apply(a)?;
        let original = if cfg.effect.is_some() {
            self.ensure_watchdog()?;
            if self.state.minimize_animation_original.is_none() {
                let now = genie::min_animate()
                    .ok_or("could not read Windows' minimize animation setting")?;
                // Record the original before changing anything.
                self.state.minimize_animation_original = Some(now);
                self.state.helper_pid = std::process::id();
                if let Err(e) = save(&self.state_path, &self.state) {
                    self.state.minimize_animation_original = None;
                    return Err(format!(
                        "could not write the recovery record, nothing was changed: {e}"
                    ));
                }
            }
            genie::set_min_animate(0);
            let _ = genie::warm_up();
            self.set_geom_tracking(true);
            self.state.minimize_animation_original
        } else {
            let original = self.state.minimize_animation_original;
            if let Some(v) = original {
                if !genie::set_min_animate(v) {
                    return Err("Windows refused to turn its minimize animation back on".into());
                }
                self.state.minimize_animation_original = None;
                self.sync_state();
            }
            self.set_geom_tracking(false);
            original
        };
        self.genie = cfg;
        Ok(json!({
            "ok": true,
            "effect": self.genie.effect.map(|e| e.name()).unwrap_or("off"),
            "durationMs": self.genie.duration_ms,
            "side": self.genie.side.name(),
            "systemMinimizeAnimation": { "original": original, "now": genie::min_animate() },
        }))
    }

    /// A plain minimize the helper asks for itself (no Genie). Marked as the
    /// helper's own only when a minimize really follows, so a window that was
    /// already minimized, or that Windows refused to minimize, still gets the
    /// animation the next time it is minimized some other way.
    fn plain_minimize(&mut self, h: HWND) -> bool {
        let hwnd = hwnd_to_i64(h);
        if unsafe { IsIconic(h).as_bool() } {
            return true;
        }
        self.mark_self_minimized(hwnd);
        let ok = tracker::minimize(h);
        if !ok {
            self.self_minimized.remove(&hwnd);
        }
        ok
    }

    fn minimize(&mut self, req: &Request) -> Result<Option<Value>, String> {
        let a = &req.args;
        let h = Self::hwnd_arg(a)?;
        let hwnd = hwnd_to_i64(h);
        let to = crate::genie::rect_arg(a, "to")?;
        // Minimized again while it was still coming out of the Dock (the restore
        // animation plays with the window still minimized): it stays there.
        if genie::cancel_restore(hwnd) {
            return Ok(Some(json!({ "ok": true, "animated": false })));
        }
        if let (Some(effect), Some(dock)) = (self.genie.effect, self.genie.destination(hwnd, to)) {
            if unsafe { !IsIconic(h).as_bool() } {
                // The animation thread unmarks it if no minimize follows.
                self.mark_self_minimized(hwnd);
                let r = genie::Request {
                    kind: genie::Kind::Minimize,
                    hwnd,
                    id: Some(req.id),
                    effect,
                    duration_ms: self.genie.duration_ms,
                    side: self.genie.side,
                    dock,
                    geom: None,
                    show_cmd: SW_MINIMIZE,
                };
                match genie::submit(r) {
                    Ok(()) => return Ok(None), // the animation thread answers
                    Err(e) => genie::report_failure(hwnd, true, &e),
                }
            }
        }
        Ok(Some(
            json!({ "ok": self.plain_minimize(h), "animated": false }),
        ))
    }

    fn restore(&mut self, req: &Request) -> Result<Option<Value>, String> {
        let a = &req.args;
        let h = Self::hwnd_arg(a)?;
        let hwnd = hwnd_to_i64(h);
        let from = crate::genie::rect_arg(a, "from")?;
        if let (Some(effect), Some(dock)) = (self.genie.effect, from) {
            if unsafe { IsIconic(h).as_bool() } {
                match self.resting_place(h) {
                    Some((geom, show_cmd)) => {
                        let r = genie::Request {
                            kind: genie::Kind::Restore,
                            hwnd,
                            id: Some(req.id),
                            effect,
                            duration_ms: self.genie.duration_ms,
                            side: self.genie.side,
                            dock,
                            geom: Some(geom),
                            show_cmd,
                        };
                        match genie::submit(r) {
                            Ok(()) => return Ok(None),
                            Err(e) => genie::report_failure(hwnd, false, &e),
                        }
                    }
                    None => genie::report_failure(
                        hwnd,
                        false,
                        "the window's restored position is not known",
                    ),
                }
            }
        }
        Ok(Some(
            json!({ "ok": tracker::restore(h), "animated": false }),
        ))
    }

    fn win_event(&mut self, ev: u32, hwnd: i64) {
        let h = hwnd_from_i64(hwnd);
        if ev == EVENT_OBJECT_SHOW
            && self.state.taskbar_hidden
            && taskbar::is_taskbar_class(&class_name(h))
        {
            // Something (the Start menu, Win+T, Explorer) showed the taskbar again.
            unsafe {
                SetTimer(Some(self.hwnd), TIMER_REHIDE, 50, None);
            }
            return;
        }
        if ev == EVENT_SYSTEM_MINIMIZESTART {
            // Before the tracker re-reads the window: its entry still has the old state.
            self.external_minimize(hwnd);
        }
        self.tracker.dirty.insert(hwnd);
        if ev == EVENT_SYSTEM_FOREGROUND {
            // Report focus changes immediately; the menu bar follows them.
            let changes = self.tracker.flush();
            self.report(changes);
            if hwnd != self.last_foreground {
                self.last_foreground = hwnd;
                emit(event("foreground", foreground_json(&self.tracker, h)));
            }
            return;
        }
        if !self.flush_pending {
            self.flush_pending = true;
            unsafe {
                SetTimer(Some(self.hwnd), TIMER_FLUSH, 40, None);
            }
        }
    }

    fn appbar_notify(&mut self, hwnd: i64, code: u32, param: isize) {
        const ABN_POSCHANGED: u32 = 1;
        const ABN_FULLSCREENAPP: u32 = 2;
        match code {
            ABN_POSCHANGED => {
                let changed = self.bars.refresh();
                if !changed.is_empty() {
                    emit(event("appbar.changed", json!({ "appbars": changed })));
                }
            }
            ABN_FULLSCREENAPP => {
                if let Some(bar) = self.bars.by_hwnd(hwnd) {
                    // A full-screen app (video, game, slideshow) opened or closed on this bar's display.
                    emit(event(
                        "appbar.fullscreen",
                        json!({ "id": bar.id, "active": param != 0 }),
                    ));
                }
            }
            _ => {}
        }
    }

    fn sync_state(&mut self) {
        self.state.appbars = self.bars.hwnds();
        self.state.helper_pid = std::process::id();
        let _ = save(&self.state_path, &self.state);
    }

    fn ensure_watchdog(&mut self) -> Result<(), String> {
        if self.watchdog {
            return Ok(());
        }
        self.state.helper_pid = std::process::id();
        save(&self.state_path, &self.state)
            .map_err(|e| format!("could not write the recovery record: {e}"))?;
        watchdog::ensure_started(std::process::id())
            .map_err(|e| format!("could not start the watchdog: {e}"))?;
        self.watchdog = true;
        Ok(())
    }

    fn restore_all(&mut self, keep_autohide: bool) {
        hook::stop();
        // Traffic-light overlays go, and the DWM corners/borders are reset.
        overlay::stop_all();
        self.bars.remove_all();
        self.state.appbars.clear();
        if self.state.taskbar_hidden {
            taskbar::restore(&mut self.state, keep_autohide);
        }
        // A window the person just asked back from the Dock is not left minimized
        // because the helper leaves before its animation ends.
        genie::finish_pending_restores();
        // Windows' own minimize animation comes back, and with it the Genie goes off.
        if let Some(original) = self.state.minimize_animation_original {
            // Keep it in the record if Windows refuses, so the watchdog or --restore retries.
            if genie::set_min_animate(original) {
                self.state.minimize_animation_original = None;
            }
        }
        if self.genie.effect.take().is_some() {
            self.set_geom_tracking(false);
        }
        // Windows settings from tweaks.apply, where they are still what YourMac wrote.
        tweaks::restore_recorded(&mut self.state, None, true);
        // Windows' own pointers, where they are still what YourMac wrote.
        cursors::restore_recorded(&mut self.state, true);
        let _ = save(&self.state_path, &self.state);
    }

    fn hwnd_arg(args: &Value) -> Result<HWND, String> {
        let v = arg_i64(args, "hwnd").ok_or("hwnd is required")?;
        let h = hwnd_from_i64(v);
        if unsafe { IsWindow(Some(h)).as_bool() } {
            Ok(h)
        } else {
            Err("that window no longer exists".into())
        }
    }

    fn command(&mut self, req: &Request) -> Result<Option<Value>, String> {
        // YourMac's own actions on a window (Dock clicks, the switcher, Genie
        // restores, zoom, moves) may not reach the window-buttons thread as
        // WinEvents: tell it to re-check that window's overlay (position and
        // z-order) over the next moments. Checks run later, so calling this
        // before the action is fine.
        if matches!(
            req.cmd.as_str(),
            "window.focus"
                | "window.restore"
                | "window.zoom"
                | "window.setBounds"
                | "window.placeAboveDesktop"
                | "window.minimize"
        ) {
            if let Some(v) = arg_i64(&req.args, "hwnd") {
                overlay::nudge(v as isize);
            }
        }
        let a = &req.args;
        let v = match req.cmd.as_str() {
            "hello" => {
                if let Some(pids) = a.get("ownPids").and_then(Value::as_array) {
                    self.tracker.excluded_pids = pids
                        .iter()
                        .filter_map(Value::as_u64)
                        .map(|p| p as u32)
                        .collect();
                }
                self.tracker.excluded_pids.push(std::process::id());
                overlay::set_excluded(&self.tracker.excluded_pids);
                let (changes, _) = self.tracker.reconcile();
                drop(changes); // initial state is fetched with windows.list
                json!({ "version": VERSION, "protocol": PROTOCOL, "pid": std::process::id(), "recovered": self.recovered })
            }
            "ping" => json!({ "pong": true }),
            "displays.list" => displays(),
            "windows.list" => {
                let (changes, order) = self.tracker.reconcile();
                drop(changes);
                Value::Array(
                    order
                        .iter()
                        .filter_map(|h| self.tracker.known.get(h))
                        .map(|i| i.json())
                        .collect(),
                )
            }
            "window.info" => {
                let h = Self::hwnd_arg(a)?;
                self.tracker
                    .info(hwnd_to_i64(h))
                    .map(|i| i.json())
                    .unwrap_or(Value::Null)
            }
            "window.focus" => json!({ "foreground": tracker::focus(Self::hwnd_arg(a)?) }),
            "window.minimize" => return self.minimize(req),
            "window.hide" => {
                // Hide is not a minimize into the Dock: no Genie.
                let h = Self::hwnd_arg(a)?;
                if genie::cancel_restore(hwnd_to_i64(h)) {
                    json!({ "ok": true })
                } else {
                    json!({ "ok": self.plain_minimize(h) })
                }
            }
            "window.restore" => return self.restore(req),
            "genie.configure" => self.configure_genie(a)?,
            // Answered by the window-buttons thread (win/overlay.rs).
            "chrome.configure" => {
                return overlay::configure(req.id, a, &self.tracker.excluded_pids)
            }
            "chrome.status" => return overlay::status(req.id),
            "window.zoom" => json!({ "ok": tracker::zoom(Self::hwnd_arg(a)?) }),
            "window.close" => json!({ "ok": tracker::close(Self::hwnd_arg(a)?) }),
            "window.setBounds" => {
                let h = Self::hwnd_arg(a)?;
                let g = |k| {
                    arg_i64(a, k)
                        .map(|v| v as i32)
                        .ok_or(format!("{k} is required"))
                };
                json!({ "ok": tracker::set_bounds(h, g("x")?, g("y")?, g("w")?, g("h")?) })
            }
            "window.placeAboveDesktop" => {
                json!({ "ok": tracker::place_above_desktop(Self::hwnd_arg(a)?) })
            }
            "windows.minimizeAll" => {
                let except: Vec<i64> = a
                    .get("except")
                    .and_then(Value::as_array)
                    .map(|v| v.iter().filter_map(Value::as_i64).collect())
                    .unwrap_or_default();
                let mut done = Vec::new();
                let targets: Vec<i64> = self
                    .tracker
                    .known
                    .iter()
                    .filter(|(hwnd, info)| !info.minimized && !except.contains(hwnd))
                    .map(|(hwnd, _)| *hwnd)
                    .collect();
                for hwnd in targets {
                    // Plain minimizes, like today: no Genie for "minimize all".
                    let h = hwnd_from_i64(hwnd);
                    if unsafe { !IsIconic(h).as_bool() } && self.plain_minimize(h) {
                        done.push(hwnd);
                    }
                }
                json!({ "minimized": done })
            }
            "window.snapshot" => {
                let hwnd = arg_i64(a, "hwnd").ok_or("hwnd is required")?;
                let max_w = arg_i64(a, "maxWidth").unwrap_or(480).clamp(16, 4096) as u32;
                let max_h = arg_i64(a, "maxHeight").unwrap_or(360).clamp(16, 4096) as u32;
                let id = req.id;
                std::thread::spawn(move || {
                    let line = match snapshot::snapshot(hwnd, max_w, max_h) {
                        Ok(s) => protocol::ok(
                            id,
                            json!({ "png": protocol::base64(&s.png), "width": s.width, "height": s.height }),
                        ),
                        Err(e) => protocol::err(id, e),
                    };
                    emit(line);
                });
                return Ok(None);
            }
            "appbar.set" => {
                let id = arg_str(a, "id").ok_or("id is required")?;
                let edge = appbar::edge_from(arg_str(a, "edge").unwrap_or(""))
                    .ok_or("edge must be top, bottom, left or right")?;
                let x = arg_i64(a, "x").ok_or("x is required")? as i32;
                let y = arg_i64(a, "y").ok_or("y is required")? as i32;
                let thickness = arg_i64(a, "thickness").ok_or("thickness is required")? as i32;
                self.ensure_watchdog()?;
                // Record the reservation before making it, so a crash in between is recoverable.
                let r = self.bars.set(id, edge, (x, y), thickness);
                self.sync_state();
                json!({ "rect": rect_json(&r?) })
            }
            "appbar.remove" => {
                let ok = self.bars.remove(arg_str(a, "id").ok_or("id is required")?);
                self.sync_state();
                json!({ "removed": ok })
            }
            "appbar.removeAll" => {
                self.bars.remove_all();
                self.sync_state();
                json!({ "removed": true })
            }
            "appbar.list" => self.bars.list(),
            "taskbar.status" => taskbar::status(),
            "taskbar.hide" => {
                self.ensure_watchdog()?;
                taskbar::hide(
                    &mut self.state,
                    &self.state_path,
                    arg_bool(a, "keepAtLogon").unwrap_or(false),
                )?;
                taskbar::status()
            }
            "taskbar.show" => {
                taskbar::restore(&mut self.state, false);
                self.sync_state();
                taskbar::status()
            }
            "hotkeys.set" => {
                let enabled = arg_bool(a, "enabled").unwrap_or(true);
                if let Some(map) = a.get("hotkeys").and_then(Value::as_object) {
                    let mut mask = crate::keys::ALL_ENABLED;
                    for (k, on) in map {
                        if let Some(h) = Hotkey::from_id(k) {
                            if on.as_bool() == Some(false) {
                                mask &= !h.bit();
                            }
                        }
                    }
                    hook::MASK.store(mask, Ordering::SeqCst);
                }
                if enabled {
                    hook::start()?;
                }
                hook::ENABLED.store(enabled, Ordering::SeqCst);
                json!({ "enabled": enabled, "running": hook::running(), "mask": hook::MASK.load(Ordering::SeqCst) })
            }
            "hotkeys.reset" => {
                hook::reset();
                json!({ "ok": true })
            }
            "power" => {
                let action = arg_str(a, "action").ok_or("action is required")?;
                if action != "lock" && action != "sleep" {
                    // Leaving the session: restore first so nothing is left behind.
                    self.restore_all(self.state.keep_autohide_at_logon);
                }
                power::run(action)?;
                json!({ "ok": true })
            }
            "processes.list" => {
                let id = req.id;
                std::thread::spawn(move || {
                    emit(match procs::list() {
                        Ok(v) => protocol::ok(id, v),
                        Err(e) => protocol::err(id, e),
                    })
                });
                return Ok(None);
            }
            "system.counters" => procs::system(),
            "tweaks.apply" => {
                tweaks::apply(&mut self.state, &self.state_path, &mut self.watchdog, a)?
            }
            "tweaks.status" => tweaks::status(&self.state),
            "tweaks.restore" => tweaks::restore_command(&mut self.state, &self.state_path, a)?,
            // Mac-style pointers (win/cursors.rs); apply, preview and
            // validatePack answer from worker threads.
            c if c.starts_with("cursors.") => {
                return cursors::command(&mut self.state, &self.state_path, &mut self.watchdog, req)
            }
            // Deep theme (Windhawk, opt-in): answered from worker threads; the
            // run itself is an elevated one-shot process (win/deep_theme.rs).
            "deepTheme.status" => return deep_theme::status_command(req.id),
            "deepTheme.run" => return deep_theme::run_command(req.id, a),
            "shell.restore" => {
                self.restore_all(false);
                json!({ "restored": true })
            }
            "shutdown" => {
                self.restore_all(arg_bool(a, "keepAutoHide").unwrap_or(false));
                emit(protocol::ok(req.id, json!({ "bye": true })));
                flush_and_exit(0);
            }
            other => return Err(format!("unknown command {other}")),
        };
        Ok(Some(v))
    }
}

pub fn displays() -> Value {
    unsafe extern "system" fn each(
        m: HMONITOR,
        _: HDC,
        _: *mut windows::Win32::Foundation::RECT,
        lp: LPARAM,
    ) -> windows::core::BOOL {
        let v = unsafe { &mut *(lp.0 as *mut Vec<Value>) };
        v.push(monitor_json(&monitor_info(m)));
        true.into()
    }
    let mut v: Vec<Value> = Vec::new();
    unsafe {
        let _ = EnumDisplayMonitors(
            None,
            None,
            Some(each),
            LPARAM(&mut v as *mut Vec<Value> as isize),
        );
    }
    Value::Array(v)
}

fn flush_and_exit(code: i32) -> ! {
    // Give the writer a moment to send the last lines.
    std::thread::sleep(std::time::Duration::from_millis(120));
    let _ = std::io::stdout().flush();
    std::process::exit(code);
}

unsafe extern "system" fn win_event_proc(
    _: HWINEVENTHOOK,
    ev: u32,
    h: HWND,
    id_object: i32,
    id_child: i32,
    _: u32,
    _: u32,
) {
    if id_object != OBJID_WINDOW.0 || id_child != 0 || h.is_invalid() {
        return;
    }
    if ev != EVENT_SYSTEM_FOREGROUND && ev != EVENT_OBJECT_DESTROY {
        // Only top-level windows matter; a destroyed window can no longer be asked.
        if unsafe { GetAncestor(h, GA_ROOT) } != h {
            return;
        }
    }
    push_job(Job::WinEvent {
        event: ev,
        hwnd: hwnd_to_i64(h),
    });
}

static TASKBAR_CREATED: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(0);

unsafe extern "system" fn server_wndproc(h: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_APP_RUN => {
            drain();
            LRESULT(0)
        }
        WM_APP_REMOTE => {
            let jobs: Vec<Job> = REMOTE
                .get_or_init(Default::default)
                .lock()
                .map(|mut v| v.drain(..).collect())
                .unwrap_or_default();
            JOBS.with(|q| q.borrow_mut().extend(jobs));
            drain();
            LRESULT(0)
        }
        WM_APP_EMERGENCY => {
            push_job(Job::Emergency);
            LRESULT(0)
        }
        WM_TIMER => {
            JOBS.with(|q| q.borrow_mut().push_back(Job::Timer(wp.0)));
            drain();
            LRESULT(0)
        }
        WM_DISPLAYCHANGE => {
            push_job(Job::DisplayChange);
            LRESULT(0)
        }
        WM_WTSSESSION_CHANGE => {
            push_job(Job::Session(wp.0 as u32));
            LRESULT(0)
        }
        WM_QUERYENDSESSION => LRESULT(1),
        WM_ENDSESSION => {
            if wp.0 != 0 {
                // Signing out or shutting down. Restore now; this may be our last chance.
                SERVER.with(|cell| {
                    if let Ok(mut g) = cell.try_borrow_mut() {
                        if let Some(s) = g.as_mut() {
                            let keep = s.state.keep_autohide_at_logon;
                            s.restore_all(keep);
                        }
                    } else {
                        overlay::stop_all();
                        let s = load(&watchdog::path());
                        watchdog::restore_record(s);
                    }
                });
            }
            LRESULT(0)
        }
        _ => {
            let tc = TASKBAR_CREATED.load(Ordering::Relaxed);
            if tc != 0 && msg == tc {
                push_job(Job::TaskbarCreated);
                return LRESULT(0);
            }
            unsafe { DefWindowProcW(h, msg, wp, lp) }
        }
    }
}

fn serve() -> i32 {
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }

    let (tx, rx) = mpsc::channel::<String>();
    let _ = OUT.set(tx);
    std::thread::Builder::new()
        .name("stdout".into())
        .spawn(move || {
            let stdout = std::io::stdout();
            for line in rx {
                let mut out = stdout.lock();
                if writeln!(out, "{line}").and_then(|_| out.flush()).is_err() {
                    // Nobody is listening any more.
                    push_job_remote(Job::StdinClosed);
                    break;
                }
            }
        })
        .expect("stdout thread");

    let hwnd = unsafe {
        let hinst = GetModuleHandleW(None).unwrap_or_default();
        let class = windows::core::w!("YourMacHelper");
        let wc = WNDCLASSW {
            lpfnWndProc: Some(server_wndproc),
            hInstance: hinst.into(),
            lpszClassName: class,
            ..Default::default()
        };
        RegisterClassW(&wc);
        // A real (hidden) top-level window: message-only windows miss broadcasts
        // such as TaskbarCreated and WM_DISPLAYCHANGE.
        match CreateWindowExW(
            WS_EX_TOOLWINDOW,
            class,
            windows::core::w!("YourMac helper"),
            WS_POPUP,
            0,
            0,
            0,
            0,
            None,
            None,
            Some(hinst.into()),
            None,
        ) {
            Ok(h) => h,
            Err(e) => {
                eprintln!("CreateWindowEx failed: {e}");
                return 1;
            }
        }
    };
    SERVER_HWND.store(hwnd.0 as isize, Ordering::SeqCst);
    unsafe {
        TASKBAR_CREATED.store(
            RegisterWindowMessageW(windows::core::w!("TaskbarCreated")),
            Ordering::SeqCst,
        );
        let _ = WTSRegisterSessionNotification(hwnd, NOTIFY_FOR_THIS_SESSION);
    }

    let state_path = watchdog::path();
    let mut state = load(&state_path);
    let recovered = state.is_dirty();
    if recovered {
        // A previous run crashed and its watchdog did not clean up: do it now.
        state = watchdog::restore_record(state);
    }

    // WINEVENT_OUTOFCONTEXT (0) | WINEVENT_SKIPOWNPROCESS (2)
    let flags = 0x0002;
    let mut hooks = Vec::new();
    for (lo, hi) in [
        (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND),
        (EVENT_SYSTEM_MOVESIZEEND, EVENT_SYSTEM_MOVESIZEEND),
        (EVENT_SYSTEM_MINIMIZESTART, EVENT_SYSTEM_MINIMIZEEND),
        (EVENT_OBJECT_DESTROY, EVENT_OBJECT_HIDE),
        (EVENT_OBJECT_NAMECHANGE, EVENT_OBJECT_NAMECHANGE),
        (EVENT_OBJECT_CLOAKED, EVENT_OBJECT_UNCLOAKED),
    ] {
        let h = unsafe { SetWinEventHook(lo, hi, None, Some(win_event_proc), 0, 0, flags) };
        if !h.is_invalid() {
            hooks.push(h);
        }
    }
    unsafe {
        SetTimer(Some(hwnd), TIMER_RECONCILE, 15_000, None);
    }

    SERVER.with(|cell| {
        *cell.borrow_mut() = Some(Server {
            hwnd,
            tracker: tracker::Tracker::default(),
            bars: appbar::AppBars::default(),
            state,
            state_path,
            watchdog: false,
            hooks,
            recovered,
            flush_pending: false,
            last_foreground: 0,
            genie: crate::genie::Config::default(),
            geom: HashMap::new(),
            self_minimized: HashMap::new(),
        })
    });
    if recovered {
        emit(event(
            "recovered",
            json!({ "message": "Restored the Windows settings left behind by a previous crash (taskbar, screen space, minimize animation, light/dark mode, Snap and Shake)." }),
        ));
    }

    std::thread::Builder::new()
        .name("stdin".into())
        .spawn(|| {
            let stdin = std::io::stdin();
            for line in stdin.lock().lines() {
                let Ok(line) = line else { break };
                if line.trim().is_empty() {
                    continue;
                }
                match protocol::parse_request(&line) {
                    Ok(req) => push_job_remote(Job::Command(req)),
                    Err(e) => emit(event("protocol.error", json!({ "message": e }))),
                }
            }
            push_job_remote(Job::StdinClosed);
        })
        .expect("stdin thread");

    let mut msg = MSG::default();
    unsafe {
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            let _ = TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
    SERVER.with(|cell| {
        if let Some(s) = cell.borrow_mut().as_mut() {
            for h in s.hooks.drain(..) {
                unsafe {
                    let _ = UnhookWinEvent(h);
                }
            }
            s.restore_all(false);
        }
    });
    0
}

// Jobs from other threads go through a channel; the UI thread's queue is thread-local.
static REMOTE: OnceLock<std::sync::Mutex<Vec<Job>>> = OnceLock::new();

fn push_job_remote(job: Job) {
    REMOTE
        .get_or_init(Default::default)
        .lock()
        .map(|mut v| v.push(job))
        .ok();
    let h = SERVER_HWND.load(Ordering::SeqCst);
    if h != 0 {
        unsafe {
            let _ = PostMessageW(Some(HWND(h as *mut _)), WM_APP_REMOTE, WPARAM(0), LPARAM(0));
        }
    }
}

pub fn main(args: &[String]) -> i32 {
    match args.get(1).map(String::as_str) {
        Some("--restore") => watchdog::restore_cli(),
        Some("--watchdog-launch") => args
            .get(2)
            .and_then(|p| p.parse().ok())
            .map(watchdog::launch)
            .unwrap_or(2),
        Some("--watchdog") => args
            .get(2)
            .and_then(|p| p.parse().ok())
            .map(watchdog::run)
            .unwrap_or(2),
        Some("--selftest") => selftest::run(),
        Some("--apps-list") => apps::list_cli(),
        Some("--apps-icons") => apps::icons_cli(&args[2..]),
        Some("--apps-launch") => apps::launch_cli(args.get(2).map(String::as_str)),
        Some("--apps-open") => apps::open_cli(&args[2..]),
        Some("--version") => {
            println!("{VERSION}");
            0
        }
        None | Some("--serve") => serve(),
        Some(other) => {
            eprintln!("unknown argument {other}. Use --serve, --restore, --selftest, --version, --apps-list, --apps-icons, --apps-launch or --apps-open.");
            2
        }
    }
}
