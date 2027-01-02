//! Per-user Windows settings that YourMac changes while it runs, so real Windows
//! apps look and behave more like a Mac (`tweaks.apply`).
//!
//! Platform independent: the names, the Windows values behind each one, the
//! request parsing and the rule "put a value back only if it is still what
//! YourMac wrote" are unit tested on any OS. win/tweaks.rs reads and writes.
//!
//! Lifecycle: each change is recorded in the crash-recovery record
//! (state.rs, `tweaks`) before it is made, and undone on every exit path:
//! quitting, shell.restore, the emergency exit, the watchdog after a crash and
//! `--restore`. A value the person changed in Windows after YourMac wrote it is
//! theirs: it is left alone and the record forgets it.
//!
//! YourMac only ever writes the Mac-like value of a setting. Asking for the
//! other value (`snapFlyout: true`, `darkMode: null`, ...) means "stop changing
//! it": the person's own value is put back, and nothing is written if YourMac
//! never changed it. For every tweak but one the Mac-like value turns a
//! Windows feature off. The exception is `dragFullWindows: true` ("Show window
//! contents while dragging", which people turn off for performance): the
//! renderer does not ask for it by default (src/system/windowsLook.ts).
//!
//! Accessibility and preference settings (transparency effects, auto-hiding
//! scroll bars, animation effects) are read only: tweaks.status reports them,
//! nothing here writes them. Windows' minimize animation belongs to the Genie
//! (win/genie.rs) and is not a tweak.

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;

/// HKCU key of the light/dark mode and transparency values.
pub const PERSONALIZE: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";
/// HKCU key of the Snap and Shake values.
pub const EXPLORER_ADVANCED: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\Advanced";
/// HKCU key of the title-bar accent colour value (not Personalize\ColorPrevalence,
/// which is Start and the taskbar).
pub const DWM: &str = r"Software\Microsoft\Windows\DWM";
/// HKCU key of the scroll-bar accessibility value.
pub const ACCESSIBILITY: &str = r"Control Panel\Accessibility";

/// The WM_SETTINGCHANGE string that makes apps re-read the colour settings.
pub const IMMERSIVE_COLOR_SET: &str = "ImmersiveColorSet";

/// Where a Windows value lives.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Source {
    /// A REG_DWORD under HKEY_CURRENT_USER\<key>, named like the setting's id.
    /// An absent value reads as None.
    Dword { key: &'static str },
    /// SPI_GETDRAGFULLWINDOWS / SPI_SETDRAGFULLWINDOWS (0 or 1). Set for the
    /// session only, never written to the profile.
    DragFullWindows,
    /// SPI_GETCLIENTAREAANIMATION (0 or 1). Read only.
    ClientAreaAnimation,
}

/// One Windows value.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Setting {
    /// The registry value name, also its name in the recovery record.
    pub id: &'static str,
    pub source: Source,
    /// What Windows does when the registry value is absent.
    pub absent: u32,
}

impl Setting {
    /// The value Windows acts on: the stored one, or its default when absent.
    pub fn effective(&self, raw: Option<u32>) -> u32 {
        raw.unwrap_or(self.absent)
    }
}

pub const APPS_USE_LIGHT_THEME: Setting = Setting {
    id: "AppsUseLightTheme",
    source: Source::Dword { key: PERSONALIZE },
    absent: 1,
};
pub const SYSTEM_USES_LIGHT_THEME: Setting = Setting {
    id: "SystemUsesLightTheme",
    source: Source::Dword { key: PERSONALIZE },
    absent: 1,
};
pub const ENABLE_SNAP_ASSIST_FLYOUT: Setting = Setting {
    id: "EnableSnapAssistFlyout",
    source: Source::Dword {
        key: EXPLORER_ADVANCED,
    },
    absent: 1,
};
pub const ENABLE_SNAP_BAR: Setting = Setting {
    id: "EnableSnapBar",
    source: Source::Dword {
        key: EXPLORER_ADVANCED,
    },
    absent: 1,
};
/// Absent counts as "shaking allowed" (the Windows 10 default). Windows 11 may
/// treat absent as off (unverified); writing 1 turns Shake off either way, and
/// the restore deletes the value again.
pub const DISALLOW_SHAKING: Setting = Setting {
    id: "DisallowShaking",
    source: Source::Dword {
        key: EXPLORER_ADVANCED,
    },
    absent: 0,
};
pub const DRAG_FULL_WINDOWS: Setting = Setting {
    id: "DragFullWindows",
    source: Source::DragFullWindows,
    absent: 1,
};
pub const COLOR_PREVALENCE: Setting = Setting {
    id: "ColorPrevalence",
    source: Source::Dword { key: DWM },
    absent: 0,
};

