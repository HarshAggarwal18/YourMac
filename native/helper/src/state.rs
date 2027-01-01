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
}

impl ShellState {
    pub fn is_dirty(&self) -> bool {
        self.taskbar_hidden || !self.appbars.is_empty()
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
    fn unknown_fields_are_ignored_for_forward_compatibility() {
        let s: ShellState =
            serde_json::from_str(r#"{"helperPid":3,"taskbarHidden":true,"future":1}"#).unwrap();
        assert!(s.taskbar_hidden && s.helper_pid == 3);
    }
}
