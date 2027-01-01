//! Crash safety. A separate watchdog process waits for the helper to exit. If
//! the helper died without cleaning up (killed from Task Manager, crashed,
//! power-cut of Electron), the watchdog reads the recovery record and puts the
//! taskbar, the work area and Windows' minimize animation back.
//!
//! The watchdog is started through a short-lived launcher so it is not a child
//! of YourMac: ending YourMac's process tree in Task Manager does not take the
//! watchdog with it.

use super::{appbar, genie, taskbar, util};
use crate::state::{load, save, state_path, ShellState};
use std::os::windows::process::CommandExt;
use std::path::PathBuf;
use windows::Win32::Foundation::{CloseHandle, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    OpenProcess, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
};

const DETACHED_PROCESS: u32 = 0x0000_0008;
const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
const CREATE_BREAKAWAY_FROM_JOB: u32 = 0x0100_0000;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn path() -> PathBuf {
    state_path(&util::local_app_data())
}

fn spawn_detached(args: &[String]) -> std::io::Result<()> {
    let exe = std::env::current_exe()?;
    let base = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW;
    let first = std::process::Command::new(&exe)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .creation_flags(base | CREATE_BREAKAWAY_FROM_JOB)
        .spawn();
    match first {
        Ok(_) => Ok(()),
        // A job that forbids breakaway: still start it, just inside the job.
        Err(_) => std::process::Command::new(&exe)
            .args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .creation_flags(base)
            .spawn()
            .map(|_| ()),
    }
}

/// Called by the helper before its first system change.
pub fn ensure_started(helper_pid: u32) -> std::io::Result<()> {
    spawn_detached(&["--watchdog-launch".into(), helper_pid.to_string()])
}

/// The launcher: start the real watchdog and exit immediately.
pub fn launch(helper_pid: u32) -> i32 {
    match spawn_detached(&["--watchdog".into(), helper_pid.to_string()]) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

/// The watchdog: wait for the helper, then undo anything it left behind.
pub fn run(helper_pid: u32) -> i32 {
    unsafe {
        let Ok(h) = OpenProcess(PROCESS_SYNCHRONIZE, false, helper_pid) else {
            // Already gone before we could watch it.
            restore_if_owned(helper_pid);
            return 0;
        };
        let r = WaitForSingleObject(h, INFINITE);
        let _ = CloseHandle(h);
        if r != WAIT_OBJECT_0 {
            return 1;
        }
    }
    std::thread::sleep(std::time::Duration::from_millis(300));
    restore_if_owned(helper_pid);
    0
}

fn restore_if_owned(helper_pid: u32) -> bool {
    let p = path();
    let s = load(&p);
    if s.helper_pid != helper_pid || !s.is_dirty() {
        return false;
    }
    restore_record(s);
    true
}

/// Undoes everything in a recovery record and clears it. Used by the watchdog,
/// by `--restore` (uninstaller, next start) and by the emergency exit.
pub fn restore_record(mut s: ShellState) -> ShellState {
    for hwnd in std::mem::take(&mut s.appbars) {
        appbar::remove_raw(hwnd);
    }
    if s.taskbar_hidden {
        taskbar::restore(&mut s, false);
    }
    if let Some(original) = s.minimize_animation_original {
        // Keep the record if Windows refuses, so the next attempt can retry.
        if genie::set_min_animate(original) {
            s.minimize_animation_original = None;
        }
    }
    let _ = save(&path(), &s);
    s
}

/// `--restore`: restore unconditionally from the record on disk.
pub fn restore_cli() -> i32 {
    let s = load(&path());
    let was = s.is_dirty();
    let after = restore_record(s);
    println!(
        "{}",
        serde_json::json!({ "restored": was, "clean": !after.is_dirty() })
    );
    0
}