// Read only (accessibility and preference choices).
pub const ENABLE_TRANSPARENCY: Setting = Setting {
    id: "EnableTransparency",
    source: Source::Dword { key: PERSONALIZE },
    absent: 1,
};
pub const DYNAMIC_SCROLLBARS: Setting = Setting {
    id: "DynamicScrollbars",
    source: Source::Dword { key: ACCESSIBILITY },
    absent: 1,
};
pub const CLIENT_AREA_ANIMATION: Setting = Setting {
    id: "ClientAreaAnimation",
    source: Source::ClientAreaAnimation,
    absent: 1,
};

/// The read-only values tweaks.status reports: (status name, setting).
pub const READ_ONLY: [(&str, Setting); 3] = [
    ("transparency", ENABLE_TRANSPARENCY),
    ("autoHideScrollbars", DYNAMIC_SCROLLBARS),
    ("animations", CLIENT_AREA_ANIMATION),
];

/// Raw Windows values by setting id. `None` is an absent registry value; a
/// setting that could not be read is missing from the map.
pub type Values = BTreeMap<String, Option<u32>>;

/// What the recovery record keeps for one tweak.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Record {
    /// The person's own values, from before YourMac's first change.
    pub original: Values,
    /// What Windows had right after YourMac's last change.
    pub written: Values,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub enum Tweak {
    DarkMode,
    SnapFlyout,
    SnapBar,
    AeroShake,
    DragFullWindows,
    AccentTitleBars,
}

/// What a request asks for one tweak.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Action {
    /// Make Windows have these values (setting id -> value).
    Write(BTreeMap<&'static str, u32>),
    /// Stop changing it: put the person's own value back.
    Restore,
}

impl Tweak {
    pub const ALL: [Tweak; 6] = [
        Tweak::DarkMode,
        Tweak::SnapFlyout,
        Tweak::SnapBar,
        Tweak::AeroShake,
        Tweak::DragFullWindows,
        Tweak::AccentTitleBars,
    ];

