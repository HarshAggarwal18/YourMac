//! Selftest checks for tweaks.apply / tweaks.status / tweaks.restore (the
//! registry values are written, recorded first, put back after a crash, and a
//! value the person changed afterwards is kept) and for the Copilot key.
//!
//! Runs when no other helper is alive, because it reads and writes the one
//! recovery record. It starts from Windows' defaults (light mode, Snap pop-up
//! on, Shake allowed) so every change is visible, and puts the machine's own
//! values back at the end whatever happened.

use super::super::util::{class_name, exe_path, window_pid};
use super::super::{tweaks as wt, watchdog};
use super::{press, run_once, sleep, Helper, Report};
use crate::keys::{VK_F23, VK_LSHIFT, VK_LWIN};
use crate::state::{load, save};
use crate::tweaks::{setting_by_id, Setting};
use serde_json::{json, Value};
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;

const APPLY: &str =
    "tweaks.apply writes dark mode, the Snap pop-up and Shake to HKCU, recorded first";
const STATUS: &str = "tweaks.status reads the new values and the record";
const KILLED: &str =
    "the person's Windows settings are back after the helper is killed (watchdog or --restore)";
const KEEPS: &str = "tweaks.restore keeps a value the person changed after YourMac wrote it, and tweaks.status reports it in keptByPerson";
const COPILOT: &str =
    "the Copilot key (LShift+LWin+F23) opens Spotlight, not Copilot, Start or Launchpad";
const COPILOT_OFF: &str = "with shortcuts off the Copilot key is left to Windows";

const IDS: [&str; 4] = [
    "AppsUseLightTheme",
    "SystemUsesLightTheme",
    "EnableSnapAssistFlyout",
    "DisallowShaking",
];
/// Windows' defaults: light, Snap pop-up on, Shake allowed.
const BASELINE: [Option<u32>; 4] = [Some(1), Some(1), Some(1), Some(0)];
/// What tweaks.apply {darkMode:"dark", snapFlyout:false, aeroShake:false} writes.
const MAC: [Option<u32>; 4] = [Some(0), Some(0), Some(0), Some(1)];

fn setting(id: &str) -> Setting {
    setting_by_id(id).expect("a known setting")
}

fn now() -> Result<Vec<Option<u32>>, String> {
    IDS.iter().map(|id| wt::read(&setting(id))).collect()
}

fn set(values: &[Option<u32>]) -> Result<(), String> {
    for (id, v) in IDS.iter().zip(values) {
        wt::write(&setting(id), *v)?;
    }
    Ok(())
}

fn names(v: &Value, key: &str) -> Vec<String> {
    v[key]
        .as_array()
        .map(|a| {
            a.iter()
                .filter_map(|x| x.as_str().map(String::from))
                .collect()
        })
        .unwrap_or_default()
}

fn is_start_menu(fg: HWND) -> bool {
    class_name(fg) == "Windows.UI.Core.CoreWindow"
        || exe_path(window_pid(fg))
            .unwrap_or_default()
            .to_lowercase()
            .contains("startmenuexperiencehost")
}

