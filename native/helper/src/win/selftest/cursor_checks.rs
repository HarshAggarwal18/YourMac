//! Selftest checks for the Mac-style pointers (cursors.*): the scheme is
//! written into YourMac's own Cursors folder and recorded first, Windows
//! loads every file, the person's pointers come back byte for byte after a
//! crash (absent values stay absent), a pointer the person changed is left
//! alone, and pointer packs are checked and copied.
//!
//! Runs when no other helper is alive, because it reads and writes the one
//! recovery record. It starts from the machine's own scheme (with YourMac's
//! entry in the scheme list absent) and puts the machine's values, Windows'
//! pointer shadow and the record back at the end whatever happened.

use super::super::{cursors as wc, watchdog};
use super::{run_once, sleep, Helper, Report};
use crate::cursors::design::{Role, ROLES};
use crate::cursors::scheme::{self, RegValue, Values};
use crate::cursors::{self as model, Builtin};
use crate::state::{load, save};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use windows::Win32::UI::WindowsAndMessaging::{LoadCursorW, IDC_ARROW};

const APPLY: &str = "cursors.apply graphite points every pointer into YourMac's Cursors folder, recorded first, and Windows loads each file";
const STATUS: &str =
    "cursors.status reports YourMac's scheme (ours, graphite, recorded) and the pointer size";
const PREVIEW: &str = "cursors.preview draws all 17 pointers as 48 px PNGs";
const SIZES: &str =
    "pointer sizes Windows picks (informational: LoadImageW at 32/40/48/64 and the arrow it hands out)";
const KILLED: &str = "the person's pointers are back byte for byte after the helper is killed (watchdog or --restore); absent values stay absent";
const CHANGED: &str =
    "the helper says once (cursors.changed) when the person replaces one of YourMac's pointers";
const KEEPS: &str =
    "cursors.restore leaves the pointer the person changed and puts everything else back";
const PACK_OK: &str = "cursors.validatePack accepts a valid pack (.cur, .ani and PNG pointers)";
const PACK_BAD: &str = "cursors.validatePack rejects a pack with a truncated .cur";
const PACK_APPLY: &str = "cursors.apply pack:<id> copies the pack's pointers into YourMac's Cursors folder and never points at the pack";

fn set_all(v: &Values) -> Result<(), String> {
    for name in scheme::recorded_names() {
        wc::put(name, v.get(name).and_then(Option::as_ref))?;
    }
    Ok(())
}

fn text(v: &Values, name: &str) -> String {
    v.get(name)
        .and_then(Option::as_ref)
        .and_then(RegValue::text)
        .unwrap_or_default()
}

/// Names whose values differ between two readings (exact bytes and types).
fn differences(a: &Values, b: &Values) -> Vec<String> {
    scheme::recorded_names()
        .into_iter()
        .filter(|n| a.get(*n) != b.get(*n))
        .map(String::from)
        .collect()
}

fn show(v: &Values) -> Value {
    Value::Object(
        v.iter()
            .map(|(k, v)| {
                let shown = match v {
                    None => Value::Null,
                    Some(r) => r
                        .text()
                        .map(Value::from)
                        .unwrap_or_else(|| json!(r.as_dword())),
                };
                (k.clone(), shown)
            })
            .collect(),
    )
}

/// Every pointer of `v` points into `folder` and Windows loads the file.
fn check_files(v: &Values, folder: &str) -> Vec<String> {
    let mut bad = Vec::new();
    for role in ROLES {
        let t = text(v, role.value_name());
        if !scheme::under(&t, folder) {
            bad.push(format!("{}: {t}", role.value_name()));
        } else if let Err(e) = wc::test_load(Path::new(&t), 0) {
            bad.push(format!("{}: {e}", role.value_name()));
        }
    }
    bad
}

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let bytes = s.trim_end_matches('=').as_bytes();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    for chunk in bytes.chunks(4) {
        let mut n = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            n |= val(*c)? << (18 - 6 * i);
        }
        out.push((n >> 16) as u8);
        if chunk.len() > 2 {
            out.push((n >> 8) as u8);
        }
        if chunk.len() > 3 {
            out.push(n as u8);
        }
    }
    Some(out)
}

fn png_size(b64: &str) -> Option<(u32, u32)> {
    let bytes = base64_decode(b64)?;
    let reader = png::Decoder::new(std::io::Cursor::new(bytes))
        .read_info()
        .ok()?;
    Some((reader.info().width, reader.info().height))
}

