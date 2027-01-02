//! The Windows pointer scheme YourMac writes, and the rule for giving the
//! person's own back. Platform independent, so every decision is unit tested;
//! win/cursors.rs reads and writes the registry.
//!
//! Windows keeps the pointer scheme per user under
//! HKEY_CURRENT_USER\Control Panel\Cursors (no admin, no system files):
//! one REG_EXPAND_SZ file path per pointer role (an empty string means
//! Windows' built-in pointer), the scheme name in the key's unnamed value
//! and `Scheme Source` (0 none, 1 user scheme, 2 system scheme, as ReactOS'
//! main.cpl writes it). Named user schemes are values of the key
//! `...\Cursors\Schemes`: YourMac adds one value there, named `YourMac`
//! (a value, not a subkey), so Mouse Properties shows the scheme by name.
//!
//! Before the first change every one of those values is recorded (absent ones
//! as absent) in the crash-recovery record (state.rs, `cursors`). A restore
//! puts a value back only while it still holds what YourMac wrote (or a path
//! into YourMac's own Cursors folder): a scheme the person picked since, in
//! Settings, Mouse Properties or a theme, stays theirs.

use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::collections::BTreeMap;

pub const CURSORS_KEY: &str = r"Control Panel\Cursors";
pub const SCHEMES_KEY: &str = r"Control Panel\Cursors\Schemes";
/// The record's name for the key's unnamed value (the scheme name).
pub const DEFAULT_NAME: &str = "(Default)";
pub const SCHEME_SOURCE: &str = "Scheme Source";
/// The record's name for the value `YourMac` in SCHEMES_KEY.
pub const SCHEME_ENTRY: &str = r"Schemes\YourMac";
/// The scheme name YourMac writes, and its value name under SCHEMES_KEY.
pub const SCHEME_LABEL: &str = "YourMac";
/// Settings' pointer size (REG_DWORD, 32 = size 1). Read, never written.
pub const BASE_SIZE: &str = "CursorBaseSize";

pub const REG_SZ: u32 = 1;
pub const REG_EXPAND_SZ: u32 = 2;
pub const REG_DWORD: u32 = 4;

/// Where a recorded name lives: (key under HKCU, value name; "" is the unnamed value).
pub fn location(name: &str) -> (&'static str, &str) {
    match name {
        DEFAULT_NAME => (CURSORS_KEY, ""),
        SCHEME_ENTRY => (SCHEMES_KEY, SCHEME_LABEL),
        other => (CURSORS_KEY, other),
    }
}

/// Every name YourMac records, in a fixed order: the 17 roles, the scheme
/// name, Scheme Source and the YourMac entry under Schemes.
pub fn recorded_names() -> Vec<&'static str> {
    super::design::ROLES
        .iter()
        .map(|r| r.value_name())
        .chain([DEFAULT_NAME, SCHEME_SOURCE, SCHEME_ENTRY])
        .collect()
}

pub fn is_role(name: &str) -> bool {
    super::design::ROLES.iter().any(|r| r.value_name() == name)
}

/// A registry value exactly as stored: its type and raw bytes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RegValue {
    #[serde(rename = "type")]
    pub kind: u32,
    #[serde(serialize_with = "to_hex", deserialize_with = "from_hex")]
    pub data: Vec<u8>,
}

fn to_hex<S: Serializer>(data: &[u8], s: S) -> Result<S::Ok, S::Error> {
    let mut out = String::with_capacity(data.len() * 2);
    for b in data {
        out.push_str(&format!("{b:02x}"));
    }
    s.serialize_str(&out)
}

fn from_hex<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
    let s = String::deserialize(d)?;
    if s.len() % 2 != 0 {
        return Err(serde::de::Error::custom("odd hex length"));
    }
    (0..s.len())
        .step_by(2)
        .map(|i| {
            s.get(i..i + 2)
                .and_then(|h| u8::from_str_radix(h, 16).ok())
                .ok_or_else(|| serde::de::Error::custom("bad hex"))
        })
        .collect()
}

fn utf16z(text: &str) -> Vec<u8> {
    text.encode_utf16()
        .chain(std::iter::once(0))
        .flat_map(u16::to_le_bytes)
        .collect()
}