pub fn run(r: &mut Report) {
    let all = [APPLY, STATUS, KILLED, KEEPS, COPILOT, COPILOT_OFF];
    let machine = match now() {
        Ok(v) => v,
        Err(e) => {
            for t in all {
                r.skip(t, &format!("the registry values could not be read: {e}"));
            }
            return;
        }
    };
    if let Err(e) = set(&BASELINE) {
        let _ = set(&machine);
        for t in all {
            r.skip(t, &format!("the test values could not be set: {e}"));
        }
        return;
    }
    let path = watchdog::path();

    // ---- apply, status, then a crash --------------------------------------
    match Helper::start() {
        Ok(mut h) => {
            let _ = h.call("hello", json!({ "ownPids": [std::process::id()] }));
            let reply = h.call(
                "tweaks.apply",
                json!({ "darkMode": "dark", "snapFlyout": false, "aeroShake": false }),
            );
            let after = now();
            let record = load(&path);
            let dark = record.tweaks.get("darkMode");
            let recorded = record.helper_pid == h.child.id()
                && dark.is_some_and(|d| {
                    d.original.get("AppsUseLightTheme") == Some(&Some(1))
                        && d.written.get("AppsUseLightTheme") == Some(&Some(0))
                })
                && record.tweaks.contains_key("snapFlyout")
                && record.tweaks.contains_key("aeroShake");
            let reply_ok = reply.as_ref().is_ok_and(|v| {
                v["ok"] == true
                    && v["applied"]["darkMode"] == "dark"
                    && v["applied"]["snapFlyout"] == false
                    && v["applied"]["aeroShake"] == false
            });
            r.check(
                APPLY,
                reply_ok && after == Ok(MAC.to_vec()) && recorded,
                json!({
                    "reply": reply.clone().unwrap_or_else(|e| json!(e)),
                    "registry": after.map(|v| json!(v)).unwrap_or_else(|e| json!(e)),
                    "expected": MAC,
                    "record": record.tweaks,
                }),
            );

            let st = h.call("tweaks.status", json!({}));
            let st_ok = st.as_ref().is_ok_and(|v| {
                let vals = &v["values"];
                vals["darkMode"] == "dark"
                    && vals["snapFlyout"] == false
                    && vals["aeroShake"] == false
                    && vals["transparency"].is_boolean()
                    && v["recorded"]["darkMode"].is_object()
            });
            r.check(STATUS, st_ok, st.unwrap_or_else(|e| json!(e)));

            // Like "End task" in Task Manager: no chance to clean up.
            let _ = h.child.kill();
            let _ = h.child.wait();
            let mut by = None;
            for _ in 0..60 {
                sleep(150);
                if now() == Ok(BASELINE.to_vec()) && load(&path).tweaks.is_empty() {
                    by = Some("watchdog");
                    break;
                }
            }
            if by.is_none() {
                let _ = run_once(&["--restore"], "", 20);
                if now() == Ok(BASELINE.to_vec()) && load(&path).tweaks.is_empty() {
                    by = Some("--restore");
                }
            }
            r.check(
                KILLED,
                reply_ok && by.is_some(),
                json!({
                    "restoredBy": by,
                    "registry": now().map(|v| json!(v)).unwrap_or_else(|e| json!(e)),
                    "expected": BASELINE,
                    "recordAfter": load(&path).tweaks,
                }),
            );
        }
        Err(e) => {
            r.check(APPLY, false, e);
            r.skip(STATUS, "the helper did not start");
            r.skip(KILLED, "the helper did not start");
        }
    }

    // ---- the person's change wins, then the Copilot key --------------------
    sleep(300);
    let _ = set(&BASELINE);
    match Helper::start() {
        Ok(mut h) => {
            let _ = h.call("hello", json!({ "ownPids": [std::process::id()] }));
            let applied = h.call(
                "tweaks.apply",
                json!({ "snapFlyout": false, "aeroShake": false }),
            );
            // The person turns Shake back on their own way after YourMac wrote it
            // (the value is removed, which restoring would never do).
            let changed = wt::write(&setting("DisallowShaking"), None);
            let reply = h.call("tweaks.restore", json!({}));
            let flyout = wt::read(&setting("EnableSnapAssistFlyout"));
            let shake = wt::read(&setting("DisallowShaking"));
            let left = load(&path).tweaks;
            // So that after a crash YourMac does not write it over again.
            let kept = h
                .call("tweaks.status", json!({}))
                .map(|v| names(&v, "keptByPerson"));
            let ok = applied.as_ref().is_ok_and(|v| v["ok"] == true)
                && changed.is_ok()
                && reply.as_ref().is_ok_and(|v| {
                    names(v, "restored") == ["snapFlyout"] && names(v, "skipped") == ["aeroShake"]
                })
                && flyout == Ok(Some(1))
                && shake == Ok(None)
                && left.is_empty()
                && kept
                    .as_ref()
                    .is_ok_and(|k| k.iter().any(|n| n == "aeroShake"));
            r.check(
                KEEPS,
                ok,
                json!({
                    "apply": applied.unwrap_or_else(|e| json!(e)),
                    "restore": reply.unwrap_or_else(|e| json!(e)),
                    "snapFlyout": format!("{flyout:?}"),
                    "disallowShaking": format!("{shake:?}"),
                    "recordAfter": left,
                    "keptByPerson": kept.unwrap_or_else(|e| vec![e]),
                }),
            );

            copilot(r, &mut h);

            let _ = h.call("shutdown", json!({}));
            let mut exited = false;
            for _ in 0..20 {
                if let Ok(Some(_)) = h.child.try_wait() {
                    exited = true;
                    break;
                }
                sleep(150);
            }
            if !exited {
                let _ = h.child.kill();
                let _ = h.child.wait();
            }
        }
        Err(e) => {
            r.check(KEEPS, false, e);
            r.skip(COPILOT, "the helper did not start");
            r.skip(COPILOT_OFF, "the helper did not start");
        }
    }

    // Leave the machine as it was, whatever happened above.
    let _ = set(&machine);
    let mut s = load(&path);
    if !s.tweaks.is_empty() || !s.tweaks_kept.is_empty() {
        s.tweaks.clear();
        s.tweaks_kept.clear();
        let _ = save(&path, &s);
    }
}

fn copilot_chord() -> u32 {
    // The order Windows reports for the key.
    press(&[
        (VK_LWIN, true),
        (VK_LSHIFT, true),
        (VK_F23, true),
        (VK_F23, false),
        (VK_LSHIFT, false),
        (VK_LWIN, false),
    ])
}

fn copilot(r: &mut Report, h: &mut Helper) {
    match h.call("hotkeys.set", json!({ "enabled": true })) {
        Ok(v) if v["running"] == true => {}
        other => {
            r.check(COPILOT, false, json!(format!("hotkeys.set: {other:?}")));
            r.skip(COPILOT_OFF, "the keyboard hook did not start");
            return;
        }
    }
    sleep(200);
    h.clear_events();
    let fg_before = unsafe { GetForegroundWindow() };
    let sent = copilot_chord();
    let ev = h.wait_event("hotkey", 3, |d| d["id"] == "spotlight");
    sleep(900);
    let launchpad = h.wait_event("hotkey", 1, |d| d["id"] == "launchpad");
    let fg = unsafe { GetForegroundWindow() };
    let start_menu = is_start_menu(fg);
    r.check(
        COPILOT,
        ev.is_some() && launchpad.is_none() && fg == fg_before && !start_menu,
        json!({
            "sent": sent,
            "event": ev,
            "launchpad": launchpad,
            "foregroundUnchanged": fg == fg_before,
            "foregroundClass": class_name(fg),
        }),
    );
    if start_menu {
        press(&[(0x1B, true), (0x1B, false)]);
    }

    // Shortcuts off: the helper reports nothing and Windows gets the key.
    let _ = h.call("hotkeys.set", json!({ "enabled": false }));
    sleep(200);
    h.clear_events();
    let sent = copilot_chord();
    let ev = h.wait_event("hotkey", 1, |d| d["id"] == "spotlight");
    sleep(500);
    let fg = unsafe { GetForegroundWindow() };
    if is_start_menu(fg) {
        press(&[(0x1B, true), (0x1B, false)]);
    }
    r.check(
        COPILOT_OFF,
        ev.is_none(),
        json!({ "sent": sent, "event": ev, "foregroundClass": class_name(fg) }),
    );
}
