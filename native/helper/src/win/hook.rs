//! Low-level keyboard hook on its own thread. The hook only runs the state
//! machine in `keys.rs` and hands results to other threads, so it always returns
//! well within Windows' hook timeout.

use super::{emit, post_server, WM_APP_EMERGENCY};
use crate::keys::{
    KeyEventOut, Machine, VK_LCONTROL, VK_LMENU, VK_LSHIFT, VK_LWIN, VK_RCONTROL, VK_RMENU,
    VK_RSHIFT, VK_RWIN,
};
use crate::protocol::event;
use serde_json::json;
use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::*;
use windows::Win32::UI::WindowsAndMessaging::*;

/// dwExtraInfo on keys we inject, so the hook lets them through untouched.
pub const MARKER: usize = 0x594D_4143; // "YMAC"
const WM_HOOK_INJECT: u32 = WM_APP + 60;
const WM_HOOK_RESET: u32 = WM_APP + 61;

pub static ENABLED: AtomicBool = AtomicBool::new(false);
pub static MASK: AtomicU64 = AtomicU64::new(crate::keys::ALL_ENABLED);
static THREAD: AtomicU32 = AtomicU32::new(0);

thread_local! {
    static MACHINE: RefCell<Machine> = RefCell::new(Machine::new());
    static PENDING: RefCell<Vec<crate::keys::Injected>> = const { RefCell::new(Vec::new()) };
}

fn is_modifier_vk(vk: u32) -> bool {
    matches!(
        vk,
        VK_LCONTROL
            | VK_RCONTROL
            | VK_LMENU
            | VK_RMENU
            | VK_LWIN
            | VK_RWIN
            | VK_LSHIFT
            | VK_RSHIFT
            | 0x10
            | 0x11
            | 0x12
    )
}

pub fn report(events: Vec<KeyEventOut>) {
    for e in events {
        let line = match e {
            KeyEventOut::Hotkey { id, shift } => {
                event("hotkey", json!({ "id": id, "shift": shift }))
            }
            KeyEventOut::SwitcherStart { reverse } => {
                event("switcher", json!({ "type": "start", "reverse": reverse }))
            }
            KeyEventOut::SwitcherStep { delta } => {
                event("switcher", json!({ "type": "step", "delta": delta }))
            }
            KeyEventOut::SwitcherCommit => event("switcher", json!({ "type": "commit" })),
            KeyEventOut::SwitcherCancel => event("switcher", json!({ "type": "cancel" })),
            KeyEventOut::SwitcherAction { action } => {
                event("switcher", json!({ "type": "action", "action": action }))
            }
            KeyEventOut::Emergency => {
                post_server(WM_APP_EMERGENCY);
                event("emergency", json!({}))
            }
        };
        emit(line);
    }
}

unsafe extern "system" fn proc(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code < 0 {
        return unsafe { CallNextHookEx(None, code, wp, lp) };
    }
    let k = unsafe { &*(lp.0 as *const KBDLLHOOKSTRUCT) };
    if k.dwExtraInfo == MARKER {
        return unsafe { CallNextHookEx(None, code, wp, lp) };
    }
    let msg = wp.0 as u32;
    let down = msg == WM_KEYDOWN || msg == WM_SYSKEYDOWN;
    // LLKHF_EXTENDED is bit 0 of the flags.
    let vk = crate::keys::canonical_vk(k.vkCode, k.scanCode, k.flags.0 & 1 != 0);
    let outcome = MACHINE.with(|m| {
        let mut m = m.borrow_mut();
        m.enabled = ENABLED.load(Ordering::Relaxed);
        m.mask = MASK.load(Ordering::Relaxed);
        if down && !is_modifier_vk(vk) {
            m.sync_released(&|v| unsafe { GetAsyncKeyState(v as i32) } < 0);
        }
        m.key(vk, down)
    });
    if !outcome.events.is_empty() {
        report(outcome.events);
    }
    if !outcome.inject.is_empty() {
        PENDING.with(|p| p.borrow_mut().extend(outcome.inject));
        unsafe {
            let _ = PostThreadMessageW(GetCurrentThreadId(), WM_HOOK_INJECT, WPARAM(0), LPARAM(0));
        }
    }
    if outcome.swallow {
        LRESULT(1)
    } else {
        unsafe { CallNextHookEx(None, code, wp, lp) }
    }
}

pub fn send_keys(keys: &[crate::keys::Injected], extra: usize) -> u32 {
    let inputs: Vec<INPUT> = keys
        .iter()
        .map(|k| {
            let mut flags = if k.down {
                KEYBD_EVENT_FLAGS(0)
            } else {
                KEYEVENTF_KEYUP
            };
            if matches!(k.vk, VK_RMENU | VK_RCONTROL | VK_LWIN | VK_RWIN) {
                flags |= KEYEVENTF_EXTENDEDKEY;
            }
            let scan = unsafe { MapVirtualKeyW(k.vk, MAPVK_VK_TO_VSC) } as u16;
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(k.vk as u16),
                        wScan: scan,
                        dwFlags: flags,
                        time: 0,
                        dwExtraInfo: extra,
                    },
                },
            }
        })
        .collect();
    unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) }
}

/// Starts the hook thread once. Later calls only change ENABLED/MASK.
pub fn start() -> Result<(), String> {
    if THREAD.load(Ordering::SeqCst) != 0 {
        return Ok(());
    }
    let (tx, rx) = std::sync::mpsc::channel::<Result<u32, String>>();
    std::thread::Builder::new()
        .name("keyboard-hook".into())
        .spawn(move || unsafe {
            let hinst = GetModuleHandleW(None).unwrap_or_default();
            let hook = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(proc), Some(hinst.into()), 0) {
                Ok(h) => h,
                Err(e) => {
                    let _ = tx.send(Err(format!("SetWindowsHookEx failed: {e}")));
                    return;
                }
            };
            let _ = tx.send(Ok(GetCurrentThreadId()));
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                match msg.message {
                    WM_HOOK_INJECT => {
                        let keys: Vec<_> = PENDING.with(|p| p.borrow_mut().drain(..).collect());
                        send_keys(&keys, MARKER);
                    }
                    WM_HOOK_RESET => {
                        let events = MACHINE.with(|m| m.borrow_mut().reset());
                        report(events);
                    }
                    _ => {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }
                }
            }
            let _ = UnhookWindowsHookEx(hook);
        })
        .map_err(|e| e.to_string())?;
    let id = rx.recv().map_err(|e| e.to_string())??;
    THREAD.store(id, Ordering::SeqCst);
    Ok(())
}

pub fn running() -> bool {
    THREAD.load(Ordering::SeqCst) != 0
}

/// Forget held keys (after lock/unlock or a secure-desktop switch).
pub fn reset() {
    let t = THREAD.load(Ordering::SeqCst);
    if t != 0 {
        unsafe {
            let _ = PostThreadMessageW(t, WM_HOOK_RESET, WPARAM(0), LPARAM(0));
        }
    }
}

pub fn stop() {
    let t = THREAD.swap(0, Ordering::SeqCst);
    ENABLED.store(false, Ordering::SeqCst);
    if t != 0 {
        unsafe {
            let _ = PostThreadMessageW(t, WM_QUIT, WPARAM(0), LPARAM(0));
        }
    }
}
