//! Deep theme (Windhawk, opt-in): the platform-independent part.
//!
//! YourMac never ships Windhawk or any mod. When the person asks for it in
//! Settings › Appearance › Deep theme, an elevated one-shot runner
//! (`yourmac-helper.exe --deep-theme <plan.json> --result <result.json>`,
//! win/deep_theme.rs) downloads nothing itself: Electron downloads the pinned
//! Windhawk installer, the runner copies it into an admin-only folder, checks
//! its size, SHA-256 and Authenticode signature, runs it silently, and then
//! drives Windhawk's own command-line tool (windhawk-cli, 2.0 only) to install,
//! configure and enable three mods. Every change is written to a journal
//! before it is made, so "restore" and "uninstall" can undo exactly what
//! YourMac did and nothing else.
//!
//! This module holds what can be tested anywhere: the pinned installer, the
//! preset, the plan and journal formats, windhawk-cli's JSON envelopes, the
//! argument lists passed to it (with the guard that keeps critical system
//! processes out of reach), the restore merge, SHA-256 and the overall state.
//! Sources: windhawk.md sections 1-6 and critique.md (W1, W3-W5, W-M1..W-M8).

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

// ---- the pinned Windhawk release ----------------------------------------------

pub const WINDHAWK_VERSION: &str = "2.0.0-beta.1";
pub const WINDHAWK_URL: &str =
    "https://github.com/ramensoftware/windhawk/releases/download/2.0.0-beta.1/windhawk_setup.exe";
pub const WINDHAWK_SIZE: u64 = 18_638_520;
pub const WINDHAWK_SHA256: &str =
    "c1b437e0a4684966aafa19a61f74994d069f72d602df273d7ebf7b6bc0fce4f4";
/// Silent standard install (the winget manifest's switches). Never /PORTABLE.
pub const WINDHAWK_SETUP_ARGS: [&str; 2] = ["/S", "/STANDARD"];
/// The Authenticode signer: subject CN "Open Source Developer Michael Maltsev",
/// issued by "Certum Code Signing 2021 CA". Matched loosely (windhawk.md 4).
pub const SIGNER_CN_CONTAINS: &str = "Michael Maltsev";
pub const ISSUER_CN_CONTAINS: &str = "Certum";

// ---- the preset (Tier A, windhawk.md section 3) --------------------------------

pub struct ModPreset {
    pub id: &'static str,
    pub version: &'static str,
    pub name: &'static str,
    /// One plain sentence on what it changes, for Settings and the docs.
    pub summary: &'static str,
    /// W1: all three are GPL-3.0. YourMac only passes ids and setting values
    /// to windhawk-cli; Windhawk downloads the mods, YourMac never ships them.
    pub license: &'static str,
    /// `mod settings set <id> key=value ...`, in this order.
    pub settings: &'static [(&'static str, &'static str)],
}

/// Installed in this order, undone in reverse. No mod here runs inside a
/// critical system process (no dwm.exe, no engine.include change), and
/// caption-buttons-customizer is deliberately absent (C1: YourMac's own
/// overlay draws the traffic lights).
pub const PRESET: [ModPreset; 3] = [
    ModPreset {
        id: "windows-11-file-explorer-styler",
        version: "1.7.2",
        name: "Windows 11 File Explorer Styler",
        summary: "File Explorer gets a translucent glass window with a cleaner toolbar, tabs and address bar (theme \u{201c}Translucent Explorer11\u{201d}).",
        license: "GPL-3.0",
        settings: &[("theme", "Translucent Explorer11")],
    },
    ModPreset {
        id: "windows-11-notification-center-styler",
        version: "1.8",
        name: "Windows 11 Notification Center Styler",
        summary: "Notifications, the notification centre and the calendar get a frosted glass look (theme \u{201c}OS26 Tahoe Glass\u{201d}).",
        license: "GPL-3.0",
        settings: &[("theme", "OS26 Tahoe Glass")],
    },
    ModPreset {
        id: "notifications-placement",
        version: "1.3",
        name: "Notifications Placement",
        summary: "Notification pop-ups appear at the top right, under the menu bar, like on a Mac.",
        license: "GPL-3.0",
        // Distances count from the work area, which already excludes the menu
        // bar YourMac reserves, so 0 (adding 24 would count it twice).
        settings: &[
            ("monitor", "1"),
            ("horizontalPlacement", "right"),
            ("horizontalDistanceFromScreenEdge", "0"),
            ("verticalPlacement", "top"),
            ("verticalDistanceFromScreenEdge", "0"),
            ("animationDirection", "fromRight"),
        ],
    },
];

pub fn preset(id: &str) -> Option<&'static ModPreset> {
    PRESET.iter().find(|m| m.id == id)
}

/// The preset as JSON, for deepTheme.status (the Settings pane lists it).
pub fn preset_json() -> Value {
    Value::Array(
        PRESET
            .iter()
            .map(|m| {
                let settings: Map<String, Value> = m
                    .settings
                    .iter()
                    .map(|(k, v)| ((*k).to_owned(), Value::String((*v).to_owned())))
                    .collect();
                json!({ "id": m.id, "version": m.version, "name": m.name, "summary": m.summary, "license": m.license, "settings": settings })
            })
            .collect(),
    )
}

/// The mod whose DWM glyphs would fight YourMac's traffic lights (C1). Never
/// installed by YourMac; reported when the person enabled it themselves.
pub const CAPTION_BUTTONS_CUSTOMIZER: &str = "caption-buttons-customizer";

// ---- the runner's command line and plan ----------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Action {
    Apply,
    Restore,
    Uninstall,
}