    pub fn name(self) -> &'static str {
        match self {
            Tweak::DarkMode => "darkMode",
            Tweak::SnapFlyout => "snapFlyout",
            Tweak::SnapBar => "snapBar",
            Tweak::AeroShake => "aeroShake",
            Tweak::DragFullWindows => "dragFullWindows",
            Tweak::AccentTitleBars => "accentTitleBars",
        }
    }

    pub fn from_name(name: &str) -> Option<Tweak> {
        Tweak::ALL.iter().copied().find(|t| t.name() == name)
    }

    pub fn settings(self) -> &'static [Setting] {
        match self {
            Tweak::DarkMode => &[APPS_USE_LIGHT_THEME, SYSTEM_USES_LIGHT_THEME],
            Tweak::SnapFlyout => &[ENABLE_SNAP_ASSIST_FLYOUT],
            Tweak::SnapBar => &[ENABLE_SNAP_BAR],
            Tweak::AeroShake => &[DISALLOW_SHAKING],
            Tweak::DragFullWindows => &[DRAG_FULL_WINDOWS],
            Tweak::AccentTitleBars => &[COLOR_PREVALENCE],
        }
    }

    /// The WM_SETTINGCHANGE string to broadcast after a change, if any.
    /// Chromium-based apps also watch the Personalize key themselves.
    pub fn broadcast(self) -> Option<&'static str> {
        match self {
            Tweak::DarkMode | Tweak::AccentTitleBars => Some(IMMERSIVE_COLOR_SET),
            // The SPI value changes the window manager directly; the Explorer
            // values have no documented notification.
            _ => None,
        }
    }

    /// Explorer or DWM may read these only when it starts or at sign-in (not
    /// verified live). YourMac never restarts Explorer: that would recreate the
    /// taskbar and drop the menu bar's and Dock's reserved space.
    pub fn may_need_explorer_restart(self) -> bool {
        matches!(
            self,
            Tweak::SnapFlyout | Tweak::SnapBar | Tweak::AeroShake | Tweak::AccentTitleBars
        )
    }

    /// For the on/off tweaks: (setting, raw value when the Windows feature is
    /// on, raw value when it is off, the Mac-like state of the feature).
    fn switch(self) -> Option<(Setting, u32, u32, bool)> {
        match self {
            Tweak::DarkMode => None,
            Tweak::SnapFlyout => Some((ENABLE_SNAP_ASSIST_FLYOUT, 1, 0, false)),
            Tweak::SnapBar => Some((ENABLE_SNAP_BAR, 1, 0, false)),
            Tweak::AeroShake => Some((DISALLOW_SHAKING, 0, 1, false)),
            Tweak::DragFullWindows => Some((DRAG_FULL_WINDOWS, 1, 0, true)),
            Tweak::AccentTitleBars => Some((COLOR_PREVALENCE, 1, 0, false)),
        }
    }

    /// Parses the request value for this tweak.
    pub fn action(self, v: &Value) -> Result<Action, String> {
        if self == Tweak::DarkMode {
            let light = match v {
                Value::Null => return Ok(Action::Restore),
                Value::String(s) if s == "light" => 1,
                Value::String(s) if s == "dark" => 0,
                _ => return Err("darkMode must be \"light\", \"dark\" or null".into()),
            };
            return Ok(Action::Write(BTreeMap::from([
                (APPS_USE_LIGHT_THEME.id, light),
                (SYSTEM_USES_LIGHT_THEME.id, light),
            ])));
        }
        let (setting, on, off, mac) = self.switch().expect("an on/off tweak");
        let want = match v {
            Value::Bool(b) => *b,
            Value::Null => return Ok(Action::Restore),
            _ => return Err(format!("{} must be true, false or null", self.name())),
        };
        if want != mac {
            // YourMac never writes the non-Mac value: it only gives the person's back.
            return Ok(Action::Restore);
        }
        Ok(Action::Write(BTreeMap::from([(
            setting.id,
            if want { on } else { off },
        )])))
    }

    /// What tweaks.status shows for the current raw values: "light", "dark" or
    /// "mixed" for darkMode, whether the Windows feature is on for the others,
    /// null when Windows could not be read.
    pub fn status_value(self, current: &Values) -> Value {
        let eff = |s: &Setting| current.get(s.id).map(|raw| s.effective(*raw));
        if self == Tweak::DarkMode {
            return match (eff(&APPS_USE_LIGHT_THEME), eff(&SYSTEM_USES_LIGHT_THEME)) {
                (Some(a), Some(s)) => match (a != 0, s != 0) {
                    (true, true) => json!("light"),
                    (false, false) => json!("dark"),
                    _ => json!("mixed"),
                },
                _ => Value::Null,
            };
        }
        let (setting, on, _, _) = self.switch().expect("an on/off tweak");
        eff(&setting).map_or(Value::Null, |v| json!(v == on))
    }
}

/// Looks a setting up by id (tweak settings and read-only ones).
pub fn setting_by_id(id: &str) -> Option<Setting> {
    Tweak::ALL
        .iter()
        .flat_map(|t| t.settings().iter().copied())
        .chain(READ_ONLY.iter().map(|(_, s)| *s))
        .find(|s| s.id == id)
}

/// `tweaks.apply` arguments: only the keys present are changed. Every key and
/// value is checked before anything is changed.
pub fn parse_apply(args: &Value) -> Result<Vec<(Tweak, Action)>, String> {
    let obj = match args {
        Value::Object(m) => m,
        Value::Null => return Ok(Vec::new()),
        _ => return Err("tweaks.apply takes an object".into()),
    };
    let mut out = Vec::new();
    for (k, v) in obj {
        let t = Tweak::from_name(k).ok_or_else(|| format!("unknown tweak {k}"))?;
        out.push((t, t.action(v)?));
    }
    out.sort_by_key(|(t, _)| *t);
    Ok(out)
}

/// `tweaks.restore` arguments: `names` (optional) limits which tweaks are put
/// back; without it, everything recorded is.
pub fn parse_names(args: &Value) -> Result<Option<Vec<Tweak>>, String> {
    let Some(v) = args.get("names") else {
        return Ok(None);
    };
    let list = match v {
        Value::Null => return Ok(None),
        Value::Array(a) => a,
        _ => return Err("names must be a list of tweak names".into()),
    };
    let mut out = Vec::new();
    for n in list {
        let name = n.as_str().ok_or("names must be a list of tweak names")?;
        let t = Tweak::from_name(name).ok_or_else(|| format!("unknown tweak {name}"))?;
        if !out.contains(&t) {
            out.push(t);
        }
    }
    Ok(Some(out))
}

/// A write to make: the setting and its new raw value (None deletes a
/// registry value).
pub type Write = (Setting, Option<u32>);