fn encode_png(rgba: &[u8], size: u32) -> Vec<u8> {
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, size, size);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        if let Ok(mut w) = enc.write_header() {
            let _ = w.write_image_data(rgba);
        }
    }
    out
}

/// A pack folder like the ones Electron imports: .cur, .ani and PNG pointers.
fn make_pack(id: &str, truncate_arrow: bool) -> Result<PathBuf, String> {
    let dir = wc::packs_root().join(id);
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let st = Builtin::Snow.style(false);
    let (_, mut arrow) = model::role_file(Role::Arrow, &st, 32);
    if truncate_arrow {
        arrow.truncate(arrow.len() / 2);
    }
    let (_, wait) = model::role_file(Role::Wait, &st, 32);
    let hand = model::image(Role::Hand, &st, 64, 0.0);
    let write =
        |name: &str, bytes: &[u8]| std::fs::write(dir.join(name), bytes).map_err(|e| e.to_string());
    write("arrow.cur", &arrow)?;
    write("busy.ani", &wait)?;
    write("hand64.png", &encode_png(&hand.rgba, 64))?;
    let manifest = json!({
        "format": "yourmac-pack",
        "version": 1,
        "name": "Selftest pointers",
        "pointers": {
            "roles": {
                "Arrow": "arrow.cur",
                "Wait": "busy.ani",
                "Hand": { "png": ["hand64.png"], "hotspot": [13, 4], "grid": 32 }
            },
            "fallback": "yourmac"
        }
    });
    write("pack.json", manifest.to_string().as_bytes())?;
    Ok(dir)
}

fn stop(mut h: Helper) {
    let _ = h.call("shutdown", json!({}));
    for _ in 0..20 {
        if let Ok(Some(_)) = h.child.try_wait() {
            return;
        }
        sleep(150);
    }
    let _ = h.child.kill();
    let _ = h.child.wait();
}