impl Action {
    pub fn parse(s: &str) -> Option<Action> {
        match s {
            "apply" => Some(Action::Apply),
            "restore" => Some(Action::Restore),
            "uninstall" => Some(Action::Uninstall),
            _ => None,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Action::Apply => "apply",
            Action::Restore => "restore",
            Action::Uninstall => "uninstall",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RunnerArgs {
    pub plan: String,
    pub result: String,
}

/// `--deep-theme <plan.json> --result <result.json>` (args[0] is the program).
pub fn parse_runner_args(args: &[String]) -> Result<RunnerArgs, String> {
    match args {
        [_, flag, plan, r, result] if flag == "--deep-theme" && r == "--result" => {
            if plan.is_empty() || result.is_empty() {
                return Err("empty path".into());
            }
            Ok(RunnerArgs {
                plan: plan.clone(),
                result: result.clone(),
            })
        }
        _ => Err("usage: yourmac-helper --deep-theme <plan.json> --result <result.json>".into()),
    }
}

/// What the non-elevated helper (or CI) asks the runner to do. Untrusted: the
/// file sits in a folder the person's programs can write, so every field is
/// checked, and the installer it names is verified after it is copied.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Plan {
    pub action: Action,
    pub installer: Option<String>,
    /// Echoed in the result, so a stale result file is never taken for this run.
    pub nonce: String,
}

pub fn parse_plan(text: &str) -> Result<Plan, String> {
    let v: Value = serde_json::from_str(text.trim_start_matches('\u{feff}'))
        .map_err(|e| format!("the plan is not JSON: {e}"))?;
    if v.get("schema").and_then(Value::as_u64) != Some(1) {
        return Err("the plan has an unknown schema".into());
    }
    let action = v
        .get("action")
        .and_then(Value::as_str)
        .and_then(Action::parse)
        .ok_or("the plan's action must be apply, restore or uninstall")?;
    let installer = match v.get("installer") {
        None | Some(Value::Null) => None,
        Some(Value::String(p)) => {
            if !is_absolute_windows_exe(p) {
                return Err("the installer must be an absolute path to an .exe file".into());
            }
            Some(p.clone())
        }
        Some(_) => return Err("the installer must be a path".into()),
    };
    if installer.is_some() && action != Action::Apply {
        return Err("only apply takes an installer".into());
    }
    let nonce = v.get("nonce").and_then(Value::as_str).unwrap_or("");
    if nonce.len() > 64
        || !nonce
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("the plan's nonce is invalid".into());
    }
    Ok(Plan {
        action,
        installer,
        nonce: nonce.to_owned(),
    })
}

pub fn plan_json(action: Action, installer: Option<&str>, nonce: &str) -> Value {
    json!({ "schema": 1, "action": action.name(), "installer": installer, "nonce": nonce })
}

/// `C:\...\name.exe`, no control characters, no quotes, a sane length.
pub fn is_absolute_windows_exe(p: &str) -> bool {
    let b = p.as_bytes();
    p.len() < 1024
        && b.len() > 7
        && b[0].is_ascii_alphabetic()
        && b[1] == b':'
        && b[2] == b'\\'
        && !p.chars().any(|c| c.is_control() || c == '"')
        && !p.split('\\').any(|seg| seg == "..")
        && p.to_ascii_lowercase().ends_with(".exe")
}

/// The result file must be a plain `*.json` name directly inside the runner's
/// admin-only folder: an elevated process never writes where a normal one can
/// plant a link.
pub fn result_path_ok(result: &str, dir: &str) -> bool {
    let (parent, name) = match result.rfind('\\') {
        Some(i) => (&result[..i], &result[i + 1..]),
        None => return false,
    };
    let norm = |s: &str| s.trim_end_matches('\\').to_ascii_lowercase();
    norm(parent) == norm(dir)
        && name.len() <= 80
        && name.to_ascii_lowercase().ends_with(".json")
        && !name.eq_ignore_ascii_case("journal.json")
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
        && !name.starts_with('.')
}

// ---- the journal ----------------------------------------------------------------

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct WindhawkRecord {
    /// Windhawk was there before YourMac's first apply.
    pub pre_installed: bool,
    pub version_before: Option<String>,
    pub install_dir: Option<String>,
    /// YourMac ran the installer (set before it runs). Only then does
    /// "uninstall" remove Windhawk again.
    pub installed_by_your_mac: bool,
    pub setup_sha256: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModAction {
    /// YourMac installed it: restore removes it.
    #[default]
    Installed,
    /// It was there already: restore puts its settings and on/off back.
    Modified,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModRecord {
    pub id: String,
    pub pre_existing: bool,
    pub action: ModAction,
    pub version_before: Option<String>,
    pub enabled_before: Option<bool>,
    pub settings_before: Option<Map<String, Value>>,
    pub config_before: Option<Value>,
    pub user_scope_before: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Step {
    pub at: u64,
    pub what: String,
    pub ok: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Journal {
    pub schema: u32,
    pub created_at: u64,
    pub windhawk: WindhawkRecord,
    /// `app settings get` before the first apply (the engine settings).
    /// Tier A changes none of them; kept so a later tier can be undone too.
    pub app_settings_before: Option<Value>,
    pub mods: Vec<ModRecord>,
    /// Set when an apply ran to its end.
    pub applied: bool,
    pub steps: Vec<Step>,
}

impl Default for Journal {
    fn default() -> Self {
        Journal {
            schema: 1,
            created_at: 0,
            windhawk: WindhawkRecord::default(),
            app_settings_before: None,
            mods: Vec::new(),
            applied: false,
            steps: Vec::new(),
        }
    }
}

const MAX_STEPS: usize = 400;

impl Journal {
    pub fn parse(text: &str) -> Result<Journal, String> {
        let j: Journal = serde_json::from_str(text.trim_start_matches('\u{feff}'))
            .map_err(|e| format!("the journal is not readable: {e}"))?;
        if j.schema != 1 {
            return Err(format!("the journal has schema {}", j.schema));
        }
        Ok(j)
    }

    pub fn to_text(&self) -> String {
        serde_json::to_string_pretty(self).expect("journal serialises")
    }

    pub fn record(&self, id: &str) -> Option<&ModRecord> {
        self.mods.iter().find(|m| m.id == id)
    }

    pub fn step(&mut self, at: u64, what: impl Into<String>, ok: Option<bool>) {
        self.steps.push(Step {
            at,
            what: what.into(),
            ok,
        });
        if self.steps.len() > MAX_STEPS {
            let drop = self.steps.len() - MAX_STEPS;
            self.steps.drain(..drop);
        }
    }

    /// The journal still means something: mods to undo, or a Windhawk YourMac
    /// installed (uninstall removes it, and so does YourMac's uninstaller).
    pub fn worth_keeping(&self) -> bool {
        !self.mods.is_empty() || self.windhawk.installed_by_your_mac
    }
}

// ---- windhawk-cli: argument lists and JSON envelopes --------------------------

/// One windhawk-cli invocation, always with `--json`, always an argv array
/// (never a shell). Built only through these constructors, each checked by
/// [`guard`].
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliArgs(pub Vec<String>);

impl CliArgs {
    fn of(parts: &[&str]) -> CliArgs {
        let mut v: Vec<String> = parts.iter().map(|s| (*s).to_owned()).collect();
        v.push("--json".into());
        let a = CliArgs(v);
        guard(&a).expect("argument lists built here are allowed");
        a
    }
    pub fn mod_list() -> CliArgs {
        CliArgs::of(&["mod", "list"])
    }
    pub fn mod_install(id: &str, version: &str) -> CliArgs {
        CliArgs::of(&["mod", "install", id, version, "--disabled"])
    }
    pub fn mod_enable(id: &str) -> CliArgs {
        CliArgs::of(&["mod", "enable", id])
    }
    pub fn mod_disable(id: &str) -> CliArgs {
        CliArgs::of(&["mod", "disable", id])
    }
    pub fn mod_remove(id: &str) -> CliArgs {
        CliArgs::of(&["mod", "remove", id, "--yes"])
    }
    pub fn settings_get(id: &str) -> CliArgs {
        CliArgs::of(&["mod", "settings", "get", id])
    }
    pub fn settings_defaults(id: &str) -> CliArgs {
        CliArgs::of(&["mod", "settings", "defaults", id])
    }
    pub fn settings_set(id: &str, pairs: &[(&str, &str)]) -> CliArgs {
        let kv: Vec<String> = pairs.iter().map(|(k, v)| format!("{k}={v}")).collect();
        let mut parts = vec!["mod", "settings", "set", id];
        parts.extend(kv.iter().map(String::as_str));
        CliArgs::of(&parts)
    }
    pub fn settings_write(id: &str, path: &str, dry_run: bool) -> CliArgs {
        if dry_run {
            CliArgs::of(&["mod", "settings", "write", id, path, "--dry-run"])
        } else {
            CliArgs::of(&["mod", "settings", "write", id, path])
        }
    }
    pub fn config_get(id: &str) -> CliArgs {
        CliArgs::of(&["mod", "config", "get", id])
    }
    pub fn app_settings_get() -> CliArgs {
        CliArgs::of(&["app", "settings", "get"])
    }
    pub fn words(&self) -> String {
        self.0.join(" ")
    }
}

/// W3: YourMac never lets a mod into critical system processes. Refused:
/// `mod config set <id> patternsMatchCriticalSystemProcesses ...` (any value)
/// and `app settings set engine.injectIntoCriticalProcesses <true>`.
pub fn guard(a: &CliArgs) -> Result<(), String> {
    let w: Vec<&str> = a.0.iter().map(String::as_str).collect();
    let has = |seq: &[&str]| w.windows(seq.len()).any(|x| x == seq);
    if has(&["config", "set"])
        && w.iter()
            .any(|s| s.eq_ignore_ascii_case("patternsMatchCriticalSystemProcesses"))
    {
        return Err("YourMac never lets a mod match critical system processes".into());
    }
    if has(&["settings", "set"])
        && w.iter()
            .any(|s| s.eq_ignore_ascii_case("engine.injectIntoCriticalProcesses"))
    {
        let turns_on = w.iter().any(|s| {
            let s = s.to_ascii_lowercase();
            s == "true" || s == "1"
        });
        if turns_on {
            return Err("YourMac never turns on injection into critical processes".into());
        }
    }
    Ok(())
}

/// A failed windhawk-cli call, from its `--json` failure envelope
/// (`{schemaVersion, success:false, error:{code, message, details?}}`).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CliError {
    pub code: String,
    pub message: String,
    /// W4: access denied arrives as error.details.osError == 5 in JSON mode
    /// (the "run as administrator" hint is text mode only).
    pub os_error: Option<i64>,
    pub exit_code: i32,
}

impl CliError {
    pub fn access_denied(&self) -> bool {
        self.os_error == Some(5)
    }
    pub fn plain(&self) -> String {
        let what = match self.code.as_str() {
            "MOD_NOT_IN_REPO" => "this version of the mod is no longer in Windhawk's catalog",
            "REPO_UNREACHABLE" => {
                "Windhawk's mod catalog could not be reached (check the internet connection)"
            }
            "COMPILE_FAILED" => "Windhawk could not build the mod",
            "MOD_NOT_INSTALLED" => "the mod is not installed",
            "MOD_NUKED" => "Windhawk's catalog has withdrawn this mod",
            "UPDATE_IN_PROGRESS" => "Windhawk is updating; try again in a minute",
            "ENV_INVALID" => "Windhawk's installation looks incomplete",
            _ if self.access_denied() => {
                "Windows refused the change (administrator permission is needed)"
            }
            _ => "",
        };
        if what.is_empty() {
            self.message.clone()
        } else {
            format!("{what} ({})", self.message)
        }
    }
}

/// The envelope windhawk-cli prints on stdout with `--json`. Returns `data`.
pub fn parse_envelope(stdout: &str, exit_code: i32) -> Result<Value, CliError> {
    let text = stdout.trim().trim_start_matches('\u{feff}');
    let parsed: Option<Value> = serde_json::from_str(text).ok().or_else(|| {
        // Anything else on stdout: the envelope is the last JSON line.
        text.lines()
            .rev()
            .find_map(|l| serde_json::from_str::<Value>(l.trim()).ok())
            .filter(Value::is_object)
    });
    let Some(v) = parsed else {
        return Err(CliError {
            code: "NO_JSON".into(),
            message: format!(
                "windhawk-cli printed no JSON (exit code {exit_code}): {}",
                text.chars().take(300).collect::<String>()
            ),
            os_error: None,
            exit_code,
        });
    };
    if v.get("success").and_then(Value::as_bool) == Some(true) {
        return Ok(v.get("data").cloned().unwrap_or(Value::Null));
    }
    let e = v.get("error").cloned().unwrap_or(Value::Null);
    Err(CliError {
        code: e
            .get("code")
            .and_then(Value::as_str)
            .unwrap_or("UNKNOWN")
            .to_owned(),
        message: e
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("windhawk-cli failed")
            .to_owned(),
        os_error: e
            .get("details")
            .and_then(|d| d.get("osError"))
            .and_then(Value::as_i64),
        exit_code,
    })
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ModRow {
    pub id: String,
    pub version: String,
    pub enabled: bool,
    /// config.userScope: "none", "inactive" or "active" (W-M4).
    pub user_scope: String,
}

impl ModRow {
    pub fn json(&self) -> Value {
        json!({ "id": self.id, "enabled": self.enabled, "version": self.version, "userScope": self.user_scope })
    }
}

/// W5: `mod list --json` puts its rows under data.mods.
pub fn parse_mod_list(data: &Value) -> Vec<ModRow> {
    data.get("mods")
        .and_then(Value::as_array)
        .map(|rows| {
            rows.iter()
                .filter_map(|r| {
                    Some(ModRow {
                        id: r.get("id")?.as_str()?.to_owned(),
                        version: r
                            .get("version")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_owned(),
                        enabled: r.get("enabled").and_then(Value::as_bool).unwrap_or(false),
                        user_scope: r
                            .get("config")
                            .and_then(|c| c.get("userScope"))
                            .and_then(Value::as_str)
                            .unwrap_or("none")
                            .to_owned(),
                    })
                })
                .collect()
        })
        .unwrap_or_default()
}

/// `mod settings get|defaults --json`: `{id, settings: {flat key: value}}`.
pub fn settings_of(data: &Value) -> Map<String, Value> {
    data.get("settings")
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default()
}

/// A stored setting as the text `mod settings set` takes (ints are stored as
/// numbers, booleans as 1/0).
pub fn setting_text(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => (if *b { "1" } else { "0" }).to_owned(),
        Value::Null => String::new(),
        other => other.to_string(),
    }
}

/// The preset keys whose stored value differs from what the preset set.
pub fn settings_mismatches(want: &[(&str, &str)], have: &Map<String, Value>) -> Vec<String> {
    want.iter()
        .filter(|(k, v)| have.get(*k).map(setting_text).as_deref() != Some(*v))
        .map(|(k, v)| {
            let got = have
                .get(*k)
                .map(setting_text)
                .unwrap_or_else(|| "(missing)".into());
            format!("{k}: wanted {v}, found {got}")
        })
        .collect()
}

/// `a.b[3].c[0]` -> `a.b[].c[]`: the declared shape of a flat key.
fn shape(key: &str) -> String {
    let mut out = String::with_capacity(key.len());
    let mut in_index = false;
    for c in key.chars() {
        match c {
            '[' => {
                in_index = true;
                out.push('[');
            }
            ']' => {
                in_index = false;
                out.push(']');
            }
            _ if in_index => {}
            _ => out.push(c),
        }
    }
    out
}

/// The array a flat key belongs to (`controlStyles[0].target` -> `controlStyles`), if any.
fn array_root(key: &str) -> Option<&str> {
    key.find('[').map(|i| &key[..i])
}

/// W-M7: `mod settings write` needs every declared setting and gap-free
/// arrays, so a snapshot taken before a mod update may no longer validate.
/// Builds what to write: the person's old values where the mod still
/// declares them, the mod's current defaults for anything new, and an array
/// either wholly from the snapshot or wholly from the defaults. An old key
/// the mod no longer declares is kept only if the store still holds it
/// unchanged (windhawk-cli accepts exactly that).
pub fn merge_for_restore(
    before: &Map<String, Value>,
    defaults: &Map<String, Value>,
    current: &Map<String, Value>,
) -> Map<String, Value> {
    let declared: BTreeSet<String> = defaults
        .keys()
        .chain(current.keys())
        .map(|k| shape(k))
        .collect();
    let before_arrays: BTreeSet<&str> = before.keys().filter_map(|k| array_root(k)).collect();
    let mut out = Map::new();
    for (k, v) in defaults {
        let from_before = match array_root(k) {
            Some(root) => before_arrays.contains(root),
            None => before.contains_key(k),
        };
        if !from_before {
            out.insert(k.clone(), v.clone());
        }
    }
    for (k, v) in before {
        let keep = declared.contains(&shape(k)) || current.get(k) == Some(v);
        if keep {
            out.insert(k.clone(), v.clone());
        }
    }
    out
}

// ---- detection and overall state ----------------------------------------------

/// What win/deep_theme.rs found on this PC (windhawk.md 1.4).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Detected {
    pub installed: bool,
    pub version: Option<String>,
    pub install_dir: Option<String>,
    /// `<instdir>\windhawk-cli.exe` exists (2.0 only).
    pub cli: bool,
    /// windhawk.ini [Storage] Portable=1: Deep theme does not touch it.
    pub portable: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    None,
    Applied,
    Partial,
    Existing17,
    Error,
}

impl State {
    pub fn name(self) -> &'static str {
        match self {
            State::None => "none",
            State::Applied => "applied",
            State::Partial => "partial",
            State::Existing17 => "existing-1.7",
            State::Error => "error",
        }
    }
}

/// The state line of Settings. `mods` is None when the CLI could not be asked.
pub fn overall_state(
    d: &Detected,
    journal: Option<&Journal>,
    mods: Option<&[ModRow]>,
) -> (State, Option<String>) {
    let has_mods_recorded = journal.is_some_and(|j| !j.mods.is_empty());
    if !d.installed {
        return if has_mods_recorded {
            (
                State::Partial,
                Some("Windhawk is gone but YourMac's record still lists its mods; Remove Deep theme clears it.".into()),
            )
        } else {
            (State::None, None)
        };
    }
    if d.portable {
        return (
            State::Error,
            Some("This is a portable copy of Windhawk; Deep theme only works with an installed Windhawk.".into()),
        );
    }
    if !d.cli {
        if has_mods_recorded {
            return (
                State::Error,
                Some("Windhawk no longer has its command-line tool, so YourMac cannot check its mods.".into()),
            );
        }
        return (
            State::Existing17,
            Some(format!(
                "Windhawk {} is installed. YourMac changes nothing in it; you can add the recommended mods yourself.",
                d.version.as_deref().unwrap_or("1.7")
            )),
        );
    }
    let Some(mods) = mods else {
        return (
            State::Error,
            Some("Windhawk's command-line tool did not answer.".into()),
        );
    };
    let Some(j) = journal.filter(|j| !j.mods.is_empty()) else {
        return (State::None, None);
    };
    let missing: Vec<&str> = PRESET
        .iter()
        .filter(|p| !mods.iter().any(|m| m.id == p.id && m.enabled))
        .map(|p| p.name)
        .collect();
    if j.applied && missing.is_empty() {
        (State::Applied, None)
    } else if missing.is_empty() {
        (
            State::Partial,
            Some("The last change did not finish.".into()),
        )
    } else {
        (
            State::Partial,
            Some(format!("Not on: {}.", missing.join(", "))),
        )
    }
}

/// W-M4: a preset mod with its own per-account configuration switched on.
/// While it is active every read and write goes to it, so YourMac stops.
pub fn account_config_active(mods: &[ModRow]) -> Vec<String> {
    mods.iter()
        .filter(|m| preset(&m.id).is_some() && m.user_scope == "active")
        .map(|m| m.id.clone())
        .collect()
}

pub fn caption_buttons_customizer_on(mods: &[ModRow]) -> bool {
    mods.iter()
        .any(|m| m.id == CAPTION_BUTTONS_CUSTOMIZER && m.enabled)
}

/// `windhawk-cli --version` prints "windhawk-cli 2.0.0-beta.1": the last word.
pub fn version_from_cli_output(s: &str) -> Option<String> {
    let w = s.split_whitespace().last()?;
    w.chars()
        .next()
        .filter(char::is_ascii_digit)
        .map(|_| w.to_owned())
}

/// A value from an .ini text (case-insensitive section and key).
pub fn ini_value(text: &str, section: &str, key: &str) -> Option<String> {
    let mut in_section = false;
    for line in text.lines() {
        let line = line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_section = line[1..line.len() - 1].trim().eq_ignore_ascii_case(section);
            continue;
        }
        if !in_section || line.starts_with(';') {
            continue;
        }
        if let Some((k, v)) = line.split_once('=') {
            if k.trim().eq_ignore_ascii_case(key) {
                return Some(v.trim().to_owned());
            }
        }
    }
    None
}

/// An .ini file's text: UTF-16 LE (with BOM) or UTF-8/ANSI.
pub fn decode_text(bytes: &[u8]) -> String {
    if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE {
        let units: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| u16::from_le_bytes(*c))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes)).into_owned()
    }
}