/// What to do for one tweak.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Plan {
    /// Nothing to change and nothing to record.
    Unchanged,
    /// Store `record` in the recovery record first, then make `writes`. With no
    /// writes only the record changes (Windows already has the value).
    Write { writes: Vec<Write>, record: Record },
    /// Make `writes` (the person's own values), then forget the record.
    /// `kept` are values the person changed since YourMac wrote them: left alone.
    Restore {
        writes: Vec<Write>,
        kept: Vec<&'static str>,
    },
    /// The person changed every value since YourMac wrote it: forget the record
    /// and write nothing.
    Skip,
}

fn raw(v: &Values, id: &str) -> Option<u32> {
    v.get(id).copied().flatten()
}

/// Decides what `action` needs, from what Windows has now (`current`, every
/// setting of the tweak read) and what is recorded.
pub fn plan(tweak: Tweak, action: &Action, current: &Values, recorded: Option<&Record>) -> Plan {
    let desired = match action {
        Action::Restore => return plan_restore(tweak, current, recorded),
        Action::Write(d) => d,
    };
    // The person's own value of each setting: the recorded original while
    // Windows still has what YourMac wrote; a value the person changed in
    // Windows since then is theirs now, and becomes the one to put back.
    let own = |s: &Setting| -> Option<u32> {
        let now = raw(current, s.id);
        match recorded {
            Some(r) if r.written.get(s.id).is_none_or(|w| *w == now) => {
                r.original.get(s.id).copied().unwrap_or(now)
            }
            _ => now,
        }
    };
    if recorded.is_some() {
        let back_to_original = tweak.settings().iter().all(|s| match desired.get(s.id) {
            Some(want) => s.effective(own(s)) == *want,
            None => true,
        });
        if back_to_original {
            // Going back to the person's own value is a restore: values the
            // person changed in the meantime stay theirs.
            return plan_restore(tweak, current, recorded);
        }
    }
    let mut writes = Vec::new();
    let mut written = Values::new();
    let mut original = Values::new();
    for s in tweak.settings() {
        let now = raw(current, s.id);
        original.insert(s.id.to_string(), own(s));
        match desired.get(s.id) {
            Some(want) if s.effective(now) != *want => {
                writes.push((*s, Some(*want)));
                written.insert(s.id.to_string(), Some(*want));
            }
            _ => {
                written.insert(s.id.to_string(), now);
            }
        }
    }
    match recorded {
        None if writes.is_empty() => Plan::Unchanged,
        Some(r) if writes.is_empty() && r.written == written => Plan::Unchanged,
        _ => Plan::Write {
            writes,
            record: Record {
                // The first original is kept across later changes, except
                // where the person has changed the value since.
                original,
                written,
            },
        },
    }
}

/// The restore rule: a value is put back only if Windows still has what YourMac
/// wrote; anything else is the person's and is left alone.
pub fn plan_restore(tweak: Tweak, current: &Values, recorded: Option<&Record>) -> Plan {
    let Some(r) = recorded else {
        return Plan::Unchanged;
    };
    let mut writes = Vec::new();
    let mut kept = Vec::new();
    let mut owned = false;
    for s in tweak.settings() {
        let Some(wrote) = r.written.get(s.id).copied() else {
            continue;
        };
        let now = raw(current, s.id);
        if now != wrote {
            kept.push(s.id);
            continue;
        }
        owned = true;
        let orig = raw(&r.original, s.id);
        if now != orig {
            writes.push((*s, orig));
        }
    }
    if owned {
        Plan::Restore { writes, kept }
    } else {
        Plan::Skip
    }
}

