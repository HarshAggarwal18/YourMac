//! Deep theme (Windhawk, opt-in): the Windows side. crate::deep_theme holds the
//! formats and rules; this module touches the system.
//!
//! Two halves:
//! - In the normal helper (not elevated): `deepTheme.status` (detection, the
//!   journal, `windhawk-cli mod list --json`) and `deepTheme.run`, which starts
//!   the runner below with ShellExecuteExW verb "runas" (one administrator
//!   prompt), waits on a worker thread, relays its progress as
//!   `deepTheme.progress` events and answers with its result. The server
//!   thread never waits.
//! - The elevated one-shot runner (`--deep-theme <plan> --result <file>`, W-M1).
//!   It owns everything privileged: %ProgramData%\YourMac\deep-theme with an
//!   ACL (Administrators and SYSTEM full control, Users read; owner
//!   Administrators), the journal there, the installer copy (checked for size,
//!   SHA-256 and Authenticode while it is held open without write sharing,
//!   W-M2/W-M3, then run), Windhawk's silent install and uninstall, and every
//!   windhawk-cli call (argv, no shell, --json).
//!
//! Nothing here runs in a critical system process or patches a system file.
//! The journal is written before each change; "restore" removes only the mods
//! YourMac installed and puts back the settings of mods that were there
//! before; "uninstall" also removes Windhawk, only if YourMac installed it.

use super::emit;
use crate::deep_theme::{
    self as model, Action, CliArgs, CliError, Detected, Journal, ModAction, ModOutcome, ModPreset,
    ModRecord, ModRow, WindhawkRecord, PRESET,
};
use crate::protocol::{self, arg_str, event};
use serde_json::{json, Value};
use std::ffi::c_void;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::windows::ffi::OsStrExt;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use windows::core::{BOOL, PCSTR, PCWSTR};
use windows::Win32::Foundation::{
    CloseHandle, LocalFree, CERT_E_REVOCATION_FAILURE, CRYPT_E_REVOCATION_OFFLINE, ERROR_CANCELLED,
    ERROR_SUCCESS, HANDLE, HLOCAL, HWND, WAIT_OBJECT_0,
};
use windows::Win32::Security::Authorization::{
    ConvertStringSecurityDescriptorToSecurityDescriptorW, GetNamedSecurityInfoW,
    SetNamedSecurityInfoW, SDDL_REVISION_1, SE_FILE_OBJECT,
};
use windows::Win32::Security::Cryptography::{
    szOID_COMMON_NAME, szOID_ORGANIZATION_NAME, CertGetNameStringW, CERT_NAME_ATTR_TYPE,
    CERT_NAME_ISSUER_FLAG,
};
use windows::Win32::Security::WinTrust::{
    WTHelperGetProvSignerFromChain, WTHelperProvDataFromStateData, WinVerifyTrust,
    WINTRUST_ACTION_GENERIC_VERIFY_V2, WINTRUST_DATA, WINTRUST_DATA_0,
    WINTRUST_DATA_PROVIDER_FLAGS, WINTRUST_DATA_REVOCATION_CHECKS, WINTRUST_FILE_INFO,
    WTD_CHOICE_FILE, WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT, WTD_REVOCATION_CHECK_NONE,
    WTD_REVOKE_NONE, WTD_REVOKE_WHOLECHAIN, WTD_STATEACTION_CLOSE, WTD_STATEACTION_VERIFY,
    WTD_UI_NONE,
};
use windows::Win32::Security::{
    GetSecurityDescriptorDacl, GetSecurityDescriptorOwner, GetTokenInformation, IsWellKnownSid,
    TokenElevation, WinBuiltinAdministratorsSid, WinLocalSystemSid, ACL, DACL_SECURITY_INFORMATION,
    OWNER_SECURITY_INFORMATION, PROTECTED_DACL_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
    SECURITY_ATTRIBUTES, TOKEN_ELEVATION, TOKEN_QUERY,
};
use windows::Win32::Storage::FileSystem::{
    CreateDirectoryW, GetFileAttributesW, RemoveDirectoryW, FILE_ATTRIBUTE_DIRECTORY,
    FILE_ATTRIBUTE_REPARSE_POINT, FILE_SHARE_READ, INVALID_FILE_ATTRIBUTES,
};
use windows::Win32::System::Com::{CoInitializeEx, CoTaskMemFree, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Registry::{
    RegCloseKey, RegGetValueW, RegOpenKeyExW, HKEY, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WOW64_32KEY,
    KEY_WOW64_64KEY, REG_ROUTINE_FLAGS, RRF_RT_REG_SZ, RRF_SUBKEY_WOW6432KEY,
    RRF_SUBKEY_WOW6464KEY,
};
use windows::Win32::System::Services::{
    CloseServiceHandle, OpenSCManagerW, OpenServiceW, QueryServiceStatus, SC_MANAGER_CONNECT,
    SERVICE_QUERY_STATUS, SERVICE_RUNNING, SERVICE_STATUS,
};
use windows::Win32::System::Threading::{
    CreateMutexW, GetCurrentProcess, GetExitCodeProcess, OpenProcessToken, ReleaseMutex,
    WaitForSingleObject,
};
use windows::Win32::UI::Shell::{
    FOLDERID_ProgramData, SHGetKnownFolderPath, ShellExecuteExW, KF_FLAG_DEFAULT,
    SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
};
use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SW_HIDE};

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// Owner Administrators; protected DACL: SYSTEM and Administrators full
/// control, Users read and execute; inherited by files and subfolders.
const SDDL: &str = "O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;0x1200a9;;;BU)";
const UNINSTALL_KEY: &str = r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Windhawk";
const WINDHAWK_KEY: &str = r"SOFTWARE\Windhawk";
const SERVICE: &str = "Windhawk";
/// windhawk-cli calls that only read or write settings.
const T_CLI: Duration = Duration::from_secs(120);
/// `mod install` downloads, and may compile, the mod.
const T_INSTALL: Duration = Duration::from_secs(15 * 60);
const T_SETUP: Duration = Duration::from_secs(20 * 60);
const T_UNINSTALL: Duration = Duration::from_secs(10 * 60);
/// How long the normal helper waits for the elevated runner.
const T_RUNNER: Duration = Duration::from_secs(60 * 60);

/// One run at a time (the runner itself is also serialised by the journal).
static BUSY: AtomicBool = AtomicBool::new(false);

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn wide_path(p: &Path) -> Vec<u16> {
    p.as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect()
}

// ---- where things live ------------------------------------------------------------

fn program_data() -> PathBuf {
    unsafe {
        if let Ok(p) = SHGetKnownFolderPath(&FOLDERID_ProgramData, KF_FLAG_DEFAULT, None) {
            let s = p.to_string().unwrap_or_default();
            CoTaskMemFree(Some(p.0 as *const c_void));
            if !s.is_empty() {
                return PathBuf::from(s);
            }
        }
    }
    PathBuf::from(r"C:\ProgramData")
}

/// %ProgramData%\YourMac\deep-theme: written only by the elevated runner.
pub fn data_dir() -> PathBuf {
    program_data().join("YourMac").join("deep-theme")
}

fn journal_path() -> PathBuf {
    data_dir().join("journal.json")
}

fn progress_path() -> PathBuf {
    data_dir().join("progress.jsonl")
}

// ---- registry, files, service -----------------------------------------------------

fn reg_string(view64: bool, key: &str, name: &str) -> Option<String> {
    let (k, n) = (wide(key), wide(name));
    let flags: REG_ROUTINE_FLAGS = RRF_RT_REG_SZ
        | if view64 {
            RRF_SUBKEY_WOW6464KEY
        } else {
            RRF_SUBKEY_WOW6432KEY
        };
    let mut size = 0u32;
    unsafe {
        let r = RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(k.as_ptr()),
            PCWSTR(n.as_ptr()),
            flags,
            None,
            None,
            Some(&mut size),
        );
        if r != ERROR_SUCCESS || size < 2 {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2) + 1];
        let mut bytes = (buf.len() * 2) as u32;
        let r = RegGetValueW(
            HKEY_LOCAL_MACHINE,
            PCWSTR(k.as_ptr()),
            PCWSTR(n.as_ptr()),
            flags,
            None,
            Some(buf.as_mut_ptr() as *mut c_void),
            Some(&mut bytes),
        );
        if r != ERROR_SUCCESS {
            return None;
        }
        let len = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        let s = String::from_utf16_lossy(&buf[..len]).trim().to_owned();
        (!s.is_empty()).then_some(s)
    }
}

