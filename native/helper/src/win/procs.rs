//! Process list and system counters for Activity Monitor, without PowerShell.

use serde_json::{json, Value};
use windows::Win32::Foundation::{CloseHandle, FILETIME};
use windows::Win32::System::Diagnostics::ToolHelp::*;
use windows::Win32::System::ProcessStatus::{
    GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS, PROCESS_MEMORY_COUNTERS_EX,
};
use windows::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
use windows::Win32::System::Threading::{
    GetProcessTimes, GetSystemTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
};

fn ft(f: &FILETIME) -> u64 {
    (u64::from(f.dwHighDateTime) << 32) | u64::from(f.dwLowDateTime)
}

pub fn list() -> Result<Value, String> {
    let mut out = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).map_err(|e| e.to_string())?;
        let mut e = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut more = Process32FirstW(snap, &mut e).is_ok();
        while more {
            let name_len = e
                .szExeFile
                .iter()
                .position(|&c| c == 0)
                .unwrap_or(e.szExeFile.len());
            let name = String::from_utf16_lossy(&e.szExeFile[..name_len]);
            let (mut cpu, mut ws, mut private) = (Value::Null, Value::Null, Value::Null);
            if let Ok(h) = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, e.th32ProcessID) {
                let (mut c, mut x, mut k, mut u) = Default::default();
                if GetProcessTimes(h, &mut c, &mut x, &mut k, &mut u).is_ok() {
                    cpu = json!(ft(&k) + ft(&u));
                }
                let mut m = PROCESS_MEMORY_COUNTERS_EX {
                    cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32,
                    ..Default::default()
                };
                if GetProcessMemoryInfo(
                    h,
                    &mut m as *mut PROCESS_MEMORY_COUNTERS_EX as *mut PROCESS_MEMORY_COUNTERS,
                    m.cb,
                )
                .is_ok()
                {
                    ws = json!(m.WorkingSetSize);
                    private = json!(m.PrivateUsage);
                }
                let _ = CloseHandle(h);
            }
            out.push(json!({
                "pid": e.th32ProcessID,
                "ppid": e.th32ParentProcessID,
                "name": name,
                "threads": e.cntThreads,
                "cpuTime": cpu,
                "workingSet": ws,
                "privateBytes": private,
            }));
            more = Process32NextW(snap, &mut e).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    Ok(Value::Array(out))
}

pub fn system() -> Value {
    let mut mem = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    let (mut idle, mut kernel, mut user) = (
        FILETIME::default(),
        FILETIME::default(),
        FILETIME::default(),
    );
    unsafe {
        let _ = GlobalMemoryStatusEx(&mut mem);
        let _ = GetSystemTimes(Some(&mut idle), Some(&mut kernel), Some(&mut user));
    }
    json!({
        "totalMemory": mem.ullTotalPhys,
        "availableMemory": mem.ullAvailPhys,
        "memoryLoad": mem.dwMemoryLoad,
        "idleTime": ft(&idle),
        "kernelTime": ft(&kernel),
        "userTime": ft(&user),
        "cpus": std::thread::available_parallelism().map(|n| n.get()).unwrap_or(1),
    })
}
