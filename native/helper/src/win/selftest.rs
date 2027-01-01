//! `--selftest`: exercises the real helper on a real Windows desktop and prints
//! one JSON line per check. CI turns these lines into annotations, which is the
//! evidence that each Windows-only path works (or does not).
//!
//! It starts the helper as a child process and talks to it exactly the way
//! Electron does, over stdin/stdout, so the protocol is tested end to end.

use super::{hook, taskbar, util::*};
use crate::keys::{Injected, VK_BACK, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_TAB};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, IsIconic, IsWindow};

struct Helper {
    child: Child,
    stdin: ChildStdin,
    rx: Receiver<Value>,
    next: u64,
    backlog: Vec<Value>,
}

impl Helper {
    fn start() -> Result<Helper, String> {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let mut child = Command::new(exe)
            .arg("--serve")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let stdin = child.stdin.take().ok_or("no stdin")?;
        let stdout = child.stdout.take().ok_or("no stdout")?;
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                if let Ok(v) = serde_json::from_str::<Value>(&line) {
                    if tx.send(v).is_err() {
                        break;
                    }
                }
            }
        });
        Ok(Helper {
            child,
            stdin,
            rx,
            next: 1,
            backlog: Vec::new(),
        })
    }

    fn call(&mut self, cmd: &str, args: Value) -> Result<Value, String> {
        let id = self.next;
        self.next += 1;
        writeln!(
            self.stdin,
            "{}",
            json!({ "id": id, "cmd": cmd, "args": args })
        )
        .map_err(|e| e.to_string())?;
        self.stdin.flush().map_err(|e| e.to_string())?;
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            let v = self
                .rx
                .recv_timeout(left)
                .map_err(|_| format!("{cmd}: no answer within 15 s"))?;
            if v.get("id").and_then(Value::as_u64) == Some(id) {
                return if v["ok"] == true {
                    Ok(v["result"].clone())
                } else {
                    Err(v["error"].as_str().unwrap_or("error").to_string())
                };
            }
            self.backlog.push(v);
        }
    }

    /// Waits for an event matching `pred`, looking at already-received events first.
    fn wait_event(
        &mut self,
        name: &str,
        secs: u64,
        pred: impl Fn(&Value) -> bool,
    ) -> Option<Value> {
        if let Some(i) = self
            .backlog
            .iter()
            .position(|v| v["event"] == name && pred(&v["data"]))
        {
            return Some(self.backlog.remove(i)["data"].clone());
        }
        let deadline = Instant::now() + Duration::from_secs(secs);
        while let Ok(v) = self
            .rx
            .recv_timeout(deadline.saturating_duration_since(Instant::now()))
        {
            if v["event"] == name && pred(&v["data"]) {
                return Some(v["data"].clone());
            }
            self.backlog.push(v);
        }
        None
    }

    fn clear_events(&mut self) {
        self.backlog.clear();
        while self.rx.try_recv().is_ok() {}
    }
}

#[derive(Default)]
struct Report {
    passed: u32,
    failed: u32,
    skipped: u32,
}

impl Report {
    fn check(&mut self, name: &str, ok: bool, detail: impl Into<Value>) {
        if ok {
            self.passed += 1;
        } else {
            self.failed += 1;
        }
        println!(
            "{}",
            json!({ "test": name, "ok": ok, "detail": detail.into() })
        );
    }
    fn skip(&mut self, name: &str, why: &str) {
        self.skipped += 1;
        println!(
            "{}",
            json!({ "test": name, "ok": null, "skipped": true, "detail": why })
        );
    }
}

fn sleep(ms: u64) {
    std::thread::sleep(Duration::from_millis(ms));
}

fn press(keys: &[(u32, bool)]) -> u32 {
    let list: Vec<Injected> = keys
        .iter()
        .map(|&(vk, down)| Injected { vk, down })
        .collect();
    // dwExtraInfo 0: the helper's hook treats these as real key presses.
    hook::send_keys(&list, 0)
}

fn work_area_of(h: &mut Helper, primary_rect: &Value) -> Option<Value> {
    let displays = h.call("displays.list", json!({})).ok()?;
    displays
        .as_array()?
        .iter()
        .find(|d| d["rect"] == *primary_rect)
        .map(|d| d["workArea"].clone())
}