fn key_exists(view64: bool, key: &str) -> bool {
    let k = wide(key);
    let sam = KEY_READ
        | if view64 {
            KEY_WOW64_64KEY
        } else {
            KEY_WOW64_32KEY
        };
    let mut h = HKEY::default();
    unsafe {
        let r = RegOpenKeyExW(HKEY_LOCAL_MACHINE, PCWSTR(k.as_ptr()), None, sam, &mut h);
        if r == ERROR_SUCCESS {
            let _ = RegCloseKey(h);
            true
        } else {
            false
        }
    }
}

fn uninstall_key_present() -> bool {
    key_exists(true, UNINSTALL_KEY) || key_exists(false, UNINSTALL_KEY)
}

/// None: no service called "Windhawk". Some(running).
fn service_state() -> Option<bool> {
    unsafe {
        let scm = OpenSCManagerW(PCWSTR::null(), PCWSTR::null(), SC_MANAGER_CONNECT).ok()?;
        let name = wide(SERVICE);
        let svc = OpenServiceW(scm, PCWSTR(name.as_ptr()), SERVICE_QUERY_STATUS);
        let out = match svc {
            Ok(h) => {
                let mut st = SERVICE_STATUS::default();
                let running =
                    QueryServiceStatus(h, &mut st).is_ok() && st.dwCurrentState == SERVICE_RUNNING;
                let _ = CloseServiceHandle(h);
                Some(running)
            }
            Err(_) => None,
        };
        let _ = CloseServiceHandle(scm);
        out
    }
}

fn clean_dir(s: String) -> String {
    s.trim().trim_matches('"').trim_end_matches('\\').to_owned()
}

/// windhawk.md 1.4: the Uninstall key (both registry views), then
/// HKLM\SOFTWARE\Windhawk install_dir, then windhawk.ini and the CLI.
pub fn detect() -> Detected {
    let mut d = Detected::default();
    let mut dir: Option<String> = None;
    let mut version: Option<String> = None;
    for view64 in [true, false] {
        if !key_exists(view64, UNINSTALL_KEY) {
            continue;
        }
        d.installed = true;
        if version.is_none() {
            version = reg_string(view64, UNINSTALL_KEY, "DisplayVersion");
        }
        if dir.is_none() {
            dir = reg_string(view64, UNINSTALL_KEY, "InstallLocation").or_else(|| {
                reg_string(view64, UNINSTALL_KEY, "UninstallString")
                    .and_then(|c| model::dir_of_command(&c))
            });
        }
    }
    for view64 in [true, false] {
        if dir.is_none() {
            dir = reg_string(view64, WINDHAWK_KEY, "install_dir");
        }
    }
    let dir = dir.map(clean_dir).filter(|s| !s.is_empty());
    if let Some(dir) = &dir {
        let p = Path::new(dir);
        if p.join("windhawk.exe").is_file() {
            d.installed = true;
        }
        d.cli = p.join("windhawk-cli.exe").is_file();
        if let Ok(bytes) = std::fs::read(p.join("windhawk.ini")) {
            let text = model::decode_text(&bytes);
            d.portable = model::ini_value(&text, "Storage", "Portable").as_deref() == Some("1");
        }
        if d.cli && version.is_none() {
            if let Ok(out) = run_capture(
                &p.join("windhawk-cli.exe"),
                &["--version".to_owned()],
                Duration::from_secs(20),
            ) {
                version = model::version_from_cli_output(&out.stdout);
            }
        }
    }
    d.version = version;
    d.install_dir = dir;
    d
}

fn detected_json(d: &Detected) -> Value {
    let service = service_state();
    json!({
        "installed": d.installed, "version": d.version, "installDir": d.install_dir,
        "cli": d.cli, "portable": d.portable,
        "service": { "exists": service.is_some(), "running": service == Some(true) },
    })
}

// ---- processes ----------------------------------------------------------------------

struct Output {
    code: i32,
    stdout: String,
}

fn wait_child(child: &mut std::process::Child, timeout: Duration) -> Result<i32, String> {
    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(s)) => return Ok(s.code().unwrap_or(-1)),
            Ok(None) => {}
            Err(e) => return Err(format!("could not wait for it: {e}")),
        }
        if start.elapsed() > timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "it did not finish within {} minutes",
                timeout.as_secs() / 60
            ));
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// Runs a program with an argv array (no shell), no window, and captures stdout.
fn run_capture(exe: &Path, args: &[String], timeout: Duration) -> Result<Output, String> {
    let mut child = Command::new(exe)
        .args(args)
        .env_remove("WINDHAWK_UI_PATH")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("could not start {}: {e}", exe.display()))?;
    let mut so = child.stdout.take().ok_or("no stdout")?;
    let mut se = child.stderr.take().ok_or("no stderr")?;
    let out = std::thread::spawn(move || {
        let mut v = Vec::new();
        let _ = so.read_to_end(&mut v);
        v
    });
    // Drained so a chatty child never blocks on a full pipe.
    let err = std::thread::spawn(move || {
        let mut v = Vec::new();
        let _ = se.read_to_end(&mut v);
        v
    });
    let code = wait_child(&mut child, timeout)?;
    let stdout = String::from_utf8_lossy(&out.join().unwrap_or_default()).into_owned();
    let _ = err.join();
    Ok(Output { code, stdout })
}

struct Cli {
    exe: PathBuf,
}

impl Cli {
    fn new(d: &Detected) -> Option<Cli> {
        let dir = d.install_dir.as_ref()?;
        let exe = Path::new(dir).join("windhawk-cli.exe");
        exe.is_file().then_some(Cli { exe })
    }

    fn run(&self, a: &CliArgs, timeout: Duration) -> Result<Value, CliError> {
        model::guard(a).map_err(|e| CliError {
            code: "REFUSED".into(),
            message: e,
            os_error: None,
            exit_code: -1,
        })?;
        let out = run_capture(&self.exe, &a.0, timeout).map_err(|e| CliError {
            code: "SPAWN".into(),
            message: format!("windhawk-cli {}: {e}", a.words()),
            os_error: None,
            exit_code: -1,
        })?;
        model::parse_envelope(&out.stdout, out.code)
    }

    fn mods(&self) -> Result<Vec<ModRow>, CliError> {
        self.run(&CliArgs::mod_list(), T_CLI)
            .map(|d| model::parse_mod_list(&d))
    }
}

// ---- security ---------------------------------------------------------------------

pub fn is_elevated() -> bool {
    unsafe {
        let mut token = HANDLE::default();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token).is_err() {
            return false;
        }
        let mut e = TOKEN_ELEVATION::default();
        let mut len = 0u32;
        let ok = GetTokenInformation(
            token,
            TokenElevation,
            Some(&mut e as *mut TOKEN_ELEVATION as *mut c_void),
            std::mem::size_of::<TOKEN_ELEVATION>() as u32,
            &mut len,
        )
        .is_ok();
        let _ = CloseHandle(token);
        ok && e.TokenIsElevated != 0
    }
}

/// The security descriptor of SDDL; freed with LocalFree when dropped.
struct Sd(PSECURITY_DESCRIPTOR);

