//! Real lock, sleep, restart, shut down and sign out.

use windows::Win32::Foundation::{CloseHandle, HANDLE, LUID};
use windows::Win32::Security::{
    AdjustTokenPrivileges, LookupPrivilegeValueW, LUID_AND_ATTRIBUTES, SE_PRIVILEGE_ENABLED,
    SE_SHUTDOWN_NAME, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
};
use windows::Win32::System::Power::SetSuspendState;
use windows::Win32::System::Shutdown::*;
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

fn enable_shutdown_privilege() -> Result<(), String> {
    unsafe {
        let mut token = HANDLE::default();
        OpenProcessToken(
            GetCurrentProcess(),
            TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY,
            &mut token,
        )
        .map_err(|e| e.to_string())?;
        let mut luid = LUID::default();
        let r = LookupPrivilegeValueW(None, SE_SHUTDOWN_NAME, &mut luid);
        if r.is_ok() {
            let tp = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [LUID_AND_ATTRIBUTES {
                    Luid: luid,
                    Attributes: SE_PRIVILEGE_ENABLED,
                }],
            };
            let _ = AdjustTokenPrivileges(token, false, Some(&tp), 0, None, None);
        }
        let _ = CloseHandle(token);
        r.map_err(|e| e.to_string())
    }
}

pub fn run(action: &str) -> Result<(), String> {
    let reason = SHTDN_REASON_MAJOR_OTHER | SHTDN_REASON_FLAG_PLANNED;
    unsafe {
        match action {
            "lock" => LockWorkStation().map_err(|e| e.to_string()),
            "sleep" => {
                if SetSuspendState(0, 0, 0) != 0 {
                    Ok(())
                } else {
                    Err("Windows refused to sleep".into())
                }
            }
            "logout" => ExitWindowsEx(EWX_LOGOFF, reason).map_err(|e| e.to_string()),
            "shutdown" => {
                enable_shutdown_privilege()?;
                ExitWindowsEx(EWX_SHUTDOWN | EWX_POWEROFF, reason).map_err(|e| e.to_string())
            }
            "restart" => {
                enable_shutdown_privilege()?;
                ExitWindowsEx(EWX_REBOOT, reason).map_err(|e| e.to_string())
            }
            _ => Err(format!("unknown power action {action}")),
        }
    }
}
