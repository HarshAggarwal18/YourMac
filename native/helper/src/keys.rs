//! Global shortcut state machine, fed by the low-level keyboard hook.
//!
//! It is platform independent so that every rule below is unit tested on any OS.
//! The hook asks it, for every physical key event, whether to pass the key on to
//! Windows or swallow it, which shortcut events to report to Electron, and which
//! keys to inject afterwards.
//!
//! Key mapping (Windows keyboard → Mac meaning): Alt sits where ⌘ sits, so
//! system-level ⌘ shortcuts use Alt. In-app shortcuts keep Ctrl, as every Windows
//! program does, so Ctrl+Tab still switches browser tabs.
//!
//! Masking: Windows opens the Start menu when the Windows key is pressed and
//! released with nothing in between, and classic apps highlight their menu bar on a
//! lone Alt press. When we swallow a key while Alt or Win is held, Windows never
//! saw that key, so the release would look "lone". We then swallow the release and
//! inject an unassigned key (0xE8) followed by the release, which is the technique
//! AutoHotkey uses ("menu mask key").

pub const VK_BACK: u32 = 0x08;
pub const VK_TAB: u32 = 0x09;
pub const VK_RETURN: u32 = 0x0D;
pub const VK_SHIFT: u32 = 0x10;
pub const VK_CONTROL: u32 = 0x11;
pub const VK_MENU: u32 = 0x12;
pub const VK_ESCAPE: u32 = 0x1B;
pub const VK_SPACE: u32 = 0x20;
pub const VK_LEFT: u32 = 0x25;
pub const VK_RIGHT: u32 = 0x27;
pub const VK_3: u32 = 0x33;
pub const VK_4: u32 = 0x34;
pub const VK_5: u32 = 0x35;
pub const VK_A: u32 = 0x41;
pub const VK_D: u32 = 0x44;
pub const VK_H: u32 = 0x48;
pub const VK_M: u32 = 0x4D;
pub const VK_N: u32 = 0x4E;
pub const VK_Q: u32 = 0x51;
pub const VK_S: u32 = 0x53;
pub const VK_LWIN: u32 = 0x5B;
pub const VK_RWIN: u32 = 0x5C;
pub const VK_LSHIFT: u32 = 0xA0;
pub const VK_RSHIFT: u32 = 0xA1;
pub const VK_LCONTROL: u32 = 0xA2;
pub const VK_RCONTROL: u32 = 0xA3;
pub const VK_LMENU: u32 = 0xA4;
pub const VK_RMENU: u32 = 0xA5;
pub const VK_OEM_3: u32 = 0xC0; // ` on US layouts
/// The Copilot key on newer laptops sends LShift+LWin+F23.
pub const VK_F23: u32 = 0x86;
/// Unassigned virtual key used to mask lone Win/Alt releases.
pub const VK_MASK: u32 = 0xE8;

/// Every shortcut the helper can report. The numeric value is the bit in the
/// enabled mask that Electron sends with `hotkeys.set`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Hotkey {
    Switcher = 0,
    AppWindows = 1,
    Spotlight = 2,
    Launchpad = 3,
    MissionControl = 4,
    ShowDesktop = 5,
    ControlCenter = 6,
    NotificationCenter = 7,
    ForceQuit = 8,
    Lock = 9,
    Screenshot = 10,
    ScreenshotArea = 11,
    ScreenshotWindow = 12,
}

impl Hotkey {
    pub const ALL: [Hotkey; 13] = [
        Hotkey::Switcher,
        Hotkey::AppWindows,
        Hotkey::Spotlight,
        Hotkey::Launchpad,
        Hotkey::MissionControl,
        Hotkey::ShowDesktop,
        Hotkey::ControlCenter,
        Hotkey::NotificationCenter,
        Hotkey::ForceQuit,
        Hotkey::Lock,
        Hotkey::Screenshot,
        Hotkey::ScreenshotArea,
        Hotkey::ScreenshotWindow,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Hotkey::Switcher => "switcher",
            Hotkey::AppWindows => "appWindows",
            Hotkey::Spotlight => "spotlight",
            Hotkey::Launchpad => "launchpad",
            Hotkey::MissionControl => "missionControl",
            Hotkey::ShowDesktop => "showDesktop",
            Hotkey::ControlCenter => "controlCenter",
            Hotkey::NotificationCenter => "notificationCenter",
            Hotkey::ForceQuit => "forceQuit",
            Hotkey::Lock => "lock",
            Hotkey::Screenshot => "screenshot",
            Hotkey::ScreenshotArea => "screenshotArea",
            Hotkey::ScreenshotWindow => "screenshotWindow",
        }
    }

    pub fn from_id(id: &str) -> Option<Hotkey> {
        Hotkey::ALL.iter().copied().find(|h| h.id() == id)
    }

    pub fn bit(self) -> u64 {
        1u64 << (self as u32)
    }
}