impl Sd {
    fn new() -> Result<Sd, String> {
        let s = wide(SDDL);
        let mut sd = PSECURITY_DESCRIPTOR::default();
        unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                PCWSTR(s.as_ptr()),
                SDDL_REVISION_1,
                &mut sd,
                None,
            )
        }
        .map_err(|e| format!("could not build the folder permissions: {e}"))?;
        Ok(Sd(sd))
    }

    fn owner_and_dacl(&self) -> Result<(PSID, *mut ACL), String> {
        let mut owner = PSID::default();
        let mut dacl: *mut ACL = std::ptr::null_mut();
        let mut present = BOOL(0);
        let mut defaulted = BOOL(0);
        unsafe {
            GetSecurityDescriptorOwner(self.0, &mut owner, &mut defaulted)
                .map_err(|e| e.to_string())?;
            GetSecurityDescriptorDacl(self.0, &mut present, &mut dacl, &mut defaulted)
                .map_err(|e| e.to_string())?;
        }
        Ok((owner, dacl))
    }

    /// Owner Administrators and the protected DACL, on a file or folder.
    fn apply(&self, path: &Path, dacl_too: bool) -> Result<(), String> {
        let (owner, dacl) = self.owner_and_dacl()?;
        let w = wide_path(path);
        let mut info = OWNER_SECURITY_INFORMATION;
        if dacl_too {
            info = info | DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION;
        }
        let r = unsafe {
            SetNamedSecurityInfoW(
                PCWSTR(w.as_ptr()),
                SE_FILE_OBJECT,
                info,
                Some(owner),
                None,
                dacl_too.then_some(dacl as *const ACL),
                None,
            )
        };
        if r == ERROR_SUCCESS {
            Ok(())
        } else {
            Err(format!(
                "could not set the permissions of {} (error {})",
                path.display(),
                r.0
            ))
        }
    }
}

impl Drop for Sd {
    fn drop(&mut self) {
        unsafe {
            let _ = LocalFree(Some(HLOCAL(self.0 .0)));
        }
    }
}

/// W-M2: a folder only administrators can write. A link planted in its place
/// is removed (the link, not its target), and a folder that already exists
/// gets the owner and permissions reset.
fn secure_dir(path: &Path, sd: &Sd) -> Result<(), String> {
    let w = wide_path(path);
    unsafe {
        let attrs = GetFileAttributesW(PCWSTR(w.as_ptr()));
        if attrs != INVALID_FILE_ATTRIBUTES {
            if attrs & FILE_ATTRIBUTE_REPARSE_POINT.0 != 0 {
                RemoveDirectoryW(PCWSTR(w.as_ptr())).map_err(|e| {
                    format!(
                        "{} is a link YourMac did not make and could not remove: {e}",
                        path.display()
                    )
                })?;
            } else if attrs & FILE_ATTRIBUTE_DIRECTORY.0 == 0 {
                return Err(format!("{} is a file, not a folder", path.display()));
            }
        }
        if !path.is_dir() {
            let sa = SECURITY_ATTRIBUTES {
                nLength: std::mem::size_of::<SECURITY_ATTRIBUTES>() as u32,
                lpSecurityDescriptor: sd.0 .0,
                bInheritHandle: BOOL(0),
            };
            if let Err(e) = CreateDirectoryW(PCWSTR(w.as_ptr()), Some(&sa)) {
                if !path.is_dir() {
                    return Err(format!("could not create {}: {e}", path.display()));
                }
            }
        }
    }
    sd.apply(path, true)
}

fn prepare_data_dir() -> Result<(PathBuf, Sd), String> {
    let sd = Sd::new()?;
    let dir = data_dir();
    let parent = dir
        .parent()
        .map(Path::to_path_buf)
        .ok_or("no parent folder")?;
    secure_dir(&parent, &sd)?;
    secure_dir(&dir, &sd)?;
    Ok((dir, sd))
}

/// Only a journal owned by Administrators or SYSTEM is believed: anything
/// else was not written by the runner.
fn owned_by_admins(path: &Path) -> bool {
    let w = wide_path(path);
    let mut owner = PSID::default();
    let mut sd = PSECURITY_DESCRIPTOR::default();
    unsafe {
        let r = GetNamedSecurityInfoW(
            PCWSTR(w.as_ptr()),
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION,
            Some(&mut owner),
            None,
            None,
            None,
            &mut sd,
        );
        if r != ERROR_SUCCESS {
            return false;
        }
        let ok = IsWellKnownSid(owner, WinBuiltinAdministratorsSid).as_bool()
            || IsWellKnownSid(owner, WinLocalSystemSid).as_bool();
        let _ = LocalFree(Some(HLOCAL(sd.0)));
        ok
    }
}

/// The journal, if there is one to believe; else a note on why not.
fn read_journal() -> (Option<Journal>, Option<String>) {
    let p = journal_path();
    if !p.exists() {
        return (None, None);
    }
    if !owned_by_admins(&p) {
        return (
            None,
            Some(
                "YourMac's Deep theme record is not owned by administrators, so it is ignored."
                    .into(),
            ),
        );
    }
    match std::fs::read_to_string(&p)
        .map_err(|e| e.to_string())
        .and_then(|t| Journal::parse(&t))
    {
        Ok(j) => (Some(j), None),
        Err(e) => (
            None,
            Some(format!(
                "YourMac's Deep theme record could not be read: {e}"
            )),
        ),
    }
}

/// Temp file, flush to disk, rename; then owner Administrators.
fn write_secure(path: &Path, text: &str, sd: &Sd) -> Result<(), String> {
    let tmp = path.with_extension("tmp");
    let _ = std::fs::remove_file(&tmp);
    {
        let mut f = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)
            .map_err(|e| format!("could not write {}: {e}", tmp.display()))?;
        f.write_all(text.as_bytes())
            .and_then(|_| f.sync_all())
            .map_err(|e| format!("could not write {}: {e}", tmp.display()))?;
    }
    std::fs::rename(&tmp, path).map_err(|e| format!("could not save {}: {e}", path.display()))?;
    sd.apply(path, false)
}

// ---- the installer: copy, check, run ------------------------------------------------

struct Signer {
    cn: String,
    org: String,
    issuer: String,
}

unsafe fn read_signer(state: HANDLE) -> Option<Signer> {
    unsafe {
        let prov = WTHelperProvDataFromStateData(state);
        if prov.is_null() {
            return None;
        }
        let sgnr = WTHelperGetProvSignerFromChain(prov, 0, false, 0);
        if sgnr.is_null() || (*sgnr).csCertChain == 0 || (*sgnr).pasCertChain.is_null() {
            return None;
        }
        let cert = (*(*sgnr).pasCertChain).pCert;
        if cert.is_null() {
            return None;
        }
        let name = |flags: u32, oid: PCSTR| {
            let mut buf = [0u16; 512];
            let n = CertGetNameStringW(
                cert,
                CERT_NAME_ATTR_TYPE,
                flags,
                Some(oid.0 as *const c_void),
                Some(&mut buf),
            ) as usize;
            String::from_utf16_lossy(&buf[..n.saturating_sub(1).min(buf.len())])
        };
        Some(Signer {
            cn: name(0, szOID_COMMON_NAME),
            org: name(0, szOID_ORGANIZATION_NAME),
            issuer: name(CERT_NAME_ISSUER_FLAG, szOID_COMMON_NAME),
        })
    }
}

