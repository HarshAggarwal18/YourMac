//! `--selftest`: exercises the real helper on a real Windows desktop and prints
//! one JSON line per check. CI turns these lines into annotations, which is the
//! evidence that each Windows-only path works (or does not).
//!
//! It starts the helper as a child process and talks to it exactly the way
//! Electron does, over stdin/stdout, so the protocol is tested end to end.

mod cursor_checks;
mod tweak_checks;
mod window_buttons;

use super::{genie, hook, taskbar, util::*};
use crate::genie as geo;
use crate::keys::{Injected, VK_BACK, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_TAB};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Write};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{channel, Receiver};
use std::time::{Duration, Instant};
use windows::Win32::Foundation::{LPARAM, RECT, WPARAM};
use windows::Win32::UI::HiDpi::{
    SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, IsIconic, IsWindow, PostMessageW, SC_MINIMIZE, WM_CLOSE, WM_SYSCOMMAND,
};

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

/// Runs a one-shot helper subcommand with `input` on stdin and collects its JSON
/// lines. Kills it after `secs`, so a stuck shell call fails one check instead of
/// hanging the whole selftest.
fn run_once(args: &[&str], input: &str, secs: u64) -> Result<(Vec<Value>, Option<i32>), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut child = Command::new(exe)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| e.to_string())?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let (tx, rx) = channel();
    std::thread::spawn(move || {
        let lines: Vec<Value> = BufReader::new(stdout)
            .lines()
            .map_while(Result::ok)
            .filter_map(|l| serde_json::from_str(&l).ok())
            .collect();
        let _ = tx.send(lines);
    });
    let _ = stdin.write_all(input.as_bytes());
    drop(stdin);
    match rx.recv_timeout(Duration::from_secs(secs)) {
        Ok(lines) => Ok((lines, child.wait().ok().and_then(|s| s.code()))),
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            Err(format!("{}: no answer within {secs} s", args.join(" ")))
        }
    }
}

/// Width, height, the number of visible (alpha > 0) pixels and the top-left
/// pixel's alpha of a PNG file. An opaque corner means the icon came on a plate.
fn png_info(path: &std::path::Path) -> Option<(u32, u32, usize, u8)> {
    let bytes = std::fs::read(path).ok()?;
    let mut reader = png::Decoder::new(std::io::Cursor::new(bytes))
        .read_info()
        .ok()?;
    let mut buf = vec![0; reader.output_buffer_size()?];
    let frame = reader.next_frame(&mut buf).ok()?;
    if frame.color_type != png::ColorType::Rgba {
        return Some((frame.width, frame.height, 0, 0));
    }
    let px = buf[..frame.buffer_size()].as_chunks::<4>().0;
    let visible = px.iter().filter(|p| p[3] > 0).count();
    let corner = px.first().map_or(0, |p| p[3]);
    Some((frame.width, frame.height, visible, corner))
}