impl RegValue {
    pub fn sz(text: &str) -> RegValue {
        RegValue {
            kind: REG_SZ,
            data: utf16z(text),
        }
    }
    pub fn expand_sz(text: &str) -> RegValue {
        RegValue {
            kind: REG_EXPAND_SZ,
            data: utf16z(text),
        }
    }
    pub fn dword(v: u32) -> RegValue {
        RegValue {
            kind: REG_DWORD,
            data: v.to_le_bytes().to_vec(),
        }
    }
    /// The text of a string value, without trailing NULs.
    pub fn text(&self) -> Option<String> {
        if self.kind != REG_SZ && self.kind != REG_EXPAND_SZ {
            return None;
        }
        let units: Vec<u16> = self
            .data
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        let end = units.iter().rposition(|u| *u != 0).map_or(0, |i| i + 1);
        Some(String::from_utf16_lossy(&units[..end]))
    }
    pub fn as_dword(&self) -> Option<u32> {
        (self.kind == REG_DWORD && self.data.len() >= 4)
            .then(|| u32::from_le_bytes([self.data[0], self.data[1], self.data[2], self.data[3]]))
    }
    /// The same value, ignoring how many NULs end a string.
    pub fn same(&self, other: &RegValue) -> bool {
        if self.kind != other.kind {
            return false;
        }
        match (self.text(), other.text()) {
            (Some(a), Some(b)) => a == b,
            _ => self.data == other.data,
        }
    }
}

fn same_opt(a: Option<&RegValue>, b: Option<&RegValue>) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => a.same(b),
        _ => false,
    }
}

/// Raw values by recorded name; None is an absent value. A name that could
/// not be read is missing from the map.
pub type Values = BTreeMap<String, Option<RegValue>>;

/// What the recovery record keeps for the pointer scheme (state.rs `cursors`).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct CursorRecord {
    /// The person's own values from before YourMac's first change, by
    /// recorded name (`recorded_names`); None where the value was absent.
    pub original: Values,
    /// What YourMac writes (or last wrote) for the current choice.
    pub written: Values,
    /// Windows' own pointer shadow (SPI_GETCURSORSHADOW) from before YourMac
    /// turned it off for its baked one; None while YourMac has not changed it.
    /// Changed for the session only (never written to the profile).
    pub shadow_original: Option<bool>,
    /// "graphite", "snow" or "pack:<id>".
    pub style: String,
    /// YourMac's own soft shadow is drawn into the pointers.
    pub shadow: bool,
    /// The pointer size the files were made for, in pixels.
    pub size: u32,
    /// The folder the values point into.
    pub folder: String,
}

fn norm_path(p: &str) -> String {
    p.trim().replace('/', "\\").to_lowercase()
}

/// Whether `path` lies inside `root` (case-insensitive, either slash).
pub fn under(path: &str, root: &str) -> bool {
    let (p, r) = (norm_path(path), norm_path(root));
    let r = r.trim_end_matches('\\');
    !r.is_empty() && p.len() > r.len() + 1 && p.starts_with(r) && p.as_bytes()[r.len()] == b'\\'
}

/// Whether the value now under `name` is YourMac's: what it wrote, or (for
/// a value a crash interrupted half-way through a change of style) one that
/// can only have come from YourMac: a path into its Cursors folder, or the
/// scheme name YourMac.
pub fn is_ours(
    name: &str,
    current: Option<&RegValue>,
    written: Option<&RegValue>,
    root: &str,
) -> bool {
    if written.is_some() && same_opt(current, written) {
        return true;
    }
    let Some(text) = current.and_then(RegValue::text) else {
        return false;
    };
    match name {
        DEFAULT_NAME => text.eq_ignore_ascii_case(SCHEME_LABEL),
        SCHEME_ENTRY => text.split(',').any(|p| under(p, root)),
        n if is_role(n) => under(&text, root),
        _ => false,
    }
}

/// What a restore does.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RestorePlan {
    /// Values to write back (None deletes the value), in recorded-name order.
    pub writes: Vec<(String, Option<RegValue>)>,
    /// Values the person (or Windows) changed since YourMac wrote them: left alone.
    pub kept: Vec<String>,
}