/// W-M3: WinVerifyTrust on the open handle with WTD_STATEACTION_VERIFY, the
/// signer read from that same state, then WTD_STATEACTION_CLOSE.
fn verify_trust(f: &File, path: &Path, revocation: bool) -> (i32, Option<Signer>) {
    let wpath = wide_path(path);
    let mut file_info = WINTRUST_FILE_INFO {
        cbStruct: std::mem::size_of::<WINTRUST_FILE_INFO>() as u32,
        pcwszFilePath: PCWSTR(wpath.as_ptr()),
        hFile: HANDLE(f.as_raw_handle()),
        pgKnownSubject: std::ptr::null_mut(),
    };
    let (checks, flags): (
        WINTRUST_DATA_REVOCATION_CHECKS,
        WINTRUST_DATA_PROVIDER_FLAGS,
    ) = if revocation {
        (
            WTD_REVOKE_WHOLECHAIN,
            WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT,
        )
    } else {
        (WTD_REVOKE_NONE, WTD_REVOCATION_CHECK_NONE)
    };
    let mut data = WINTRUST_DATA {
        cbStruct: std::mem::size_of::<WINTRUST_DATA>() as u32,
        dwUIChoice: WTD_UI_NONE,
        fdwRevocationChecks: checks,
        dwUnionChoice: WTD_CHOICE_FILE,
        Anonymous: WINTRUST_DATA_0 {
            pFile: &mut file_info,
        },
        dwStateAction: WTD_STATEACTION_VERIFY,
        dwProvFlags: flags,
        ..Default::default()
    };
    let mut action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    // INVALID_HANDLE_VALUE: no interactive user, never any UI.
    let no_ui = HWND(-1isize as *mut c_void);
    unsafe {
        let status = WinVerifyTrust(
            no_ui,
            &mut action,
            &mut data as *mut WINTRUST_DATA as *mut c_void,
        );
        let signer = if status == 0 {
            read_signer(data.hWVTStateData)
        } else {
            None
        };
        data.dwStateAction = WTD_STATEACTION_CLOSE;
        let _ = WinVerifyTrust(
            no_ui,
            &mut action,
            &mut data as *mut WINTRUST_DATA as *mut c_void,
        );
        (status, signer)
    }
}

fn check_signature(f: &File, path: &Path, warnings: &mut Vec<String>) -> Result<Value, String> {
    let (mut status, mut signer) = verify_trust(f, path, true);
    if status == CRYPT_E_REVOCATION_OFFLINE.0 || status == CERT_E_REVOCATION_FAILURE.0 {
        // Offline revocation servers: the signature is still checked, and the
        // SHA-256 pin has already fixed the exact bytes.
        warnings.push("The certificate's revocation status could not be checked (offline); the signature and the checksum were checked.".into());
        (status, signer) = verify_trust(f, path, false);
    }
    if status != 0 {
        return Err(format!(
            "The Windhawk installer's digital signature is not valid (WinVerifyTrust 0x{:08X}). Nothing was installed.",
            status as u32
        ));
    }
    let s = signer
        .ok_or("The Windhawk installer's signer could not be read. Nothing was installed.")?;
    let contains = |hay: &str, needle: &str| hay.to_lowercase().contains(&needle.to_lowercase());
    if !contains(&s.cn, model::SIGNER_CN_CONTAINS)
        || !contains(&s.issuer, model::ISSUER_CN_CONTAINS)
    {
        return Err(format!(
            "The Windhawk installer is signed by \u{201c}{}\u{201d} ({}), not by Windhawk's developer. Nothing was installed.",
            s.cn, s.issuer
        ));
    }
    Ok(json!({ "subject": s.cn, "organization": s.org, "issuer": s.issuer }))
}

struct VerifiedInstaller {
    /// Held open (read sharing only) until the installer has finished.
    _hold: File,
    path: PathBuf,
    sha256: String,
    signer: Value,
}

/// W-M2: copy the person's download into the admin-only folder, open that
/// copy without FILE_SHARE_WRITE (or delete), and check size, SHA-256 and
/// signature on it. The file that is checked is the file that runs.
fn verified_installer(
    src: &str,
    dir: &Path,
    sd: &Sd,
    warnings: &mut Vec<String>,
) -> Result<VerifiedInstaller, String> {
    let dest = dir.join("windhawk_setup.exe");
    let _ = std::fs::remove_file(&dest);
    {
        let mut input = File::open(src)
            .map_err(|e| format!("The downloaded Windhawk installer could not be opened: {e}"))?;
        let len = input.metadata().map(|m| m.len()).unwrap_or(0);
        if len != model::WINDHAWK_SIZE {
            return Err(format!(
                "The downloaded Windhawk installer has the wrong size ({len} bytes, expected {}). Nothing was installed.",
                model::WINDHAWK_SIZE
            ));
        }
        let mut out = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&dest)
            .map_err(|e| format!("could not copy the installer: {e}"))?;
        std::io::copy(&mut (&mut input).take(model::WINDHAWK_SIZE + 1), &mut out)
            .and_then(|_| out.sync_all())
            .map_err(|e| format!("could not copy the installer: {e}"))?;
    }
    let _ = sd.apply(&dest, false);
    let mut file = OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(&dest)
        .map_err(|e| format!("could not open the installer copy: {e}"))?;
    let len = file.metadata().map(|m| m.len()).unwrap_or(0);
    if len != model::WINDHAWK_SIZE {
        return Err(format!(
            "The installer copy has the wrong size ({len} bytes)."
        ));
    }
    let mut h = model::Sha256::default();
    let mut buf = vec![0u8; 1 << 16];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("could not read the installer: {e}"))?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    let sha256 = h.hex();
    if sha256 != model::WINDHAWK_SHA256 {
        return Err(format!(
            "The downloaded Windhawk installer is not the expected file (SHA-256 {sha256}). Nothing was installed."
        ));
    }
    file.seek(SeekFrom::Start(0))
        .map_err(|e| format!("could not read the installer: {e}"))?;
    let signer = check_signature(&file, &dest, warnings)?;
    Ok(VerifiedInstaller {
        _hold: file,
        path: dest,
        sha256,
        signer,
    })
}

// ---- progress and the runner's record ---------------------------------------------

struct Progress {
    file: Option<File>,
    /// The plan's nonce: the normal helper relays only this run's lines.
    nonce: String,
}

impl Progress {
    fn open(dir: &Path, nonce: &str) -> Progress {
        let file = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(dir.join("progress.jsonl"))
            .ok();
        Progress {
            file,
            nonce: nonce.to_owned(),
        }
    }

    fn say(&mut self, step: &str, detail: Value) {
        if let Some(f) = self.file.as_mut() {
            let line = json!({ "at": model::now_unix(), "step": step, "detail": detail, "nonce": self.nonce });
            let _ = writeln!(f, "{line}");
            let _ = f.flush();
        }
    }
}

struct Runner {
    dir: PathBuf,
    sd: Sd,
    journal: Journal,
    progress: Progress,
    warnings: Vec<String>,
}

fn failure(code: &str, message: impl Into<String>) -> Value {
    json!({ "ok": false, "code": code, "error": message.into() })
}

impl Runner {
    fn save(&mut self) -> Result<(), String> {
        if self.journal.created_at == 0 {
            self.journal.created_at = model::now_unix();
        }
        write_secure(
            &self.dir.join("journal.json"),
            &self.journal.to_text(),
            &self.sd,
        )
    }

