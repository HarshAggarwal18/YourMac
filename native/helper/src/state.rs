//! The crash-recovery record. Every system change the helper makes is written
//! here first, so a watchdog or the next start can undo it even after a crash.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ShellState {
    /// The helper that made the changes. A watchdog only restores its own helper's changes.
    pub helper_pid: u32,
    pub taskbar_hidden: bool,
    /// The taskbar's ABM_GETSTATE value before we touched it (1 = auto-hide, 2 = always on top).
    pub taskbar_original_state: Option<u32>,
    /// Keep the taskbar on auto-hide over a sign-out, so YourMac can start without
    /// the taskbar flashing. Only set when YourMac starts at sign-in.
    pub keep_autohide_at_logon: bool,
    /// AppBar windows we registered, as raw HWND values.
    pub appbars: Vec<i64>,
    /// Windows' own minimize/restore animation (ANIMATIONINFO.iMinAnimate) before
    /// YourMac turned it off for its Genie. Set while it is off. The change is
    /// for the session only (never written to the user's profile), but it is
    /// still put back on every exit path.
    pub minimize_animation_original: Option<i32>,
}

impl ShellState {
    pub fn is_dirty(&self) -> bool {
        self.taskbar_hidden
            || !self.appbars.is_empty()
            || self.minimize_animation_original.is_some()
    }
}

pub fn state_path(local_app_data: &Path) -> PathBuf {
    local_app_data.join("YourMac").join("shell-state.json")
}

pub fn load(path: &Path) -> ShellState {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default()
}

/// Writes atomically (temp file + rename) so a crash mid-write never leaves a
/// half-written record that would lose the original taskbar state.
pub fn save(path: &Path, state: &ShellState) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    std::fs::write(
        &tmp,
        serde_json::to_vec_pretty(state).expect("state serialises"),
    )?;
    std::fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(name: &str) -> PathBuf {
        let d =
            std::env::temp_dir().join(format!("yourmac-helper-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn missing_or_corrupt_file_reads_as_clean() {
        let d = temp_dir("missing");
        let p = state_path(&d);
        assert_eq!(load(&p), ShellState::default());
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, "{not json").unwrap();
        assert!(!load(&p).is_dirty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn round_trips_and_reports_dirty() {
        let d = temp_dir("roundtrip");
        let p = state_path(&d);
        let s = ShellState {
            helper_pid: 9,
            taskbar_hidden: true,
            taskbar_original_state: Some(2),
            appbars: vec![0x1234],
            ..Default::default()
        };
        assert!(s.is_dirty());
        save(&p, &s).unwrap();
        assert_eq!(load(&p), s);
        assert!(
            !p.with_extension("json.tmp").exists(),
            "temp file is renamed away"
        );
        let clean = ShellState {
            helper_pid: 9,
            ..Default::default()
        };
        assert!(!clean.is_dirty());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn records_without_the_minimize_animation_field_still_load() {
        // A record written by helper 2.1.0, before the Genie existed.
        let old = r#"{
          "helperPid": 4242,
          "taskbarHidden": true,
          "taskbarOriginalState": 2,
          "keepAutohideAtLogon": false,
          "appbars": [1234]
        }"#;
        let s: ShellState = serde_json::from_str(old).unwrap();
        assert_eq!(s.helper_pid, 4242);
        assert!(s.taskbar_hidden);
        assert_eq!(s.appbars, vec![1234]);
        assert_eq!(s.minimize_animation_original, None);
    }

    #[test]
    fn the_minimize_animation_alone_makes_the_record_dirty() {
        let mut s = ShellState {
            helper_pid: 7,
            minimize_animation_original: Some(1),
            ..Default::default()
        };
        assert!(
            s.is_dirty(),
            "a turned-off animation must be put back after a crash"
        );
        // An original of 0 (animations were already off) still has to be recorded.
        s.minimize_animation_original = Some(0);
        assert!(s.is_dirty());
        s.minimize_animation_original = None;
        assert!(!s.is_dirty());

        let d = temp_dir("animation");
        let p = state_path(&d);
        let s = ShellState {
            minimize_animation_original: Some(1),
            ..Default::default()
        };
        save(&p, &s).unwrap();
        let text = std::fs::read_to_string(&p).unwrap();
        assert!(text.contains("\"minimizeAnimationOriginal\": 1"), "{text}");
        assert_eq!(load(&p), s);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn unknown_fields_are_ignored_for_forward_compatibility() {
        let s: ShellState =
            serde_json::from_str(r#"{"helperPid":3,"taskbarHidden":true,"future":1}"#).unwrap();
        assert!(s.taskbar_hidden && s.helper_pid == 3);
    }
}