/// Decides what to put back from `current` (every recorded name read).
/// A value is put back only while it is still YourMac's; each value on its
/// own, so a pointer the person changed stays theirs while YourMac's scheme
/// name and its other pointers go.
pub fn plan_restore(rec: &CursorRecord, current: &Values, root: &str) -> RestorePlan {
    let mut plan = RestorePlan::default();
    let cur = |n: &str| current.get(n).and_then(Option::as_ref);
    let wr = |n: &str| rec.written.get(n).and_then(Option::as_ref);
    for name in recorded_names() {
        let Some(orig) = rec.original.get(name) else {
            continue;
        };
        if same_opt(cur(name), orig.as_ref()) {
            continue; // already the person's own
        }
        if is_ours(name, cur(name), wr(name), root) {
            plan.writes.push((name.to_string(), orig.clone()));
        } else {
            plan.kept.push(name.to_string());
        }
    }
    plan
}

/// Whether the scheme Windows has now is still the one YourMac applied:
/// every pointer YourMac set to one of its files still points there.
pub fn still_ours(rec: &CursorRecord, current: &Values, root: &str) -> bool {
    super::design::ROLES.iter().all(|r| {
        let n = r.value_name();
        let w = rec.written.get(n).and_then(Option::as_ref);
        match w.and_then(RegValue::text) {
            Some(t) if !t.is_empty() => {
                is_ours(n, current.get(n).and_then(Option::as_ref), w, root)
            }
            _ => true,
        }
    })
}

/// Whether any pointer now points into YourMac's Cursors folder.
pub fn any_role_under(current: &Values, root: &str) -> bool {
    super::design::ROLES.iter().any(|r| {
        current
            .get(r.value_name())
            .and_then(Option::as_ref)
            .and_then(RegValue::text)
            .is_some_and(|t| under(&t, root))
    })
}

/// A Settings › Accessibility pointer style (size or colour) is active: its
/// files end in `_eoa` (Windhawk cursor-scheme-preservation, :156 and :242).
pub fn eoa_active(current: &Values) -> bool {
    super::design::ROLES.iter().any(|r| {
        current
            .get(r.value_name())
            .and_then(Option::as_ref)
            .and_then(RegValue::text)
            .is_some_and(|t| t.to_lowercase().contains("_eoa."))
    })
}

/// The values YourMac writes for pointers in `folder`: `files` gives each
/// role's file name there, or None for Windows' own pointer (an empty path).
/// Absolute paths, so nothing depends on variables being expanded at sign-in.
/// The Schemes entry lists the paths comma-separated, so it is left out if a
/// path contains a comma.
pub fn plan_values(folder: &str, files: &[(&str, Option<String>)]) -> Values {
    let mut v = Values::new();
    let mut list = Vec::new();
    let dir = folder.trim_end_matches(['\\', '/']);
    for (role, file) in files {
        let path = file
            .as_ref()
            .map(|f| format!("{dir}\\{f}"))
            .unwrap_or_default();
        list.push(path.clone());
        v.insert(role.to_string(), Some(RegValue::expand_sz(&path)));
    }
    v.insert(DEFAULT_NAME.into(), Some(RegValue::sz(SCHEME_LABEL)));
    v.insert(SCHEME_SOURCE.into(), Some(RegValue::dword(1)));
    if list.iter().all(|p| !p.contains(',')) {
        v.insert(
            SCHEME_ENTRY.into(),
            Some(RegValue::expand_sz(&list.join(","))),
        );
    }
    v
}

/// The pointer size in pixels: Windows' nominal size for the DPI
/// (GetSystemMetricsForDpi(SM_CXCURSOR): 32 below 150 %, 48, 64, ...) times
/// Settings' pointer size (CursorBaseSize, 32 = size 1). The formula is from a
/// third-party mod (Windhawk animated-dynamic-cursor) and not verified: if it
/// is off, Windows stretches the pointers a little, nothing breaks.
pub fn effective_size(nominal: u32, base: Option<u32>) -> u32 {
    let nominal = if nominal == 0 {
        32
    } else {
        nominal.clamp(16, 256)
    };
    let base = base.unwrap_or(32).clamp(32, 256);
    (nominal * base / 32).clamp(16, 256)
}

/// What the person chose.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Choice {
    Graphite,
    Snow,
    Pack(String),
}

/// A pack id: [a-z0-9-]{1,48} (slug of the name, "-", 6 hex of its content hash).
pub fn valid_pack_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 48
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