/// The tweaks.status answer.
pub fn status_json(current: &Values, recorded: &BTreeMap<String, Record>) -> Value {
    let mut values = Map::new();
    for t in Tweak::ALL {
        values.insert(t.name().into(), t.status_value(current));
    }
    for (name, s) in READ_ONLY {
        let v = current
            .get(s.id)
            .map_or(Value::Null, |r| json!(s.effective(*r) != 0));
        values.insert(name.into(), v);
    }
    json!({
        "values": values,
        "readOnly": READ_ONLY.iter().map(|(n, _)| *n).collect::<Vec<_>>(),
        "raw": current,
        "recorded": recorded,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vals(pairs: &[(&str, Option<u32>)]) -> Values {
        pairs.iter().map(|(k, v)| (k.to_string(), *v)).collect()
    }

    fn dark() -> Action {
        Tweak::DarkMode.action(&json!("dark")).unwrap()
    }

    #[test]
    fn names_round_trip_and_settings_are_unique() {
        for t in Tweak::ALL {
            assert_eq!(Tweak::from_name(t.name()), Some(t));
            for s in t.settings() {
                assert_eq!(setting_by_id(s.id), Some(*s));
            }
        }
        assert_eq!(Tweak::from_name("nope"), None);
        let mut ids: Vec<&str> = Tweak::ALL
            .iter()
            .flat_map(|t| t.settings().iter().map(|s| s.id))
            .chain(READ_ONLY.iter().map(|(_, s)| s.id))
            .collect();
        let n = ids.len();
        ids.sort();
        ids.dedup();
        assert_eq!(ids.len(), n, "every Windows value belongs to one tweak");
    }

    #[test]
    fn accessibility_settings_are_never_written() {
        for (_, ro) in READ_ONLY {
            for t in Tweak::ALL {
                assert!(!t.settings().contains(&ro), "{} is read only", ro.id);
            }
        }
        // Windows' minimize animation is the Genie's, not a tweak.
        assert!(setting_by_id("MinAnimate").is_none());
    }

    #[test]
    fn requests_map_to_the_documented_registry_values() {
        assert_eq!(
            Tweak::DarkMode.action(&json!("dark")).unwrap(),
            Action::Write(BTreeMap::from([
                ("AppsUseLightTheme", 0),
                ("SystemUsesLightTheme", 0)
            ]))
        );
        assert_eq!(
            Tweak::DarkMode.action(&json!("light")).unwrap(),
            Action::Write(BTreeMap::from([
                ("AppsUseLightTheme", 1),
                ("SystemUsesLightTheme", 1)
            ]))
        );
        assert_eq!(
            Tweak::DarkMode.action(&Value::Null).unwrap(),
            Action::Restore
        );
        assert_eq!(
            Tweak::SnapFlyout.action(&json!(false)).unwrap(),
            Action::Write(BTreeMap::from([("EnableSnapAssistFlyout", 0)]))
        );
        assert_eq!(
            Tweak::SnapBar.action(&json!(false)).unwrap(),
            Action::Write(BTreeMap::from([("EnableSnapBar", 0)]))
        );
        assert_eq!(
            Tweak::AeroShake.action(&json!(false)).unwrap(),
            Action::Write(BTreeMap::from([("DisallowShaking", 1)]))
        );
        assert_eq!(
            Tweak::DragFullWindows.action(&json!(true)).unwrap(),
            Action::Write(BTreeMap::from([("DragFullWindows", 1)]))
        );
        assert_eq!(
            Tweak::AccentTitleBars.action(&json!(false)).unwrap(),
            Action::Write(BTreeMap::from([("ColorPrevalence", 0)]))
        );
    }

    #[test]
    fn the_non_mac_value_only_gives_the_persons_setting_back() {
        for (t, v) in [
            (Tweak::SnapFlyout, true),
            (Tweak::SnapBar, true),
            (Tweak::AeroShake, true),
            (Tweak::DragFullWindows, false),
            (Tweak::AccentTitleBars, true),
        ] {
            assert_eq!(t.action(&json!(v)).unwrap(), Action::Restore, "{t:?}");
            assert_eq!(t.action(&Value::Null).unwrap(), Action::Restore, "{t:?}");
        }
        // With nothing recorded there is nothing to give back: no write at all.
        let now = vals(&[("EnableSnapAssistFlyout", Some(0))]);
        assert_eq!(
            plan(Tweak::SnapFlyout, &Action::Restore, &now, None),
            Plan::Unchanged,
            "a pop-up the person turned off stays off"
        );
    }

    #[test]
    fn bad_requests_are_refused_before_anything_changes() {
        assert!(parse_apply(&json!({ "darkMode": "auto" })).is_err());
        assert!(parse_apply(&json!({ "darkMode": true })).is_err());
        assert!(parse_apply(&json!({ "snapFlyout": "no" })).is_err());
        assert!(parse_apply(&json!({ "snapFlyout": false, "nope": true })).is_err());
        assert!(parse_apply(&json!([1])).is_err());
        assert!(parse_apply(&Value::Null).unwrap().is_empty());
        let ok = parse_apply(&json!({ "aeroShake": false, "darkMode": "dark" })).unwrap();
        assert_eq!(
            ok.iter().map(|(t, _)| *t).collect::<Vec<_>>(),
            vec![Tweak::DarkMode, Tweak::AeroShake],
            "sorted, so the order of keys does not matter"
        );

        assert_eq!(parse_names(&json!({})).unwrap(), None);
        assert_eq!(parse_names(&Value::Null).unwrap(), None);
        assert_eq!(
            parse_names(&json!({ "names": ["snapBar", "snapBar", "darkMode"] })).unwrap(),
            Some(vec![Tweak::SnapBar, Tweak::DarkMode])
        );
        assert!(parse_names(&json!({ "names": ["nope"] })).is_err());
        assert!(parse_names(&json!({ "names": "darkMode" })).is_err());
        assert!(parse_names(&json!({ "names": [1] })).is_err());
    }

    #[test]
    fn first_change_records_the_persons_values() {
        let now = vals(&[
            ("AppsUseLightTheme", Some(1)),
            ("SystemUsesLightTheme", None),
        ]);
        let p = plan(Tweak::DarkMode, &dark(), &now, None);
        assert_eq!(
            p,
            Plan::Write {
                writes: vec![
                    (APPS_USE_LIGHT_THEME, Some(0)),
                    (SYSTEM_USES_LIGHT_THEME, Some(0))
                ],
                record: Record {
                    original: now.clone(),
                    written: vals(&[
                        ("AppsUseLightTheme", Some(0)),
                        ("SystemUsesLightTheme", Some(0))
                    ]),
                },
            }
        );
    }

    #[test]
    fn values_already_mac_like_are_not_written_or_recorded() {
        let now = vals(&[
            ("AppsUseLightTheme", Some(0)),
            ("SystemUsesLightTheme", Some(0)),
        ]);
        assert_eq!(plan(Tweak::DarkMode, &dark(), &now, None), Plan::Unchanged);
        // Absent means Windows' default: absent snap pop-up is on, so turning it
        // off is a change; absent title-bar accent is off, so nothing to do.
        let p = plan(
            Tweak::SnapFlyout,
            &Tweak::SnapFlyout.action(&json!(false)).unwrap(),
            &vals(&[("EnableSnapAssistFlyout", None)]),
            None,
        );
        assert!(
            matches!(p, Plan::Write { ref writes, .. } if writes == &vec![(ENABLE_SNAP_ASSIST_FLYOUT, Some(0))])
        );
        assert_eq!(
            plan(
                Tweak::AccentTitleBars,
                &Tweak::AccentTitleBars.action(&json!(false)).unwrap(),
                &vals(&[("ColorPrevalence", None)]),
                None
            ),
            Plan::Unchanged,
            "only turned off when the person has it on"
        );
    }

    #[test]
    fn only_the_values_that_differ_are_written() {
        // Mixed mode: apps light, system dark. Dark only needs the apps value.
        let now = vals(&[
            ("AppsUseLightTheme", Some(1)),
            ("SystemUsesLightTheme", Some(0)),
        ]);
        match plan(Tweak::DarkMode, &dark(), &now, None) {
            Plan::Write { writes, record } => {
                assert_eq!(writes, vec![(APPS_USE_LIGHT_THEME, Some(0))]);
                assert_eq!(record.original, now);
                assert_eq!(
                    record.written,
                    vals(&[
                        ("AppsUseLightTheme", Some(0)),
                        ("SystemUsesLightTheme", Some(0))
                    ])
                );
            }
            p => panic!("{p:?}"),
        }
    }

    #[test]
    fn later_changes_keep_the_first_original() {
        let original = vals(&[
            ("AppsUseLightTheme", Some(1)),
            ("SystemUsesLightTheme", Some(0)),
        ]);
        let rec = Record {
            original: original.clone(),
            written: vals(&[
                ("AppsUseLightTheme", Some(0)),
                ("SystemUsesLightTheme", Some(0)),
            ]),
        };
        // YourMac switches to light: not the person's own (mixed) state, so it is
        // a new write that keeps the mixed original.
        let light = Tweak::DarkMode.action(&json!("light")).unwrap();
        match plan(Tweak::DarkMode, &light, &rec.written, Some(&rec)) {
            Plan::Write { writes, record } => {
                assert_eq!(writes.len(), 2);
                assert_eq!(record.original, original);
            }
            p => panic!("{p:?}"),
        }
        // Asking again for what is already there changes nothing.
        assert_eq!(
            plan(Tweak::DarkMode, &dark(), &rec.written, Some(&rec)),
            Plan::Unchanged
        );
    }

    #[test]
    fn a_value_the_person_changed_since_becomes_their_original() {
        // Windows 10-style "Custom" mode: light apps, dark system. YourMac (Dark)
        // wrote only the apps value.
        let rec = Record {
            original: vals(&[
                ("AppsUseLightTheme", Some(1)),
                ("SystemUsesLightTheme", Some(0)),
            ]),
            written: vals(&[
                ("AppsUseLightTheme", Some(0)),
                ("SystemUsesLightTheme", Some(0)),
            ]),
        };
        // The person then picks Light in Windows Settings.
        let now = vals(&[
            ("AppsUseLightTheme", Some(1)),
            ("SystemUsesLightTheme", Some(1)),
        ]);
        // YourMac switches to Light: Windows already has it, and Light is now the
        // person's own choice, so nothing is left for a restore to undo.
        let light = Tweak::DarkMode.action(&json!("light")).unwrap();
        let p = plan(Tweak::DarkMode, &light, &now, Some(&rec));
        assert_eq!(p, Plan::Skip, "{p:?}");
        // YourMac switches back to Dark instead: both are written, and the
        // original to put back is the person's Light, not the old Custom mode.
        match plan(Tweak::DarkMode, &dark(), &now, Some(&rec)) {
            Plan::Write { writes, record } => {
                assert_eq!(writes.len(), 2);
                assert_eq!(record.original, now);
                let back = plan_restore(Tweak::DarkMode, &record.written, Some(&record));
                assert_eq!(
                    back,
                    Plan::Restore {
                        writes: vec![
                            (APPS_USE_LIGHT_THEME, Some(1)),
                            (SYSTEM_USES_LIGHT_THEME, Some(1))
                        ],
                        kept: vec![],
                    }
                );
            }
            p => panic!("{p:?}"),
        }
        // Only the system value changed by the person: the apps value keeps the
        // first original.
        let now = vals(&[
            ("AppsUseLightTheme", Some(0)),
            ("SystemUsesLightTheme", Some(1)),
        ]);
        let mixed = Action::Write(BTreeMap::from([
            ("AppsUseLightTheme", 0),
            ("SystemUsesLightTheme", 0),
        ]));
        match plan(Tweak::DarkMode, &mixed, &now, Some(&rec)) {
            Plan::Write { record, .. } => assert_eq!(
                record.original,
                vals(&[
                    ("AppsUseLightTheme", Some(1)),
                    ("SystemUsesLightTheme", Some(1)),
                ])
            ),
            p => panic!("{p:?}"),
        }
    }

    #[test]
    fn asking_for_the_original_again_is_a_restore() {
        let rec = Record {
            original: vals(&[
                ("AppsUseLightTheme", Some(1)),
                ("SystemUsesLightTheme", Some(1)),
            ]),
            written: vals(&[
                ("AppsUseLightTheme", Some(0)),
                ("SystemUsesLightTheme", Some(0)),
            ]),
        };
        let light = Tweak::DarkMode.action(&json!("light")).unwrap();
        assert_eq!(
            plan(Tweak::DarkMode, &light, &rec.written, Some(&rec)),
            Plan::Restore {
                writes: vec![
                    (APPS_USE_LIGHT_THEME, Some(1)),
                    (SYSTEM_USES_LIGHT_THEME, Some(1))
                ],
                kept: vec![],
            }
        );
    }

    #[test]
    fn restore_puts_back_only_what_is_still_ours() {
        let rec = Record {
            original: vals(&[
                ("AppsUseLightTheme", Some(1)),
                ("SystemUsesLightTheme", None),
            ]),
            written: vals(&[
                ("AppsUseLightTheme", Some(0)),
                ("SystemUsesLightTheme", Some(0)),
            ]),
        };
        // Untouched since: both go back, the absent value is deleted again.
        assert_eq!(
            plan_restore(Tweak::DarkMode, &rec.written, Some(&rec)),
            Plan::Restore {
                writes: vec![
                    (APPS_USE_LIGHT_THEME, Some(1)),
                    (SYSTEM_USES_LIGHT_THEME, None)
                ],
                kept: vec![],
            }
        );
        // The person set the system value to light in Windows Settings since:
        // it stays, the apps value is still ours and goes back.
        let now = vals(&[
            ("AppsUseLightTheme", Some(0)),
            ("SystemUsesLightTheme", Some(1)),
        ]);
        assert_eq!(
            plan_restore(Tweak::DarkMode, &now, Some(&rec)),
            Plan::Restore {
                writes: vec![(APPS_USE_LIGHT_THEME, Some(1))],
                kept: vec!["SystemUsesLightTheme"],
            }
        );
        // Both changed by the person: nothing is written, the record is dropped.
        let now = vals(&[
            ("AppsUseLightTheme", Some(1)),
            ("SystemUsesLightTheme", Some(1)),
        ]);
        assert_eq!(plan_restore(Tweak::DarkMode, &now, Some(&rec)), Plan::Skip);
        // Deleting a value YourMac wrote is a change too.
        let rec = Record {
            original: vals(&[("DisallowShaking", Some(0))]),
            written: vals(&[("DisallowShaking", Some(1))]),
        };
        assert_eq!(
            plan_restore(
                Tweak::AeroShake,
                &vals(&[("DisallowShaking", None)]),
                Some(&rec)
            ),
            Plan::Skip
        );
        // Nothing recorded: nothing to do.
        assert_eq!(
            plan_restore(Tweak::AeroShake, &rec.written, None),
            Plan::Unchanged
        );
    }

    #[test]
    fn a_value_yourmac_did_not_change_is_not_rewritten_on_restore() {
        // Only the apps value was written; the system value was already dark.
        let rec = Record {
            original: vals(&[
                ("AppsUseLightTheme", Some(1)),
                ("SystemUsesLightTheme", Some(0)),
            ]),
            written: vals(&[
                ("AppsUseLightTheme", Some(0)),
                ("SystemUsesLightTheme", Some(0)),
            ]),
        };
        assert_eq!(
            plan_restore(Tweak::DarkMode, &rec.written, Some(&rec)),
            Plan::Restore {
                writes: vec![(APPS_USE_LIGHT_THEME, Some(1))],
                kept: vec![],
            }
        );
    }

    #[test]
    fn status_reads_like_the_settings_app() {
        let now = vals(&[
            ("AppsUseLightTheme", Some(0)),
            ("SystemUsesLightTheme", Some(0)),
            ("EnableSnapAssistFlyout", None),
            ("EnableSnapBar", Some(0)),
            ("DisallowShaking", Some(1)),
            ("DragFullWindows", Some(1)),
            ("ColorPrevalence", None),
            ("EnableTransparency", None),
            ("DynamicScrollbars", Some(0)),
            ("ClientAreaAnimation", Some(1)),
        ]);
        let mut rec = BTreeMap::new();
        rec.insert("darkMode".to_string(), Record::default());
        let s = status_json(&now, &rec);
        let v = &s["values"];
        assert_eq!(v["darkMode"], "dark");
        assert_eq!(v["snapFlyout"], true, "absent means on");
        assert_eq!(v["snapBar"], false);
        assert_eq!(v["aeroShake"], false);
        assert_eq!(v["dragFullWindows"], true);
        assert_eq!(v["accentTitleBars"], false);
        assert_eq!(v["transparency"], true);
        assert_eq!(v["autoHideScrollbars"], false);
        assert_eq!(v["animations"], true);
        assert!(s["recorded"]["darkMode"].is_object());
        assert_eq!(s["raw"]["EnableSnapAssistFlyout"], Value::Null);
        assert_eq!(
            s["readOnly"],
            json!(["transparency", "autoHideScrollbars", "animations"])
        );
        // Mixed and unreadable.
        let mixed = vals(&[
            ("AppsUseLightTheme", Some(1)),
            ("SystemUsesLightTheme", Some(0)),
        ]);
        assert_eq!(Tweak::DarkMode.status_value(&mixed), "mixed");
        assert_eq!(
            Tweak::DragFullWindows.status_value(&Values::new()),
            Value::Null
        );
    }

    #[test]
    fn records_serialise_with_absent_values_as_null() {
        let r = Record {
            original: vals(&[("DisallowShaking", None)]),
            written: vals(&[("DisallowShaking", Some(1))]),
        };
        let text = serde_json::to_string(&r).unwrap();
        assert_eq!(
            text,
            r#"{"original":{"DisallowShaking":null},"written":{"DisallowShaking":1}}"#
        );
        assert_eq!(serde_json::from_str::<Record>(&text).unwrap(), r);
        assert_eq!(
            serde_json::from_str::<Record>("{}").unwrap(),
            Record::default()
        );
    }

    #[test]
    fn broadcasts_and_restart_hints() {
        assert_eq!(Tweak::DarkMode.broadcast(), Some("ImmersiveColorSet"));
        assert_eq!(
            Tweak::AccentTitleBars.broadcast(),
            Some("ImmersiveColorSet")
        );
        assert_eq!(Tweak::SnapFlyout.broadcast(), None);
        assert!(!Tweak::DarkMode.may_need_explorer_restart());
        assert!(!Tweak::DragFullWindows.may_need_explorer_restart());
        assert!(Tweak::SnapFlyout.may_need_explorer_restart());
        assert!(Tweak::AeroShake.may_need_explorer_restart());
    }
}