/// `"C:\Program Files\Windhawk\uninstall.exe"` -> `C:\Program Files\Windhawk`.
pub fn dir_of_command(cmd: &str) -> Option<String> {
    let cmd = cmd.trim();
    let exe = if let Some(rest) = cmd.strip_prefix('"') {
        &rest[..rest.find('"')?]
    } else {
        let lower = cmd.to_ascii_lowercase();
        &cmd[..lower.find(".exe").map(|i| i + 4).unwrap_or(cmd.len())]
    };
    let i = exe.rfind('\\')?;
    Some(exe[..i].to_owned()).filter(|d| !d.is_empty())
}

// ---- results ---------------------------------------------------------------------

/// What one mod ended up as, for the result file and CI.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct ModOutcome {
    pub id: String,
    pub ok: bool,
    pub did: Vec<String>,
    pub error: Option<String>,
}

impl ModOutcome {
    pub fn new(id: &str) -> ModOutcome {
        ModOutcome {
            id: id.to_owned(),
            ..Default::default()
        }
    }
    pub fn json(&self) -> Value {
        json!({ "id": self.id, "ok": self.ok, "did": self.did, "error": self.error })
    }
}

pub fn outcomes_json(o: &[ModOutcome]) -> Value {
    Value::Array(o.iter().map(ModOutcome::json).collect())
}

