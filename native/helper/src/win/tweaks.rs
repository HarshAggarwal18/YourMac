//! Reads and writes the Windows settings behind tweaks.apply, tweaks.status and
//! tweaks.restore. crate::tweaks decides what to change; this module changes it.
//!
//! - Registry values are REG_DWORDs under HKEY_CURRENT_USER (per user, no admin,
//!   no system files): Themes\Personalize AppsUseLightTheme and
//!   SystemUsesLightTheme, Explorer\Advanced EnableSnapAssistFlyout,
//!   EnableSnapBar and DisallowShaking, and DWM ColorPrevalence.
//! - "Show window contents while dragging" is SPI_SETDRAGFULLWINDOWS for the
//!   session only (fWinIni 0, like the Genie's minimize animation): nothing is
//!   written to the profile, so a crash leaves it at most until sign-out.
//! - Every change is stored in the recovery record (ShellState.tweaks) before it
//!   is made; if the record cannot be written nothing is changed.
//! - WM_SETTINGCHANGE "ImmersiveColorSet" is broadcast after a colour change, on
//!   a worker thread with SendMessageTimeoutW(HWND_BROADCAST, SMTO_ABORTIFHUNG,
//!   1000 ms): a broadcast waits for every top-level window in turn, so it
//!   never runs on the server thread.
//! - Explorer is never restarted (it would recreate the taskbar and drop the
//!   AppBars); values Explorer may read only at start are reported in
//!   `restartExplorerNeededFor`.

use super::watchdog;
use crate::state::{save, ShellState};
use crate::tweaks::{self as model, Action, Plan, Record, Setting, Source, Tweak, Values, Write};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;
use std::ffi::c_void;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, Instant};
use windows::core::{BOOL, PCWSTR};
use windows::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS, LPARAM, WPARAM};
use windows::Win32::System::Registry::{
    RegCloseKey, RegCreateKeyExW, RegDeleteKeyValueW, RegGetValueW, RegSetValueExW, HKEY,
    HKEY_CURRENT_USER, KEY_SET_VALUE, REG_DWORD, REG_OPTION_NON_VOLATILE, RRF_RT_REG_DWORD,
};
use windows::Win32::UI::WindowsAndMessaging::{
    PeekMessageW, SendMessageTimeoutW, SystemParametersInfoW, HWND_BROADCAST, MSG, PM_NOREMOVE,
    PM_QS_SENDMESSAGE, SMTO_ABORTIFHUNG, SPI_GETCLIENTAREAANIMATION, SPI_GETDRAGFULLWINDOWS,
    SPI_SETDRAGFULLWINDOWS, SYSTEM_PARAMETERS_INFO_ACTION, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    WM_SETTINGCHANGE,
};

/// How long an exit path waits for a running broadcast before it goes on.
const EXIT_BROADCAST_WAIT: Duration = Duration::from_millis(2000);
/// SendMessageTimeoutW's per-window timeout.
const BROADCAST_TIMEOUT_MS: u32 = 1000;

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

// ---- reading and writing one value --------------------------------------------

fn read_dword(key: &str, name: &str) -> Result<Option<u32>, String> {
    let (k, n) = (wide(key), wide(name));
    let mut data = 0u32;
    let mut size = std::mem::size_of::<u32>() as u32;
    let r = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            PCWSTR(k.as_ptr()),
            PCWSTR(n.as_ptr()),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut data as *mut u32 as *mut c_void),
            Some(&mut size),
        )
    };
    if r == ERROR_SUCCESS {
        Ok(Some(data))
    } else if r == ERROR_FILE_NOT_FOUND {
        Ok(None)
    } else {
        // Includes a value of another type: never touched.
        Err(format!(r"could not read HKCU\{key}\{name} (error {})", r.0))
    }
}

fn write_dword(key: &str, name: &str, value: u32) -> Result<(), String> {
    let (k, n) = (wide(key), wide(name));
    let mut hk = HKEY::default();
    let r = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(k.as_ptr()),
            None,
            PCWSTR::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            None,
            &mut hk,
            None,
        )
    };
    if r != ERROR_SUCCESS {
        return Err(format!(r"could not open HKCU\{key} (error {})", r.0));
    }
    let bytes = value.to_le_bytes();
    let r = unsafe { RegSetValueExW(hk, PCWSTR(n.as_ptr()), None, REG_DWORD, Some(&bytes)) };
    unsafe {
        let _ = RegCloseKey(hk);
    }
    if r == ERROR_SUCCESS {
        Ok(())
    } else {
        Err(format!(
            r"could not write HKCU\{key}\{name} (error {})",
            r.0
        ))
    }
}