impl Choice {
    pub fn parse(s: &str) -> Result<Choice, String> {
        match s {
            "graphite" => Ok(Choice::Graphite),
            "snow" => Ok(Choice::Snow),
            _ => match s.strip_prefix("pack:") {
                Some(id) if valid_pack_id(id) => Ok(Choice::Pack(id.to_string())),
                _ => Err("style must be \"graphite\", \"snow\" or \"pack:<id>\"".into()),
            },
        }
    }
    pub fn name(&self) -> String {
        match self {
            Choice::Graphite => "graphite".into(),
            Choice::Snow => "snow".into(),
            Choice::Pack(id) => format!("pack:{id}"),
        }
    }
    /// The folder under %LOCALAPPDATA%\YourMac\Cursors for these pointers:
    /// `<style>-<size>` (`-flat` without the soft shadow) or `pack-<id>-<size>`.
    pub fn folder(&self, size: u32, shadow: bool) -> String {
        match self {
            Choice::Graphite | Choice::Snow => {
                format!(
                    "{}-{size}{}",
                    self.name(),
                    if shadow { "" } else { "-flat" }
                )
            }
            Choice::Pack(id) => format!("pack-{id}-{size}"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const ROOT: &str = r"C:\Users\Ann\AppData\Local\YourMac\Cursors";

    fn orig_aero() -> Values {
        let mut v = Values::new();
        for n in recorded_names() {
            let val = match n {
                DEFAULT_NAME => Some(RegValue::sz("Windows Default")),
                SCHEME_SOURCE => Some(RegValue::dword(2)),
                SCHEME_ENTRY => None,
                "Crosshair" | "IBeam" => Some(RegValue::expand_sz("")),
                "Pin" => None,
                role => Some(RegValue::expand_sz(&format!(
                    r"%SystemRoot%\cursors\aero_{}.cur",
                    role.to_lowercase()
                ))),
            };
            v.insert(n.to_string(), val);
        }
        v
    }

    fn ours(folder: &str) -> Values {
        let files: Vec<(&str, Option<String>)> = crate::cursors::design::ROLES
            .iter()
            .map(|r| (r.value_name(), Some(format!("{}.cur", r.value_name()))))
            .collect();
        plan_values(&format!(r"{ROOT}\{folder}"), &files)
    }

    fn record(folder: &str) -> CursorRecord {
        CursorRecord {
            original: orig_aero(),
            written: ours(folder),
            style: "graphite".into(),
            shadow: true,
            size: 32,
            folder: format!(r"{ROOT}\{folder}"),
            ..Default::default()
        }
    }

    #[test]
    fn the_pointer_record_makes_the_crash_record_dirty_and_round_trips() {
        let mut st = crate::state::ShellState {
            helper_pid: 5,
            ..Default::default()
        };
        assert!(!st.is_dirty());
        st.cursors_kept = true;
        assert!(
            !st.is_dirty(),
            "a kept choice of the person's is nothing to undo"
        );
        st.cursors = Some(record("graphite-32"));
        assert!(
            st.is_dirty(),
            "changed pointers must be put back after a crash"
        );
        let text = serde_json::to_string(&st).unwrap();
        let back: crate::state::ShellState = serde_json::from_str(&text).unwrap();
        assert_eq!(back, st);
        // A record from before pointers existed still loads.
        let old: crate::state::ShellState =
            serde_json::from_str(r#"{"helperPid":1,"taskbarHidden":false}"#).unwrap();
        assert!(old.cursors.is_none() && !old.cursors_kept);
    }

    #[test]
    fn reg_values_keep_their_bytes_and_compare_by_text() {
        let v = RegValue::expand_sz(r"C:\x\Arrow.cur");
        assert_eq!(v.kind, REG_EXPAND_SZ);
        assert_eq!(v.text().as_deref(), Some(r"C:\x\Arrow.cur"));
        assert_eq!(&v.data[v.data.len() - 2..], &[0, 0], "NUL terminated");
        let mut two_nuls = v.clone();
        two_nuls.data.extend_from_slice(&[0, 0]);
        assert!(v.same(&two_nuls));
        assert!(!v.same(&RegValue::sz(r"C:\x\Arrow.cur")), "the type counts");
        assert_eq!(RegValue::dword(7).as_dword(), Some(7));
        assert_eq!(RegValue::sz("").text().as_deref(), Some(""));
        let json = serde_json::to_string(&RegValue::dword(1)).unwrap();
        assert_eq!(json, r#"{"type":4,"data":"01000000"}"#);
        let back: RegValue = serde_json::from_str(&json).unwrap();
        assert_eq!(back, RegValue::dword(1));
        assert!(serde_json::from_str::<RegValue>(r#"{"type":1,"data":"0g"}"#).is_err());
    }

    #[test]
    fn the_record_round_trips_with_absent_values() {
        let r = record("graphite-32");
        let text = serde_json::to_string(&r).unwrap();
        let back: CursorRecord = serde_json::from_str(&text).unwrap();
        assert_eq!(back, r);
        assert!(back.original["Pin"].is_none(), "absent stays absent");
        assert!(back.original.contains_key(SCHEME_ENTRY));
        assert_eq!(recorded_names().len(), 20);
    }

    #[test]
    fn paths_inside_the_cursors_folder_are_recognised() {
        assert!(under(&format!(r"{ROOT}\graphite-32\Arrow.cur"), ROOT));
        assert!(under(
            r"c:/users/ann/appdata/local/yourmac/cursors/x/a.cur",
            ROOT
        ));
        assert!(!under(
            r"C:\Users\Ann\AppData\Local\YourMac\CursorsEvil\a.cur",
            ROOT
        ));
        assert!(!under(ROOT, ROOT));
        assert!(!under(r"%SystemRoot%\cursors\aero_arrow.cur", ROOT));
        assert!(!under("anything", ""));
    }

    #[test]
    fn planned_values_are_absolute_expand_strings_with_the_scheme_entry() {
        let v = ours("graphite-48");
        assert_eq!(
            v["Arrow"].as_ref().unwrap().text().unwrap(),
            format!(r"{ROOT}\graphite-48\Arrow.cur")
        );
        assert_eq!(v["Arrow"].as_ref().unwrap().kind, REG_EXPAND_SZ);
        assert_eq!(v[DEFAULT_NAME].as_ref().unwrap(), &RegValue::sz("YourMac"));
        assert_eq!(v[SCHEME_SOURCE].as_ref().unwrap().as_dword(), Some(1));
        let list = v[SCHEME_ENTRY].as_ref().unwrap().text().unwrap();
        assert_eq!(list.split(',').count(), 17);
        // Windows' own pointer for a role: an empty path.
        let w = plan_values(
            r"C:\c",
            &[("Arrow", None), ("Hand", Some("Hand.cur".into()))],
        );
        assert_eq!(w["Arrow"].as_ref().unwrap().text().as_deref(), Some(""));
        assert_eq!(
            w[SCHEME_ENTRY].as_ref().unwrap().text().as_deref(),
            Some(r",C:\c\Hand.cur")
        );
        // A comma in the folder would break the Schemes list: left out.
        let c = plan_values(r"C:\a,b", &[("Arrow", Some("Arrow.cur".into()))]);
        assert!(!c.contains_key(SCHEME_ENTRY));
    }

    #[test]
    fn restore_puts_everything_back_while_it_is_still_ours() {
        let r = record("graphite-32");
        let plan = plan_restore(&r, &r.written, ROOT);
        assert!(plan.kept.is_empty(), "{:?}", plan.kept);
        let back: BTreeMap<_, _> = plan.writes.into_iter().collect();
        assert_eq!(back.len(), 20);
        assert_eq!(back["Pin"], None, "absent stays absent: deleted");
        assert_eq!(back[SCHEME_ENTRY], None);
        assert_eq!(back["Arrow"], r.original["Arrow"]);
        assert_eq!(back[DEFAULT_NAME], r.original[DEFAULT_NAME]);
    }

    #[test]
    fn nothing_to_do_when_windows_already_has_the_originals() {
        let r = record("graphite-32");
        let plan = plan_restore(&r, &r.original, ROOT);
        assert_eq!(plan, RestorePlan::default());
    }

    #[test]
    fn a_pointer_the_person_changed_is_theirs() {
        let r = record("graphite-32");
        let mut now = r.written.clone();
        now.insert(
            "Arrow".into(),
            Some(RegValue::expand_sz(r"C:\Mine\arrow.cur")),
        );
        let plan = plan_restore(&r, &now, ROOT);
        assert_eq!(plan.kept, vec!["Arrow".to_string()]);
        let names: Vec<&str> = plan.writes.iter().map(|(n, _)| n.as_str()).collect();
        assert_eq!(names.len(), 19);
        assert!(names.contains(&"Hand"), "YourMac's other pointers still go");
        assert!(names.contains(&DEFAULT_NAME), "and YourMac's scheme name");
        assert!(
            names.contains(&SCHEME_ENTRY),
            "and its entry in the scheme list"
        );
        assert!(!names.contains(&"Arrow"));
    }

    #[test]
    fn a_whole_new_scheme_from_settings_is_left_alone() {
        let r = record("graphite-32");
        let mut now = Values::new();
        for n in recorded_names() {
            let v = match n {
                DEFAULT_NAME => Some(RegValue::sz("Windows Black")),
                SCHEME_SOURCE => Some(RegValue::dword(2)),
                SCHEME_ENTRY => r.written[SCHEME_ENTRY].clone(),
                role => Some(RegValue::expand_sz(&format!(
                    r"%LOCALAPPDATA%\Microsoft\Windows\Cursors\{role}_eoa.cur"
                ))),
            };
            now.insert(n.to_string(), v);
        }
        assert!(!still_ours(&r, &now, ROOT));
        assert!(eoa_active(&now));
        let plan = plan_restore(&r, &now, ROOT);
        assert_eq!(plan.writes, vec![(SCHEME_ENTRY.to_string(), None)]);
        assert_eq!(
            plan.kept.len(),
            18,
            "Scheme Source is back at 2 by itself: nothing to keep"
        );
    }

    #[test]
    fn values_from_an_interrupted_change_of_style_still_count_as_ours() {
        // Recorded for snow, but a crash left some graphite paths behind.
        let r = record("snow-32");
        let mut now = ours("graphite-32");
        now.insert("Hand".into(), r.written["Hand"].clone());
        assert!(still_ours(&r, &now, ROOT));
        let plan = plan_restore(&r, &now, ROOT);
        assert!(plan.kept.is_empty(), "{:?}", plan.kept);
        assert_eq!(plan.writes.len(), 20);
    }

    #[test]
    fn status_helpers() {
        let r = record("graphite-32");
        assert!(still_ours(&r, &r.written, ROOT));
        assert!(any_role_under(&r.written, ROOT));
        assert!(!any_role_under(&r.original, ROOT));
        assert!(!eoa_active(&r.original));
    }

    #[test]
    fn sizes_follow_dpi_and_the_settings_pointer_size() {
        assert_eq!(effective_size(32, None), 32);
        assert_eq!(effective_size(48, Some(32)), 48);
        assert_eq!(effective_size(32, Some(48)), 48);
        assert_eq!(effective_size(64, Some(64)), 128);
        assert_eq!(effective_size(128, Some(256)), 256, "capped");
        assert_eq!(effective_size(0, Some(1)), 32, "nonsense falls back");
    }

    #[test]
    fn choices_and_folders() {
        assert_eq!(Choice::parse("graphite"), Ok(Choice::Graphite));
        assert_eq!(
            Choice::parse("pack:my-pack-a1b2c3"),
            Ok(Choice::Pack("my-pack-a1b2c3".into()))
        );
        for bad in [
            "",
            "windows",
            "pack:",
            "pack:../x",
            "pack:UPPER",
            "pack:a b",
            &format!("pack:{}", "a".repeat(49)),
        ] {
            assert!(Choice::parse(bad).is_err(), "{bad}");
        }
        assert_eq!(Choice::Graphite.folder(48, true), "graphite-48");
        assert_eq!(Choice::Snow.folder(32, false), "snow-32-flat");
        assert_eq!(Choice::Pack("p-1".into()).folder(64, true), "pack-p-1-64");
        assert_eq!(location(DEFAULT_NAME), (CURSORS_KEY, ""));
        assert_eq!(location(SCHEME_ENTRY), (SCHEMES_KEY, "YourMac"));
        assert_eq!(location("Arrow"), (CURSORS_KEY, "Arrow"));
    }
}