pub const ALL_ENABLED: u64 = (1u64 << Hotkey::ALL.len()) - 1;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Mods {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub win: bool,
}

impl Mods {
    const fn new(ctrl: bool, alt: bool, shift: bool, win: bool) -> Mods {
        Mods {
            ctrl,
            alt,
            shift,
            win,
        }
    }
}

/// Chords for the simple (press-once) shortcuts. The switcher and the Windows key
/// tap are handled separately because they depend on holding and releasing keys.
const CHORDS: &[(Hotkey, Mods, u32)] = &[
    (
        Hotkey::Spotlight,
        Mods::new(false, true, false, false),
        VK_SPACE,
    ),
    (
        Hotkey::Spotlight,
        Mods::new(false, false, false, true),
        VK_S,
    ),
    (
        Hotkey::AppWindows,
        Mods::new(false, true, false, false),
        VK_OEM_3,
    ),
    (
        Hotkey::AppWindows,
        Mods::new(false, true, true, false),
        VK_OEM_3,
    ),
    (
        Hotkey::MissionControl,
        Mods::new(false, false, false, true),
        VK_TAB,
    ),
    (
        Hotkey::ShowDesktop,
        Mods::new(false, false, false, true),
        VK_D,
    ),
    (
        Hotkey::ShowDesktop,
        Mods::new(false, false, false, true),
        VK_M,
    ),
    (
        Hotkey::ControlCenter,
        Mods::new(false, false, false, true),
        VK_A,
    ),
    (
        Hotkey::NotificationCenter,
        Mods::new(false, false, false, true),
        VK_N,
    ),
    (
        Hotkey::Launchpad,
        Mods::new(true, false, false, false),
        VK_ESCAPE,
    ),
    (
        Hotkey::ForceQuit,
        Mods::new(false, true, false, true),
        VK_ESCAPE,
    ),
    (Hotkey::Lock, Mods::new(true, true, false, false), VK_Q),
    (
        Hotkey::Screenshot,
        Mods::new(false, true, true, false),
        VK_3,
    ),
    (
        Hotkey::ScreenshotArea,
        Mods::new(false, true, true, false),
        VK_4,
    ),
    (
        Hotkey::ScreenshotWindow,
        Mods::new(false, true, true, false),
        VK_5,
    ),
];

/// The key above Tab, by scan code: ` on US layouts, ^ on German, ² on French.
/// Alt+<that key> cycles an app's windows whatever character it types, like the
/// Mac's ⌘`, so the hook reports it as VK_OEM_3 on every layout.
pub const SCAN_ABOVE_TAB: u32 = 0x29;
/// A virtual-key code no shortcut uses.
pub const VK_NONE: u32 = 0xFF;