/// The installed-app subcommands, run the way Electron runs them: as separate
/// helper processes. Read-only: nothing is launched and the icons go to a temp
/// folder that is removed afterwards.
fn installed_apps(r: &mut Report) {
    const LIST: &str = "apps-list enumerates the installed apps (more than 10)";
    const EXPLORER: &str = "apps-list includes File Explorer";
    const ICONS: &str = "apps-icons writes a 64x64 PNG icon for listed apps";
    const BAD_KEY: &str = "apps-icons rejects keys that are not plain file names";
    const RESOLVE: &str =
        "listed app ids resolve as shell:AppsFolder\\<aumid> (icons and launch use them)";

    let started = Instant::now();
    let apps: Vec<Value> = match run_once(&["--apps-list"], "", 60) {
        Ok((lines, code)) => {
            let reply = lines.last().cloned().unwrap_or(Value::Null);
            let list = reply["apps"].as_array().cloned().unwrap_or_default();
            let count = |f: &dyn Fn(&Value) -> bool| list.iter().filter(|a| f(a)).count();
            r.check(
                LIST,
                code == Some(0) && list.len() > 10,
                json!({
                    "count": list.len(),
                    "helperMs": reply["ms"],
                    "wallMs": started.elapsed().as_millis() as u64,
                    "exit": code,
                    "error": reply["error"],
                    "kinds": {
                        "packaged": count(&|a| a["kind"] == "packaged"),
                        "desktop": count(&|a| a["kind"] == "desktop"),
                        "web": count(&|a| a["kind"] == "web"),
                        "other": count(&|a| a["kind"] == "other"),
                    },
                    "withPackageFullName": count(&|a| a["packageFullName"].is_string()),
                    "withInstallPath": count(&|a| a["installPath"].is_string()),
                    "withTarget": count(&|a| a["target"].is_string()),
                    "first": list.iter().take(8).map(|a| a["name"].clone()).collect::<Vec<_>>(),
                }),
            );
            list
        }
        Err(e) => {
            r.check(LIST, false, e);
            Vec::new()
        }
    };

    let explorer = apps
        .iter()
        .find(|a| {
            a["aumid"]
                .as_str()
                .is_some_and(|id| id.eq_ignore_ascii_case("Microsoft.Windows.Explorer"))
                || a["target"]
                    .as_str()
                    .is_some_and(|t| t.to_lowercase().ends_with("explorer.exe"))
        })
        .cloned();
    r.check(
        EXPLORER,
        explorer.is_some(),
        explorer.clone().unwrap_or(Value::Null),
    );

    // File Explorer plus a Store app if there is one (else any other app).
    let mut picks: Vec<Value> = explorer.into_iter().collect();
    let unpicked = |a: &&Value, picks: &[Value]| !picks.iter().any(|p| p["aumid"] == a["aumid"]);
    if let Some(a) = apps
        .iter()
        .find(|a| a["kind"] == "packaged" && unpicked(a, &picks))
        .or_else(|| apps.iter().find(|a| unpicked(a, &picks)))
    {
        picks.push(a.clone());
    }
    picks.truncate(2);
    if picks.is_empty() {
        r.skip(ICONS, "apps-list returned no apps");
        r.skip(BAD_KEY, "apps-list returned no apps");
    } else {
        let dir =
            std::env::temp_dir().join(format!("yourmac-selftest-icons-{}", std::process::id()));
        let mut input = String::new();
        for (i, a) in picks.iter().enumerate() {
            input.push_str(&format!("app{i}\t{}\n", a["aumid"].as_str().unwrap_or("")));
        }
        input.push_str("../escape\tMicrosoft.Windows.Explorer\n");
        let started = Instant::now();
        match run_once(&["--apps-icons", "64", &dir.to_string_lossy()], &input, 60) {
            Ok((lines, code)) => {
                let mut all_ok = code == Some(0);
                let mut icons = Vec::new();
                for (i, a) in picks.iter().enumerate() {
                    let key = format!("app{i}");
                    let reply = lines
                        .iter()
                        .find(|l| l["key"] == key.as_str())
                        .cloned()
                        .unwrap_or(Value::Null);
                    let png = png_info(&dir.join(format!("{key}.png")));
                    all_ok &= reply["ok"] == true
                        && png.is_some_and(|(w, h, visible, _)| w == 64 && h == 64 && visible > 0);
                    icons.push(json!({
                        "name": a["name"],
                        "aumid": a["aumid"],
                        "reply": reply,
                        "png": png.map(|(w, h, visible, corner)| json!({
                            "w": w, "h": h, "visiblePixels": visible, "cornerAlpha": corner,
                        })),
                    }));
                }
                r.check(
                    ICONS,
                    all_ok,
                    json!({ "icons": icons, "exit": code, "ms": started.elapsed().as_millis() as u64 }),
                );
                let bad = lines.iter().find(|l| l["key"] == "../escape").cloned();
                r.check(
                    BAD_KEY,
                    bad.as_ref().is_some_and(|b| b["ok"] == false),
                    bad.unwrap_or(Value::Null),
                );
            }
            Err(e) => {
                r.check(ICONS, false, e.clone());
                r.check(BAD_KEY, false, e);
            }
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    if apps.is_empty() {
        r.skip(RESOLVE, "apps-list returned no apps");
        return;
    }
    let ids: Vec<String> = apps
        .iter()
        .filter_map(|a| a["aumid"].as_str().map(String::from))
        .collect();
    let total = ids.len();
    let started = Instant::now();
    match super::apps::unresolved(ids) {
        // A stray entry the shell lists but cannot parse back should not fail CI;
        // a systematic mismatch between the listed id and the parsing name should.
        Ok(bad) => r.check(
            RESOLVE,
            bad.len() * 20 <= total,
            json!({
                "count": total,
                "unresolved": bad.len(),
                "examples": bad.iter().take(10).collect::<Vec<_>>(),
                "ms": started.elapsed().as_millis() as u64,
            }),
        ),
        Err(e) => r.check(RESOLVE, false, e),
    }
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
    // Physical pixels, like the helper, so rectangles from both sides agree.
    unsafe {
        let _ = SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    }
    let mut r = Report::default();
    let started = Instant::now();
    let original_taskbar = taskbar::status();
    // The Genie checks need Windows' own minimize animation to start ON, or
    // "turned off and put back" could not be told apart from "never touched".
    let machine_min_animate = genie::min_animate();
    if machine_min_animate == Some(0) {
        genie::set_min_animate(1);
    }
    let min_animate_before = genie::min_animate();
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

        genie_checks(&mut r, &mut h, hwnd, &primary, min_animate_before);
    } else {
        for t in GENIE_CHECKS {
            r.skip(t, "Notepad window was not detected");
        }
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

    // ---- Mac window buttons and DWM corners on real windows ------------------
    window_buttons::run(&mut r, &mut h, &primary);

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

    installed_apps(&mut r);
    apps_open(&mut r);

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
                let genie_on = h2
                    .call(
                        "genie.configure",
                        json!({ "effect": "genie", "fallback": dock_rect(&primary) }),
                    )
                    .is_ok();
                let animate_off = genie::min_animate();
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
                let after = genie::min_animate();
                r.check(
                    "the emergency exit puts Windows' minimize animation back",
                    genie_on && animate_off == Some(0) && exited && after == min_animate_before,
                    json!({ "configured": genie_on, "whileOn": animate_off, "after": after, "original": min_animate_before }),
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

    genie_exit_checks(&mut r, &primary, min_animate_before);
    tweak_checks::run(&mut r);
    cursor_checks::run(&mut r);

    // Leave the machine as we found it, whatever happened above.
    let _ = super::watchdog::restore_record(crate::state::load(&super::watchdog::path()));
    if let Some(v) = machine_min_animate {
        genie::set_min_animate(v);
    }
    println!(
        "{}",
        json!({ "summary": true, "passed": r.passed, "failed": r.failed, "skipped": r.skipped, "seconds": started.elapsed().as_secs_f32() })
    );
    r.failed as i32
}

// ---- Genie for real windows ---------------------------------------------------

const GENIE_PROBE: &str =
    "genie host: a transparent click-through window shows DWM thumbnails (candidates 1-4 probed)";
const GENIE_CONFIG: &str =
    "genie.configure turns Windows' own minimize animation off for the session, recorded first";
const GENIE_MINIMIZE: &str =
    "window.minimize plays the Genie into the Dock tile (genie.done: frames >= 10, 250..2500 ms) and minimizes";
const GENIE_SNAPSHOT: &str = "genie.done for a minimize carries a PNG of the window (<= 256 px)";
const GENIE_FUNNEL: &str =
    "a screen capture 40% into the minimize shows the window's pixels inside the funnel";
const GENIE_RESTORE: &str =
    "window.restore plays the Genie out of the Dock tile and the window is back at its rect (+-2 px)";
const GENIE_EXTERNAL: &str =
    "a window minimized by itself (WM_SYSCOMMAND SC_MINIMIZE) also gets the Genie (source external)";
const GENIE_OFF: &str = "genie.configure off puts Windows' minimize animation back";
const GENIE_CHECKS: [&str; 8] = [
    GENIE_PROBE,
    GENIE_CONFIG,
    GENIE_MINIMIZE,
    GENIE_SNAPSHOT,
    GENIE_FUNNEL,
    GENIE_RESTORE,
    GENIE_EXTERNAL,
    GENIE_OFF,
];
const GENIE_MS: u64 = 560;

fn num(v: &Value, k: &str) -> i32 {
    v[k].as_f64().unwrap_or(0.0).round() as i32
}

/// A 64 px Dock tile at the bottom centre of the primary display (physical pixels).
fn dock_rect(primary: &Value) -> Value {
    let m = &primary["rect"];
    json!({
        "x": num(m, "x") + num(m, "w") / 2 - 32,
        "y": num(m, "y") + num(m, "h") - 72,
        "w": 64,
        "h": 64,
    })
}

fn to_geo(v: &Value) -> geo::Rect {
    geo::Rect::new(
        f64::from(num(v, "x")),
        f64::from(num(v, "y")),
        f64::from(num(v, "w")),
        f64::from(num(v, "h")),
    )
}

fn rect_of(r: &RECT) -> geo::Rect {
    geo::Rect::new(
        f64::from(r.left),
        f64::from(r.top),
        f64::from(r.right - r.left),
        f64::from(r.bottom - r.top),
    )
}

fn near(a: &RECT, b: &RECT, tol: i32) -> bool {
    (a.left - b.left).abs() <= tol
        && (a.top - b.top).abs() <= tol
        && (a.right - b.right).abs() <= tol
        && (a.bottom - b.bottom).abs() <= tol
}

fn rect_value(r: &RECT) -> Value {
    rect_json(r)
}

/// genie.done without the (long) snapshot string.
fn without_snapshot(v: &Option<Value>) -> Value {
    let mut v = v.clone().unwrap_or(Value::Null);
    if let Some(s) = v.get("snapshot").and_then(Value::as_str).map(str::len) {
        v["snapshot"] = json!(format!("<{s} chars>"));
    }
    v
}

fn done_ok(d: &Option<Value>) -> bool {
    d.as_ref().is_some_and(|d| {
        d["frames"].as_u64().unwrap_or(0) >= 10
            && (250..=2500).contains(&d["ms"].as_u64().unwrap_or(0))
    })
}

fn pixel(buf: &[u8], w: i32, x: i32, y: i32) -> [u8; 3] {
    let i = ((y * w + x) * 4) as usize;
    [buf[i], buf[i + 1], buf[i + 2]]
}

fn similar(a: [u8; 3], b: [u8; 3], tol: u8) -> bool {
    a.iter().zip(b.iter()).all(|(x, y)| x.abs_diff(*y) <= tol)
}

struct FunnelScore {
    t: f64,
    matched: u32,
    samples: u32,
    differs_from_background: u32,
}

/// Compares a capture of `area` with the window's own pixels, mapped through the
/// strips the Genie draws at progress t.
fn funnel_score(
    shot: &[u8],
    background: Option<&[u8]>,
    area: &RECT,
    reference: &[u8],
    win: geo::Rect,
    dock: geo::Rect,
    t: f64,
) -> FunnelScore {
    let aw = area.right - area.left;
    let ah = area.bottom - area.top;
    let rw = win.w as i32;
    let f = geo::frame(geo::Effect::Genie, win, dock, geo::Side::Bottom, t, false);
    let mut score = FunnelScore {
        t,
        matched: 0,
        samples: 0,
        differs_from_background: 0,
    };
    for s in &f.strips {
        if s.dst.w < 8.0 || s.dst.h < 2.0 {
            continue;
        }
        for gy in 0..2 {
            for gx in 0..6 {
                let fx = (f64::from(gx) + 0.5) / 6.0;
                let fy = (f64::from(gy) + 0.5) / 2.0;
                let x = (s.dst.x + fx * s.dst.w) as i32 - area.left;
                let y = (s.dst.y + fy * s.dst.h) as i32 - area.top;
                let sx = (s.src.x + fx * s.src.w) as i32;
                let sy = (s.src.y + fy * s.src.h) as i32;
                if x < 0
                    || y < 0
                    || x >= aw
                    || y >= ah
                    || sx < 0
                    || sy < 0
                    || sx >= rw
                    || sy >= win.h as i32
                {
                    continue;
                }
                score.samples += 1;
                let got = pixel(shot, aw, x, y);
                if similar(got, pixel(reference, rw, sx, sy), 48) {
                    score.matched += 1;
                }
                if let Some(bg) = background {
                    if !similar(got, pixel(bg, aw, x, y), 48) {
                        score.differs_from_background += 1;
                    }
                }
            }
        }
    }
    score
}

fn genie_checks(r: &mut Report, h: &mut Helper, hwnd: i64, primary: &Value, original: Option<i32>) {
    let target = hwnd_from_i64(hwnd);
    let m = &primary["rect"];
    let (mx, my) = (num(m, "x"), num(m, "y"));
    let dock_json = dock_rect(primary);
    let dock = to_geo(&dock_json);

    // Notepad at a known place, in front.
    let _ = h.call(
        "window.setBounds",
        json!({ "hwnd": hwnd, "x": mx + 40, "y": my + 60, "w": 420, "h": 320 }),
    );
    sleep(500);
    let _ = h.call("window.focus", json!({ "hwnd": hwnd }));
    sleep(400);
    let frame = frame_rect(target);

    // ---- (1) host candidates --------------------------------------------
    let area = RECT {
        left: frame.right + 40,
        top: frame.top,
        right: frame.right + 440,
        bottom: frame.top + 320,
    };
    let mon_right = mx + num(m, "w");
    if area.right > mon_right {
        r.skip(GENIE_PROBE, "the screen is too narrow for the probe area");
    } else {
        let (tx, rx) = channel();
        std::thread::spawn(move || {
            let _ = tx.send(genie::probe(hwnd, area));
        });
        match rx.recv_timeout(Duration::from_secs(20)) {
            Ok(Ok(list)) => {
                let working: Vec<u8> = list
                    .iter()
                    .filter(|p| p.thumbnail_visible && p.transparent_elsewhere)
                    .map(|p| p.style.number())
                    .collect();
                // The host is topmost over the Dock: a click-through one is better.
                let click_through: Vec<u8> = list
                    .iter()
                    .filter(|p| p.thumbnail_visible && p.transparent_elsewhere && p.click_through)
                    .map(|p| p.style.number())
                    .collect();
                let candidates: Vec<Value> = list
                    .iter()
                    .map(|p| {
                        let mut d = p.detail.clone();
                        d["thumbnailVisible"] = json!(p.thumbnail_visible);
                        d["transparentElsewhere"] = json!(p.transparent_elsewhere);
                        d
                    })
                    .collect();
                r.check(
                    GENIE_PROBE,
                    !click_through.is_empty(),
                    json!({
                        "working": working,
                        "clickThrough": click_through,
                        "use": click_through
                            .first()
                            .or(working.first())
                            .map(|n| format!("YOURMAC_GENIE_HOST={n}")),
                        "runtimeDefault": genie::HostStyle::from_env().number(),
                        "candidates": candidates,
                        "area": rect_value(&area),
                    }),
                );
            }
            Ok(Err(e)) => r.check(GENIE_PROBE, false, e),
            Err(_) => r.check(GENIE_PROBE, false, "the probe did not finish within 20 s"),
        }
    }
    let _ = h.call("window.focus", json!({ "hwnd": hwnd }));
    sleep(300);

    // ---- (4a) configure ---------------------------------------------------
    let cfg = h.call(
        "genie.configure",
        json!({ "effect": "genie", "durationMs": GENIE_MS, "side": "bottom", "fallback": dock_json }),
    );
    let now = genie::min_animate();
    let record = crate::state::load(&super::watchdog::path());
    r.check(
        GENIE_CONFIG,
        cfg.as_ref().is_ok_and(|v| {
            v["ok"] == true
                && v["systemMinimizeAnimation"]["original"].as_i64() == original.map(i64::from)
        }) && now == Some(0)
            && record.minimize_animation_original == original,
        json!({
            "reply": cfg.clone().unwrap_or_else(|e| json!({ "error": e })),
            "iMinAnimate": now,
            "original": original,
            "recorded": record.minimize_animation_original,
        }),
    );
    if cfg.is_err() {
        for t in [
            GENIE_MINIMIZE,
            GENIE_SNAPSHOT,
            GENIE_FUNNEL,
            GENIE_RESTORE,
            GENIE_EXTERNAL,
        ] {
            r.skip(t, "genie.configure failed");
        }
    } else {
        genie_motion_checks(r, h, hwnd, frame, dock_json.clone(), dock);
    }

    // ---- (4b) off ---------------------------------------------------------
    let off = h.call("genie.configure", json!({ "effect": "off" }));
    let after = genie::min_animate();
    let record = crate::state::load(&super::watchdog::path());
    r.check(
        GENIE_OFF,
        off.is_ok() && after == original && record.minimize_animation_original.is_none(),
        json!({
            "reply": off.unwrap_or_else(|e| json!({ "error": e })),
            "iMinAnimate": after,
            "original": original,
            "recorded": record.minimize_animation_original,
        }),
    );
}

fn genie_motion_checks(
    r: &mut Report,
    h: &mut Helper,
    hwnd: i64,
    frame: RECT,
    dock_json: Value,
    dock: geo::Rect,
) {
    let target = hwnd_from_i64(hwnd);
    let win = rect_of(&frame);
    let reference = genie::capture(frame);
    let hull = win.union(&dock);
    let area = RECT {
        left: hull.x as i32,
        top: hull.y as i32,
        right: hull.right() as i32,
        bottom: hull.bottom() as i32,
    };

    // ---- (2) minimize ------------------------------------------------------
    h.clear_events();
    let reply = h.call("window.minimize", json!({ "hwnd": hwnd, "to": dock_json }));
    let replied = Instant::now();
    let at = Duration::from_millis(GENIE_MS * 4 / 10);
    std::thread::sleep(at.saturating_sub(replied.elapsed()));
    let shot_at = replied.elapsed().as_millis() as u64;
    let shot = genie::capture(area);
    let done = h.wait_event("genie.done", 6, |d| {
        d["hwnd"] == hwnd && d["kind"] == "minimize"
    });
    let failed = h.wait_event("genie.failed", 0, |d| d["hwnd"] == hwnd);
    sleep(200);
    let iconic = unsafe { IsIconic(target).as_bool() };
    let background = genie::capture(area);
    r.check(
        GENIE_MINIMIZE,
        reply
            .as_ref()
            .is_ok_and(|v| v["ok"] == true && v["animated"] == true)
            && done_ok(&done)
            && done
                .as_ref()
                .is_some_and(|d| d["source"] == "yourmac" && d["effect"] == "genie")
            && iconic,
        json!({
            "reply": reply.clone().unwrap_or_else(|e| json!({ "error": e })),
            "done": without_snapshot(&done),
            "failed": failed,
            "minimized": iconic,
            "host": genie::HostStyle::from_env().name(),
        }),
    );
    let snapshot = done
        .as_ref()
        .and_then(|d| d["snapshot"].as_str().map(String::from));
    r.check(
        GENIE_SNAPSHOT,
        snapshot
            .as_deref()
            .is_some_and(|s| s.starts_with("data:image/png;base64,iVBORw0KGgo")),
        json!({ "chars": snapshot.as_ref().map(String::len) }),
    );
    match (shot, reference) {
        (Some(shot), Some(reference)) => {
            let expected = shot_at as f64 / GENIE_MS as f64;
            let best = (0..=12)
                .map(|i| 0.25 + 0.025 * f64::from(i))
                .map(|t| {
                    funnel_score(
                        &shot,
                        background.as_deref(),
                        &area,
                        &reference,
                        win,
                        dock,
                        t,
                    )
                })
                .max_by(|a, b| {
                    let ra = f64::from(a.matched) / f64::from(a.samples.max(1));
                    let rb = f64::from(b.matched) / f64::from(b.samples.max(1));
                    ra.total_cmp(&rb)
                })
                .expect("at least one t");
            let ratio = f64::from(best.matched) / f64::from(best.samples.max(1));
            r.check(
                GENIE_FUNNEL,
                best.samples >= 30 && ratio >= 0.5,
                json!({
                    "captureAtMs": shot_at,
                    "expectedT": (expected * 1000.0).round() / 1000.0,
                    "bestT": best.t,
                    "samples": best.samples,
                    "matchWindow": (ratio * 1000.0).round() / 1000.0,
                    "differsFromDesktop": best.differs_from_background,
                }),
            );
        }
        _ => r.check(GENIE_FUNNEL, false, "could not capture the screen"),
    }

    // ---- (2) restore -------------------------------------------------------
    h.clear_events();
    let reply = h.call("window.restore", json!({ "hwnd": hwnd, "from": dock_json }));
    let done = h.wait_event("genie.done", 6, |d| {
        d["hwnd"] == hwnd && d["kind"] == "restore"
    });
    let failed = h.wait_event("genie.failed", 0, |d| d["hwnd"] == hwnd);
    sleep(400);
    let after = frame_rect(target);
    let restored = unsafe { !IsIconic(target).as_bool() };
    let fg = unsafe { hwnd_to_i64(GetForegroundWindow()) };
    r.check(
        GENIE_RESTORE,
        reply
            .as_ref()
            .is_ok_and(|v| v["ok"] == true && v["animated"] == true)
            && done_ok(&done)
            && restored
            && near(&after, &frame, 2),
        json!({
            "reply": reply.unwrap_or_else(|e| json!({ "error": e })),
            "done": done,
            "failed": failed,
            "restored": restored,
            "before": rect_value(&frame),
            "after": rect_value(&after),
            "foreground": fg == hwnd,
        }),
    );

    // ---- (3) minimized by the window itself ---------------------------------
    sleep(400);
    h.clear_events();
    let posted = unsafe {
        PostMessageW(
            Some(target),
            WM_SYSCOMMAND,
            WPARAM(SC_MINIMIZE as usize),
            LPARAM(0),
        )
        .is_ok()
    };
    let done = h.wait_event("genie.done", 6, |d| {
        d["hwnd"] == hwnd && d["source"] == "external"
    });
    let failed = h.wait_event("genie.failed", 0, |d| d["hwnd"] == hwnd);
    r.check(
        GENIE_EXTERNAL,
        posted
            && done.as_ref().is_some_and(|d| d["kind"] == "minimize")
            && done_ok(&done),
        json!({ "posted": posted, "done": done, "failed": failed, "minimized": unsafe { IsIconic(target).as_bool() } }),
    );
    // Back on screen for the checks that follow.
    let _ = h.call("window.restore", json!({ "hwnd": hwnd }));
    for _ in 0..30 {
        if unsafe { !IsIconic(target).as_bool() } {
            break;
        }
        sleep(100);
    }
    let _ = h.call("window.focus", json!({ "hwnd": hwnd }));
    sleep(300);
}

/// Crash and --restore paths for the minimize animation. Runs when no other
/// helper is alive, because it reads and writes the one recovery record.
fn genie_exit_checks(r: &mut Report, primary: &Value, original: Option<i32>) {
    const KILLED: &str =
        "Windows' minimize animation is back after the helper is killed (watchdog or --restore)";
    const RESTORE_CLI: &str = "--restore puts Windows' minimize animation back from the record";

    match Helper::start() {
        Ok(mut h3) => {
            let _ = h3.call("hello", json!({ "ownPids": [std::process::id()] }));
            let cfg = h3.call(
                "genie.configure",
                json!({ "effect": "genie", "fallback": dock_rect(primary) }),
            );
            let while_on = genie::min_animate();
            let _ = h3.child.kill();
            let _ = h3.child.wait();
            let mut by = None;
            for _ in 0..40 {
                sleep(150);
                if genie::min_animate() == original {
                    by = Some("watchdog");
                    break;
                }
            }
            if by.is_none() {
                let _ = run_once(&["--restore"], "", 20);
                if genie::min_animate() == original {
                    by = Some("--restore");
                }
            }
            r.check(
                KILLED,
                cfg.is_ok() && while_on == Some(0) && by.is_some(),
                json!({
                    "configured": cfg.is_ok(),
                    "whileOn": while_on,
                    "after": genie::min_animate(),
                    "original": original,
                    "restoredBy": by,
                }),
            );
        }
        Err(e) => r.check(KILLED, false, e),
    }

    // A record as a crashed helper would leave it, then --restore. Give the
    // watchdog above time to finish writing its own record first.
    sleep(600);
    let Some(original) = original else {
        r.skip(RESTORE_CLI, "SPI_GETANIMATION did not answer");
        return;
    };
    let path = super::watchdog::path();
    let record = crate::state::ShellState {
        helper_pid: std::process::id(),
        minimize_animation_original: Some(original),
        ..Default::default()
    };
    let saved = crate::state::save(&path, &record).is_ok();
    let off = genie::set_min_animate(0) && genie::min_animate() == Some(0);
    let out = run_once(&["--restore"], "", 20);
    let after = genie::min_animate();
    let left = crate::state::load(&path);
    r.check(
        RESTORE_CLI,
        saved && off && after == Some(original) && left.minimize_animation_original.is_none(),
        json!({
            "reply": out.map(|(l, c)| json!({ "lines": l, "exit": c })).unwrap_or_else(|e| json!(e)),
            "after": after,
            "original": original,
            "recordAfter": left.minimize_animation_original,
        }),
    );
}

// ---- --apps-open ------------------------------------------------------------------

fn apps_open(r: &mut Report) {
    const REJECTS: &str =
        "apps-open rejects a relative path and a missing file (nothing is opened)";
    const OPENS: &str = "apps-open opens a file with a program (Notepad) in one call";

    let windir = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".into());
    let notepad = format!(r"{windir}\System32\notepad.exe");
    let missing = std::env::temp_dir()
        .join(format!("yourmac-missing-{}.txt", std::process::id()))
        .to_string_lossy()
        .into_owned();
    let relative = run_once(&["--apps-open", &notepad, "relative.txt"], "", 20);
    let gone = run_once(&["--apps-open", &notepad, &missing], "", 20);
    let refused = |res: &Result<(Vec<Value>, Option<i32>), String>, word: &str| {
        res.as_ref().is_ok_and(|(lines, code)| {
            *code == Some(1)
                && lines.last().is_some_and(|l| {
                    l["ok"] == false && l["error"].as_str().unwrap_or("").contains(word)
                })
        })
    };
    let ok = refused(&relative, "absolute") && refused(&gone, "does not exist");
    let show = |res: Result<(Vec<Value>, Option<i32>), String>| {
        res.map(|(l, c)| json!({ "lines": l, "exit": c }))
            .unwrap_or_else(|e| json!(e))
    };
    r.check(
        REJECTS,
        ok,
        json!({ "relative": show(relative), "missing": show(gone) }),
    );

    // The real thing: a temp file opened with Notepad's full path.
    let stem = format!("yourmac-open-{}", std::process::id());
    let file = std::env::temp_dir().join(format!("{stem}.txt"));
    if std::fs::write(&file, "YourMac --apps-open selftest\r\n").is_err() {
        r.skip(OPENS, "could not write a temp file");
        return;
    }
    let path = file.to_string_lossy().into_owned();
    let out = run_once(&["--apps-open", &notepad, &path], "", 20);
    let said_ok = out
        .as_ref()
        .is_ok_and(|(l, c)| *c == Some(0) && l.last().is_some_and(|v| v["ok"] == true));
    let mut opened = None;
    for _ in 0..40 {
        sleep(250);
        opened = super::tracker::top_level_windows()
            .into_iter()
            .find(|w| window_text(*w).contains(&stem));
        if opened.is_some() {
            break;
        }
    }
    let title = opened.map(window_text);
    if let Some(w) = opened {
        unsafe {
            let _ = PostMessageW(Some(w), WM_CLOSE, WPARAM(0), LPARAM(0));
        }
        sleep(500);
    }
    let _ = std::fs::remove_file(&file);
    r.check(
        OPENS,
        said_ok && title.is_some(),
        json!({ "reply": show(out), "window": title }),
    );
}