fn delete_value(key: &str, name: &str) -> Result<(), String> {
    let (k, n) = (wide(key), wide(name));
    let r =
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, PCWSTR(k.as_ptr()), PCWSTR(n.as_ptr())) };
    if r == ERROR_SUCCESS || r == ERROR_FILE_NOT_FOUND {
        Ok(())
    } else {
        Err(format!(
            r"could not delete HKCU\{key}\{name} (error {})",
            r.0
        ))
    }
}

fn spi_get_bool(action: SYSTEM_PARAMETERS_INFO_ACTION) -> Result<u32, String> {
    let mut on = BOOL(0);
    unsafe {
        SystemParametersInfoW(
            action,
            0,
            Some(&mut on as *mut BOOL as *mut c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    }
    .map_err(|e| format!("SystemParametersInfo({}) failed: {e}", action.0))?;
    Ok(u32::from(on.as_bool()))
}

/// Reads one value: Some(v), or None for an absent registry value.
pub fn read(s: &Setting) -> Result<Option<u32>, String> {
    match s.source {
        Source::Dword { key } => read_dword(key, s.id),
        Source::DragFullWindows => spi_get_bool(SPI_GETDRAGFULLWINDOWS).map(Some),
        Source::ClientAreaAnimation => spi_get_bool(SPI_GETCLIENTAREAANIMATION).map(Some),
    }
}

/// Writes one value; None deletes a registry value.
pub fn write(s: &Setting, v: Option<u32>) -> Result<(), String> {
    match (s.source, v) {
        (Source::Dword { key }, Some(v)) => write_dword(key, s.id, v),
        (Source::Dword { key }, None) => delete_value(key, s.id),
        (Source::DragFullWindows, Some(v)) => unsafe {
            // uiParam carries the new value; fWinIni 0 keeps it to this session.
            SystemParametersInfoW(
                SPI_SETDRAGFULLWINDOWS,
                u32::from(v != 0),
                None,
                SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
            )
        }
        .map_err(|e| format!("SystemParametersInfo(SPI_SETDRAGFULLWINDOWS) failed: {e}")),
        (Source::DragFullWindows, None) => Ok(()),
        (Source::ClientAreaAnimation, _) => Err(format!("{} is read only", s.id)),
    }
}

/// Reads every value of `settings`; fails if one cannot be read.
pub fn read_values(settings: &[Setting]) -> Result<Values, String> {
    let mut v = Values::new();
    for s in settings {
        v.insert(s.id.to_string(), read(s)?);
    }
    Ok(v)
}

/// Every tweak value and read-only value that could be read.
fn read_everything() -> Values {
    let mut v = Values::new();
    let all = Tweak::ALL
        .iter()
        .flat_map(|t| t.settings().iter())
        .chain(model::READ_ONLY.iter().map(|(_, s)| s));
    for s in all {
        if let Ok(raw) = read(s) {
            v.insert(s.id.to_string(), raw);
        }
    }
    v
}

/// Makes `writes` in order. On a failure, the writes already made are undone
/// (best effort, from `before`) and the error is returned.
fn write_all(writes: &[Write], before: &Values) -> Result<(), String> {
    for (i, (s, v)) in writes.iter().enumerate() {
        if let Err(e) = write(s, *v) {
            for (done, _) in &writes[..i] {
                let _ = write(done, before.get(done.id).copied().flatten());
            }
            return Err(e);
        }
    }
    Ok(())
}

// ---- WM_SETTINGCHANGE on a worker thread -------------------------------------

struct Bus {
    pending: Vec<&'static str>,
    busy: bool,
}

static BUS: Mutex<Bus> = Mutex::new(Bus {
    pending: Vec::new(),
    busy: false,
});

fn bus() -> MutexGuard<'static, Bus> {
    BUS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Queues a WM_SETTINGCHANGE broadcast. A short-lived worker thread sends it;
/// repeats queued while it works are sent once.
pub fn broadcast(what: &'static str) {
    let mut b = bus();
    if !b.pending.contains(&what) {
        b.pending.push(what);
    }
    if b.busy {
        return;
    }
    b.busy = true;
    drop(b);
    let worker = std::thread::Builder::new()
        .name("settingchange".into())
        .spawn(|| loop {
            let next = {
                let mut b = bus();
                if b.pending.is_empty() {
                    b.busy = false;
                    None
                } else {
                    Some(b.pending.remove(0))
                }
            };
            let Some(what) = next else { break };
            let text = wide(what);
            let mut result = 0usize;
            unsafe {
                SendMessageTimeoutW(
                    HWND_BROADCAST,
                    WM_SETTINGCHANGE,
                    WPARAM(0),
                    LPARAM(text.as_ptr() as isize),
                    SMTO_ABORTIFHUNG,
                    BROADCAST_TIMEOUT_MS,
                    Some(&mut result),
                );
            }
        });
    if worker.is_err() {
        // Never broadcast on the calling thread: apps still see the registry
        // change the next time they read it (Chromium watches the key itself).
        let mut b = bus();
        b.pending.clear();
        b.busy = false;
    }
}

/// Waits (bounded) for queued broadcasts, for exit paths and the watchdog.
pub fn flush_for_exit() -> bool {
    flush_broadcasts(EXIT_BROADCAST_WAIT)
}

/// Waits up to `limit` for queued broadcasts to finish. Used on exit paths, so
/// the process does not end half-way through. While waiting it answers sent
/// messages for this thread's own windows, or the broadcast would wait a full
/// timeout on each of them.
pub fn flush_broadcasts(limit: Duration) -> bool {
    let start = Instant::now();
    loop {
        {
            let b = bus();
            if !b.busy && b.pending.is_empty() {
                return true;
            }
        }
        if start.elapsed() >= limit {
            return false;
        }
        unsafe {
            let mut msg = MSG::default();
            let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE | PM_QS_SENDMESSAGE);
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

// ---- commands ------------------------------------------------------------------

/// Makes `writes`, then reads them back: a policy can hold a value in place.
/// If Windows did not keep them, puts the values from `before` back.
fn write_checked(
    tweak: Tweak,
    writes: &[Write],
    record: &Record,
    before: &Values,
) -> Result<Values, String> {
    write_all(writes, before)?;
    let now = read_values(tweak.settings())?;
    if writes
        .iter()
        .all(|(w, _)| now.get(w.id) == record.written.get(w.id))
    {
        return Ok(now);
    }
    let undo: Vec<Write> = writes
        .iter()
        .map(|(w, _)| (*w, before.get(w.id).copied().flatten()))
        .collect();
    let _ = write_all(&undo, &now);
    Err("Windows did not keep the new value (a policy may set it)".into())
}

struct Step {
    tweak: Tweak,
    before: Values,
    plan: Plan,
}

/// `tweaks.apply`: only the keys present are changed.
/// Answers {ok, applied: {name: value now}, unchanged: [..],
/// restartExplorerNeededFor: [..], restored: [..], skipped: [..], failed: {name: why}}.
pub fn apply(
    state: &mut ShellState,
    path: &Path,
    watchdog_started: &mut bool,
    args: &Value,
) -> Result<Value, String> {
    let actions: Vec<(Tweak, Action)> = model::parse_apply(args)?;
    // Asked for again: no longer "kept by the person" (see restore_recorded).
    let kept_before = state.tweaks_kept.clone();
    state
        .tweaks_kept
        .retain(|n| !actions.iter().any(|(t, _)| t.name() == n));
    let mut failed = Map::new();
    let mut steps = Vec::new();
    for (t, a) in actions {
        match read_values(t.settings()) {
            Ok(before) => {
                let plan = model::plan(t, &a, &before, state.tweaks.get(t.name()));
                steps.push(Step {
                    tweak: t,
                    before,
                    plan,
                });
            }
            Err(e) => {
                failed.insert(t.name().into(), json!(e));
            }
        }
    }

    // Record every change before making any.
    let old = state.tweaks.clone();
    let mut saved = old.clone();
    if steps.iter().any(|s| matches!(s.plan, Plan::Write { .. })) {
        watchdog::ensure_running(watchdog_started, state, path)?;
        for s in &steps {
            if let Plan::Write { record, .. } = &s.plan {
                state.tweaks.insert(s.tweak.name().into(), record.clone());
            }
        }
        state.helper_pid = std::process::id();
        if let Err(e) = save(path, state) {
            state.tweaks = old;
            return Err(format!(
                "could not write the recovery record, nothing was changed: {e}"
            ));
        }
        saved = state.tweaks.clone();
    }

    let mut applied = Map::new();
    let mut unchanged = Vec::new();
    let mut restart = Vec::new();
    let mut restored = Vec::new();
    let mut skipped = Vec::new();
    let mut signals = BTreeSet::new();
    for s in steps {
        let name = s.tweak.name();
        match s.plan {
            Plan::Unchanged => unchanged.push(name),
            Plan::Write { writes, .. } if writes.is_empty() => unchanged.push(name),
            Plan::Write { writes, record } => {
                match write_checked(s.tweak, &writes, &record, &s.before) {
                    Ok(now) => {
                        applied.insert(name.into(), s.tweak.status_value(&now));
                        if s.tweak.may_need_explorer_restart() {
                            restart.push(name);
                        }
                        signals.extend(s.tweak.broadcast());
                    }
                    Err(e) => {
                        // Nothing of this tweak changed: forget this record.
                        match old.get(name) {
                            Some(r) => state.tweaks.insert(name.into(), r.clone()),
                            None => state.tweaks.remove(name),
                        };
                        failed.insert(name.into(), json!(e));
                    }
                }
            }
            Plan::Restore { writes, .. } => match write_all(&writes, &s.before) {
                Ok(()) => {
                    state.tweaks.remove(name);
                    restored.push(name);
                    if !writes.is_empty() {
                        let now = read_values(s.tweak.settings()).unwrap_or_default();
                        applied.insert(name.into(), s.tweak.status_value(&now));
                        signals.extend(s.tweak.broadcast());
                    }
                }
                // Kept in the record, so a later restore can retry.
                Err(e) => {
                    failed.insert(name.into(), json!(e));
                }
            },
            Plan::Skip => {
                // The person changed it since YourMac wrote it: theirs now.
                state.tweaks.remove(name);
                skipped.push(name);
                unchanged.push(name);
            }
        }
    }
    if state.tweaks != saved || state.tweaks_kept != kept_before {
        let _ = save(path, state);
    }
    for s in signals {
        broadcast(s);
    }
    Ok(json!({
        "ok": failed.is_empty(),
        "applied": applied,
        "unchanged": unchanged,
        "restartExplorerNeededFor": restart,
        "restored": restored,
        "skipped": skipped,
        "failed": failed,
    }))
}

/// `tweaks.status`: {values, readOnly, raw, recorded, keptByPerson}.
pub fn status(state: &ShellState) -> Value {
    let mut v = model::status_json(&read_everything(), &state.tweaks);
    v["keptByPerson"] = json!(state.tweaks_kept);
    v
}

/// What a restore did, by tweak name.
#[derive(Debug, Default)]
pub struct Restored {
    pub restored: Vec<String>,
    /// Changed by the person since YourMac wrote it: left alone, record dropped.
    pub skipped: Vec<String>,
    /// Windows refused: still recorded, so a later restore retries.
    pub failed: Map<String, Value>,
}

/// Puts recorded tweaks back where Windows still has what YourMac wrote, and
/// forgets them. `only` limits it to some tweaks. Does not save the record:
/// callers do. With `wait`, waits (bounded) for the broadcast, for exit paths.
/// Tweak names this helper does not know (a newer helper's) are left recorded.
/// A tweak the person changed in Windows since YourMac wrote it (all or part
/// of it) is noted in `tweaks_kept`, so that after a crash the restarted
/// helper can tell YourMac not to write it again (tweaks.status keptByPerson).
pub fn restore_recorded(state: &mut ShellState, only: Option<&[Tweak]>, wait: bool) -> Restored {
    let mut out = Restored::default();
    let mut signals = BTreeSet::new();
    let names: Vec<String> = state.tweaks.keys().cloned().collect();
    for name in names {
        let Some(t) = Tweak::from_name(&name) else {
            continue;
        };
        if only.is_some_and(|o| !o.contains(&t)) {
            continue;
        }
        let rec: Record = state.tweaks[&name].clone();
        let before = match read_values(t.settings()) {
            Ok(v) => v,
            Err(e) => {
                out.failed.insert(name, json!(e));
                continue;
            }
        };
        match model::plan_restore(t, &before, Some(&rec)) {
            Plan::Restore { writes, kept } => match write_all(&writes, &before) {
                Ok(()) => {
                    state.tweaks.remove(&name);
                    if !writes.is_empty() {
                        signals.extend(t.broadcast());
                    }
                    if !kept.is_empty() {
                        note_kept(state, &name);
                    }
                    out.restored.push(name);
                }
                Err(e) => {
                    out.failed.insert(name, json!(e));
                }
            },
            Plan::Skip | Plan::Unchanged | Plan::Write { .. } => {
                state.tweaks.remove(&name);
                note_kept(state, &name);
                out.skipped.push(name);
            }
        }
    }
    let any = !signals.is_empty();
    for s in signals {
        broadcast(s);
    }
    if wait && any {
        flush_broadcasts(EXIT_BROADCAST_WAIT);
    }
    out
}

fn note_kept(state: &mut ShellState, name: &str) {
    if !state.tweaks_kept.iter().any(|n| n == name) {
        state.tweaks_kept.push(name.to_string());
    }
}

/// `tweaks.restore` {names?}: {ok, restored, skipped, notRecorded, failed}.
pub fn restore_command(state: &mut ShellState, path: &Path, args: &Value) -> Result<Value, String> {
    let only = model::parse_names(args)?;
    let not_recorded: Vec<&str> = only
        .iter()
        .flatten()
        .map(|t| t.name())
        .filter(|n| !state.tweaks.contains_key(*n))
        .collect();
    let before = (state.tweaks.clone(), state.tweaks_kept.clone());
    let r = restore_recorded(state, only.as_deref(), false);
    if (&state.tweaks, &state.tweaks_kept) != (&before.0, &before.1) {
        let _ = save(path, state);
    }
    Ok(json!({
        "ok": r.failed.is_empty(),
        "restored": r.restored,
        "skipped": r.skipped,
        "notRecorded": not_recorded,
        "failed": r.failed,
    }))
}
