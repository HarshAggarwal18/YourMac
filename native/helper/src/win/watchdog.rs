//! Crash safety. A separate watchdog process waits for the helper to exit. If
//! the helper died without cleaning up (killed from Task Manager, crashed,
//! power-cut of Electron), the watchdog reads the recovery record and puts the
//! taskbar, the work area, Windows' minimize animation and the Windows settings
//! from tweaks.apply back.
//!
//! The watchdog is started through a short-lived launcher so it is not a child
//! of YourMac: ending YourMac's process tree in Task Manager does not take the
//! watchdog with it.

use super::{appbar, cursors, genie, taskbar, tweaks, util};
use crate::state::{load, save, state_path, ShellState};
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use windows::core::w;
use windows::Win32::Foundation::{CloseHandle, HANDLE, WAIT_ABANDONED, WAIT_OBJECT_0};
use windows::Win32::System::Threading::{
    CreateMutexW, OpenProcess, ReleaseMutex, WaitForSingleObject, INFINITE, PROCESS_SYNCHRONIZE,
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

/// Starts the watchdog once per helper, recording the helper's pid first.
/// `started` is the caller's "already running" flag.
pub fn ensure_running(
    started: &mut bool,
    state: &mut ShellState,
    path: &Path,
) -> Result<(), String> {
    if *started {
        return Ok(());
    }
    state.helper_pid = std::process::id();
    save(path, state).map_err(|e| format!("could not write the recovery record: {e}"))?;
    ensure_started(std::process::id()).map_err(|e| format!("could not start the watchdog: {e}"))?;
    *started = true;
    Ok(())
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

/// How long a restore waits for another process that is restoring.
const RESTORE_LOCK_WAIT_MS: u32 = 5000;

/// Held while a process restores from the record (the watchdog of a helper
/// that crashed, a restarted helper, `--restore`), so two of them never undo
/// the same record at once, and a slow watchdog cannot put back a value that
/// a restarted helper has written again since. One per session. If it
/// cannot be had (another user's or an elevated process's mutex, or a wait
/// over RESTORE_LOCK_WAIT_MS), the restore goes on without it: the record is
/// still re-read and owned by pid below.
struct RestoreLock(Option<HANDLE>);

impl RestoreLock {
    fn take() -> RestoreLock {
        unsafe {
            let Ok(h) = CreateMutexW(None, false, w!("Local\\YourMacShellRestore")) else {
                return RestoreLock(None);
            };
            let r = WaitForSingleObject(h, RESTORE_LOCK_WAIT_MS);
            if r == WAIT_OBJECT_0 || r == WAIT_ABANDONED {
                RestoreLock(Some(h))
            } else {
                let _ = CloseHandle(h);
                RestoreLock(None)
            }
        }
    }
}

impl Drop for RestoreLock {
    fn drop(&mut self) {
        if let Some(h) = self.0.take() {
            unsafe {
                let _ = ReleaseMutex(h);
                let _ = CloseHandle(h);
            }
        }
    }
}

/// Undoes everything in a recovery record and clears it. Used by the watchdog,
/// by `--restore` (uninstaller, next start) and by the emergency exit.
///
/// `s` says whose record it is (helper_pid). Under the restore lock the record
/// is read again from disk: if another process restored it meanwhile, or a new
/// helper has made it its own, that record is returned untouched. The cleared
/// record is saved before waiting for the light/dark broadcast, so a restarted
/// helper never has its new record overwritten by a late save of this one.
pub fn restore_record(s: ShellState) -> ShellState {
    let lock = RestoreLock::take();
    let p = path();
    let on_disk = load(&p);
    if on_disk.helper_pid != s.helper_pid || !on_disk.is_dirty() {
        return on_disk;
    }
    let mut s = on_disk;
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
    // Windows settings, only where they are still what YourMac wrote. Ones
    // Windows refuses stay recorded for the next attempt.
    tweaks::restore_recorded(&mut s, None, false);
    // Windows' own pointers, where they are still what YourMac wrote.
    cursors::restore_recorded(&mut s, false);
    let _ = save(&p, &s);
    drop(lock);
    // Then let the light/dark broadcast finish before this process ends.
    tweaks::flush_for_exit();
    cursors::flush_for_exit();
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