pub fn run() -> i32 {
    let mut r = Report::default();
    let started = Instant::now();
    let original_taskbar = taskbar::status();
    println!(
        "{}",
        json!({ "info": "environment", "taskbar": original_taskbar, "primary": monitor_json(&primary_monitor()) })
    );

    let mut h = match Helper::start() {
        Ok(h) => h,
        Err(e) => {
            r.check("helper starts", false, e);
            return 1;
        }
    };
    match h.call("hello", json!({ "ownPids": [std::process::id()] })) {
        Ok(v) => r.check("hello over the JSON protocol", v["protocol"] == 1, v),
        Err(e) => r.check("hello over the JSON protocol", false, e),
    }

    let displays = h.call("displays.list", json!({})).unwrap_or(Value::Null);
    r.check(
        "displays are enumerated with DPI",
        displays
            .as_array()
            .is_some_and(|d| !d.is_empty() && d[0]["dpi"].as_u64().unwrap_or(0) > 0),
        displays.clone(),
    );
    let primary = displays
        .as_array()
        .and_then(|d| d.iter().find(|m| m["primary"] == true).cloned())
        .unwrap_or(Value::Null);

    let before = h.call("windows.list", json!({})).unwrap_or(Value::Null);
    r.check(
        "windows.list answers",
        before.is_array(),
        json!({ "count": before.as_array().map(|a| a.len()) }),
    );

    // ---- external window tracking with a real app ------------------------
    h.clear_events();
    let mut notepad = Command::new("notepad.exe").spawn();
    let created = h.wait_event("window.created", 15, |d| {
        d["exe"]
            .as_str()
            .unwrap_or("")
            .to_lowercase()
            .ends_with("notepad.exe")
    });
    r.check(
        "a new Notepad window is reported by the WinEvent hook",
        created.is_some(),
        created.clone().unwrap_or(Value::Null),
    );
    let hwnd = created.as_ref().and_then(|d| d["hwnd"].as_i64());

    if let Some(hwnd) = hwnd {
        let listed = h.call("windows.list", json!({})).unwrap_or(Value::Null);
        r.check(
            "Notepad appears in windows.list",
            listed
                .as_array()
                .is_some_and(|a| a.iter().any(|w| w["hwnd"] == hwnd)),
            json!({ "count": listed.as_array().map(|a| a.len()) }),
        );

        let f = h.call("window.focus", json!({ "hwnd": hwnd }));
        sleep(300);
        let fg = unsafe { hwnd_to_i64(GetForegroundWindow()) };
        r.check(
            "window.focus brings Notepad to the front",
            fg == hwnd,
            json!({ "result": f, "foreground": fg }),
        );
        let fgev = h.wait_event("foreground", 3, |d| d["hwnd"] == hwnd);
        r.check(
            "a foreground event names Notepad",
            fgev.is_some(),
            fgev.unwrap_or(Value::Null),
        );

        h.clear_events();
        let _ = h.call("window.minimize", json!({ "hwnd": hwnd }));
        let ev = h.wait_event("window.changed", 5, |d| {
            d["hwnd"] == hwnd && d["minimized"] == true
        });
        r.check(
            "window.minimize minimizes and is reported",
            ev.is_some() && unsafe { IsIconic(hwnd_from_i64(hwnd)).as_bool() },
            ev.unwrap_or(Value::Null),
        );
        let _ = h.call("window.restore", json!({ "hwnd": hwnd }));
        let ev = h.wait_event("window.changed", 5, |d| {
            d["hwnd"] == hwnd && d["minimized"] == false
        });
        r.check(
            "window.restore restores and is reported",
            ev.is_some(),
            ev.unwrap_or(Value::Null),
        );
        sleep(400);

        match h.call(
            "window.snapshot",
            json!({ "hwnd": hwnd, "maxWidth": 320, "maxHeight": 240 }),
        ) {
            Ok(v) => {
                let png = v["png"].as_str().unwrap_or("");
                r.check(
                    "window.snapshot returns a PNG preview",
                    png.starts_with("iVBORw0KGgo") && v["width"].as_u64().unwrap_or(0) > 0,
                    json!({ "width": v["width"], "height": v["height"], "bytes": png.len() }),
                );
            }
            Err(e) => r.check("window.snapshot returns a PNG preview", false, e),
        }
    } else {
        for t in [
            "Notepad appears in windows.list",
            "window.focus brings Notepad to the front",
            "window.minimize minimizes and is reported",
            "window.snapshot returns a PNG preview",
        ] {
            r.skip(t, "Notepad window was not detected");
        }
    }

    // ---- AppBar reservation ---------------------------------------------
    let prect = primary["rect"].clone();
    let (px, py) = (
        prect["x"].as_i64().unwrap_or(0) + 10,
        prect["y"].as_i64().unwrap_or(0) + 10,
    );
    let work_before = work_area_of(&mut h, &prect);
    match h.call(
        "appbar.set",
        json!({ "id": "selftest-top", "edge": "top", "x": px, "y": py, "thickness": 40 }),
    ) {
        Ok(v) => {
            sleep(500);
            let work = work_area_of(&mut h, &prect);
            let top_ok = work.as_ref().and_then(|w| w["y"].as_i64()).unwrap_or(-1)
                >= prect["y"].as_i64().unwrap_or(0) + 40;
            r.check(
                "appbar.set reserves a 40 px strip at the top (work area shrinks)",
                top_ok,
                json!({ "granted": v, "workBefore": work_before, "workAfter": work }),
            );
        }
        Err(e) => r.check(
            "appbar.set reserves a 40 px strip at the top (work area shrinks)",
            false,
            e,
        ),
    }
    let _ = h.call("appbar.remove", json!({ "id": "selftest-top" }));
    sleep(500);
    let work_after = work_area_of(&mut h, &prect);
    r.check(
        "appbar.remove gives the space back",
        work_after == work_before,
        json!({ "workBefore": work_before, "workAfter": work_after }),
    );

    // ---- taskbar hide / show ---------------------------------------------
    if original_taskbar["found"] == true {
        match h.call("taskbar.hide", json!({})) {
            Ok(v) => {
                sleep(700);
                let s = taskbar::status();
                r.check(
                    "taskbar.hide hides the taskbar and frees its space",
                    s["visible"] == false && s["autoHide"] == true,
                    json!({ "reply": v, "status": s, "workArea": work_area_of(&mut h, &prect) }),
                );
            }
            Err(e) => r.check(
                "taskbar.hide hides the taskbar and frees its space",
                false,
                e,
            ),
        }
        let _ = h.call("taskbar.show", json!({}));
        sleep(700);
        let s = taskbar::status();
        r.check(
            "taskbar.show restores the original taskbar state",
            s["visible"] == original_taskbar["visible"] && s["state"] == original_taskbar["state"],
            json!({ "before": original_taskbar, "after": s }),
        );
    } else {
        r.skip(
            "taskbar.hide hides the taskbar and frees its space",
            "this machine has no Shell_TrayWnd",
        );
    }

    // ---- global shortcuts through the low-level hook -----------------------
    match h.call("hotkeys.set", json!({ "enabled": true })) {
        Ok(v) => r.check(
            "hotkeys.set installs the keyboard hook",
            v["running"] == true,
            v,
        ),
        Err(e) => r.check("hotkeys.set installs the keyboard hook", false, e),
    }
    sleep(200);
    h.clear_events();
    let fg_before = unsafe { GetForegroundWindow() };
    let sent = press(&[(VK_LMENU, true), (VK_TAB, true), (VK_TAB, false)]);
    let start = h.wait_event("switcher", 3, |d| d["type"] == "start");
    press(&[(VK_LMENU, false)]);
    let commit = h.wait_event("switcher", 3, |d| d["type"] == "commit");
    sleep(400);
    let fg_after = unsafe { GetForegroundWindow() };
    r.check(
        "Alt+Tab opens YourMac's switcher, not Windows' (foreground unchanged)",
        start.is_some() && commit.is_some() && fg_before == fg_after,
        json!({ "sent": sent, "start": start, "commit": commit, "foregroundUnchanged": fg_before == fg_after, "foregroundClass": class_name(fg_after) }),
    );

    h.clear_events();
    press(&[(VK_LWIN, true), (VK_LWIN, false)]);
    let lp = h.wait_event("hotkey", 3, |d| d["id"] == "launchpad");
    sleep(900);
    let fg = unsafe { GetForegroundWindow() };
    let fg_class = class_name(fg);
    let start_menu = fg_class == "Windows.UI.Core.CoreWindow"
        || exe_path(window_pid(fg))
            .unwrap_or_default()
            .to_lowercase()
            .contains("startmenuexperiencehost");
    r.check(
        "a Windows key tap opens Launchpad and the Start menu stays closed",
        lp.is_some() && !start_menu,
        json!({ "event": lp, "foregroundClass": fg_class }),
    );
    if start_menu {
        press(&[(0x1B, true), (0x1B, false)]);
    }

    // ---- close the app ----------------------------------------------------
    if let Some(hwnd) = hwnd {
        h.clear_events();
        let _ = h.call("window.close", json!({ "hwnd": hwnd }));
        let gone = h.wait_event("window.destroyed", 5, |d| d["hwnd"] == hwnd);
        r.check(
            "window.close closes Notepad and window.destroyed is reported",
            gone.is_some() || unsafe { !IsWindow(Some(hwnd_from_i64(hwnd))).as_bool() },
            gone.unwrap_or(Value::Null),
        );
    }
    if let Ok(c) = notepad.as_mut() {
        let _ = c.kill();
    }

    match h.call("processes.list", json!({})) {
        Ok(v) => {
            let n = v.as_array().map(|a| a.len()).unwrap_or(0);
            let me = v.as_array().is_some_and(|a| {
                a.iter().any(|p| {
                    p["pid"] == std::process::id() && p["workingSet"].as_u64().unwrap_or(0) > 0
                })
            });
            r.check(
                "processes.list reads processes natively (no PowerShell)",
                n > 10 && me,
                json!({ "count": n }),
            );
        }
        Err(e) => r.check(
            "processes.list reads processes natively (no PowerShell)",
            false,
            e,
        ),
    }

    // ---- crash safety: kill the helper with the taskbar hidden --------------
    if original_taskbar["found"] == true {
        let hidden = h.call("taskbar.hide", json!({})).is_ok();
        sleep(600);
        let _ = h.child.kill(); // like "End task" in Task Manager: no chance to clean up
        let _ = h.child.wait();
        let mut restored = false;
        for _ in 0..30 {
            sleep(200);
            let s = taskbar::status();
            if s["visible"] == original_taskbar["visible"]
                && s["state"] == original_taskbar["state"]
            {
                restored = true;
                break;
            }
        }
        r.check("the watchdog restores the taskbar after the helper is killed", hidden && restored, json!({ "hidden": hidden, "after": taskbar::status(), "record": crate::state::load(&super::watchdog::path()) }));

        // ---- emergency exit ------------------------------------------------
        match Helper::start() {
            Ok(mut h2) => {
                let _ = h2.call("hello", json!({ "ownPids": [std::process::id()] }));
                let _ = h2.call("hotkeys.set", json!({ "enabled": true }));
                let hidden = h2.call("taskbar.hide", json!({})).is_ok();
                sleep(500);
                press(&[
                    (VK_LCONTROL, true),
                    (VK_LMENU, true),
                    (VK_LSHIFT, true),
                    (VK_BACK, true),
                    (VK_BACK, false),
                    (VK_LSHIFT, false),
                    (VK_LMENU, false),
                    (VK_LCONTROL, false),
                ]);
                let ev = h2.wait_event("emergency", 3, |_| true);
                let mut exited = false;
                for _ in 0..20 {
                    sleep(150);
                    if let Ok(Some(_)) = h2.child.try_wait() {
                        exited = true;
                        break;
                    }
                }
                let s = taskbar::status();
                r.check(
                    "Ctrl+Alt+Shift+Backspace restores Windows and quits immediately",
                    hidden && ev.is_some() && exited && s["visible"] == original_taskbar["visible"],
                    json!({ "event": ev, "exited": exited, "taskbar": s }),
                );
                if !exited {
                    let _ = h2.child.kill();
                }
            }
            Err(e) => r.check(
                "Ctrl+Alt+Shift+Backspace restores Windows and quits immediately",
                false,
                e,
            ),
        }
    } else {
        let _ = h.call("shutdown", json!({}));
    }

    // Leave the machine as we found it, whatever happened above.
    let _ = super::watchdog::restore_record(crate::state::load(&super::watchdog::path()));
    println!(
        "{}",
        json!({ "summary": true, "passed": r.passed, "failed": r.failed, "skipped": r.skipped, "seconds": started.elapsed().as_secs_f32() })
    );
    r.failed as i32
}