    /// Keeps the journal only while it still records something to undo.
    fn settle(&mut self) -> Result<(), String> {
        if self.journal.worth_keeping() {
            self.save()
        } else {
            match std::fs::remove_file(self.dir.join("journal.json")) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("could not remove the record: {e}")),
            }
        }
    }

    fn step(&mut self, what: impl Into<String>, ok: Option<bool>) {
        self.journal.step(model::now_unix(), what, ok);
    }

    fn state_after(&self, d: &Detected, cli: Option<&Cli>) -> (String, Option<String>) {
        let rows = cli.and_then(|c| c.mods().ok());
        let (s, detail) = model::overall_state(d, Some(&self.journal), rows.as_deref());
        (s.name().to_owned(), detail)
    }

    // ---- apply ----

    fn apply(&mut self, installer: Option<&str>) -> Value {
        self.progress.say("detect", json!({}));
        let mut d = detect();
        if d.installed && d.portable {
            return failure("portable", "This PC has a portable copy of Windhawk. Deep theme only works with an installed Windhawk, so nothing was changed.");
        }
        if d.installed && !d.cli {
            let mut v = failure("existing-1.7", format!(
                "Windhawk {} is already installed. It has no command-line tool, so YourMac changed nothing; you can add the recommended mods in Windhawk yourself.",
                d.version.as_deref().unwrap_or("1.7")
            ));
            v["state"] = json!("existing-1.7");
            return v;
        }
        let mut signer = Value::Null;
        if !d.installed {
            let Some(src) = installer else {
                return failure(
                    "no-installer",
                    "Windhawk is not installed and no installer was downloaded.",
                );
            };
            self.progress
                .say("verify", json!({ "sha256": model::WINDHAWK_SHA256 }));
            let v = match verified_installer(src, &self.dir, &self.sd, &mut self.warnings) {
                Ok(v) => v,
                Err(e) => return failure("verify", e),
            };
            signer = v.signer.clone();
            // The journal first: from here on Windhawk counts as YourMac's.
            self.journal.windhawk = WindhawkRecord {
                pre_installed: false,
                version_before: None,
                install_dir: None,
                installed_by_your_mac: true,
                setup_sha256: Some(v.sha256.clone()),
            };
            self.step(
                format!("install Windhawk {}", model::WINDHAWK_VERSION),
                None,
            );
            if let Err(e) = self.save() {
                return failure("journal", format!("{e}. Nothing was installed."));
            }
            self.progress
                .say("install", json!({ "version": model::WINDHAWK_VERSION }));
            let args: Vec<String> = model::WINDHAWK_SETUP_ARGS
                .iter()
                .map(|s| (*s).to_owned())
                .collect();
            let code = Command::new(&v.path)
                .args(&args)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("could not start the Windhawk installer: {e}"))
                .and_then(|mut c| wait_child(&mut c, T_SETUP));
            let path = v.path.clone();
            drop(v);
            let _ = std::fs::remove_file(&path);
            match code {
                Ok(0) => {}
                Ok(c) => {
                    self.step("install Windhawk", Some(false));
                    let _ = self.save();
                    return failure(
                        "install",
                        format!("The Windhawk installer stopped with code {c}."),
                    );
                }
                Err(e) => {
                    self.step("install Windhawk", Some(false));
                    let _ = self.save();
                    return failure("install", format!("The Windhawk installer failed: {e}."));
                }
            }
            d = detect();
            self.journal.windhawk.install_dir = d.install_dir.clone();
            if !d.installed || !d.cli {
                self.step("install Windhawk", Some(false));
                let _ = self.save();
                return failure(
                    "install",
                    "The Windhawk installer finished, but Windhawk 2.0 was not found afterwards.",
                );
            }
            self.step("install Windhawk", Some(true));
            let _ = self.save();
        } else if !self.journal.windhawk.installed_by_your_mac
            && !self.journal.windhawk.pre_installed
        {
            // Windhawk 2.0 was already there: used as it is, never removed.
            self.journal.windhawk = WindhawkRecord {
                pre_installed: true,
                version_before: d.version.clone(),
                install_dir: d.install_dir.clone(),
                installed_by_your_mac: false,
                setup_sha256: None,
            };
        }
        let Some(cli) = Cli::new(&d) else {
            return failure("cli", "Windhawk's command-line tool was not found.");
        };
        self.progress.say("mods", json!({}));
        let rows = match cli.mods() {
            Ok(r) => r,
            Err(e) => {
                let _ = self.settle();
                return failure(
                    "cli",
                    format!("Windhawk did not list its mods: {}", e.plain()),
                );
            }
        };
        // W-M4: a per-account configuration in use for a preset mod: stop.
        let blocked = model::account_config_active(&rows);
        if !blocked.is_empty() {
            let _ = self.settle();
            return failure("account-config", format!(
                "{} uses its own settings for your Windows account in Windhawk. YourMac changed nothing; switch it back to the shared settings in Windhawk first.",
                blocked.join(", ")
            ));
        }
        if self.journal.app_settings_before.is_none() {
            if let Ok(data) = cli.run(&CliArgs::app_settings_get(), T_CLI) {
                self.journal.app_settings_before =
                    Some(data.get("settings").cloned().unwrap_or(data));
            }
        }
        self.journal.applied = false;
        if let Err(e) = self.save() {
            return failure("journal", format!("{e}. No mod was changed."));
        }
        let mut outcomes = Vec::new();
        for p in PRESET.iter() {
            let row = rows.iter().find(|r| r.id == p.id).cloned();
            outcomes.push(self.apply_mod(&cli, p, row.as_ref()));
        }
        let ok = outcomes.iter().all(|o| o.ok);
        self.journal.applied = ok;
        self.step("apply", Some(ok));
        let saved = self.save();
        let (state, detail) = self.state_after(&d, Some(&cli));
        let mut v = json!({
            "ok": ok && saved.is_ok(),
            "state": state,
            "detail": detail,
            "mods": model::outcomes_json(&outcomes),
            "signer": signer,
        });
        if !ok {
            v["code"] = json!("mods");
            v["error"] = json!(outcomes
                .iter()
                .filter_map(|o| o.error.as_ref().map(|e| format!("{}: {e}", o.id)))
                .collect::<Vec<_>>()
                .join(" "));
        } else if let Err(e) = saved {
            v["code"] = json!("journal");
            v["error"] = json!(e);
        }
        v
    }

    fn apply_mod(&mut self, cli: &Cli, p: &ModPreset, row: Option<&ModRow>) -> ModOutcome {
        let mut o = ModOutcome::new(p.id);
        self.progress
            .say("mod", json!({ "id": p.id, "name": p.name }));
        let recorded = self.journal.record(p.id).cloned();
        match (row, recorded) {
            (Some(row), None) => {
                // The person's own copy: snapshot before touching it.
                let settings = match cli.run(&CliArgs::settings_get(p.id), T_CLI) {
                    Ok(d) => model::settings_of(&d),
                    Err(e) => {
                        o.error = Some(format!(
                            "its settings could not be read, so it was left alone: {}",
                            e.plain()
                        ));
                        return o;
                    }
                };
                let config = cli
                    .run(&CliArgs::config_get(p.id), T_CLI)
                    .ok()
                    .map(|d| d.get("config").cloned().unwrap_or(d));
                self.journal.mods.push(ModRecord {
                    id: p.id.to_owned(),
                    pre_existing: true,
                    action: ModAction::Modified,
                    version_before: Some(row.version.clone()),
                    enabled_before: Some(row.enabled),
                    settings_before: Some(settings),
                    config_before: config,
                    user_scope_before: Some(row.user_scope.clone()),
                });
                self.step(format!("snapshot {}", p.id), Some(true));
                if let Err(e) = self.save() {
                    self.journal.mods.retain(|m| m.id != p.id);
                    o.error = Some(e);
                    return o;
                }
                o.did.push("kept your copy and saved its settings".into());
            }
            (Some(_), Some(_)) => {
                // An earlier apply recorded it: keep that first snapshot.
            }
            (None, recorded) => {
                match recorded {
                    None => self.journal.mods.push(ModRecord {
                        id: p.id.to_owned(),
                        ..Default::default()
                    }),
                    Some(r) if r.action == ModAction::Modified => {
                        // The person removed their copy since; a new one is YourMac's.
                        if let Some(m) = self.journal.mods.iter_mut().find(|m| m.id == p.id) {
                            *m = ModRecord {
                                id: p.id.to_owned(),
                                ..Default::default()
                            };
                        }
                    }
                    Some(_) => {}
                }
                self.step(format!("install {} {}", p.id, p.version), None);
                if let Err(e) = self.save() {
                    o.error = Some(e);
                    return o;
                }
                self.progress
                    .say("install-mod", json!({ "id": p.id, "version": p.version }));
                if let Err(e) = cli.run(&CliArgs::mod_install(p.id, p.version), T_INSTALL) {
                    self.step(format!("install {}", p.id), Some(false));
                    let _ = self.save();
                    o.error = Some(e.plain());
                    return o;
                }
                o.did.push(format!("installed {}", p.version));
            }
        }
        if let Err(e) = cli.run(&CliArgs::settings_set(p.id, p.settings), T_CLI) {
            o.error = Some(format!("its settings could not be set: {}", e.plain()));
            return o;
        }
        match cli.run(&CliArgs::settings_get(p.id), T_CLI) {
            Ok(d) => {
                let wrong = model::settings_mismatches(p.settings, &model::settings_of(&d));
                if !wrong.is_empty() {
                    o.error = Some(format!("settings did not stick ({})", wrong.join("; ")));
                    return o;
                }
            }
            Err(e) => {
                o.error = Some(format!("its settings could not be checked: {}", e.plain()));
                return o;
            }
        }
        o.did.push("settings".into());
        if let Err(e) = cli.run(&CliArgs::mod_enable(p.id), T_CLI) {
            o.error = Some(format!("it could not be turned on: {}", e.plain()));
            return o;
        }
        o.did.push("enabled".into());
        self.step(format!("applied {}", p.id), Some(true));
        let _ = self.save();
        o.ok = true;
        o
    }

    // ---- restore ----

    /// Undoes the mods in reverse. Returns the outcomes and whether all were undone.
    fn restore_mods(&mut self) -> Result<Vec<ModOutcome>, Value> {
        if self.journal.mods.is_empty() {
            return Ok(Vec::new());
        }
        let d = detect();
        if !d.installed {
            // Windhawk is gone, and its mods went with it.
            self.journal.mods.clear();
            self.journal.applied = false;
            self.step("restore: Windhawk is not installed", Some(true));
            return Ok(Vec::new());
        }
        let Some(cli) = Cli::new(&d) else {
            return Err(failure(
                "cli",
                "Windhawk's command-line tool is missing, so YourMac cannot undo its mods.",
            ));
        };
        let rows = cli.mods().map_err(|e| {
            failure(
                "cli",
                format!("Windhawk did not list its mods: {}", e.plain()),
            )
        })?;
        let mut outcomes = Vec::new();
        for id in model::restore_order(&self.journal) {
            self.progress.say("restore-mod", json!({ "id": id }));
            let row = rows.iter().find(|r| r.id == id).cloned();
            outcomes.push(self.restore_mod(&cli, &id, row.as_ref()));
        }
        self.journal.applied = false;
        Ok(outcomes)
    }

    fn restore_mod(&mut self, cli: &Cli, id: &str, row: Option<&ModRow>) -> ModOutcome {
        let mut o = ModOutcome::new(id);
        let Some(rec) = self.journal.record(id).cloned() else {
            o.ok = true;
            return o;
        };
        match (rec.action, row) {
            (ModAction::Installed, Some(_)) => {
                self.step(format!("remove {id}"), None);
                let _ = self.save();
                if let Err(e) = cli.run(&CliArgs::mod_remove(id), T_CLI) {
                    o.error = Some(format!("it could not be removed: {}", e.plain()));
                    return o;
                }
                o.did.push("removed".into());
            }
            (ModAction::Installed, None) => o.did.push("already gone".into()),
            (ModAction::Modified, None) => o
                .did
                .push("you removed it yourself; nothing to put back".into()),
            (ModAction::Modified, Some(row)) => {
                if let Some(before) = &rec.settings_before {
                    let defaults = cli
                        .run(&CliArgs::settings_defaults(id), T_CLI)
                        .map(|d| model::settings_of(&d))
                        .unwrap_or_default();
                    let current = cli
                        .run(&CliArgs::settings_get(id), T_CLI)
                        .map(|d| model::settings_of(&d))
                        .unwrap_or_default();
                    let merged = model::merge_for_restore(before, &defaults, &current);
                    let safe: String = id
                        .chars()
                        .map(|c| {
                            if c.is_ascii_alphanumeric() || c == '-' {
                                c
                            } else {
                                '_'
                            }
                        })
                        .collect();
                    let file = self.dir.join(format!("restore-{safe}.json"));
                    let text =
                        serde_json::to_string_pretty(&Value::Object(merged)).unwrap_or_default();
                    if let Err(e) = write_secure(&file, &text, &self.sd) {
                        o.error = Some(e);
                        return o;
                    }
                    let path = file.to_string_lossy().into_owned();
                    let r = cli
                        .run(&CliArgs::settings_write(id, &path, true), T_CLI)
                        .and_then(|_| cli.run(&CliArgs::settings_write(id, &path, false), T_CLI));
                    let _ = std::fs::remove_file(&file);
                    if let Err(e) = r {
                        o.error =
                            Some(format!("its settings could not be put back: {}", e.plain()));
                        return o;
                    }
                    o.did.push("settings put back".into());
                }
                let toggle = match rec.enabled_before {
                    Some(true) if !row.enabled => Some(CliArgs::mod_enable(id)),
                    Some(false) if row.enabled => Some(CliArgs::mod_disable(id)),
                    _ => None,
                };
                if let Some(a) = toggle {
                    if let Err(e) = cli.run(&a, T_CLI) {
                        o.error = Some(format!("it could not be switched back: {}", e.plain()));
                        return o;
                    }
                    o.did.push(
                        if rec.enabled_before == Some(true) {
                            "on again"
                        } else {
                            "off again"
                        }
                        .into(),
                    );
                }
            }
        }
        self.journal.mods.retain(|m| m.id != id);
        self.step(format!("restored {id}"), Some(true));
        let _ = self.save();
        o.ok = true;
        o
    }

    fn restore(&mut self) -> Value {
        let outcomes = match self.restore_mods() {
            Ok(o) => o,
            Err(v) => return v,
        };
        let ok = outcomes.iter().all(|o| o.ok);
        self.step("restore", Some(ok));
        let settled = self.settle();
        let d = detect();
        let (state, detail) = self.state_after(&d, Cli::new(&d).as_ref());
        let mut v = json!({
            "ok": ok && settled.is_ok(),
            "state": state,
            "detail": detail,
            "mods": model::outcomes_json(&outcomes),
            "windhawkKept": d.installed,
        });
        if !ok {
            v["code"] = json!("mods");
            v["error"] = json!(outcomes
                .iter()
                .filter_map(|o| o.error.as_ref().map(|e| format!("{}: {e}", o.id)))
                .collect::<Vec<_>>()
                .join(" "));
        } else if let Err(e) = settled {
            v["code"] = json!("journal");
            v["error"] = json!(e);
        }
        v
    }

    // ---- uninstall ----

    fn uninstall(&mut self) -> Value {
        let outcomes = match self.restore_mods() {
            Ok(o) => o,
            Err(v) if !self.journal.windhawk.installed_by_your_mac => return v,
            // Removing Windhawk removes its mods too.
            Err(_) => Vec::new(),
        };
        let mods_ok = outcomes.iter().all(|o| o.ok);
        if !self.journal.windhawk.installed_by_your_mac {
            self.step("restore (Windhawk was yours, so it stays)", Some(mods_ok));
            let settled = self.settle();
            let mut v = self.restore_result(&outcomes, mods_ok && settled.is_ok());
            v["windhawkKept"] = json!(true);
            return v;
        }
        let d = detect();
        let mut leftovers: Vec<String> = Vec::new();
        if d.installed {
            let Some(dir) = d.install_dir.clone() else {
                return failure(
                    "uninstall",
                    "Windhawk's folder could not be found, so it was not removed.",
                );
            };
            if let Some(jdir) = &self.journal.windhawk.install_dir {
                if !jdir.eq_ignore_ascii_case(&dir) {
                    return failure("uninstall", format!(
                        "Windhawk is now in {dir}, not where YourMac installed it ({jdir}), so YourMac leaves it alone."
                    ));
                }
            }
            let uninstaller = Path::new(&dir).join("uninstall.exe");
            if !uninstaller.is_file() {
                return failure(
                    "uninstall",
                    "Windhawk's uninstaller is missing, so it was not removed.",
                );
            }
            self.step("uninstall Windhawk", None);
            if let Err(e) = self.save() {
                return failure("journal", e);
            }
            self.progress.say("uninstall", json!({ "dir": dir }));
            // NSIS: `_?=<dir>` runs the uninstaller in place and waits for it;
            // it must come last and unquoted, even with spaces.
            let code = Command::new(&uninstaller)
                .arg("/S")
                .raw_arg(format!("_?={dir}"))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .map_err(|e| format!("could not start Windhawk's uninstaller: {e}"))
                .and_then(|mut c| wait_child(&mut c, T_UNINSTALL));
            if let Err(e) = &code {
                leftovers.push(e.clone());
            } else if let Ok(c) = code {
                if c != 0 {
                    leftovers.push(format!("Windhawk's uninstaller stopped with code {c}"));
                }
            }
            // Running in place, it cannot delete itself or its folder.
            let _ = std::fs::remove_file(&uninstaller);
            remove_empty_dirs(Path::new(&dir));
            let _ = std::fs::remove_dir(&dir);
        }
        let key = uninstall_key_present();
        let dir_left = d
            .install_dir
            .as_ref()
            .is_some_and(|p| Path::new(p).exists());
        let service = service_state().is_some();
        if key {
            leftovers.push("its entry in Installed apps is still there".into());
        }
        if dir_left {
            leftovers.push(format!(
                "its folder {} is still there",
                d.install_dir.as_deref().unwrap_or("")
            ));
        }
        if service {
            leftovers.push("its Windows service is still there".into());
        }
        let gone = !key && !dir_left && !service;
        self.step("uninstall Windhawk", Some(gone));
        let settled = if gone {
            self.journal.windhawk.installed_by_your_mac = false;
            self.journal.mods.clear();
            self.settle()
        } else {
            self.save()
        };
        let mut v = json!({
            "ok": gone && settled.is_ok(),
            "state": if gone { "none" } else { "partial" },
            "mods": model::outcomes_json(&outcomes),
            "windhawkRemoved": gone,
            "remaining": { "uninstallKey": key, "installDir": dir_left, "service": service },
        });
        if !gone {
            v["code"] = json!("uninstall");
            v["error"] = json!(format!(
                "Windhawk was not completely removed: {}.",
                leftovers.join("; ")
            ));
        } else if let Err(e) = settled {
            v["code"] = json!("journal");
            v["error"] = json!(e);
        }
        v
    }

    fn restore_result(&self, outcomes: &[ModOutcome], ok: bool) -> Value {
        let mut v = json!({ "ok": ok, "state": "none", "mods": model::outcomes_json(outcomes) });
        if !ok {
            v["code"] = json!("mods");
            v["error"] = json!(outcomes
                .iter()
                .filter_map(|o| o.error.as_ref().map(|e| format!("{}: {e}", o.id)))
                .collect::<Vec<_>>()
                .join(" "));
        }
        v
    }
}

