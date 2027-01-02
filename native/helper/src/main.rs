#![cfg_attr(not(windows), allow(dead_code))]
//! yourmac-helper: the native side of YourMac's Windows shell mode.
//! Run with no arguments (or --serve) to speak the JSON-lines protocol on
//! stdin/stdout. Other modes: --restore, --selftest, --version, and the one-shot
//! installed-app subcommands --apps-list, --apps-icons, --apps-launch and
//! --apps-open.

mod apps;
mod cursors;
mod deep_theme;
mod filter;
mod genie;
mod keys;
mod protocol;
mod state;
mod traffic;
mod tweaks;
#[cfg(windows)]
mod win;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    #[cfg(windows)]
    {
        // Deep theme (Windhawk): the elevated one-shot runner and its status.
        match args.get(1).map(String::as_str) {
            Some("--deep-theme") => std::process::exit(win::deep_theme::runner_cli(&args)),
            Some("--deep-theme-status") => std::process::exit(win::deep_theme::status_cli()),
            _ => {}
        }
        std::process::exit(win::main(&args));
    }
    #[cfg(not(windows))]
    {
        let _ = args;
        eprintln!("yourmac-helper only runs on Windows. Its platform-independent logic is covered by `cargo test`.");
        std::process::exit(2);
    }
}
