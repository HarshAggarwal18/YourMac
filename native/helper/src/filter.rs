//! Decides which top-level windows count as "app windows": the ones Windows'
//! own Alt+Tab shows. Platform independent so the rules are unit tested.

pub const WS_CHILD: u32 = 0x4000_0000;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_APPWINDOW: u32 = 0x0004_0000;
pub const WS_EX_NOACTIVATE: u32 = 0x0800_0000;

/// Shell and system surfaces that are never apps, even when visible.
const SHELL_CLASSES: &[&str] = &[
    "Progman",
    "WorkerW",
    "Shell_TrayWnd",
    "Shell_SecondaryTrayWnd",
    "Windows.UI.Core.CoreWindow",
    "XamlExplorerHostIslandWindow",
    "ForegroundStaging",
    "MultitaskingViewFrame",
    "TaskListThumbnailWnd",
    "NotifyIconOverflowWindow",
    "TopLevelWindowForOverflowXamlIsland",
    "Shell_InputSwitchTopLevelWindow",
    "EdgeUiInputTopWndClass",
    "ApplicationManager_ImmersiveShellWindow",
    "Windows.Internal.Shell.TabProxyWindow",
    "ThumbnailDeviceHelperWnd",
    "#32768",
    "tooltips_class32",
    "IME",
    "MSCTFIME UI",
];

#[derive(Clone, Debug, Default)]
pub struct WinAttrs {
    pub visible: bool,
    pub style: u32,
    pub ex_style: u32,
    pub has_owner: bool,
    pub cloaked: bool,
    pub title: String,
    pub class: String,
    pub pid: u32,
}

pub fn is_app_window(a: &WinAttrs, excluded_pids: &[u32]) -> bool {
    if !a.visible || a.cloaked || a.style & WS_CHILD != 0 {
        return false;
    }
    if excluded_pids.contains(&a.pid) {
        return false;
    }
    if SHELL_CLASSES.iter().any(|c| *c == a.class) {
        return false;
    }
    if a.title.trim().is_empty() {
        return false;
    }
    if a.ex_style & WS_EX_APPWINDOW != 0 {
        return true;
    }
    if a.ex_style & WS_EX_TOOLWINDOW != 0 || a.ex_style & WS_EX_NOACTIVATE != 0 {
        return false;
    }
    !a.has_owner
}

#[cfg(test)]
mod tests {
    use super::*;

    fn app() -> WinAttrs {
        WinAttrs {
            visible: true,
            title: "Untitled - Notepad".into(),
            class: "Notepad".into(),
            pid: 42,
            ..Default::default()
        }
    }

    #[test]
    fn ordinary_window_is_an_app() {
        assert!(is_app_window(&app(), &[]));
    }

    #[test]
    fn hidden_cloaked_untitled_and_child_windows_are_not() {
        assert!(!is_app_window(
            &WinAttrs {
                visible: false,
                ..app()
            },
            &[]
        ));
        assert!(
            !is_app_window(
                &WinAttrs {
                    cloaked: true,
                    ..app()
                },
                &[]
            ),
            "other virtual desktops and suspended UWP apps are cloaked"
        );
        assert!(!is_app_window(
            &WinAttrs {
                title: "  ".into(),
                ..app()
            },
            &[]
        ));
        assert!(!is_app_window(
            &WinAttrs {
                style: WS_CHILD,
                ..app()
            },
            &[]
        ));
    }

    #[test]
    fn our_own_windows_are_excluded() {
        assert!(!is_app_window(&app(), &[7, 42]));
    }

    #[test]
    fn tool_and_owned_windows_are_not_apps_unless_appwindow() {
        assert!(!is_app_window(
            &WinAttrs {
                ex_style: WS_EX_TOOLWINDOW,
                ..app()
            },
            &[]
        ));
        assert!(!is_app_window(
            &WinAttrs {
                ex_style: WS_EX_NOACTIVATE,
                ..app()
            },
            &[]
        ));
        assert!(
            !is_app_window(
                &WinAttrs {
                    has_owner: true,
                    ..app()
                },
                &[]
            ),
            "dialogs belong to their owner"
        );
        assert!(is_app_window(
            &WinAttrs {
                has_owner: true,
                ex_style: WS_EX_APPWINDOW,
                ..app()
            },
            &[]
        ));
        assert!(is_app_window(
            &WinAttrs {
                ex_style: WS_EX_APPWINDOW | WS_EX_TOOLWINDOW,
                ..app()
            },
            &[]
        ));
    }

    #[test]
    fn shell_surfaces_are_never_apps() {
        for class in [
            "Progman",
            "Shell_TrayWnd",
            "Windows.UI.Core.CoreWindow",
            "XamlExplorerHostIslandWindow",
        ] {
            assert!(
                !is_app_window(
                    &WinAttrs {
                        class: class.into(),
                        ..app()
                    },
                    &[]
                ),
                "{class}"
            );
        }
        assert!(
            is_app_window(
                &WinAttrs {
                    class: "ApplicationFrameWindow".into(),
                    ..app()
                },
                &[]
            ),
            "UWP app frames are apps"
        );
    }
}