/// The virtual-key code the shortcut machine sees for a physical key.
pub fn canonical_vk(vk: u32, scan: u32, extended: bool) -> u32 {
    if scan == SCAN_ABOVE_TAB && !extended {
        VK_OEM_3
    } else if vk == VK_OEM_3 {
        // VK_OEM_3 somewhere else (Ö on German, ' on UK): not the key above Tab.
        VK_NONE
    } else {
        vk
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KeyEventOut {
    Hotkey { id: &'static str, shift: bool },
    SwitcherStart { reverse: bool },
    SwitcherStep { delta: i32 },
    SwitcherCommit,
    SwitcherCancel,
    SwitcherAction { action: &'static str },
    Emergency,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Injected {
    pub vk: u32,
    pub down: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Outcome {
    pub swallow: bool,
    pub events: Vec<KeyEventOut>,
    /// Keys to inject, in order, after the hook returns.
    pub inject: Vec<Injected>,
}

#[derive(Default)]
pub struct Machine {
    pub enabled: bool,
    pub mask: u64,
    lctrl: bool,
    rctrl: bool,
    lalt: bool,
    ralt: bool,
    lshift: bool,
    rshift: bool,
    lwin: bool,
    rwin: bool,
    /// Non-modifier keys whose key-down we swallowed; their key-up is swallowed too.
    swallowed: Vec<u32>,
    /// Some key was swallowed during the current Alt hold.
    alt_needs_mask: bool,
    /// Some key was swallowed during the current Win hold.
    win_needs_mask: bool,
    /// Any other key (modifier or not) was pressed during the current Win hold.
    win_used: bool,
    /// Windows saw a non-modifier key during the current Win hold (e.g. Win+E),
    /// so it will not open Start on release and no mask is needed.
    win_passed: bool,
    switcher: bool,
}

fn is_modifier(vk: u32) -> bool {
    matches!(
        vk,
        VK_SHIFT
            | VK_CONTROL
            | VK_MENU
            | VK_LWIN
            | VK_RWIN
            | VK_LSHIFT
            | VK_RSHIFT
            | VK_LCONTROL
            | VK_RCONTROL
            | VK_LMENU
            | VK_RMENU
    )
}

impl Machine {
    pub fn new() -> Machine {
        Machine {
            enabled: true,
            mask: ALL_ENABLED,
            ..Default::default()
        }
    }

    fn on(&self, h: Hotkey) -> bool {
        self.enabled && self.mask & h.bit() != 0
    }

    fn ctrl(&self) -> bool {
        self.lctrl || self.rctrl
    }

    /// AltGr on European layouts arrives as Ctrl + Right Alt. It types characters
    /// (AltGr+Q is @ on German keyboards), so it must never count as Alt or Ctrl.
    fn altgr(&self) -> bool {
        self.ralt && self.ctrl()
    }

    pub fn mods(&self) -> Mods {
        let altgr = self.altgr();
        Mods {
            ctrl: self.ctrl() && !altgr || (altgr && self.lalt),
            alt: self.lalt || (self.ralt && !altgr),
            shift: self.lshift || self.rshift,
            win: self.lwin || self.rwin,
        }
    }

    /// Ctrl+Alt+Shift+Backspace: restore Windows immediately and quit. Always active
    /// while the hook runs, whatever the enabled mask says. It matches the keys held
    /// with either Ctrl and either Alt, Right Alt included even where it is AltGr,
    /// so it works on every layout; AltGr+Shift+Backspace types nothing anyway.
    fn is_emergency(&self, vk: u32) -> bool {
        vk == VK_BACK
            && self.ctrl()
            && (self.lalt || self.ralt)
            && (self.lshift || self.rshift)
            && !self.win_held()
    }

    fn win_held(&self) -> bool {
        self.lwin || self.rwin
    }

    fn alt_held(&self) -> bool {
        self.lalt || self.ralt
    }

    /// Forget all held keys, e.g. after the session was locked and key-ups went to
    /// the secure desktop. Reports a cancel if the switcher was open.
    pub fn reset(&mut self) -> Vec<KeyEventOut> {
        let was = self.switcher;
        let (enabled, mask) = (self.enabled, self.mask);
        *self = Machine {
            enabled,
            mask,
            ..Default::default()
        };
        if was {
            vec![KeyEventOut::SwitcherCancel]
        } else {
            vec![]
        }
    }

    /// Resynchronises modifier state from the OS (GetAsyncKeyState) in case a
    /// key-up was missed. Only clears modifiers; it never invents a press.
    pub fn sync_released(&mut self, held: &dyn Fn(u32) -> bool) {
        for (flag, vk) in [
            (&mut self.lctrl, VK_LCONTROL),
            (&mut self.rctrl, VK_RCONTROL),
            (&mut self.lalt, VK_LMENU),
            (&mut self.ralt, VK_RMENU),
            (&mut self.lshift, VK_LSHIFT),
            (&mut self.rshift, VK_RSHIFT),
            (&mut self.lwin, VK_LWIN),
            (&mut self.rwin, VK_RWIN),
        ] {
            if *flag && !held(vk) {
                *flag = false;
            }
        }
    }

    fn set_modifier(&mut self, vk: u32, down: bool) {
        match vk {
            VK_LCONTROL | VK_CONTROL => self.lctrl = down,
            VK_RCONTROL => self.rctrl = down,
            VK_LMENU | VK_MENU => self.lalt = down,
            VK_RMENU => self.ralt = down,
            VK_LSHIFT | VK_SHIFT => self.lshift = down,
            VK_RSHIFT => self.rshift = down,
            VK_LWIN => self.lwin = down,
            VK_RWIN => self.rwin = down,
            _ => {}
        }
    }

    /// Feeds one physical key event. `vk` is the virtual key as the low-level hook
    /// reports it (left/right specific for modifiers).
    pub fn key(&mut self, vk: u32, down: bool) -> Outcome {
        let mut out = Outcome::default();
        if is_modifier(vk) {
            self.modifier(vk, down, &mut out);
            return out;
        }
        let out = self.key_inner(vk, down, out);
        if down && !out.swallow && self.win_held() {
            self.win_passed = true;
        }
        out
    }

    fn key_inner(&mut self, vk: u32, down: bool, mut out: Outcome) -> Outcome {
        if !down {
            if let Some(i) = self.swallowed.iter().position(|&k| k == vk) {
                self.swallowed.remove(i);
                out.swallow = true;
            }
            return out;
        }

        if self.win_held() {
            self.win_used = true;
        }
        let repeat = self.swallowed.contains(&vk);
        let mods = self.mods();

        if self.is_emergency(vk) {
            if !repeat {
                out.events.push(KeyEventOut::Emergency);
            }
            self.swallow_down(vk, &mut out);
            return out;
        }

        if self.switcher {
            self.switcher_key(vk, mods, &mut out);
            return out;
        }

        // Alt+Tab opens the app switcher; Alt+Shift+Tab opens it stepping backwards.
        if vk == VK_TAB && mods.alt && !mods.ctrl && !mods.win && self.on(Hotkey::Switcher) {
            self.switcher = true;
            out.events.push(KeyEventOut::SwitcherStart {
                reverse: mods.shift,
            });
            self.swallow_down(vk, &mut out);
            return out;
        }

        // The Copilot key arrives as LShift+LWin+F23 (either Shift is accepted).
        // It opens Spotlight, reported exactly like Alt+Space. Swallowing F23
        // stops Windows opening Copilot; the swallow inside a Win hold masks the
        // Win release (no Start menu), and the Win hold counts as used, so the
        // release is not a Launchpad tap.
        if vk == VK_F23 && mods.win && mods.shift && !mods.ctrl && !mods.alt {
            if self.on(Hotkey::Spotlight) {
                if !repeat {
                    out.events.push(KeyEventOut::Hotkey {
                        id: Hotkey::Spotlight.id(),
                        shift: false,
                    });
                }
                self.swallow_down(vk, &mut out);
            }
            return out;
        }

        if let Some(&(hotkey, _, _)) = CHORDS
            .iter()
            .find(|&&(h, m, k)| k == vk && m == mods && self.on(h))
        {
            if !repeat {
                out.events.push(KeyEventOut::Hotkey {
                    id: hotkey.id(),
                    shift: mods.shift,
                });
            }
            self.swallow_down(vk, &mut out);
        }
        out
    }

    fn swallow_down(&mut self, vk: u32, out: &mut Outcome) {
        out.swallow = true;
        if !self.swallowed.contains(&vk) {
            self.swallowed.push(vk);
        }
        if self.alt_held() {
            self.alt_needs_mask = true;
        }
        if self.win_held() {
            self.win_needs_mask = true;
        }
    }

    fn switcher_key(&mut self, vk: u32, mods: Mods, out: &mut Outcome) {
        match vk {
            VK_TAB => out.events.push(KeyEventOut::SwitcherStep {
                delta: if mods.shift { -1 } else { 1 },
            }),
            VK_OEM_3 => out.events.push(KeyEventOut::SwitcherStep { delta: -1 }),
            VK_RIGHT => out.events.push(KeyEventOut::SwitcherStep { delta: 1 }),
            VK_LEFT => out.events.push(KeyEventOut::SwitcherStep { delta: -1 }),
            VK_ESCAPE => {
                self.switcher = false;
                out.events.push(KeyEventOut::SwitcherCancel);
            }
            VK_RETURN => {
                self.switcher = false;
                out.events.push(KeyEventOut::SwitcherCommit);
            }
            VK_Q => out
                .events
                .push(KeyEventOut::SwitcherAction { action: "quit" }),
            VK_H => out
                .events
                .push(KeyEventOut::SwitcherAction { action: "hide" }),
            VK_M => out
                .events
                .push(KeyEventOut::SwitcherAction { action: "minimize" }),
            _ => {}
        }
        // Everything typed while the switcher is open belongs to the switcher.
        self.swallow_down(vk, out);
    }

    fn modifier(&mut self, vk: u32, down: bool, out: &mut Outcome) {
        let is_win = vk == VK_LWIN || vk == VK_RWIN;
        let is_alt = vk == VK_LMENU || vk == VK_RMENU || vk == VK_MENU;
        if down {
            let already = match vk {
                VK_LWIN => self.lwin,
                VK_RWIN => self.rwin,
                _ => false,
            };
            if is_win && !already && !self.win_held() {
                self.win_used = false;
                self.win_passed = false;
                self.win_needs_mask = false;
            } else if !is_win && self.win_held() {
                self.win_used = true;
            }
            if is_alt && !self.alt_held() {
                self.alt_needs_mask = false;
            }
            self.set_modifier(vk, true);
            return;
        }

        let was_tap = is_win && !self.win_used;
        self.set_modifier(vk, false);

        if is_alt && !self.alt_held() {
            if self.switcher {
                self.switcher = false;
                out.events.push(KeyEventOut::SwitcherCommit);
            }
            if self.alt_needs_mask {
                self.alt_needs_mask = false;
                Self::mask_release(vk, out);
            }
            return;
        }

        if is_win && !self.win_held() {
            let launch = was_tap && self.on(Hotkey::Launchpad);
            if launch {
                out.events.push(KeyEventOut::Hotkey {
                    id: Hotkey::Launchpad.id(),
                    shift: false,
                });
            }
            if launch || self.win_needs_mask || (self.enabled && self.win_used && !self.win_passed)
            {
                Self::mask_release(vk, out);
            }
            self.win_needs_mask = false;
            self.win_used = false;
            self.win_passed = false;
        }
    }

    fn mask_release(vk: u32, out: &mut Outcome) {
        out.swallow = true;
        out.inject.push(Injected {
            vk: VK_MASK,
            down: true,
        });
        out.inject.push(Injected {
            vk: VK_MASK,
            down: false,
        });
        out.inject.push(Injected { vk, down: false });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn press(m: &mut Machine, vk: u32) -> Outcome {
        m.key(vk, true)
    }
    fn release(m: &mut Machine, vk: u32) -> Outcome {
        m.key(vk, false)
    }
    fn masked(vk: u32) -> Vec<Injected> {
        vec![
            Injected {
                vk: VK_MASK,
                down: true,
            },
            Injected {
                vk: VK_MASK,
                down: false,
            },
            Injected { vk, down: false },
        ]
    }

    #[test]
    fn alt_tab_opens_steps_and_commits_switcher() {
        let mut m = Machine::new();
        assert_eq!(
            press(&mut m, VK_LMENU),
            Outcome::default(),
            "Alt itself passes through"
        );
        let o = press(&mut m, VK_TAB);
        assert!(o.swallow, "Windows' own Alt+Tab must never see the Tab");
        assert_eq!(
            o.events,
            vec![KeyEventOut::SwitcherStart { reverse: false }]
        );
        assert!(release(&mut m, VK_TAB).swallow);
        let o = press(&mut m, VK_TAB);
        assert_eq!(o.events, vec![KeyEventOut::SwitcherStep { delta: 1 }]);
        release(&mut m, VK_TAB);
        press(&mut m, VK_LSHIFT);
        assert_eq!(
            press(&mut m, VK_TAB).events,
            vec![KeyEventOut::SwitcherStep { delta: -1 }]
        );
        release(&mut m, VK_TAB);
        release(&mut m, VK_LSHIFT);
        let o = release(&mut m, VK_LMENU);
        assert_eq!(o.events, vec![KeyEventOut::SwitcherCommit]);
        assert!(
            o.swallow,
            "the real Alt release is replaced by a masked one"
        );
        assert_eq!(
            o.inject,
            masked(VK_LMENU),
            "a lone Alt release would open the app's menu bar"
        );
        // Everything is back to normal afterwards.
        assert_eq!(press(&mut m, VK_TAB), Outcome::default());
    }

    #[test]
    fn holding_tab_repeats_steps() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        press(&mut m, VK_TAB);
        assert_eq!(
            press(&mut m, VK_TAB).events,
            vec![KeyEventOut::SwitcherStep { delta: 1 }]
        );
        assert_eq!(
            press(&mut m, VK_TAB).events,
            vec![KeyEventOut::SwitcherStep { delta: 1 }]
        );
    }

    #[test]
    fn shift_alt_tab_starts_in_reverse() {
        let mut m = Machine::new();
        press(&mut m, VK_LSHIFT);
        press(&mut m, VK_LMENU);
        assert_eq!(
            press(&mut m, VK_TAB).events,
            vec![KeyEventOut::SwitcherStart { reverse: true }]
        );
    }

    #[test]
    fn escape_cancels_and_keys_inside_the_switcher_are_consumed() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        press(&mut m, VK_TAB);
        assert_eq!(
            press(&mut m, VK_RIGHT).events,
            vec![KeyEventOut::SwitcherStep { delta: 1 }]
        );
        assert_eq!(
            press(&mut m, VK_LEFT).events,
            vec![KeyEventOut::SwitcherStep { delta: -1 }]
        );
        assert_eq!(
            press(&mut m, VK_Q).events,
            vec![KeyEventOut::SwitcherAction { action: "quit" }]
        );
        let o = press(&mut m, 0x46); // F: would open the File menu without the switcher
        assert!(o.swallow && o.events.is_empty());
        assert_eq!(
            press(&mut m, VK_ESCAPE).events,
            vec![KeyEventOut::SwitcherCancel]
        );
        let o = release(&mut m, VK_LMENU);
        assert!(o.events.is_empty(), "no commit after a cancel");
        assert_eq!(o.inject, masked(VK_LMENU));
    }

    #[test]
    fn enter_commits_without_releasing_alt() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        press(&mut m, VK_TAB);
        assert_eq!(
            press(&mut m, VK_RETURN).events,
            vec![KeyEventOut::SwitcherCommit]
        );
        assert!(release(&mut m, VK_LMENU).events.is_empty());
    }

    #[test]
    fn alt_space_opens_spotlight_and_masks_alt() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        let o = press(&mut m, VK_SPACE);
        assert!(o.swallow, "Alt+Space would otherwise open the window menu");
        assert_eq!(
            o.events,
            vec![KeyEventOut::Hotkey {
                id: "spotlight",
                shift: false
            }]
        );
        assert!(
            press(&mut m, VK_SPACE).events.is_empty(),
            "auto-repeat does not reopen it"
        );
        assert!(release(&mut m, VK_SPACE).swallow);
        assert_eq!(release(&mut m, VK_LMENU).inject, masked(VK_LMENU));
    }

    #[test]
    fn plain_alt_tap_is_untouched() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        let o = release(&mut m, VK_LMENU);
        assert_eq!(
            o,
            Outcome::default(),
            "Alt alone still opens menus like Windows users expect"
        );
    }

    #[test]
    fn alt_combinations_we_do_not_own_pass_through() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        assert_eq!(
            press(&mut m, 0x73),
            Outcome::default(),
            "Alt+F4 stays Windows' close"
        );
        assert_eq!(release(&mut m, 0x73), Outcome::default());
        assert_eq!(release(&mut m, VK_LMENU), Outcome::default());
    }

    #[test]
    fn windows_key_tap_opens_launchpad_instead_of_start() {
        let mut m = Machine::new();
        assert_eq!(press(&mut m, VK_LWIN), Outcome::default());
        let o = release(&mut m, VK_LWIN);
        assert_eq!(
            o.events,
            vec![KeyEventOut::Hotkey {
                id: "launchpad",
                shift: false
            }]
        );
        assert!(o.swallow);
        assert_eq!(
            o.inject,
            masked(VK_LWIN),
            "the mask key stops the Start menu"
        );
    }

    #[test]
    fn windows_key_combinations_keep_working() {
        let mut m = Machine::new();
        press(&mut m, VK_LWIN);
        assert_eq!(
            press(&mut m, 0x45),
            Outcome::default(),
            "Win+E opens Explorer as usual"
        );
        release(&mut m, 0x45);
        assert_eq!(
            release(&mut m, VK_LWIN),
            Outcome::default(),
            "no launchpad, no mask needed"
        );
    }

    #[test]
    fn win_tab_opens_mission_control_and_masks_start() {
        let mut m = Machine::new();
        press(&mut m, VK_LWIN);
        let o = press(&mut m, VK_TAB);
        assert!(o.swallow, "Task View must not open");
        assert_eq!(
            o.events,
            vec![KeyEventOut::Hotkey {
                id: "missionControl",
                shift: false
            }]
        );
        release(&mut m, VK_TAB);
        let o = release(&mut m, VK_LWIN);
        assert!(o.events.is_empty(), "no launchpad after a combination");
        assert_eq!(o.inject, masked(VK_LWIN));
    }

    #[test]
    fn win_with_only_a_modifier_is_masked_but_does_not_launch() {
        let mut m = Machine::new();
        press(&mut m, VK_LWIN);
        press(&mut m, VK_LSHIFT);
        release(&mut m, VK_LSHIFT);
        let o = release(&mut m, VK_LWIN);
        assert!(o.events.is_empty());
        assert_eq!(o.inject, masked(VK_LWIN));
    }

    #[test]
    fn windows_desktop_and_panel_shortcuts_are_redirected() {
        for (vk, id) in [
            (VK_D, "showDesktop"),
            (VK_M, "showDesktop"),
            (VK_A, "controlCenter"),
            (VK_N, "notificationCenter"),
            (VK_S, "spotlight"),
        ] {
            let mut m = Machine::new();
            press(&mut m, VK_RWIN);
            assert_eq!(
                press(&mut m, vk).events,
                vec![KeyEventOut::Hotkey { id, shift: false }],
                "Win+{vk:#x}"
            );
        }
    }

    #[test]
    fn force_quit_lock_and_screenshots() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        press(&mut m, VK_LWIN);
        assert_eq!(
            press(&mut m, VK_ESCAPE).events,
            vec![KeyEventOut::Hotkey {
                id: "forceQuit",
                shift: false
            }]
        );

        let mut m = Machine::new();
        press(&mut m, VK_LCONTROL);
        press(&mut m, VK_LMENU);
        assert_eq!(
            press(&mut m, VK_Q).events,
            vec![KeyEventOut::Hotkey {
                id: "lock",
                shift: false
            }]
        );

        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        press(&mut m, VK_LSHIFT);
        assert_eq!(
            press(&mut m, VK_3).events,
            vec![KeyEventOut::Hotkey {
                id: "screenshot",
                shift: true
            }]
        );
        assert_eq!(
            press(&mut m, VK_4).events,
            vec![KeyEventOut::Hotkey {
                id: "screenshotArea",
                shift: true
            }]
        );
    }

    #[test]
    fn ctrl_tab_and_ctrl_space_belong_to_apps() {
        let mut m = Machine::new();
        press(&mut m, VK_LCONTROL);
        assert_eq!(
            press(&mut m, VK_TAB),
            Outcome::default(),
            "browser tab switching"
        );
        assert_eq!(
            press(&mut m, VK_SPACE),
            Outcome::default(),
            "input method switching"
        );
    }

    #[test]
    fn altgr_characters_are_never_taken() {
        // German layout: AltGr+Q types @. AltGr arrives as LCtrl + RAlt.
        let mut m = Machine::new();
        press(&mut m, VK_LCONTROL);
        press(&mut m, VK_RMENU);
        assert_eq!(press(&mut m, VK_Q), Outcome::default());
        assert_eq!(press(&mut m, VK_TAB), Outcome::default());
        // Right Alt alone still acts as Alt.
        let mut m = Machine::new();
        press(&mut m, VK_RMENU);
        assert_eq!(
            press(&mut m, VK_TAB).events,
            vec![KeyEventOut::SwitcherStart { reverse: false }]
        );
    }

    #[test]
    fn emergency_exit_works_even_when_disabled() {
        let mut m = Machine::new();
        m.enabled = false;
        press(&mut m, VK_LCONTROL);
        press(&mut m, VK_LMENU);
        press(&mut m, VK_LSHIFT);
        let o = press(&mut m, VK_BACK);
        assert_eq!(o.events, vec![KeyEventOut::Emergency]);
        assert!(o.swallow);
    }

    #[test]
    fn emergency_exit_works_with_right_alt_and_altgr() {
        for (ctrl, alt) in [
            (VK_LCONTROL, VK_RMENU),
            (VK_RCONTROL, VK_RMENU),
            (VK_RCONTROL, VK_LMENU),
        ] {
            let mut m = Machine::new();
            press(&mut m, ctrl);
            press(&mut m, alt);
            press(&mut m, VK_RSHIFT);
            let o = press(&mut m, VK_BACK);
            assert_eq!(o.events, vec![KeyEventOut::Emergency], "{ctrl:#x}+{alt:#x}");
            assert!(o.swallow);
        }
        // Not without Shift, and not with the Windows key.
        let mut m = Machine::new();
        press(&mut m, VK_LCONTROL);
        press(&mut m, VK_RMENU);
        assert!(press(&mut m, VK_BACK).events.is_empty());
        let mut m = Machine::new();
        press(&mut m, VK_LWIN);
        press(&mut m, VK_LCONTROL);
        press(&mut m, VK_LMENU);
        press(&mut m, VK_LSHIFT);
        assert!(press(&mut m, VK_BACK).events.is_empty());
    }

    #[test]
    fn the_key_above_tab_is_found_by_scan_code() {
        // US: VK_OEM_3 on scan 0x29.
        assert_eq!(canonical_vk(VK_OEM_3, SCAN_ABOVE_TAB, false), VK_OEM_3);
        // German: ^ is VK_OEM_5 on scan 0x29, and Ö is VK_OEM_3 on scan 0x27.
        assert_eq!(canonical_vk(0xDC, SCAN_ABOVE_TAB, false), VK_OEM_3);
        assert_eq!(canonical_vk(VK_OEM_3, 0x27, false), VK_NONE);
        // Everything else is unchanged.
        assert_eq!(canonical_vk(VK_TAB, 0x0F, false), VK_TAB);
        assert_eq!(canonical_vk(VK_LWIN, 0x5B, true), VK_LWIN);
    }

    #[test]
    fn disabled_or_masked_out_shortcuts_pass_through() {
        let mut m = Machine::new();
        m.enabled = false;
        press(&mut m, VK_LMENU);
        assert_eq!(press(&mut m, VK_TAB), Outcome::default());
        let mut m = Machine::new();
        m.enabled = false;
        press(&mut m, VK_LWIN);
        assert_eq!(
            release(&mut m, VK_LWIN),
            Outcome::default(),
            "Start opens normally when disabled"
        );

        let mut m = Machine::new();
        m.mask = ALL_ENABLED & !Hotkey::Launchpad.bit();
        press(&mut m, VK_LWIN);
        assert_eq!(
            release(&mut m, VK_LWIN),
            Outcome::default(),
            "Start opens when only Launchpad is off"
        );
        press(&mut m, VK_LMENU);
        assert_eq!(
            press(&mut m, VK_TAB).events,
            vec![KeyEventOut::SwitcherStart { reverse: false }]
        );
    }

    #[test]
    fn reset_cancels_an_open_switcher_and_clears_state() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        press(&mut m, VK_TAB);
        assert_eq!(m.reset(), vec![KeyEventOut::SwitcherCancel]);
        assert_eq!(press(&mut m, VK_TAB), Outcome::default());
        assert!(m.reset().is_empty());
        assert!(
            m.enabled && m.mask == ALL_ENABLED,
            "reset keeps the configuration"
        );
    }

    #[test]
    fn sync_clears_missed_releases() {
        let mut m = Machine::new();
        press(&mut m, VK_LMENU);
        m.sync_released(&|_| false);
        assert_eq!(
            press(&mut m, VK_TAB),
            Outcome::default(),
            "Alt was released while we were not looking"
        );
    }

    fn spotlight() -> Vec<KeyEventOut> {
        vec![KeyEventOut::Hotkey {
            id: "spotlight",
            shift: false,
        }]
    }

    #[test]
    fn copilot_key_opens_spotlight_not_copilot_and_not_launchpad() {
        // The order Windows reports for the key: LWin, LShift, F23, then releases.
        let mut m = Machine::new();
        assert_eq!(press(&mut m, VK_LWIN), Outcome::default());
        assert_eq!(press(&mut m, VK_LSHIFT), Outcome::default());
        let o = press(&mut m, VK_F23);
        assert!(o.swallow, "Windows must never see F23, or Copilot opens");
        assert_eq!(o.events, spotlight(), "the same event as Alt+Space");
        assert!(
            press(&mut m, VK_F23).events.is_empty(),
            "auto-repeat does not reopen it"
        );
        assert!(release(&mut m, VK_F23).swallow);
        assert_eq!(release(&mut m, VK_LSHIFT), Outcome::default());
        let o = release(&mut m, VK_LWIN);
        assert!(o.events.is_empty(), "no Launchpad: the Win hold was used");
        assert_eq!(o.inject, masked(VK_LWIN), "and no Start menu");

        // Shift first, and releases in another order.
        let mut m = Machine::new();
        press(&mut m, VK_LSHIFT);
        press(&mut m, VK_LWIN);
        assert_eq!(press(&mut m, VK_F23).events, spotlight());
        assert!(release(&mut m, VK_F23).swallow);
        let o = release(&mut m, VK_LWIN);
        assert!(o.events.is_empty());
        assert_eq!(o.inject, masked(VK_LWIN));
        assert_eq!(release(&mut m, VK_LSHIFT), Outcome::default());
    }

    #[test]
    fn a_windows_key_tap_still_opens_launchpad_after_the_copilot_key() {
        let mut m = Machine::new();
        press(&mut m, VK_LWIN);
        press(&mut m, VK_LSHIFT);
        press(&mut m, VK_F23);
        release(&mut m, VK_F23);
        release(&mut m, VK_LSHIFT);
        release(&mut m, VK_LWIN);
        press(&mut m, VK_LWIN);
        let o = release(&mut m, VK_LWIN);
        assert_eq!(
            o.events,
            vec![KeyEventOut::Hotkey {
                id: "launchpad",
                shift: false
            }]
        );
        assert_eq!(o.inject, masked(VK_LWIN));
    }

    #[test]
    fn copilot_key_is_left_to_windows_when_shortcuts_are_off() {
        let mut m = Machine::new();
        m.enabled = false;
        press(&mut m, VK_LWIN);
        press(&mut m, VK_LSHIFT);
        assert_eq!(press(&mut m, VK_F23), Outcome::default());
        assert_eq!(release(&mut m, VK_F23), Outcome::default());
        release(&mut m, VK_LSHIFT);
        assert_eq!(release(&mut m, VK_LWIN), Outcome::default());

        // Spotlight switched off alone: Copilot opens, and the Win release is
        // not masked because Windows saw F23.
        let mut m = Machine::new();
        m.mask = ALL_ENABLED & !Hotkey::Spotlight.bit();
        press(&mut m, VK_LWIN);
        press(&mut m, VK_LSHIFT);
        assert_eq!(press(&mut m, VK_F23), Outcome::default());
        release(&mut m, VK_F23);
        release(&mut m, VK_LSHIFT);
        assert_eq!(release(&mut m, VK_LWIN), Outcome::default());
    }

    #[test]
    fn f23_without_the_copilot_chord_passes_through() {
        let mut m = Machine::new();
        assert_eq!(press(&mut m, VK_F23), Outcome::default(), "plain F23");
        release(&mut m, VK_F23);
        let mut m = Machine::new();
        press(&mut m, VK_LWIN);
        assert_eq!(press(&mut m, VK_F23), Outcome::default(), "Win+F23");
        release(&mut m, VK_F23);
        let mut m = Machine::new();
        press(&mut m, VK_LCONTROL);
        press(&mut m, VK_LWIN);
        press(&mut m, VK_LSHIFT);
        assert_eq!(
            press(&mut m, VK_F23),
            Outcome::default(),
            "Ctrl+Win+Shift+F23"
        );
    }

    #[test]
    fn hotkey_ids_round_trip() {
        for h in Hotkey::ALL {
            assert_eq!(Hotkey::from_id(h.id()), Some(h));
        }
        assert_eq!(Hotkey::from_id("nope"), None);
        assert_eq!(ALL_ENABLED.count_ones() as usize, Hotkey::ALL.len());
    }
}