/// The mod ids of a journal, newest first: the order restore undoes them in.
pub fn restore_order(j: &Journal) -> Vec<String> {
    j.mods.iter().rev().map(|m| m.id.clone()).collect()
}

// ---- SHA-256 (FIPS 180-4) ------------------------------------------------------

pub struct Sha256 {
    h: [u32; 8],
    buf: [u8; 64],
    len: usize,
    total: u64,
}

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

impl Default for Sha256 {
    fn default() -> Self {
        Sha256 {
            h: [
                0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
                0x5be0cd19,
            ],
            buf: [0; 64],
            len: 0,
            total: 0,
        }
    }
}

impl Sha256 {
    fn block(&mut self, b: &[u8; 64]) {
        let mut w = [0u32; 64];
        for (i, c) in b.as_chunks::<4>().0.iter().enumerate() {
            w[i] = u32::from_be_bytes(*c);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b_, mut c, mut d, mut e, mut f, mut g, mut h] = self.h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let t1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b_) ^ (a & c) ^ (b_ & c);
            let t2 = s0.wrapping_add(maj);
            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b_;
            b_ = a;
            a = t1.wrapping_add(t2);
        }
        for (x, y) in self.h.iter_mut().zip([a, b_, c, d, e, f, g, h]) {
            *x = x.wrapping_add(y);
        }
    }

    pub fn update(&mut self, mut data: &[u8]) {
        self.total += data.len() as u64;
        if self.len > 0 {
            let n = (64 - self.len).min(data.len());
            self.buf[self.len..self.len + n].copy_from_slice(&data[..n]);
            self.len += n;
            data = &data[n..];
            if self.len < 64 {
                return; // all of it went into the partial block
            }
            let b = self.buf;
            self.block(&b);
            self.len = 0;
        }
        while data.len() >= 64 {
            let mut b = [0u8; 64];
            b.copy_from_slice(&data[..64]);
            self.block(&b);
            data = &data[64..];
        }
        self.buf[..data.len()].copy_from_slice(data);
        self.len = data.len();
    }

    pub fn hex(mut self) -> String {
        let bits = self.total.wrapping_mul(8);
        let mut pad = vec![0x80u8];
        let rem = (self.total as usize + 1) % 64;
        let zeros = if rem <= 56 { 56 - rem } else { 120 - rem };
        pad.extend(std::iter::repeat_n(0u8, zeros));
        pad.extend(bits.to_be_bytes());
        let total = self.total;
        self.update(&pad);
        self.total = total;
        self.h.iter().map(|x| format!("{x:08x}")).collect()
    }
}