pub fn run(r: &mut Report) {
    let all = [
        APPLY, STATUS, PREVIEW, SIZES, KILLED, CHANGED, KEEPS, PACK_OK, PACK_BAD, PACK_APPLY,
    ];
    let path = watchdog::path();
    let machine = match wc::read_all() {
        Ok(v) => v,
        Err(e) => {
            for t in all {
                r.skip(t, &format!("the pointer scheme could not be read: {e}"));
            }
            return;
        }
    };
    let machine_shadow = wc::system_shadow();
    if wc::high_contrast() || scheme::eoa_active(&machine) {
        for t in all {
            r.skip(
                t,
                "high contrast or an accessibility pointer style is on: YourMac leaves the pointers alone",
            );
        }
        return;
    }
    // The machine's scheme, with YourMac's entry in the scheme list absent.
    let mut baseline = machine.clone();
    baseline.insert(scheme::SCHEME_ENTRY.into(), None);
    if let Err(e) = set_all(&baseline) {
        let _ = set_all(&machine);
        for t in all {
            r.skip(t, &format!("the test values could not be set: {e}"));
        }
        return;
    }
    let baseline = wc::read_all().unwrap_or(baseline);
    let mut s = load(&path);
    if s.cursors.take().is_some() || s.cursors_kept {
        s.cursors_kept = false;
        let _ = save(&path, &s);
    }
    let root = wc::root().to_string_lossy().into_owned();

    // ---- apply, status, preview, then a crash ---------------------------------
    match Helper::start() {
        Ok(mut h) => {
            let _ = h.call("hello", json!({ "ownPids": [std::process::id()] }));
            let reply = h.call(
                "cursors.apply",
                json!({ "style": "graphite", "shadow": true }),
            );
            let now = wc::read_all().unwrap_or_default();
            let record = load(&path);
            let bad = check_files(&now, &root);
            let recorded = record.helper_pid == h.child.id()
                && record
                    .cursors
                    .as_ref()
                    .is_some_and(|c| c.original == baseline && c.style == "graphite");
            let reply_ok = reply.as_ref().is_ok_and(|v| v["ok"] == true);
            let shadow_now = wc::system_shadow();
            r.check(
                APPLY,
                reply_ok
                    && bad.is_empty()
                    && text(&now, scheme::DEFAULT_NAME) == "YourMac"
                    && now.get(scheme::SCHEME_ENTRY).is_some_and(Option::is_some)
                    && recorded,
                json!({
                    "reply": reply.clone().unwrap_or_else(|e| json!(e)),
                    "notLoaded": bad,
                    "registry": show(&now),
                    "recorded": recorded,
                    "systemShadow": { "before": machine_shadow, "during": shadow_now },
                }),
            );

            let st = h.call("cursors.status", json!({}));
            r.check(
                STATUS,
                st.as_ref().is_ok_and(|v| {
                    v["ours"] == true
                        && v["applied"] == "graphite"
                        && v["recorded"] == true
                        && v["effectiveSize"].as_u64().is_some_and(|n| n >= 16)
                }),
                st.unwrap_or_else(|e| json!(e)),
            );

            let pv = h.call(
                "cursors.preview",
                json!({ "style": "graphite", "size": 48 }),
            );
            let drawn = pv.as_ref().map_or(0, |v| {
                v["roles"]
                    .as_array()
                    .map(|a| {
                        a.iter()
                            .filter(|x| x["png"].as_str().and_then(png_size) == Some((48, 48)))
                            .count()
                    })
                    .unwrap_or(0)
            });
            r.check(
                PREVIEW,
                drawn == 17,
                json!({ "drawn": drawn, "error": pv.err() }),
            );

            sizes(r, &now);

            // Like "End task" in Task Manager: no chance to clean up.
            let _ = h.child.kill();
            let _ = h.child.wait();
            let mut by = None;
            for _ in 0..60 {
                sleep(150);
                if wc::read_all().ok().as_ref() == Some(&baseline) && load(&path).cursors.is_none()
                {
                    by = Some("watchdog");
                    break;
                }
            }
            if by.is_none() {
                let _ = run_once(&["--restore"], "", 20);
                if wc::read_all().ok().as_ref() == Some(&baseline) && load(&path).cursors.is_none()
                {
                    by = Some("--restore");
                }
            }
            let after = wc::read_all().unwrap_or_default();
            let shadow_back = machine_shadow.is_none() || wc::system_shadow() == machine_shadow;
            r.check(
                KILLED,
                reply_ok && by.is_some() && shadow_back,
                json!({
                    "restoredBy": by,
                    "differences": differences(&after, &baseline),
                    "registry": show(&after),
                    "systemShadow": { "before": machine_shadow, "after": wc::system_shadow() },
                }),
            );
        }
        Err(e) => {
            r.check(APPLY, false, e);
            for t in [STATUS, PREVIEW, SIZES, KILLED] {
                r.skip(t, "the helper did not start");
            }
        }
    }

    // ---- the person's change wins, then packs ------------------------------------
    sleep(300);
    let _ = set_all(&baseline);
    let good = format!("selftest-pointers-{}", std::process::id());
    let broken = format!("selftest-broken-{}", std::process::id());
    match Helper::start() {
        Ok(mut h) => {
            let _ = h.call("hello", json!({ "ownPids": [std::process::id()] }));
            let applied = h.call(
                "cursors.apply",
                json!({ "style": "graphite", "shadow": false }),
            );
            h.clear_events();
            // The person picks another arrow in Mouse Properties.
            let help = text(&baseline, "Help");
            let theirs = RegValue::expand_sz(if help.is_empty() {
                r"%SystemRoot%\cursors\aero_helpsel.cur"
            } else {
                &help
            });
            let changed = wc::put("Arrow", Some(&theirs));
            let ev = h.wait_event("cursors.changed", 8, |d| d["reason"] == "overwritten");
            let again = h.wait_event("cursors.changed", 4, |d| d["reason"] == "overwritten");
            r.check(
                CHANGED,
                ev.is_some() && again.is_none(),
                json!({ "event": ev, "repeated": again }),
            );
            let reply = h.call("cursors.restore", json!({}));
            let now = wc::read_all().unwrap_or_default();
            let mut expected = baseline.clone();
            expected.insert("Arrow".into(), Some(theirs.clone()));
            let kept = h
                .call("cursors.status", json!({}))
                .map(|v| v["keptByPerson"] == true);
            let ok = applied.as_ref().is_ok_and(|v| v["ok"] == true)
                && changed.is_ok()
                && reply
                    .as_ref()
                    .is_ok_and(|v| v["restored"] == true && v["kept"] == json!(["Arrow"]))
                && now == expected
                && load(&path).cursors.is_none()
                && kept == Ok(true);
            r.check(
                KEEPS,
                ok,
                json!({
                    "apply": applied.unwrap_or_else(|e| json!(e)),
                    "restore": reply.unwrap_or_else(|e| json!(e)),
                    "differences": differences(&now, &expected),
                    "keptByPerson": match &kept { Ok(b) => json!(b), Err(e) => json!(e) },
                }),
            );

            // Packs, made like Electron's import leaves them.
            let _ = set_all(&baseline);
            let made = make_pack(&good, false).and_then(|_| make_pack(&broken, true));
            let v_ok = h.call("cursors.validatePack", json!({ "id": good }));
            r.check(
                PACK_OK,
                made.is_ok()
                    && v_ok.as_ref().is_ok_and(|v| {
                        v["ok"] == true && v["roles"].as_array().is_some_and(|a| a.len() == 3)
                    }),
                json!({ "made": made.clone().err(), "reply": v_ok.unwrap_or_else(|e| json!(e)) }),
            );
            let v_bad = h.call("cursors.validatePack", json!({ "id": broken }));
            r.check(
                PACK_BAD,
                v_bad.as_ref().is_ok_and(|v| {
                    v["ok"] == false
                        && v["roles"].as_array().is_some_and(|a| {
                            a.iter().any(|x| x["name"] == "Arrow" && x["ok"] == false)
                        })
                }),
                v_bad.unwrap_or_else(|e| json!(e)),
            );

            let reply = h.call(
                "cursors.apply",
                json!({ "style": format!("pack:{good}"), "shadow": true }),
            );
            let now = wc::read_all().unwrap_or_default();
            let folder = reply
                .as_ref()
                .ok()
                .and_then(|v| v["folder"].as_str().map(String::from))
                .unwrap_or_default();
            let bad = check_files(&now, &folder);
            let packs = wc::packs_root().to_string_lossy().into_owned();
            let points_at_pack = now
                .values()
                .flatten()
                .filter_map(RegValue::text)
                .any(|t| t.split(',').any(|p| scheme::under(p, &packs)));
            let copied = std::fs::read(Path::new(&text(&now, "Arrow"))).ok()
                == std::fs::read(wc::packs_root().join(&good).join("arrow.cur")).ok();
            r.check(
                PACK_APPLY,
                reply.as_ref().is_ok_and(|v| v["ok"] == true)
                    && scheme::under(&folder, &root)
                    && folder.contains(&format!("pack-{good}-"))
                    && bad.is_empty()
                    && !points_at_pack
                    && copied,
                json!({
                    "reply": reply.clone().unwrap_or_else(|e| json!(e)),
                    "notLoaded": bad,
                    "pointsAtPack": points_at_pack,
                    "arrowCopied": copied,
                }),
            );
            let _ = h.call("cursors.restore", json!({}));
            stop(h);
        }
        Err(e) => {
            r.check(KEEPS, false, e);
            for t in [CHANGED, PACK_OK, PACK_BAD, PACK_APPLY] {
                r.skip(t, "the helper did not start");
            }
        }
    }

    // Leave the machine as it was, whatever happened above.
    let _ = set_all(&machine);
    if let Some(on) = machine_shadow {
        wc::set_system_shadow(on);
    }
    let _ = wc::reload();
    wc::flush_for_exit();
    for id in [&good, &broken] {
        let _ = std::fs::remove_dir_all(wc::packs_root().join(id));
    }
    let mut s = load(&path);
    if s.cursors.take().is_some() || s.cursors_kept {
        s.cursors_kept = false;
        let _ = save(&path, &s);
    }
}

