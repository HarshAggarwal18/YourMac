//! Installed-app rules for the `--apps-*` subcommands: which Start menu entries
//! are apps, what kind of app each one is, and the pixel work that turns a shell
//! icon into a PNG. Platform independent so the rules are unit tested; the
//! Windows side that reads the shell is in win/apps.rs.

use serde::Serialize;
use std::borrow::Cow;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AppKind {
    /// An MSIX/Store package (Calculator, Photos, Store apps).
    Packaged,
    /// A classic Win32 program started from a Start menu shortcut.
    Desktop,
    /// A website installed as an app by Chrome or Edge.
    Web,
    /// Anything else the Start menu lists (Control Panel items, folders, consoles).
    Other,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppEntry {
    pub name: String,
    pub aumid: String,
    pub kind: AppKind,
    pub target: Option<String>,
    pub package_full_name: Option<String>,
    pub install_path: Option<String>,
}

/// File types that Start menu folders carry next to the real program: manuals,
/// licences, release notes and web links.
const DOC_EXTENSIONS: &[&str] = &[
    ".txt", ".rtf", ".pdf", ".htm", ".html", ".chm", ".url", ".ini", ".log", ".md",
];

/// Whole words in a shortcut's name that mark it as an installer extra, not an app.
const JUNK_WORDS: &[&str] = &[
    "uninstall",
    "uninstaller",
    "readme",
    "license",
    "licence",
    "documentation",
    "help",
];

const JUNK_PHRASES: &[&[&str]] = &[&["read", "me"], &["release", "notes"]];

/// Chromium's launchers for installed web apps; the shortcut points at these
/// with an --app-id argument.
const WEB_APP_LAUNCHERS: &[&str] = &["chrome_proxy.exe", "msedge_proxy.exe"];

fn is_http(target: &str) -> bool {
    let t = target.trim_start().to_ascii_lowercase();
    t.starts_with("http://") || t.starts_with("https://")
}

fn file_name(path: &str) -> &str {
    path.rsplit(['\\', '/']).next().unwrap_or(path)
}

/// A packaged app's id is `<Name>_<PublisherId>!<AppId>`, where the publisher id
/// is 13 lower-case base-32 characters. Used when the package properties are
/// missing, so Store apps are still recognised.
fn is_package_app_id(aumid: &str) -> bool {
    let Some((family, app)) = aumid.split_once('!') else {
        return false;
    };
    let Some((name, publisher)) = family.rsplit_once('_') else {
        return false;
    };
    !name.is_empty()
        && !app.is_empty()
        && publisher.len() == 13
        && publisher
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
}

pub fn classify(aumid: &str, target: Option<&str>, package_full_name: Option<&str>) -> AppKind {
    if package_full_name.is_some_and(|p| !p.trim().is_empty()) || is_package_app_id(aumid) {
        return AppKind::Packaged;
    }
    let target = target.map(str::trim).filter(|t| !t.is_empty());
    // Chrome and Edge give installed sites ids like "Chrome._crx_<app id>".
    let web_id = aumid.to_ascii_lowercase().contains("_crx_");
    let web_target = target.is_some_and(|t| {
        is_http(t)
            || WEB_APP_LAUNCHERS
                .iter()
                .any(|l| file_name(t).eq_ignore_ascii_case(l))
    });
    if web_id || web_target {
        return AppKind::Web;
    }
    if target.is_some_and(|t| t.to_ascii_lowercase().ends_with(".exe")) {
        return AppKind::Desktop;
    }
    AppKind::Other
}

fn words(name: &str) -> Vec<String> {
    name.split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// True for Start menu entries that are not apps: nameless items, documents and
/// web links, and installer extras such as "Uninstall X" or "X Readme". Packaged
/// apps are never junk by name: "Get Help" is a real Store app.
pub fn is_junk(name: &str, target: Option<&str>, packaged: bool) -> bool {
    if name.trim().is_empty() {
        return true;
    }
    if let Some(t) = target.map(str::trim).filter(|t| !t.is_empty()) {
        let lower = t.to_ascii_lowercase();
        if is_http(t) || DOC_EXTENSIONS.iter().any(|ext| lower.ends_with(ext)) {
            return true;
        }
    }
    if packaged {
        return false;
    }
    let w = words(name);
    w.iter().any(|word| JUNK_WORDS.contains(&word.as_str()))
        || JUNK_PHRASES.iter().any(|phrase| {
            w.windows(phrase.len())
                .any(|win| win.iter().zip(phrase.iter()).all(|(a, b)| a == b))
        })
}

/// Sorts by name without regard to case, and keeps the first entry for each app id
/// (the renderer keys apps by id).
pub fn sort_and_dedupe(mut apps: Vec<AppEntry>) -> Vec<AppEntry> {
    let mut seen = std::collections::HashSet::new();
    apps.retain(|a| seen.insert(a.aumid.clone()));
    apps.sort_by_cached_key(|a| (a.name.to_lowercase(), a.aumid.clone()));
    apps
}

/// Icon file keys become file names, so only a safe character set is allowed.
pub fn valid_icon_key(key: &str) -> bool {
    (1..=80).contains(&key.len())
        && key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

pub fn parse_icon_size(s: &str) -> Option<u32> {
    s.trim()
        .parse::<u32>()
        .ok()
        .filter(|n| (16..=512).contains(n))
}

/// An app id as it goes into "shell:AppsFolder\<aumid>". Desktop apps without an
/// explicit id use a known-folder path here, so backslashes are fine, but a ".."
/// step could walk out of the Apps folder.
pub fn valid_aumid(aumid: &str) -> bool {
    !aumid.trim().is_empty()
        && aumid.len() <= 1024
        && !aumid.chars().any(char::is_control)
        && !aumid.split(['\\', '/']).any(|part| part.trim() == "..")
}

#[derive(Debug, PartialEq)]
pub struct IconRequest<'a> {
    pub key: &'a str,
    pub aumid: &'a str,
}

/// Parses one `<key>\t<aumid>` line of `--apps-icons` input.
pub fn parse_icon_line(line: &str) -> Result<IconRequest<'_>, String> {
    let line = line.trim_end_matches(['\r', '\n']);
    let Some((key, aumid)) = line.split_once('\t') else {
        return Err("expected <key>\\t<aumid>".into());
    };
    if !valid_icon_key(key) {
        return Err("key must be 1 to 80 characters of A-Z, a-z, 0-9, _ or -".into());
    }
    if !valid_aumid(aumid) {
        return Err("invalid app id".into());
    }
    Ok(IconRequest { key, aumid })
}

fn unpremultiply(c: u8, a: u8) -> u8 {
    match a {
        0 => 0,
        255 => c,
        _ => ((u32::from(c) * 255 + u32::from(a) / 2) / u32::from(a)).min(255) as u8,
    }
}

/// Turns 32 bpp BGRA pixels (as GetDIBits returns them) into straight-alpha RGBA.
///
/// Shell icons come premultiplied. A bitmap without an alpha channel (a 24 bpp
/// source, or alpha bytes that are all zero) is opaque. If any colour exceeds its
/// alpha the data cannot be premultiplied, so it is taken as straight alpha.
pub fn rgba_from_bgra(bgra: &[u8], source_has_alpha: bool) -> Vec<u8> {
    let px = bgra.as_chunks::<4>().0;
    let opaque = !source_has_alpha || px.iter().all(|p| p[3] == 0);
    let premultiplied = !opaque && px.iter().all(|p| p[0].max(p[1]).max(p[2]) <= p[3]);
    let mut out = Vec::with_capacity(bgra.len());
    for &[b, g, r, a] in px {
        if opaque {
            out.extend_from_slice(&[r, g, b, 255]);
        } else if premultiplied {
            out.extend_from_slice(&[
                unpremultiply(r, a),
                unpremultiply(g, a),
                unpremultiply(b, a),
                a,
            ]);
        } else {
            out.extend_from_slice(&[r, g, b, a]);
        }
    }
    out
}

/// For each destination pixel along one axis, the source pixels it covers and
/// how much of it each one covers (the weights add up to 1).
fn area_taps(src: u32, dst: u32) -> Vec<Vec<(usize, f32)>> {
    let scale = f64::from(src) / f64::from(dst);
    (0..dst)
        .map(|i| {
            let (start, end) = (f64::from(i) * scale, f64::from(i + 1) * scale);
            let first = start.floor() as u32;
            let last = (end.ceil() as u32).min(src);
            (first..last)
                .filter_map(|j| {
                    let covered = end.min(f64::from(j) + 1.0) - start.max(f64::from(j));
                    (covered > 1e-9).then(|| (j as usize, (covered / scale) as f32))
                })
                .collect()
        })
        .collect()
}

fn accumulate(acc: &mut [f32; 4], p: &[f32; 4], weight: f32) {
    for (a, v) in acc.iter_mut().zip(p) {
        *a += v * weight;
    }
}

/// Shrinks straight-alpha RGBA by area averaging. Averaging happens on
/// premultiplied values, so transparent pixels do not darken the edges.
fn downscale(rgba: &[u8], w: u32, h: u32, nw: u32, nh: u32) -> Vec<u8> {
    let pre: Vec<[f32; 4]> = rgba
        .as_chunks::<4>()
        .0
        .iter()
        .map(|p| {
            let a = f32::from(p[3]) / 255.0;
            [
                f32::from(p[0]) * a,
                f32::from(p[1]) * a,
                f32::from(p[2]) * a,
                f32::from(p[3]),
            ]
        })
        .collect();
    let x_taps = area_taps(w, nw);
    let (w, nw) = (w as usize, nw as usize);
    let mut rows = vec![[0f32; 4]; nw * h as usize];
    for y in 0..h as usize {
        for (x, taps) in x_taps.iter().enumerate() {
            let acc = &mut rows[y * nw + x];
            for &(sx, weight) in taps {
                accumulate(acc, &pre[y * w + sx], weight);
            }
        }
    }
    let mut out = Vec::with_capacity(nw * nh as usize * 4);
    for taps in area_taps(h, nh) {
        for x in 0..nw {
            let mut acc = [0f32; 4];
            for &(sy, weight) in &taps {
                accumulate(&mut acc, &rows[sy * nw + x], weight);
            }
            let a = acc[3];
            if a < 0.5 {
                out.extend_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let k = 255.0 / a;
            let c = |v: f32| (v * k).round().clamp(0.0, 255.0) as u8;
            out.extend_from_slice(&[c(acc[0]), c(acc[1]), c(acc[2]), a.round().min(255.0) as u8]);
        }
    }
    out
}

/// Places a w x h RGBA image on a transparent size x size canvas: centred if it
/// is smaller, shrunk to fit (keeping its proportions) if it is larger.
/// Small icons are never enlarged, which would only blur them.
pub fn fit_icon(rgba: &[u8], w: u32, h: u32, size: u32) -> Vec<u8> {
    let (pixels, w, h): (Cow<[u8]>, u32, u32) = if w > size || h > size {
        let scale = f64::from(size) / f64::from(w.max(h));
        let nw = ((f64::from(w) * scale).round() as u32).clamp(1, size);
        let nh = ((f64::from(h) * scale).round() as u32).clamp(1, size);
        (Cow::Owned(downscale(rgba, w, h, nw, nh)), nw, nh)
    } else {
        (Cow::Borrowed(rgba), w, h)
    };
    let (size, w, h) = (size as usize, w as usize, h as usize);
    let (ox, oy) = ((size - w) / 2, (size - h) / 2);
    let mut out = vec![0u8; size * size * 4];
    for y in 0..h {
        let src = &pixels[y * w * 4..(y + 1) * w * 4];
        let start = ((oy + y) * size + ox) * 4;
        out[start..start + w * 4].copy_from_slice(src);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app(name: &str, aumid: &str) -> AppEntry {
        AppEntry {
            name: name.into(),
            aumid: aumid.into(),
            kind: AppKind::Other,
            target: None,
            package_full_name: None,
            install_path: None,
        }
    }

    #[test]
    fn packaged_apps_are_recognised_by_package_name_or_id_shape() {
        assert_eq!(
            classify(
                "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
                None,
                Some("Microsoft.WindowsCalculator_11.2405.2.0_x64__8wekyb3d8bbwe")
            ),
            AppKind::Packaged
        );
        assert_eq!(
            classify("Microsoft.WindowsNotepad_8wekyb3d8bbwe!App", None, None),
            AppKind::Packaged,
            "the id alone identifies a package when its properties are missing"
        );
        assert_eq!(
            classify("Some.App_tooshort!App", None, None),
            AppKind::Other
        );
        assert_eq!(classify("NoBang_8wekyb3d8bbwe", None, None), AppKind::Other);
    }

    #[test]
    fn installed_web_apps_are_web() {
        assert_eq!(
            classify(
                "Chrome._crx_agimnkijcaahngcdmfeangaknmldooml",
                Some(r"C:\Program Files\Google\Chrome\Application\chrome_proxy.exe"),
                None
            ),
            AppKind::Web
        );
        assert_eq!(
            classify("MSEdge._crx_fmgjjmmmlfnkbppncabfkddbjimcfncm", None, None),
            AppKind::Web
        );
        assert_eq!(
            classify(
                r"{7C5A40EF-A0FB-4BFC-874A-C0F2E0B9FA8E}\Microsoft\Edge\Application\msedge_proxy.exe",
                Some(r"C:\Program Files (x86)\Microsoft\Edge\Application\MSEDGE_PROXY.EXE"),
                None
            ),
            AppKind::Web
        );
        assert_eq!(
            classify("site", Some("https://example.com/"), None),
            AppKind::Web
        );
    }

    #[test]
    fn desktop_and_other_apps() {
        assert_eq!(
            classify(
                r"{6D809377-6AF0-444B-8957-A3773F02200E}\7-Zip\7zFM.exe",
                Some(r"C:\Program Files\7-Zip\7zFM.EXE"),
                None
            ),
            AppKind::Desktop
        );
        assert_eq!(
            classify("Microsoft.Windows.Explorer", None, None),
            AppKind::Other
        );
        assert_eq!(
            classify(
                "Microsoft.Windows.ControlPanel",
                Some("::{26EE0668-A00A-44D7-9371-BEB064C98683}"),
                None
            ),
            AppKind::Other
        );
        assert_eq!(
            classify("x", Some(r"C:\Windows\system32\compmgmt.msc"), None),
            AppKind::Other
        );
    }

    #[test]
    fn documents_links_and_nameless_items_are_junk() {
        assert!(is_junk("", Some(r"C:\a.exe"), false));
        assert!(is_junk("   ", None, true));
        for t in [
            r"C:\Program Files\App\notes.TXT",
            r"C:\App\Manual.pdf",
            r"C:\App\guide.chm",
            r"C:\App\index.html",
            r"C:\App\index.htm",
            r"C:\App\Website.url",
            r"C:\App\settings.ini",
            r"C:\App\install.log",
            r"C:\App\CHANGES.md",
            r"C:\App\info.rtf",
            "https://example.com",
            "HTTP://example.com",
        ] {
            assert!(is_junk("Something", Some(t), false), "{t}");
        }
        assert!(!is_junk("Run", Some(r"C:\App\run.cmd"), false));
        assert!(
            !is_junk("Steam game", Some("steam://rungameid/10"), false),
            "other URL schemes launch real apps"
        );
    }

    #[test]
    fn installer_extras_are_junk_by_whole_word() {
        for name in [
            "Uninstall 7-Zip",
            "Foo Uninstaller",
            "Readme",
            "Read Me First",
            "Release Notes",
            "License",
            "Software Licence Agreement",
            "Python 3.12 Documentation",
            "Help",
            "App (Help)",
            "app-help",
        ] {
            assert!(is_junk(name, Some(r"C:\x.exe"), false), "{name}");
        }
    }

    #[test]
    fn help_or_support_inside_another_word_is_not_junk() {
        for name in [
            "HelpDesk",
            "Helpful Tool",
            "Microsoft Support and Recovery Assistant",
            "Support",
            "Licensing Manager",
            "Uninstallation Studio",
            "Readmeister",
            "Release Manager",
            "Notes",
        ] {
            assert!(!is_junk(name, Some(r"C:\x.exe"), false), "{name}");
        }
    }

    #[test]
    fn packaged_apps_are_not_judged_by_name() {
        assert!(!is_junk("Get Help", None, true));
        assert!(is_junk("Get Help", Some(r"C:\x.exe"), false));
    }

    #[test]
    fn apps_are_sorted_by_name_ignoring_case_and_deduplicated() {
        let out = sort_and_dedupe(vec![
            app("notepad", "b"),
            app("Calculator", "a"),
            app("Notepad copy", "b"),
            app("Alarms", "c"),
            app("zoom", "d"),
        ]);
        let names: Vec<&str> = out.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(names, ["Alarms", "Calculator", "notepad", "zoom"]);
    }

    #[test]
    fn entries_serialise_with_the_cli_field_names() {
        let mut a = app(
            "Calculator",
            "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App",
        );
        a.kind = AppKind::Packaged;
        a.package_full_name = Some("P".into());
        let v = serde_json::to_value(&a).unwrap();
        assert_eq!(v["kind"], "packaged");
        assert_eq!(v["packageFullName"], "P");
        assert!(v["installPath"].is_null());
        assert!(v["target"].is_null());
    }

    #[test]
    fn icon_keys_are_plain_file_names() {
        assert!(valid_icon_key("a"));
        assert!(valid_icon_key("Calc_01-x"));
        assert!(valid_icon_key(&"k".repeat(80)));
        for bad in [
            "",
            "a/b",
            r"a\b",
            "..",
            "a.png",
            "a b",
            "é",
            &"k".repeat(81),
        ] {
            assert!(!valid_icon_key(bad), "{bad}");
        }
    }

    #[test]
    fn icon_size_must_be_16_to_512() {
        assert_eq!(parse_icon_size("16"), Some(16));
        assert_eq!(parse_icon_size("512"), Some(512));
        assert_eq!(parse_icon_size(" 64 "), Some(64));
        for bad in ["15", "513", "0", "-32", "abc", ""] {
            assert_eq!(parse_icon_size(bad), None, "{bad}");
        }
    }

    #[test]
    fn icon_lines_are_parsed_and_checked() {
        assert_eq!(
            parse_icon_line("calc\tMicrosoft.WindowsCalculator_8wekyb3d8bbwe!App\r"),
            Ok(IconRequest {
                key: "calc",
                aumid: "Microsoft.WindowsCalculator_8wekyb3d8bbwe!App"
            })
        );
        assert_eq!(
            parse_icon_line("zip\t{6D809377-6AF0-444B-8957-A3773F02200E}\\7-Zip\\7zFM.exe")
                .map(|r| r.aumid),
            Ok(r"{6D809377-6AF0-444B-8957-A3773F02200E}\7-Zip\7zFM.exe")
        );
        assert!(parse_icon_line("no tab here").is_err());
        assert!(parse_icon_line("../x\tapp").is_err());
        assert!(parse_icon_line("k\t").is_err());
        assert!(parse_icon_line("k\ta\tb").is_err(), "a tab inside the id");
    }

    #[test]
    fn app_ids_cannot_leave_the_apps_folder() {
        assert!(valid_aumid("Microsoft.Windows.Explorer"));
        assert!(valid_aumid(
            r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\notepad.exe"
        ));
        assert!(valid_aumid(r"Foo..Bar"));
        for bad in ["", "  ", r"..\..\Windows\notepad.exe", "a/../b", "a\nb"] {
            assert!(!valid_aumid(bad), "{bad:?}");
        }
        assert!(!valid_aumid(&"a".repeat(1025)));
    }

    #[test]
    fn premultiplied_pixels_are_unpremultiplied() {
        // BGRA: half-transparent pure red (premultiplied 128,0,0), then opaque blue.
        let bgra = [0, 0, 128, 128, 255, 0, 0, 255];
        assert_eq!(
            rgba_from_bgra(&bgra, true),
            [255, 0, 0, 128, 0, 0, 255, 255]
        );
        // Fully transparent pixels stay fully transparent.
        assert_eq!(
            rgba_from_bgra(&[0, 0, 0, 0, 0, 0, 10, 10], true)[..4],
            [0, 0, 0, 0]
        );
    }

    #[test]
    fn bitmaps_without_alpha_are_opaque() {
        let bgra = [10, 20, 30, 0, 40, 50, 60, 0];
        assert_eq!(
            rgba_from_bgra(&bgra, true),
            [30, 20, 10, 255, 60, 50, 40, 255]
        );
        assert_eq!(
            rgba_from_bgra(&[10, 20, 30, 7], false),
            [30, 20, 10, 255],
            "a 24 bpp source has no alpha whatever the padding byte says"
        );
    }

    #[test]
    fn straight_alpha_data_is_left_alone() {
        // A colour above its alpha cannot be premultiplied.
        let bgra = [0, 0, 200, 100, 0, 0, 50, 100];
        assert_eq!(rgba_from_bgra(&bgra, true), [200, 0, 0, 100, 50, 0, 0, 100]);
    }

    #[test]
    fn small_icons_are_centred_not_enlarged() {
        let red = [255, 0, 0, 255].repeat(4); // 2 x 2
        let out = fit_icon(&red, 2, 2, 4);
        assert_eq!(out.len(), 4 * 4 * 4);
        let px = |x: usize, y: usize| &out[(y * 4 + x) * 4..(y * 4 + x) * 4 + 4];
        assert_eq!(px(0, 0), [0, 0, 0, 0]);
        assert_eq!(px(1, 1), [255, 0, 0, 255]);
        assert_eq!(px(2, 2), [255, 0, 0, 255]);
        assert_eq!(px(3, 3), [0, 0, 0, 0]);
        // Same size passes through untouched.
        assert_eq!(fit_icon(&red, 2, 2, 2), red);
    }

    #[test]
    fn large_icons_are_shrunk_to_fit() {
        let green = [0, 200, 0, 255].repeat(8 * 8);
        let out = fit_icon(&green, 8, 8, 4);
        assert_eq!(out, [0, 200, 0, 255].repeat(16));

        // 8 x 4 into 4: becomes 4 x 2, centred vertically.
        let wide = [0, 0, 255, 255].repeat(8 * 4);
        let out = fit_icon(&wide, 8, 4, 4);
        let row = |y: usize| &out[y * 16..(y + 1) * 16];
        assert_eq!(row(0), [0u8; 16]);
        assert_eq!(row(1), [0, 0, 255, 255].repeat(4));
        assert_eq!(row(2), [0, 0, 255, 255].repeat(4));
        assert_eq!(row(3), [0u8; 16]);
    }

    #[test]
    fn uneven_shrinks_keep_a_uniform_colour() {
        // 48 -> 32 and 256 -> 96 mix partial source pixels; a flat colour must stay flat.
        for (src, size) in [(48u32, 32u32), (256, 96)] {
            let img = [10, 120, 240, 200].repeat((src * src) as usize);
            let out = fit_icon(&img, src, src, size);
            assert_eq!(out.len(), (size * size * 4) as usize);
            assert!(
                out.as_chunks::<4>()
                    .0
                    .iter()
                    .all(|p| *p == [10, 120, 240, 200]),
                "{src}->{size}"
            );
        }
    }

    #[test]
    fn shrinking_next_to_transparency_keeps_the_colour() {
        // Opaque red beside fully transparent black: half-covered red, not dark red.
        let px = [255, 0, 0, 255, 0, 0, 0, 0];
        assert_eq!(downscale(&px, 2, 1, 1, 1), [255, 0, 0, 128]);
    }

    #[test]
    fn area_taps_cover_every_source_pixel_once() {
        for (src, dst) in [(48, 32), (256, 96), (7, 3), (512, 512)] {
            let taps = area_taps(src, dst);
            let mut per_source = vec![0f32; src as usize];
            for t in &taps {
                let sum: f32 = t.iter().map(|&(_, w)| w).sum();
                assert!((sum - 1.0).abs() < 1e-4, "{src}->{dst}: {sum}");
                for &(j, w) in t {
                    per_source[j] += w;
                }
            }
            let expect = dst as f32 / src as f32;
            assert!(per_source.iter().all(|&s| (s - expect).abs() < 1e-3));
        }
    }
}