#[cfg(test)]
pub fn sha256_hex(data: &[u8]) -> String {
    let mut s = Sha256::default();
    s.update(data);
    s.hex()
}

pub fn now_unix() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(v: &[&str]) -> Vec<String> {
        v.iter().map(|x| (*x).to_owned()).collect()
    }

    #[test]
    fn sha256_matches_fips_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            sha256_hex(b"abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"),
            "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1"
        );
        // A million 'a's, fed in uneven pieces so the buffering is exercised.
        let mut h = Sha256::default();
        let chunk = [b'a'; 997];
        let mut left = 1_000_000usize;
        while left > 0 {
            let n = left.min(chunk.len());
            h.update(&chunk[..n]);
            left -= n;
        }
        assert_eq!(
            h.hex(),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
        // Every length around a block boundary agrees with one-shot hashing.
        let data: Vec<u8> = (0..200u32).map(|i| (i * 7 + 3) as u8).collect();
        for n in 50..140 {
            let mut a = Sha256::default();
            a.update(&data[..n / 3]);
            a.update(&data[n / 3..n]);
            assert_eq!(a.hex(), sha256_hex(&data[..n]), "length {n}");
        }
    }

    #[test]
    fn pinned_release_is_the_one_in_the_spec() {
        assert_eq!(WINDHAWK_SHA256.len(), 64);
        assert!(WINDHAWK_SHA256
            .chars()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()));
        assert!(WINDHAWK_URL.starts_with(
            "https://github.com/ramensoftware/windhawk/releases/download/2.0.0-beta.1/"
        ));
        assert_eq!(WINDHAWK_SIZE, 18_638_520);
        assert_eq!(WINDHAWK_SETUP_ARGS, ["/S", "/STANDARD"]);
        assert!(!WINDHAWK_SETUP_ARGS
            .iter()
            .any(|a| a.eq_ignore_ascii_case("/PORTABLE")));
    }

    #[test]
    fn preset_is_tier_a_only() {
        let ids: Vec<&str> = PRESET.iter().map(|m| m.id).collect();
        assert_eq!(
            ids,
            [
                "windows-11-file-explorer-styler",
                "windows-11-notification-center-styler",
                "notifications-placement"
            ]
        );
        // C1: never the caption-buttons customizer; no dwm.exe mods, no
        // change-more-fonts (W-M6: it needs a font the person installed).
        for bad in [
            CAPTION_BUTTONS_CUSTOMIZER,
            "custom-corner-radius",
            "native-shadow-tuner",
            "change-more-fonts",
            "icon-resource-redirect",
            "translucent-windows",
        ] {
            assert!(preset(bad).is_none(), "{bad} must not be in the preset");
        }
        // W1: all three are GPL-3.0.
        assert!(PRESET.iter().all(|m| m.license == "GPL-3.0"));
        let np = preset("notifications-placement").unwrap();
        assert!(
            np.settings
                .contains(&("verticalDistanceFromScreenEdge", "0")),
            "the work area already leaves out the menu bar"
        );
        assert!(np.settings.contains(&("verticalPlacement", "top")));
        assert_eq!(
            preset("windows-11-file-explorer-styler").unwrap().settings,
            &[("theme", "Translucent Explorer11")]
        );
        assert_eq!(
            preset("windows-11-notification-center-styler")
                .unwrap()
                .settings,
            &[("theme", "OS26 Tahoe Glass")]
        );
        let pj = preset_json();
        assert_eq!(pj.as_array().unwrap().len(), 3);
        assert_eq!(pj[2]["settings"]["animationDirection"], "fromRight");
    }

    #[test]
    fn runner_arguments() {
        let a = parse_runner_args(&s(&[
            "x.exe",
            "--deep-theme",
            "C:\\p.json",
            "--result",
            "C:\\r.json",
        ]))
        .unwrap();
        assert_eq!(a.plan, "C:\\p.json");
        assert_eq!(a.result, "C:\\r.json");
        assert!(parse_runner_args(&s(&["x.exe", "--deep-theme", "C:\\p.json"])).is_err());
        assert!(
            parse_runner_args(&s(&["x.exe", "--deep-theme", "C:\\p.json", "--out", "r"])).is_err()
        );
        assert!(parse_runner_args(&s(&["x.exe", "--deep-theme", "", "--result", "r"])).is_err());
        assert!(parse_runner_args(&s(&[
            "x.exe",
            "--deep-theme",
            "a",
            "--result",
            "b",
            "extra"
        ]))
        .is_err());
    }

    #[test]
    fn plans_are_checked() {
        let p = parse_plan(r#"{"schema":1,"action":"apply","installer":"C:\\Users\\me\\AppData\\Local\\Temp\\yourmac-windhawk-1.exe","nonce":"a1-b2"}"#).unwrap();
        assert_eq!(p.action, Action::Apply);
        assert_eq!(p.nonce, "a1-b2");
        assert!(p.installer.unwrap().ends_with("yourmac-windhawk-1.exe"));
        let r = parse_plan("\u{feff}{\"schema\":1,\"action\":\"restore\"}").unwrap();
        assert_eq!(
            (r.action, r.installer, r.nonce.as_str()),
            (Action::Restore, None, "")
        );
        assert_eq!(
            parse_plan(r#"{"schema":1,"action":"uninstall","installer":null}"#)
                .unwrap()
                .action,
            Action::Uninstall
        );
        for bad in [
            r#"{"schema":2,"action":"apply"}"#,
            r#"{"schema":1,"action":"format-c"}"#,
            r#"{"schema":1,"action":"apply","installer":"setup.exe"}"#,
            r#"{"schema":1,"action":"apply","installer":"C:\\x\\..\\..\\Windows\\a.exe"}"#,
            r#"{"schema":1,"action":"apply","installer":"C:\\x\\setup.msi"}"#,
            r#"{"schema":1,"action":"apply","installer":"C:\\x\\a\".exe"}"#,
            r#"{"schema":1,"action":"apply","installer":5}"#,
            r#"{"schema":1,"action":"restore","installer":"C:\\x\\setup.exe"}"#,
            r#"{"schema":1,"action":"apply","nonce":"a b"}"#,
            "not json",
        ] {
            assert!(parse_plan(bad).is_err(), "{bad}");
        }
        let v = plan_json(Action::Apply, Some("C:\\t\\w.exe"), "n1");
        assert_eq!(
            parse_plan(&v.to_string()).unwrap().installer.as_deref(),
            Some("C:\\t\\w.exe")
        );
    }

    #[test]
    fn result_file_stays_in_the_admin_folder() {
        let dir = r"C:\ProgramData\YourMac\deep-theme";
        assert!(result_path_ok(
            r"C:\ProgramData\YourMac\deep-theme\result.json",
            dir
        ));
        assert!(result_path_ok(
            r"c:\programdata\yourmac\DEEP-THEME\ci-apply.json",
            dir
        ));
        assert!(!result_path_ok(
            r"C:\ProgramData\YourMac\deep-theme\journal.json",
            dir
        ));
        assert!(!result_path_ok(
            r"C:\ProgramData\YourMac\deep-theme\JOURNAL.Json",
            dir
        ));
        assert!(!result_path_ok(
            r"C:\Users\me\AppData\Local\Temp\result.json",
            dir
        ));
        assert!(!result_path_ok(
            r"C:\ProgramData\YourMac\deep-theme\sub\result.json",
            dir
        ));
        assert!(!result_path_ok(
            r"C:\ProgramData\YourMac\deep-theme\result.txt",
            dir
        ));
        assert!(!result_path_ok(
            r"C:\ProgramData\YourMac\deep-theme\..json",
            dir
        ));
        assert!(!result_path_ok("result.json", dir));
    }

    #[test]
    fn argument_lists_are_argv_with_json() {
        assert_eq!(CliArgs::mod_list().0, s(&["mod", "list", "--json"]));
        assert_eq!(
            CliArgs::mod_install("notifications-placement", "1.3").0,
            s(&[
                "mod",
                "install",
                "notifications-placement",
                "1.3",
                "--disabled",
                "--json"
            ])
        );
        assert_eq!(
            CliArgs::mod_remove("x").0,
            s(&["mod", "remove", "x", "--yes", "--json"])
        );
        // A value with spaces stays one argv element: no shell, no quoting.
        let set = CliArgs::settings_set(
            "windows-11-file-explorer-styler",
            &[("theme", "Translucent Explorer11")],
        );
        assert_eq!(
            set.0,
            s(&[
                "mod",
                "settings",
                "set",
                "windows-11-file-explorer-styler",
                "theme=Translucent Explorer11",
                "--json"
            ])
        );
        assert_eq!(
            CliArgs::settings_write("x", "C:\\d\\x.json", true).0,
            s(&[
                "mod",
                "settings",
                "write",
                "x",
                "C:\\d\\x.json",
                "--dry-run",
                "--json"
            ])
        );
        assert_eq!(CliArgs::settings_write("x", "p", false).0.len(), 6);
        assert_eq!(
            CliArgs::app_settings_get().words(),
            "app settings get --json"
        );
        for a in [
            CliArgs::mod_enable("x"),
            CliArgs::mod_disable("x"),
            CliArgs::settings_get("x"),
            CliArgs::settings_defaults("x"),
            CliArgs::config_get("x"),
        ] {
            assert_eq!(a.0.last().unwrap(), "--json");
        }
    }

    #[test]
    fn critical_processes_stay_out_of_reach() {
        // W3
        let bad = [
            s(&[
                "mod",
                "config",
                "set",
                "x",
                "patternsMatchCriticalSystemProcesses",
                "true",
                "--json",
            ]),
            s(&[
                "mod",
                "config",
                "set",
                "x",
                "patternsmatchcriticalsystemprocesses",
                "0",
                "--json",
            ]),
            s(&[
                "app",
                "settings",
                "set",
                "engine.injectIntoCriticalProcesses",
                "true",
                "--confirm-app-restart",
                "--json",
            ]),
            s(&[
                "app",
                "settings",
                "set",
                "engine.injectIntoCriticalProcesses",
                "1",
                "--json",
            ]),
        ];
        for b in bad {
            assert!(guard(&CliArgs(b.clone())).is_err(), "{b:?}");
        }
        assert!(guard(&CliArgs(s(&[
            "app",
            "settings",
            "set",
            "engine.injectIntoCriticalProcesses",
            "false",
            "--json"
        ])))
        .is_ok());
        assert!(guard(&CliArgs(s(&["mod", "config", "get", "x", "--json"]))).is_ok());
        assert!(guard(&CliArgs(s(&[
            "mod",
            "config",
            "set",
            "change-more-fonts",
            "excludeCustom",
            "dwm.exe",
            "--json"
        ])))
        .is_ok());
    }

    #[test]
    fn envelopes_and_access_denied() {
        let ok = parse_envelope(
            r#"{"schemaVersion":1,"success":true,"data":{"mods":[]}}"#,
            0,
        )
        .unwrap();
        assert_eq!(ok, json!({"mods": []}));
        // Progress text before the envelope.
        let ok2 = parse_envelope(
            "compiling...\n{\"schemaVersion\":1,\"success\":true,\"data\":{\"id\":\"x\"}}\n",
            0,
        )
        .unwrap();
        assert_eq!(ok2["id"], "x");
        // W4: osError 5 in details means access denied.
        let e = parse_envelope(
            r#"{"schemaVersion":1,"success":false,"error":{"code":"REGISTRY_FAILED","message":"remove_tree failed","details":{"key":"SOFTWARE\\Windhawk","osError":5}}}"#,
            12,
        )
        .unwrap_err();
        assert_eq!(e.code, "REGISTRY_FAILED");
        assert!(e.access_denied());
        assert_eq!(e.exit_code, 12);
        assert!(e.plain().contains("administrator"));
        let e2 = parse_envelope(r#"{"schemaVersion":1,"success":false,"error":{"code":"MOD_NOT_IN_REPO","message":"nope"}}"#, 5).unwrap_err();
        assert!(!e2.access_denied());
        assert!(e2.plain().contains("catalog"));
        assert_eq!(e2.exit_code, 5);
        let e3 = parse_envelope("Error: something", 1).unwrap_err();
        assert_eq!(e3.code, "NO_JSON");
    }

    #[test]
    fn mod_list_rows_are_under_data_mods() {
        // W5, with the row fields of windhawk-cli list.rs (config carries userScope).
        let data = json!({"mods": [
            {"id": "notifications-placement", "version": "1.3", "enabled": true, "config": {"disabled": false, "userScope": "none"}},
            {"id": "windows-11-file-explorer-styler", "version": "1.7.2", "enabled": false, "config": {"disabled": true, "userScope": "active"}},
            {"id": "caption-buttons-customizer", "version": "1.1", "enabled": true},
            {"version": "no id"}
        ]});
        let rows = parse_mod_list(&data);
        assert_eq!(rows.len(), 3);
        assert_eq!(
            rows[0],
            ModRow {
                id: "notifications-placement".into(),
                version: "1.3".into(),
                enabled: true,
                user_scope: "none".into()
            }
        );
        assert_eq!(rows[1].user_scope, "active");
        assert_eq!(rows[2].user_scope, "none");
        assert!(parse_mod_list(&json!([{"id": "top-level array is not the format"}])).is_empty());
        assert_eq!(
            account_config_active(&rows),
            vec!["windows-11-file-explorer-styler".to_owned()]
        );
        assert!(caption_buttons_customizer_on(&rows));
        assert!(!caption_buttons_customizer_on(&rows[..2]));
        assert_eq!(rows[0].json()["userScope"], "none");
    }

    #[test]
    fn settings_compare_as_text() {
        let have = settings_of(&json!({"id": "notifications-placement", "settings": {
            "monitor": 1, "horizontalPlacement": "right", "horizontalDistanceFromScreenEdge": 0,
            "verticalPlacement": "top", "verticalDistanceFromScreenEdge": 0, "animationDirection": "fromRight", "extra": true
        }}));
        assert!(
            settings_mismatches(preset("notifications-placement").unwrap().settings, &have)
                .is_empty()
        );
        let mut changed = have.clone();
        changed.insert("verticalPlacement".into(), json!("bottom"));
        changed.remove("monitor");
        let m = settings_mismatches(
            preset("notifications-placement").unwrap().settings,
            &changed,
        );
        assert_eq!(m.len(), 2);
        assert!(m.iter().any(|x| x.contains("(missing)")));
        assert_eq!(setting_text(&json!(true)), "1");
        assert_eq!(setting_text(&Value::Null), "");
    }

    #[test]
    fn restore_merges_snapshot_with_current_defaults() {
        // W-M7: the mod was updated since the snapshot: a new setting, a
        // dropped one, and an array whose length changed.
        let before = settings_of(&json!({"settings": {
            "theme": "Float", "oldKey": 3,
            "themePaths[0]": "C:\\a", "themePaths[1]": "C:\\b"
        }}));
        let defaults = settings_of(&json!({"settings": {
            "theme": "", "newKey": "x",
            "themePaths[0]": "", "controlStyles[0].target": "", "controlStyles[0].styles[0]": ""
        }}));
        let current = settings_of(&json!({"settings": {
            "theme": "Translucent Explorer11", "newKey": "x", "themePaths[0]": "",
            "controlStyles[0].target": "", "controlStyles[0].styles[0]": ""
        }}));
        let m = merge_for_restore(&before, &defaults, &current);
        assert_eq!(m["theme"], "Float", "the person's value comes back");
        assert_eq!(m["newKey"], "x", "a new setting gets its default");
        assert!(
            !m.contains_key("oldKey"),
            "an undeclared key the store no longer holds is left out"
        );
        assert_eq!(m["themePaths[0]"], "C:\\a");
        assert_eq!(
            m["themePaths[1]"], "C:\\b",
            "a declared array takes the snapshot's elements"
        );
        assert_eq!(
            m["controlStyles[0].target"], "",
            "an array the snapshot lacked comes from the defaults"
        );
        // An undeclared key is kept when the store still holds it unchanged.
        let mut cur2 = current.clone();
        cur2.insert("oldKey".into(), json!(3));
        assert_eq!(merge_for_restore(&before, &defaults, &cur2)["oldKey"], 3);
        // Snapshot arrays replace default arrays wholly (no stray default elements).
        let d2 = settings_of(&json!({"settings": {"a[0]": "d0", "a[1]": "d1", "a[2]": "d2"}}));
        let b2 = settings_of(&json!({"settings": {"a[0]": "b0"}}));
        let m2 = merge_for_restore(&b2, &d2, &d2);
        assert_eq!(m2.len(), 1);
        assert_eq!(m2["a[0]"], "b0");
    }

    fn rows(enabled: &[(&str, bool)]) -> Vec<ModRow> {
        enabled
            .iter()
            .map(|(id, on)| ModRow {
                id: (*id).into(),
                version: "1".into(),
                enabled: *on,
                user_scope: "none".into(),
            })
            .collect()
    }

    fn journal_with_all() -> Journal {
        Journal {
            mods: PRESET
                .iter()
                .map(|p| ModRecord {
                    id: p.id.into(),
                    ..Default::default()
                })
                .collect(),
            applied: true,
            ..Default::default()
        }
    }

    #[test]
    fn overall_states() {
        let none = Detected::default();
        assert_eq!(overall_state(&none, None, None).0, State::None);
        assert_eq!(
            overall_state(&none, Some(&journal_with_all()), None).0,
            State::Partial
        );
        let v17 = Detected {
            installed: true,
            version: Some("1.7.3".into()),
            install_dir: Some("C:\\W".into()),
            cli: false,
            portable: false,
        };
        let (st, detail) = overall_state(&v17, None, None);
        assert_eq!(st, State::Existing17);
        assert!(detail.unwrap().contains("1.7.3"));
        assert_eq!(
            overall_state(
                &Detected {
                    portable: true,
                    ..v17.clone()
                },
                None,
                None
            )
            .0,
            State::Error
        );
        let v20 = Detected {
            cli: true,
            version: Some("2.0.0-beta.1".into()),
            ..v17.clone()
        };
        assert_eq!(
            overall_state(&v20, None, None).0,
            State::Error,
            "the CLI did not answer"
        );
        assert_eq!(overall_state(&v20, None, Some(&[])).0, State::None);
        let all = rows(&[
            (PRESET[0].id, true),
            (PRESET[1].id, true),
            (PRESET[2].id, true),
        ]);
        assert_eq!(
            overall_state(&v20, Some(&journal_with_all()), Some(&all)).0,
            State::Applied
        );
        let some = rows(&[(PRESET[0].id, true), (PRESET[1].id, false)]);
        let (st, detail) = overall_state(&v20, Some(&journal_with_all()), Some(&some));
        assert_eq!(st, State::Partial);
        assert!(detail.unwrap().contains("Notifications Placement"));
        let mut unfinished = journal_with_all();
        unfinished.applied = false;
        assert_eq!(
            overall_state(&v20, Some(&unfinished), Some(&all)).0,
            State::Partial
        );
        // After a restore that kept Windhawk: only the install is recorded.
        let kept = Journal {
            windhawk: WindhawkRecord {
                installed_by_your_mac: true,
                ..Default::default()
            },
            ..Default::default()
        };
        assert_eq!(overall_state(&v20, Some(&kept), Some(&all)).0, State::None);
        assert!(kept.worth_keeping());
        assert!(!Journal::default().worth_keeping());
        assert_eq!(State::Existing17.name(), "existing-1.7");
    }

    #[test]
    fn journal_round_trips_and_keeps_order() {
        let mut j = journal_with_all();
        j.windhawk = WindhawkRecord {
            installed_by_your_mac: true,
            install_dir: Some("C:\\Program Files\\Windhawk".into()),
            ..Default::default()
        };
        j.mods[2] = ModRecord {
            id: "notifications-placement".into(),
            pre_existing: true,
            action: ModAction::Modified,
            enabled_before: Some(false),
            settings_before: Some(settings_of(
                &json!({"settings": {"verticalPlacement": "bottom"}}),
            )),
            ..Default::default()
        };
        for i in 0..(MAX_STEPS + 10) {
            j.step(i as u64, "step", Some(true));
        }
        assert_eq!(j.steps.len(), MAX_STEPS);
        let back = Journal::parse(&j.to_text()).unwrap();
        assert_eq!(back, j);
        assert_eq!(
            back.record("notifications-placement").unwrap().action,
            ModAction::Modified
        );
        assert!(j.to_text().contains("\"installedByYourMac\": true"));
        assert!(j.to_text().contains("\"action\": \"modified\""));
        assert_eq!(
            restore_order(&j),
            vec![
                "notifications-placement",
                "windows-11-notification-center-styler",
                "windows-11-file-explorer-styler"
            ]
        );
        assert!(Journal::parse("{\"schema\":2}").is_err());
        assert!(Journal::parse("nope").is_err());
    }

    #[test]
    fn detection_helpers() {
        assert_eq!(
            version_from_cli_output("windhawk-cli 2.0.0-beta.1\r\n").as_deref(),
            Some("2.0.0-beta.1")
        );
        assert_eq!(version_from_cli_output("error"), None);
        let ini = "[Storage]\r\nPortable=0\r\nAppDataPath=%ProgramData%\\Windhawk\r\n[Other]\r\nPortable=1\r\n";
        assert_eq!(ini_value(ini, "storage", "portable").as_deref(), Some("0"));
        assert_eq!(ini_value(ini, "Other", "Portable").as_deref(), Some("1"));
        assert_eq!(ini_value(ini, "Storage", "Missing"), None);
        let utf16: Vec<u8> = [0xFFu8, 0xFE]
            .into_iter()
            .chain(
                "[Storage]\nPortable=1"
                    .encode_utf16()
                    .flat_map(|u| u.to_le_bytes()),
            )
            .collect();
        assert_eq!(
            ini_value(&decode_text(&utf16), "Storage", "Portable").as_deref(),
            Some("1")
        );
        assert_eq!(decode_text(b"\xEF\xBB\xBFa=b"), "a=b");
        assert_eq!(
            dir_of_command("\"C:\\Program Files\\Windhawk\\uninstall.exe\"").as_deref(),
            Some("C:\\Program Files\\Windhawk")
        );
        assert_eq!(
            dir_of_command("C:\\Program Files\\Windhawk\\uninstall.exe /S").as_deref(),
            Some("C:\\Program Files\\Windhawk")
        );
        assert_eq!(dir_of_command("uninstall.exe"), None);
        assert!(is_absolute_windows_exe("C:\\a\\b.exe"));
        assert!(!is_absolute_windows_exe("\\\\server\\share\\b.exe"));
    }

    #[test]
    fn outcomes_serialise() {
        let mut o = ModOutcome::new("x");
        o.did.push("installed 1.0".into());
        o.ok = true;
        let v = outcomes_json(&[o]);
        assert_eq!(v[0]["id"], "x");
        assert_eq!(v[0]["did"][0], "installed 1.0");
        assert!(now_unix() > 1_700_000_000);
    }
}