/// Deletes empty folders under `dir` (never files, never through links).
fn remove_empty_dirs(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for e in entries.flatten() {
        let Ok(ft) = e.file_type() else { continue };
        if ft.is_dir() && !ft.is_symlink() {
            remove_empty_dirs(&e.path());
            let _ = std::fs::remove_dir(e.path());
        }
    }
}

// ---- the runner's entry point -----------------------------------------------------

/// A machine-wide mutex held while a runner works; released on drop.
struct RunnerLock(HANDLE);

impl RunnerLock {
    fn take() -> Option<RunnerLock> {
        let name = wide("Global\\YourMacDeepThemeRunner");
        unsafe {
            let h = CreateMutexW(None, false, PCWSTR(name.as_ptr())).ok()?;
            // WAIT_OBJECT_0, or WAIT_ABANDONED (0x80) when a runner died holding it.
            let w = WaitForSingleObject(h, 30 * 60 * 1000);
            if w == WAIT_OBJECT_0 || w.0 == 0x80 {
                Some(RunnerLock(h))
            } else {
                let _ = CloseHandle(h);
                None
            }
        }
    }
}

impl Drop for RunnerLock {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseMutex(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

/// `yourmac-helper.exe --deep-theme <plan.json> --result <result.json>`.
/// Exit codes: 0 done, 1 failed (see the result), 2 bad arguments,
/// 3 not elevated, 4 the admin-only folder could not be prepared, 5 another
/// runner did not finish within 30 minutes.
pub fn runner_cli(args: &[String]) -> i32 {
    let ra = match model::parse_runner_args(args) {
        Ok(a) => a,
        Err(e) => {
            println!("{}", failure("usage", e));
            return 2;
        }
    };
    if !is_elevated() {
        println!(
            "{}",
            failure(
                "not-elevated",
                "The Deep theme runner needs administrator permission."
            )
        );
        return 3;
    }
    let (dir, sd) = match prepare_data_dir() {
        Ok(x) => x,
        Err(e) => {
            println!("{}", failure("folder", e));
            return 4;
        }
    };
    if !model::result_path_ok(&ra.result, &dir.to_string_lossy()) {
        println!(
            "{}",
            failure(
                "usage",
                format!("the result must be a .json file in {}", dir.display())
            )
        );
        return 2;
    }
    let result_path = PathBuf::from(&ra.result);
    // One runner at a time (Settings, YourMac's uninstaller, CI).
    let Some(_lock) = RunnerLock::take() else {
        println!(
            "{}",
            failure("busy", "Another Deep theme change is still running.")
        );
        return 5;
    };
    let plan = std::fs::File::open(&ra.plan)
        .and_then(|f| {
            let mut s = String::new();
            f.take(64 * 1024).read_to_string(&mut s).map(|_| s)
        })
        .map_err(|e| format!("the plan could not be read: {e}"))
        .and_then(|t| model::parse_plan(&t));
    let (mut out, nonce, action) = match plan {
        Err(e) => (failure("plan", e), String::new(), None),
        Ok(plan) => {
            let (journal, note) = read_journal();
            let mut r = Runner {
                dir: dir.clone(),
                sd,
                journal: journal.unwrap_or_default(),
                progress: Progress::open(&dir, &plan.nonce),
                warnings: Vec::new(),
            };
            if let Some(n) = note {
                r.warnings.push(n);
            }
            r.progress
                .say("start", json!({ "action": plan.action.name() }));
            let mut v = match plan.action {
                Action::Apply => r.apply(plan.installer.as_deref()),
                Action::Restore => r.restore(),
                Action::Uninstall => r.uninstall(),
            };
            r.progress.say("done", json!({ "ok": v["ok"] }));
            v["warnings"] = json!(r.warnings);
            (v, plan.nonce, Some(plan.action))
        }
    };
    out["action"] = json!(action.map(Action::name));
    out["nonce"] = json!(nonce);
    out["windhawk"] = detected_json(&detect());
    out["journal"] = json!(journal_path()
        .exists()
        .then(|| journal_path().to_string_lossy().into_owned()));
    let ok = out["ok"] == json!(true);
    let text = serde_json::to_string_pretty(&out).unwrap_or_default();
    let written = Sd::new().and_then(|sd| write_secure(&result_path, &text, &sd));
    println!("{}", out);
    match (ok, written) {
        (_, Err(e)) => {
            eprintln!("could not write the result: {e}");
            1
        }
        (true, Ok(())) => 0,
        (false, Ok(())) => 1,
    }
}

// ---- the normal helper: status and run --------------------------------------------

fn status() -> Value {
    let d = detect();
    let (journal, note) = read_journal();
    let mut rows: Option<Vec<ModRow>> = None;
    let mut cli_error: Option<String> = None;
    if d.installed && !d.portable {
        if let Some(cli) = Cli::new(&d) {
            match cli.mods() {
                Ok(r) => rows = Some(r),
                Err(e) => cli_error = Some(e.plain()),
            }
        }
    }
    let (state, detail) = model::overall_state(&d, journal.as_ref(), rows.as_deref());
    let list = rows.clone().unwrap_or_default();
    let journal_json = journal.as_ref().map(|j| {
        let mut j = j.clone();
        let keep = j.steps.len().saturating_sub(20);
        j.steps.drain(..keep);
        serde_json::to_value(j).unwrap_or(Value::Null)
    });
    let service = service_state();
    json!({
        "installed": d.installed,
        "version": d.version,
        "cli": d.cli,
        "portable": d.portable,
        "installDir": d.install_dir,
        "installedByYourMac": journal.as_ref().is_some_and(|j| j.windhawk.installed_by_your_mac),
        "journal": journal_json,
        "mods": list.iter().map(ModRow::json).collect::<Vec<_>>(),
        "accountConfigActive": !model::account_config_active(&list).is_empty(),
        "captionButtonsCustomizer": model::caption_buttons_customizer_on(&list),
        "state": state.name(),
        "detail": detail.or(cli_error).or(note),
        "service": { "exists": service.is_some(), "running": service == Some(true) },
        "elevated": is_elevated(),
        "running": BUSY.load(Ordering::SeqCst),
        "paths": paths_json(),
        "preset": model::preset_json(),
        "pinned": { "version": model::WINDHAWK_VERSION, "url": model::WINDHAWK_URL, "size": model::WINDHAWK_SIZE, "sha256": model::WINDHAWK_SHA256 },
    })
}

/// `--deep-theme-status`: the same answer as deepTheme.status, on stdout.
pub fn status_cli() -> i32 {
    println!("{}", status());
    0
}

/// "deepTheme.status": answered from a worker thread (it may run windhawk-cli).
pub fn status_command(id: u64) -> Result<Option<Value>, String> {
    std::thread::Builder::new()
        .name("deep-theme-status".into())
        .spawn(move || emit(protocol::ok(id, status())))
        .map_err(|e| format!("could not start: {e}"))?;
    Ok(None)
}

/// "deepTheme.run" {action, installer?}: starts the elevated runner on a
/// worker thread and answers with its result when it has finished.
pub fn run_command(id: u64, a: &Value) -> Result<Option<Value>, String> {
    let action = arg_str(a, "action")
        .and_then(Action::parse)
        .ok_or("action must be apply, restore or uninstall")?;
    let installer = match arg_str(a, "installer") {
        Some(p) if action == Action::Apply && model::is_absolute_windows_exe(p) => {
            Some(p.to_owned())
        }
        Some(_) => {
            return Err("installer must be an absolute .exe path, and only for apply".into())
        }
        None => None,
    };
    if BUSY.swap(true, Ordering::SeqCst) {
        return Err("Deep theme is already being changed.".into());
    }
    let spawned = std::thread::Builder::new()
        .name("deep-theme-run".into())
        .spawn(move || {
            let v = run_elevated(action, installer.as_deref());
            BUSY.store(false, Ordering::SeqCst);
            emit(protocol::ok(id, v));
        });
    if let Err(e) = spawned {
        BUSY.store(false, Ordering::SeqCst);
        return Err(format!("could not start: {e}"));
    }
    Ok(None)
}

enum Launch {
    Started(HANDLE),
    Cancelled,
    Failed(String),
}

fn launch_elevated(plan: &Path, result: &Path) -> Launch {
    let exe = match std::env::current_exe() {
        Ok(p) => p,
        Err(e) => return Launch::Failed(format!("could not find the helper: {e}")),
    };
    let (p, r) = (plan.to_string_lossy(), result.to_string_lossy());
    if p.contains('"') || r.contains('"') {
        return Launch::Failed("a path contains a quote".into());
    }
    let params = wide(&format!("--deep-theme \"{p}\" --result \"{r}\""));
    let file = wide_path(&exe);
    let verb = wide("runas");
    let mut sei = SHELLEXECUTEINFOW {
        cbSize: std::mem::size_of::<SHELLEXECUTEINFOW>() as u32,
        fMask: SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI,
        // The administrator prompt belongs to the window the person clicked in.
        hwnd: unsafe { GetForegroundWindow() },
        lpVerb: PCWSTR(verb.as_ptr()),
        lpFile: PCWSTR(file.as_ptr()),
        lpParameters: PCWSTR(params.as_ptr()),
        nShow: SW_HIDE.0,
        ..Default::default()
    };
    match unsafe { ShellExecuteExW(&mut sei) } {
        Ok(()) if !sei.hProcess.is_invalid() => Launch::Started(sei.hProcess),
        Ok(()) => Launch::Failed("Windows started no process".into()),
        Err(e) if e.code() == ERROR_CANCELLED.to_hresult() => Launch::Cancelled,
        Err(e) => Launch::Failed(e.message()),
    }
}

/// Relays new progress lines while the runner works.
struct ProgressTail {
    offset: u64,
    nonce: String,
}

impl ProgressTail {
    fn poll(&mut self) {
        let Ok(mut f) = File::open(progress_path()) else {
            return;
        };
        let len = f.metadata().map(|m| m.len()).unwrap_or(0);
        if len < self.offset {
            self.offset = 0; // a new run truncated it
        }
        if len == self.offset || f.seek(SeekFrom::Start(self.offset)).is_err() {
            return;
        }
        let mut s = String::new();
        if f.read_to_string(&mut s).is_err() {
            return;
        }
        // Only whole lines; the rest is read next time.
        let upto = s.rfind('\n').map(|i| i + 1).unwrap_or(0);
        for line in s[..upto].lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            // A line left from an earlier run is not this run's progress.
            if v.get("nonce").and_then(Value::as_str) == Some(self.nonce.as_str()) {
                emit(event("deepTheme.progress", v));
            }
        }
        self.offset += upto as u64;
    }
}

fn run_elevated(action: Action, installer: Option<&str>) -> Value {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
    let nonce = format!(
        "{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let plan_path = super::util::local_app_data()
        .join("YourMac")
        .join("deep-theme-plan.json");
    if let Some(dir) = plan_path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let plan = model::plan_json(action, installer, &nonce);
    if let Err(e) = std::fs::write(&plan_path, plan.to_string()) {
        return failure("plan", format!("could not write the plan: {e}"));
    }
    let result_path = data_dir().join("result.json");
    emit(event(
        "deepTheme.progress",
        json!({ "step": "elevate", "detail": { "action": action.name() } }),
    ));
    let process = match launch_elevated(&plan_path, &result_path) {
        Launch::Started(h) => h,
        Launch::Cancelled => {
            let _ = std::fs::remove_file(&plan_path);
            return json!({ "ok": false, "cancelled": true, "error": "The administrator prompt was declined, so nothing was changed." });
        }
        Launch::Failed(e) => {
            let _ = std::fs::remove_file(&plan_path);
            return failure(
                "elevate",
                format!("The administrator prompt could not be shown: {e}"),
            );
        }
    };
    let mut tail = ProgressTail {
        offset: 0,
        nonce: nonce.clone(),
    };
    let start = Instant::now();
    let mut exit_code = 0u32;
    let finished = loop {
        if unsafe { WaitForSingleObject(process, 500) } == WAIT_OBJECT_0 {
            break true;
        }
        tail.poll();
        if start.elapsed() > T_RUNNER {
            break false;
        }
    };
    tail.poll();
    unsafe {
        let _ = GetExitCodeProcess(process, &mut exit_code);
        let _ = CloseHandle(process);
    }
    let _ = std::fs::remove_file(&plan_path);
    if !finished {
        return failure("timeout", "The Deep theme change is taking more than an hour. It keeps running; check again later.");
    }
    let result = std::fs::read_to_string(&result_path)
        .ok()
        .and_then(|t| serde_json::from_str::<Value>(&t).ok())
        .filter(|v| v.get("nonce").and_then(Value::as_str) == Some(nonce.as_str()));
    match result {
        Some(mut v) => {
            v["exitCode"] = json!(exit_code);
            v
        }
        None => failure(
            "runner",
            match exit_code {
                3 => "The change needs administrator permission.".to_owned(),
                4 => "YourMac could not prepare its protected folder in ProgramData.".to_owned(),
                5 => "Another Deep theme change is still running.".to_owned(),
                c => format!("The Deep theme helper stopped without a result (code {c})."),
            },
        ),
    }
}

/// Where the runner keeps its files (reported by deepTheme.status).
fn paths_json() -> Value {
    json!({ "dir": data_dir(), "journal": journal_path(), "progress": progress_path() })
}