/// What Windows makes of YourMac's arrow at several sizes, and the arrow it
/// hands out now. Informational for the size questions (cursor spec,
/// "Unverified"); fails only if Windows cannot load the file at all.
fn sizes(r: &mut Report, now: &Values) {
    let arrow = text(now, "Arrow");
    let mut loads = Vec::new();
    let mut ok = !arrow.is_empty();
    for want in [32u32, 40, 48, 64] {
        match wc::test_load(Path::new(&arrow), want) {
            Ok((hx, hy, w)) => {
                loads.push(json!({ "asked": want, "width": w, "hotspot": [hx, hy] }))
            }
            Err(e) => {
                ok = false;
                loads.push(json!({ "asked": want, "error": e }));
            }
        }
    }
    let handed = unsafe { LoadCursorW(None, IDC_ARROW) }
        .map_err(|e| e.to_string())
        .and_then(wc::cursor_info)
        .map(|(hx, hy, w)| json!({ "width": w, "hotspot": [hx, hy], "expected": model::hotspot(Role::Arrow, w.max(1)) }))
        .unwrap_or_else(|e| json!(e));
    let s = wc::sizes();
    r.check(
        SIZES,
        ok,
        json!({
            "dpi": s.dpi,
            "nominal": s.nominal,
            "cursorBaseSize": s.base,
            "effective": s.effective,
            "loadImage": loads,
            "systemArrow": handed,
        }),
    );
}
