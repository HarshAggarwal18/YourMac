//! Mac-style traffic lights on real Windows app windows: the platform-independent
//! part, unit tested on any OS. win/overlay.rs does the Win32 side (the overlay
//! windows, the hooks, the hit-test messages, the screen sampling).
//!
//! Covered here:
//! - the chrome.configure arguments;
//! - which windows get an overlay (eligibility) and how their buttons are found;
//! - the caption-button probe (hit-testing the app's own buttons from outside);
//! - the patch over Windows' buttons, the three circles and their hover/press
//!   state, and the drawing itself (premultiplied BGRA, anti-aliased, no images);
//! - the colours (Mac palette, inactive greys, the DWM border colour), the
//!   patch colour from sampled title-bar pixels, and the z-order decision.
//!
//! Everything is procedural: no Apple assets. The palette and glyph shapes are
//! YourMac's own (src/styles/tokens.css, src/shell/window/TrafficLights.tsx).

use serde_json::Value;

// ---- Win32 numbers used by the pure logic (checked against windows 0.101) -----

pub const HTMINBUTTON: u32 = 8;
pub const HTMAXBUTTON: u32 = 9;
pub const HTCLOSE: u32 = 20;
pub const SC_MINIMIZE: u32 = 0xF020;
pub const SC_MAXIMIZE: u32 = 0xF030;
pub const SC_CLOSE: u32 = 0xF060;
pub const SC_RESTORE: u32 = 0xF120;
pub const WS_MINIMIZEBOX: u32 = 0x0002_0000;
pub const WS_MAXIMIZEBOX: u32 = 0x0001_0000;
pub const WS_SYSMENU: u32 = 0x0008_0000;
/// WS_BORDER | WS_DLGFRAME.
pub const WS_CAPTION: u32 = 0x00C0_0000;
pub const WS_EX_TOOLWINDOW: u32 = 0x0000_0080;
pub const WS_EX_TOPMOST: u32 = 0x0000_0008;
/// TITLEBARINFOEX.rgstate bits (oleacc STATE_SYSTEM_*).
pub const STATE_SYSTEM_UNAVAILABLE: u32 = 0x0000_0001;
pub const STATE_SYSTEM_INVISIBLE: u32 = 0x0000_8000;
pub const STATE_SYSTEM_OFFSCREEN: u32 = 0x0001_0000;

// ---- sizes (DIP, scaled by the target monitor's DPI / 96) -----------------------

pub const DIAMETER_DIP: f64 = 12.0;
pub const GAP_DIP: f64 = 8.0;
/// Distance from the patch's right edge to the right edge of the group.
pub const RIGHT_MARGIN_DIP: f64 = 14.0;
/// The rim: a slightly darker ring at the outside of each circle.
pub const RIM_DIP: f64 = 0.5;
/// Windows 11's rounded window corner (not documented; measured on devices as 8).
pub const CORNER_RADIUS_DIP: f64 = 8.0;
/// Messages one probe may send (spec: 80 per probe, 50 ms each at most).
pub const PROBE_BUDGET: usize = 80;

pub fn dip(v: f64, scale: f64) -> i32 {
    ((v * scale).round() as i32).max(1)
}

// ---- colour ------------------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Rgb(pub u8, pub u8, pub u8);

impl Rgb {
    pub fn hex(self) -> String {
        format!("#{:02x}{:02x}{:02x}", self.0, self.1, self.2)
    }

    pub fn from_hex(s: &str) -> Option<Rgb> {
        let s = s.strip_prefix('#')?;
        if s.len() != 6 || !s.is_ascii() {
            return None;
        }
        let c = |i: usize| u8::from_str_radix(&s[i..i + 2], 16).ok();
        Some(Rgb(c(0)?, c(2)?, c(4)?))
    }

    /// Perceived lightness 0..1 (Rec. 709 weights on the gamma-encoded values).
    pub fn luminance(self) -> f64 {
        (0.2126 * f64::from(self.0) + 0.7152 * f64::from(self.1) + 0.0722 * f64::from(self.2))
            / 255.0
    }

    pub fn scaled(self, f: f64) -> Rgb {
        let s = |v: u8| (f64::from(v) * f).round().clamp(0.0, 255.0) as u8;
        Rgb(s(self.0), s(self.1), s(self.2))
    }

    /// COLORREF (0x00BBGGRR), as DwmSetWindowAttribute wants it.
    pub fn colorref(self) -> u32 {
        u32::from(self.0) | (u32::from(self.1) << 8) | (u32::from(self.2) << 16)
    }
}

/// Below this lightness a title bar counts as dark (spec: 0.45).
pub fn is_dark(bg: Rgb) -> bool {
    bg.luminance() < 0.45
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Palette {
    pub fill: Rgb,
    pub rim: Rgb,
    pub glyph: Rgb,
}

/// The Mac-style colours of an enabled button (tokens.css / window.css).
pub fn palette(b: Button) -> Palette {
    match b {
        Button::Close => Palette {
            fill: Rgb(0xFF, 0x5F, 0x57),
            rim: Rgb(0xE2, 0x46, 0x3F),
            glyph: Rgb(0x4C, 0x00, 0x02),
        },
        Button::Minimize => Palette {
            fill: Rgb(0xFE, 0xBC, 0x2E),
            rim: Rgb(0xE1, 0xA1, 0x16),
            glyph: Rgb(0x98, 0x57, 0x00),
        },
        Button::Zoom => Palette {
            fill: Rgb(0x28, 0xC8, 0x40),
            rim: Rgb(0x14, 0xAE, 0x2A),
            glyph: Rgb(0x0A, 0x5C, 0x00),
        },
    }
}

/// The grey of an inactive window's buttons (and of a disabled button), picked
/// from the title bar it sits on.
pub fn inactive(dark_bg: bool) -> Palette {
    if dark_bg {
        Palette {
            fill: Rgb(0x4D, 0x4D, 0x52),
            rim: Rgb(0x41, 0x41, 0x46),
            glyph: Rgb(0x2A, 0x2A, 0x2E),
        }
    } else {
        Palette {
            fill: Rgb(0xD1, 0xD1, 0xD6),
            rim: Rgb(0xC2, 0xC2, 0xC7),
            glyph: Rgb(0x8E, 0x8E, 0x93),
        }
    }
}

/// The subtle hairline border of a Mac window, for DWMWA_BORDER_COLOR.
pub fn border_color(dark: bool) -> Rgb {
    if dark {
        Rgb(0x50, 0x50, 0x55)
    } else {
        Rgb(0xC4, 0xC4, 0xC7)
    }
}

/// DWMWCP_DEFAULT, DWMWCP_ROUND and DWMWA_COLOR_DEFAULT (dwmapi.h).
pub const DWMWCP_DEFAULT_: u32 = 0;
pub const DWMWCP_ROUND_: u32 = 2;
pub const DWMWA_COLOR_DEFAULT_: u32 = 0xFFFF_FFFF;

/// What a window's corner preference and border colour were before YourMac's
/// first change, from what DWM reports (None: DWM did not say; Microsoft
/// documents both attributes for DwmSetWindowAttribute only). A border in one
/// of YourMac's own colours was left by an earlier helper that crashed: it and
/// the round corner that goes with it count as the defaults, so they are reset
/// like YourMac's own changes instead of being kept as the app's choice.
/// Returns (corner, border, left over by YourMac).
pub fn prior_dwm_values(
    corner: Option<u32>,
    border: Option<u32>,
) -> (Option<u32>, Option<u32>, bool) {
    let ours = [
        border_color(false).colorref(),
        border_color(true).colorref(),
    ];
    if border.is_some_and(|b| ours.contains(&b)) {
        let corner = match corner {
            Some(DWMWCP_ROUND_) => Some(DWMWCP_DEFAULT_),
            c => c,
        };
        return (corner, Some(DWMWA_COLOR_DEFAULT_), true);
    }
    (corner, border, false)
}

/// What the patch is filled with before any title-bar pixel could be sampled.
pub fn default_patch(dark: bool) -> Rgb {
    if dark {
        Rgb(0x20, 0x20, 0x20)
    } else {
        Rgb(0xF0, 0xF0, 0xF0)
    }
}

// ---- chrome.configure ----------------------------------------------------------

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ChromeConfig {
    pub traffic_lights: bool,
    /// border "mac": round corners and a subtle border colour.
    pub border: bool,
    /// appearance "dark".
    pub dark: bool,
}

impl ChromeConfig {
    /// `{trafficLights: bool, border: "mac"|"default", appearance: "light"|"dark"}`.
    /// A missing key keeps its default (off, "default", "light"); a wrong type or
    /// value is an error, so a renderer bug cannot silently change Windows.
    pub fn from_args(a: &Value) -> Result<ChromeConfig, String> {
        if !a.is_object() && !a.is_null() {
            return Err("arguments must be an object".into());
        }
        let traffic_lights = match a.get("trafficLights") {
            None | Some(Value::Null) => false,
            Some(Value::Bool(b)) => *b,
            Some(_) => return Err("trafficLights must be true or false".into()),
        };
        let border = match a.get("border") {
            None | Some(Value::Null) => false,
            Some(Value::String(s)) if s == "mac" => true,
            Some(Value::String(s)) if s == "default" => false,
            Some(_) => return Err("border must be \"mac\" or \"default\"".into()),
        };
        let dark = match a.get("appearance") {
            None | Some(Value::Null) => false,
            Some(Value::String(s)) if s == "dark" => true,
            Some(Value::String(s)) if s == "light" => false,
            Some(_) => return Err("appearance must be \"light\" or \"dark\"".into()),
        };
        Ok(ChromeConfig {
            traffic_lights,
            border,
            dark,
        })
    }

    pub fn any(&self) -> bool {
        self.traffic_lights || self.border
    }
}

// ---- rectangles ----------------------------------------------------------------

/// A pixel rectangle; right and bottom are exclusive, like a Win32 RECT.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct IRect {
    pub left: i32,
    pub top: i32,
    pub right: i32,
    pub bottom: i32,
}

impl IRect {
    pub const fn new(left: i32, top: i32, right: i32, bottom: i32) -> IRect {
        IRect {
            left,
            top,
            right,
            bottom,
        }
    }
    pub fn w(&self) -> i32 {
        self.right - self.left
    }
    pub fn h(&self) -> i32 {
        self.bottom - self.top
    }
    pub fn is_empty(&self) -> bool {
        self.w() <= 0 || self.h() <= 0
    }
    pub fn contains(&self, x: i32, y: i32) -> bool {
        x >= self.left && x < self.right && y >= self.top && y < self.bottom
    }
    pub fn contains_rect(&self, o: &IRect) -> bool {
        o.left >= self.left && o.right <= self.right && o.top >= self.top && o.bottom <= self.bottom
    }
    pub fn union(&self, o: &IRect) -> IRect {
        IRect::new(
            self.left.min(o.left),
            self.top.min(o.top),
            self.right.max(o.right),
            self.bottom.max(o.bottom),
        )
    }
    pub fn intersect(&self, o: &IRect) -> IRect {
        IRect::new(
            self.left.max(o.left),
            self.top.max(o.top),
            self.right.min(o.right),
            self.bottom.min(o.bottom),
        )
    }
    pub fn offset(&self, dx: i32, dy: i32) -> IRect {
        IRect::new(
            self.left + dx,
            self.top + dy,
            self.right + dx,
            self.bottom + dy,
        )
    }
    /// Squared distance from a point to the rectangle (0 inside).
    pub fn dist2(&self, x: i32, y: i32) -> i64 {
        let dx = i64::from((self.left - x).max(0).max(x - (self.right - 1)));
        let dy = i64::from((self.top - y).max(0).max(y - (self.bottom - 1)));
        dx * dx + dy * dy
    }
}

// ---- buttons -------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Button {
    Close,
    Minimize,
    Zoom,
}

impl Button {
    /// Left to right, as on a Mac.
    pub const ALL: [Button; 3] = [Button::Close, Button::Minimize, Button::Zoom];

    pub fn index(self) -> usize {
        match self {
            Button::Close => 0,
            Button::Minimize => 1,
            Button::Zoom => 2,
        }
    }

    /// The key used in chrome.status (green maps to Windows' maximize/restore).
    pub fn name(self) -> &'static str {
        match self {
            Button::Close => "close",
            Button::Minimize => "minimize",
            Button::Zoom => "maximize",
        }
    }
}

/// The WM_SYSCOMMAND code a click posts: exactly what Windows' own button sends.
pub fn syscommand(b: Button, zoomed: bool) -> u32 {
    match b {
        Button::Close => SC_CLOSE,
        Button::Minimize => SC_MINIMIZE,
        Button::Zoom if zoomed => SC_RESTORE,
        Button::Zoom => SC_MAXIMIZE,
    }
}

/// Which buttons work right now (close, minimize, zoom), from the ones the
/// window has (`base`, from its styles) and its live state. Like Windows' own
/// caption buttons: none work while the window is disabled (a modal dialog of
/// it is open), and close does not work when the app made it unavailable
/// (CS_NOCLOSE, or TITLEBARINFO's close state).
pub fn live_enabled(base: [bool; 3], window_enabled: bool, close_available: bool) -> [bool; 3] {
    if !window_enabled {
        return [false; 3];
    }
    [base[0] && close_available, base[1], base[2]]
}

/// The app's own caption buttons, in screen pixels.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct ButtonRects {
    pub minimize: IRect,
    pub maximize: IRect,
    pub close: IRect,
}

impl ButtonRects {
    pub fn union(&self) -> IRect {
        self.minimize.union(&self.maximize).union(&self.close)
    }
    pub fn offset(&self, dx: i32, dy: i32) -> ButtonRects {
        ButtonRects {
            minimize: self.minimize.offset(dx, dy),
            maximize: self.maximize.offset(dx, dy),
            close: self.close.offset(dx, dy),
        }
    }
}

/// Checks a set of button rectangles the way the spec's probe does: all three
/// present, in the order minimize, maximize, close, touching (gaps of 2 DIP or
/// less), each 24..64 DIP wide and 18..64 DIP tall, and the group ending within
/// 4 DIP of the frame's right edge.
pub fn validate(b: &ButtonRects, frame: &IRect, scale: f64) -> Result<(), String> {
    let slack = 1;
    let (wmin, wmax) = (dip(24.0, scale) - slack, dip(64.0, scale) + slack);
    let (hmin, hmax) = (dip(18.0, scale) - slack, dip(64.0, scale) + slack);
    for (name, r) in [
        ("minimize", b.minimize),
        ("maximize", b.maximize),
        ("close", b.close),
    ] {
        if r.is_empty() {
            return Err(format!("the {name} button was not found"));
        }
        if r.w() < wmin || r.w() > wmax || r.h() < hmin || r.h() > hmax {
            return Err(format!(
                "the {name} button is {}x{} px, not a caption button size",
                r.w(),
                r.h()
            ));
        }
    }
    let gap_max = dip(2.0, scale) + slack;
    for (a, b2, what) in [
        (b.minimize, b.maximize, "minimize and maximize"),
        (b.maximize, b.close, "maximize and close"),
    ] {
        let gap = b2.left - a.right;
        if !(-slack..=gap_max).contains(&gap) {
            return Err(format!("{what} are not side by side (gap {gap} px)"));
        }
    }
    let right_gap = frame.right - b.close.right;
    if !(-slack..=dip(4.0, scale) + slack).contains(&right_gap) {
        return Err(format!(
            "the buttons end {right_gap} px from the window's right edge"
        ));
    }
    Ok(())
}

/// The hit-test probe: asks the window (through `hit`, which sends WM_NCHITTEST
/// with a short timeout) what is under points of its title bar, and maps where
/// it answers HTMINBUTTON, HTMAXBUTTON and HTCLOSE. Locale independent, and the
/// only way that works for Chromium (Chrome, Edge, Brave), Electron (VS Code)
/// and Office, which draw their own buttons. `hit` returns None when the window
/// does not answer; the probe then fails (the caller may try another method).
/// Returns the rectangles and the number of messages sent.
pub fn probe_hit_test(
    frame: &IRect,
    scale: f64,
    budget: usize,
    hit: &mut dyn FnMut(i32, i32) -> Option<u32>,
) -> Result<(ButtonRects, usize), String> {
    let mut sent = 0usize;
    let mut ask = |x: i32, y: i32| -> Result<u32, String> {
        if sent >= budget {
            return Err(format!("gave up after {budget} hit-test messages"));
        }
        sent += 1;
        hit(x, y).ok_or_else(|| "the window did not answer the hit test in time".to_string())
    };
    let is_button = |c: u32| c == HTMINBUTTON || c == HTMAXBUTTON || c == HTCLOSE;
    let y0 = frame.top + dip(8.0, scale);
    let step = dip(4.0, scale);
    let first_limit = frame.right - dip(80.0, scale);
    let total_limit = frame.right - dip(260.0, scale);
    let leave = dip(8.0, scale);

    // 1. Scan the row leftwards in 4 DIP steps.
    let mut samples: Vec<(i32, u32)> = Vec::new();
    let mut x = frame.right - dip(2.0, scale);
    let mut seen_any = false;
    let mut seen_min = false;
    let mut past_min = 0;
    while x > frame.left && x >= total_limit {
        let c = ask(x, y0)?;
        samples.push((x, c));
        seen_any |= is_button(c);
        if c == HTMINBUTTON {
            seen_min = true;
            past_min = 0;
        } else if seen_min {
            past_min += step;
            if past_min >= leave {
                break;
            }
        }
        if !seen_any && x <= first_limit {
            return Err("no caption button within 80 DIP of the right edge".into());
        }
        x -= step;
    }

    // 2. Each button must be one contiguous run of samples.
    let run = |code: u32| -> Result<(usize, usize), String> {
        let idx: Vec<usize> = samples
            .iter()
            .enumerate()
            .filter(|(_, s)| s.1 == code)
            .map(|(i, _)| i)
            .collect();
        let (Some(&first), Some(&last)) = (idx.first(), idx.last()) else {
            return Err(format!("no {} answer", ht_name(code)));
        };
        if last - first + 1 != idx.len() {
            return Err(format!("the {} answers are not contiguous", ht_name(code)));
        }
        Ok((first, last))
    };
    let mut rects = ButtonRects::default();
    let mut close_x = 0;
    for code in [HTCLOSE, HTMAXBUTTON, HTMINBUTTON] {
        let (first, last) = run(code)?;
        // Right edge: between the run's rightmost sample and the one right of it.
        let xr = samples[first].0;
        let mut lo = xr;
        let mut hi = if first == 0 {
            frame.right
        } else {
            samples[first - 1].0
        };
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            if ask(mid, y0)? == code {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let right = lo + 1;
        // Left edge: between the run's leftmost sample and the one left of it.
        let xl = samples[last].0;
        let mut lo = if last + 1 < samples.len() {
            samples[last + 1].0
        } else {
            (xl - step).max(frame.left)
        };
        let mut hi = xl;
        while hi - lo > 1 {
            let mid = lo + (hi - lo) / 2;
            if ask(mid, y0)? == code {
                hi = mid;
            } else {
                lo = mid;
            }
        }
        let left = hi;
        let r = IRect::new(left, 0, right, 0);
        match code {
            HTCLOSE => {
                rects.close = r;
                close_x = (left + right) / 2;
            }
            HTMAXBUTTON => rects.maximize = r,
            _ => rects.minimize = r,
        }
    }

    // 3. Top and bottom, in the middle of the close button.
    let mut lo = frame.top - 1; // assumed outside
    let mut hi = y0;
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if ask(close_x, mid)? == HTCLOSE {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    let top = hi;
    let far = y0 + dip(64.0, scale);
    if ask(close_x, far)? == HTCLOSE {
        return Err("the close button is taller than 64 DIP".into());
    }
    let mut lo = y0;
    let mut hi = far;
    while hi - lo > 1 {
        let mid = lo + (hi - lo) / 2;
        if ask(close_x, mid)? == HTCLOSE {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let bottom = lo + 1;
    for r in [&mut rects.minimize, &mut rects.maximize, &mut rects.close] {
        r.top = top;
        r.bottom = bottom;
    }
    validate(&rects, frame, scale)?;
    Ok((rects, sent))
}

fn ht_name(code: u32) -> &'static str {
    match code {
        HTMINBUTTON => "HTMINBUTTON",
        HTMAXBUTTON => "HTMAXBUTTON",
        HTCLOSE => "HTCLOSE",
        _ => "hit-test",
    }
}

/// WM_GETTITLEBARINFOEX's rectangles (already in physical screen pixels):
/// index 2 minimize, 3 maximize, 5 close. Rejected when a button is invisible
/// or off screen. Returns the rectangles and whether maximize is available.
pub fn from_titlebar_info(
    rects: &[IRect; 6],
    states: &[u32; 6],
    frame: &IRect,
    scale: f64,
) -> Result<(ButtonRects, bool), String> {
    for (i, name) in [(2, "minimize"), (3, "maximize"), (5, "close")] {
        if states[i] & (STATE_SYSTEM_INVISIBLE | STATE_SYSTEM_OFFSCREEN) != 0 {
            return Err(format!("the title bar reports no visible {name} button"));
        }
    }
    let b = ButtonRects {
        minimize: rects[2],
        maximize: rects[3],
        close: rects[5],
    };
    validate(&b, frame, scale)?;
    Ok((b, states[3] & STATE_SYSTEM_UNAVAILABLE == 0))
}

/// DWMWA_CAPTION_BUTTON_BOUNDS (in screen pixels): split into three equal
/// buttons after trimming `left_trim_dip` (Explorer reports ~8 DIP extra room).
/// Only a fallback: Chromium and Electron report it wrong at high DPI.
pub fn from_dwm_bounds(
    bounds: &IRect,
    frame: &IRect,
    scale: f64,
    left_trim_dip: f64,
) -> Result<ButtonRects, String> {
    let mut b = *bounds;
    if left_trim_dip > 0.0 {
        b.left += dip(left_trim_dip, scale);
    }
    if b.is_empty() {
        return Err("DWM reports no caption buttons".into());
    }
    let w = b.w();
    let x1 = b.left + w / 3;
    let x2 = b.left + (2 * w) / 3;
    let r = ButtonRects {
        minimize: IRect::new(b.left, b.top, x1, b.bottom),
        maximize: IRect::new(x1, b.top, x2, b.bottom),
        close: IRect::new(x2, b.top, b.right, b.bottom),
    };
    validate(&r, frame, scale)?;
    Ok(r)
}

/// The patch over Windows' buttons: their union clipped to the visible frame and
/// inset by 1 px at the top and right, so the resize strip and the border stay
/// the app's (Chromium leaves them on purpose).
pub fn patch_rect(b: &ButtonRects, frame: &IRect) -> IRect {
    let mut p = b.union().intersect(frame);
    p.top = p.top.max(frame.top + 1);
    p.right = p.right.min(frame.right - 1);
    p
}

// ---- which windows get an overlay ------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Chrome, Edge, Brave, VS Code and other Chromium/Electron windows.
    Chromium,
    /// Word, Excel, PowerPoint.
    Office,
    /// File Explorer (and Control Panel, which opens in an Explorer frame).
    Explorer,
    /// A classic Win32 window whose caption DWM draws (e.g. classic Notepad).
    Classic,
}

impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Chromium => "chromium",
            Kind::Office => "office",
            Kind::Explorer => "explorer",
            Kind::Classic => "classic",
        }
    }

    /// How the patch colour is taken from the sampled strip.
    pub fn sample_rule(self) -> SampleRule {
        match self {
            // A tab can reach the strip: use the top of it.
            Kind::Chromium => SampleRule::TopFlat,
            // Mica: a slight gradient, one colour per row.
            Kind::Explorer => SampleRule::PerRow,
            Kind::Office | Kind::Classic => SampleRule::Column,
        }
    }
}

/// What is known about a candidate window (a visible, uncloaked, unowned,
/// titled top-level window of another process).
#[derive(Clone, Debug, Default)]
pub struct Candidate {
    pub class: String,
    /// The executable's file name, lower case (e.g. "chrome.exe").
    pub exe: String,
    pub style: u32,
    pub ex_style: u32,
    /// Runs at a higher integrity level than the helper (Windows would refuse
    /// the helper's messages: UIPI).
    pub elevated: bool,
    /// A packaged (MSIX/UWP) app.
    pub packaged: bool,
    pub full_screen: bool,
    pub hung: bool,
}

/// Classes that are packaged/UWP frames or hosts whatever the process says.
const PACKAGED_CLASSES: &[&str] = &[
    "ApplicationFrameWindow",
    "Windows.UI.Core.CoreWindow",
    "WinUIDesktopWin32WindowClass",
];
/// Classes the spec leaves alone for now (their tabs/title bars need their own work).
const UNSUPPORTED_CLASSES: &[&str] = &["CASCADIA_HOSTING_WINDOW_CLASS", "ConsoleWindowClass"];
const OFFICE_CLASSES: &[&str] = &["OpusApp", "XLMAIN", "PPTFrameClass"];

/// Decides whether a window gets an overlay, and how its buttons are found.
/// The error is the `reason` chrome.status reports under `skipped`.
pub fn eligibility(c: &Candidate) -> Result<Kind, &'static str> {
    if c.ex_style & WS_EX_TOOLWINDOW != 0 {
        return Err("toolWindow");
    }
    if c.elevated {
        return Err("elevated");
    }
    if c.packaged || PACKAGED_CLASSES.contains(&c.class.as_str()) {
        return Err("packaged");
    }
    if c.full_screen {
        return Err("fullScreen");
    }
    if c.hung {
        return Err("notResponding");
    }
    if UNSUPPORTED_CLASSES.contains(&c.class.as_str()) {
        return Err("unsupported");
    }
    if c.class == "Chrome_WidgetWin_1" {
        return Ok(Kind::Chromium);
    }
    if OFFICE_CLASSES.contains(&c.class.as_str()) {
        return Ok(Kind::Office);
    }
    if c.class == "CabinetWClass" {
        return Ok(Kind::Explorer);
    }
    if c.style & WS_CAPTION != WS_CAPTION
        || c.style & WS_SYSMENU == 0
        || c.style & WS_MINIMIZEBOX == 0
    {
        return Err("noCaptionButtons");
    }
    Ok(Kind::Classic)
}

/// Whether the DWM border and corners are applied to a window.
pub fn chrome_eligible(c: &Candidate) -> bool {
    c.ex_style & WS_EX_TOOLWINDOW == 0 && !c.elevated && !c.full_screen
}

/// A window covering its whole monitor without a caption: video, games, F11.
pub fn is_full_screen(frame: &IRect, monitor: &IRect, style: u32) -> bool {
    frame.contains_rect(monitor) && style & WS_CAPTION != WS_CAPTION
}

// ---- z-order ---------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum After {
    /// Already directly above the target: move/size only (SWP_NOZORDER).
    Keep,
    /// HWND_TOP: the target is the first window of its band.
    Top,
    /// Insert after (below) this window, which is directly above the target.
    Below(isize),
}

/// Where the overlay goes so it sits directly above its target (spec B, option 2):
/// `above` is GetWindow(target, GW_HWNDPREV).
pub fn z_after(
    above: Option<isize>,
    overlay: isize,
    target_topmost: bool,
    above_topmost: bool,
) -> After {
    match above {
        Some(a) if a == overlay => After::Keep,
        None => After::Top,
        Some(_) if above_topmost && !target_topmost => After::Top,
        Some(a) => After::Below(a),
    }
}

// ---- layout, hover and press ---------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Layout {
    pub scale: f64,
    /// Circle diameter in px.
    pub d: f64,
    /// Circle centres in patch pixels, close, minimize, zoom.
    pub centres: [(f64, f64); 3],
    /// Each circle's hit slot: (d + gap) wide, the full patch height.
    pub slots: [IRect; 3],
    /// The hover group: the union of the slots.
    pub group: IRect,
}

pub fn layout(w: i32, h: i32, scale: f64) -> Layout {
    let d = (DIAMETER_DIP * scale).round().max(6.0);
    let g = (GAP_DIP * scale).round().max(2.0);
    let group_w = 3.0 * d + 2.0 * g;
    let margin = (RIGHT_MARGIN_DIP * scale).round();
    let fw = f64::from(w);
    let mut right = fw - margin;
    if right - group_w < 0.0 {
        // A very narrow patch: centre the group.
        right = (fw + group_w) / 2.0;
    }
    let left = right - group_w;
    let cy = f64::from(h) / 2.0;
    let mut centres = [(0.0, 0.0); 3];
    let mut slots = [IRect::default(); 3];
    for (i, c) in centres.iter_mut().enumerate() {
        let cx = left + d / 2.0 + i as f64 * (d + g);
        *c = (cx, cy);
        let half = (d + g) / 2.0;
        slots[i] = IRect::new((cx - half).floor() as i32, 0, (cx + half).floor() as i32, h);
    }
    // No holes between adjacent slots.
    slots[1].left = slots[0].right;
    slots[2].left = slots[1].right;
    let group = slots[0].union(&slots[2]);
    Layout {
        scale,
        d,
        centres,
        slots,
        group,
    }
}

impl Layout {
    pub fn hit(&self, x: i32, y: i32) -> Option<Button> {
        Button::ALL
            .into_iter()
            .find(|b| self.slots[b.index()].contains(x, y))
    }

    /// The circle's bounding square in patch pixels.
    pub fn circle(&self, b: Button) -> IRect {
        let (cx, cy) = self.centres[b.index()];
        let r = self.d / 2.0;
        IRect::new(
            (cx - r).floor() as i32,
            (cy - r).floor() as i32,
            (cx + r).ceil() as i32,
            (cy + r).ceil() as i32,
        )
    }
}

/// The pointer state of one overlay.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Interaction {
    /// The pointer is over the group: all three circles show their symbols.
    pub hover: bool,
    /// The button the left button went down on (the overlay has the capture).
    pub pressed: Option<Button>,
    /// Alt is held: green shows "+".
    pub alt: bool,
    pub last: Option<(i32, i32)>,
}

impl Interaction {
    /// Returns whether the look changed.
    pub fn mouse_move(&mut self, l: &Layout, x: i32, y: i32, alt: bool) -> bool {
        let before = (self.hover, self.shown_pressed(l), self.alt);
        self.last = Some((x, y));
        self.hover = l.group.contains(x, y);
        self.alt = alt;
        before != (self.hover, self.shown_pressed(l), self.alt)
    }

    /// The pointer left the overlay. `pressed` stays while the capture lasts; the
    /// button only stops looking pressed.
    pub fn leave(&mut self) -> bool {
        let changed = self.hover || self.pressed.is_some();
        self.hover = false;
        self.last = None;
        changed
    }

    /// Left button down: returns whether the overlay should take the capture.
    pub fn down(&mut self, l: &Layout, x: i32, y: i32) -> bool {
        self.last = Some((x, y));
        self.hover = l.group.contains(x, y);
        self.pressed = l.hit(x, y);
        self.pressed.is_some()
    }

    /// Left button up: the button to act on, if it went up where it went down.
    pub fn up(&mut self, l: &Layout, x: i32, y: i32) -> Option<Button> {
        self.last = Some((x, y));
        self.hover = l.group.contains(x, y);
        let p = self.pressed.take()?;
        (l.hit(x, y) == Some(p)).then_some(p)
    }

    /// The capture went away without a button-up (another window took it).
    pub fn cancel(&mut self) -> bool {
        self.pressed.take().is_some()
    }

    /// The button drawn pressed: only while the pointer is still over it.
    pub fn shown_pressed(&self, l: &Layout) -> Option<Button> {
        let p = self.pressed?;
        let (x, y) = self.last?;
        (l.hit(x, y) == Some(p)).then_some(p)
    }
}

// ---- patch colour from sampled pixels ------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SampleRule {
    /// One colour from the top 20% of the rows.
    TopFlat,
    /// One colour per row unless the rows agree.
    PerRow,
    /// One colour: the median of the whole strip.
    Column,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fill {
    Flat(Rgb),
    Rows(Vec<Rgb>),
}

impl Fill {
    /// The colour of row `y` of a patch `h` rows tall.
    pub fn at(&self, y: i32, h: i32) -> Rgb {
        match self {
            Fill::Flat(c) => *c,
            Fill::Rows(rows) if rows.is_empty() => Rgb::default(),
            Fill::Rows(rows) => {
                let i = (i64::from(y.max(0)) * rows.len() as i64 / i64::from(h.max(1))) as usize;
                rows[i.min(rows.len() - 1)]
            }
        }
    }

    /// One colour standing for the patch (chrome.status patchColor).
    pub fn representative(&self) -> Rgb {
        match self {
            Fill::Flat(c) => *c,
            Fill::Rows(rows) => median(rows),
        }
    }
}

/// Per-channel median.
pub fn median(px: &[Rgb]) -> Rgb {
    if px.is_empty() {
        return Rgb::default();
    }
    let mut ch = [Vec::with_capacity(px.len()), Vec::new(), Vec::new()];
    for p in px {
        ch[0].push(p.0);
        ch[1].push(p.1);
        ch[2].push(p.2);
    }
    let mut m = [0u8; 3];
    for (i, c) in ch.iter_mut().enumerate() {
        c.sort_unstable();
        m[i] = c[c.len() / 2];
    }
    Rgb(m[0], m[1], m[2])
}

/// The median colour of each row of a top-down BGRA capture.
pub fn row_medians(bgra: &[u8], w: usize, h: usize) -> Vec<Rgb> {
    let mut out = Vec::with_capacity(h);
    if w == 0 || bgra.len() < w * h * 4 {
        return out;
    }
    let mut row = Vec::with_capacity(w);
    for y in 0..h {
        row.clear();
        for x in 0..w {
            let i = (y * w + x) * 4;
            row.push(Rgb(bgra[i + 2], bgra[i + 1], bgra[i]));
        }
        out.push(median(&row));
    }
    out
}

fn max_diff(a: Rgb, b: Rgb) -> u8 {
    a.0.abs_diff(b.0)
        .max(a.1.abs_diff(b.1))
        .max(a.2.abs_diff(b.2))
}

pub fn choose_fill(rows: &[Rgb], rule: SampleRule) -> Option<Fill> {
    if rows.is_empty() {
        return None;
    }
    Some(match rule {
        SampleRule::TopFlat => {
            let n = (rows.len() / 5).max(1);
            Fill::Flat(median(&rows[..n]))
        }
        SampleRule::Column => Fill::Flat(median(rows)),
        SampleRule::PerRow => {
            let m = median(rows);
            if rows.iter().all(|r| max_diff(*r, m) <= 3) {
                Fill::Flat(m)
            } else {
                Fill::Rows(rows.to_vec())
            }
        }
    })
}

// ---- drawing --------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Look {
    pub active: bool,
    pub hover: bool,
    pub pressed: Option<Button>,
    pub alt: bool,
    /// The window is maximized: green shows the "shrink" symbol.
    pub zoomed: bool,
    /// Close, minimize, zoom.
    pub enabled: [bool; 3],
    /// Mask the top-right corner to the window's rounded corner.
    pub round_corner: bool,
}

impl Default for Look {
    fn default() -> Self {
        Look {
            active: true,
            hover: false,
            pressed: None,
            alt: false,
            zoomed: false,
            enabled: [true; 3],
            round_corner: false,
        }
    }
}

const SS: usize = 4; // 4x4 supersampling

fn seg_dist2(px: f64, py: f64, a: (f64, f64), b: (f64, f64)) -> f64 {
    let (vx, vy) = (b.0 - a.0, b.1 - a.1);
    let (wx, wy) = (px - a.0, py - a.1);
    let len2 = vx * vx + vy * vy;
    let t = if len2 > 0.0 {
        ((wx * vx + wy * vy) / len2).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let (dx, dy) = (px - (a.0 + t * vx), py - (a.1 + t * vy));
    dx * dx + dy * dy
}

fn in_triangle(p: (f64, f64), a: (f64, f64), b: (f64, f64), c: (f64, f64)) -> bool {
    let s = |p1: (f64, f64), p2: (f64, f64), p3: (f64, f64)| {
        (p1.0 - p3.0) * (p2.1 - p3.1) - (p2.0 - p3.0) * (p1.1 - p3.1)
    };
    let d1 = s(p, a, b);
    let d2 = s(p, b, c);
    let d3 = s(p, c, a);
    let neg = d1 < 0.0 || d2 < 0.0 || d3 < 0.0;
    let pos = d1 > 0.0 || d2 > 0.0 || d3 > 0.0;
    !(neg && pos)
}

/// Whether the symbol of `b` covers (u, v) on the 12-unit grid of one circle
/// (shapes from TrafficLights.tsx).
fn in_glyph(b: Button, u: f64, v: f64, zoomed: bool, alt: bool) -> bool {
    let line = |a: (f64, f64), c: (f64, f64), w: f64| seg_dist2(u, v, a, c) <= (w / 2.0).powi(2);
    match b {
        Button::Close => line((3.6, 3.6), (8.4, 8.4), 1.1) || line((8.4, 3.6), (3.6, 8.4), 1.1),
        Button::Minimize => line((2.8, 6.0), (9.2, 6.0), 1.2),
        Button::Zoom if alt => {
            line((2.8, 6.0), (9.2, 6.0), 1.2) || line((6.0, 2.8), (6.0, 9.2), 1.2)
        }
        Button::Zoom if zoomed => {
            in_triangle((u, v), (6.2, 1.9), (6.2, 5.8), (2.3, 5.8))
                || in_triangle((u, v), (5.8, 10.1), (5.8, 6.2), (9.7, 6.2))
        }
        Button::Zoom => {
            in_triangle((u, v), (3.3, 3.3), (7.3, 3.3), (3.3, 7.3))
                || in_triangle((u, v), (8.7, 8.7), (4.7, 8.7), (8.7, 4.7))
        }
    }
}

/// Draws the overlay: the patch in the title-bar colour and the three circles.
/// Returns `w * h` premultiplied BGRA pixels, top-down, as UpdateLayeredWindow
/// wants them. The masked corner keeps alpha 1 (invisible, but it still takes the
/// mouse, so a click there cannot reach Windows' own close button below).
pub fn render(w: i32, h: i32, scale: f64, fill: &Fill, look: &Look) -> Vec<u8> {
    let (wu, hu) = (w.max(0) as usize, h.max(0) as usize);
    let mut px = vec![0u8; wu * hu * 4];
    if wu == 0 || hu == 0 {
        return px;
    }
    // 1. The patch.
    for y in 0..hu {
        let c = fill.at(y as i32, h);
        for x in 0..wu {
            let i = (y * wu + x) * 4;
            px[i] = c.2;
            px[i + 1] = c.1;
            px[i + 2] = c.0;
            px[i + 3] = 255;
        }
    }
    // 2. The rounded top-right corner of the window (the patch is inset by 1 px).
    if look.round_corner {
        let r = CORNER_RADIUS_DIP * scale;
        let (ccx, ccy) = (f64::from(w) + 1.0 - r, r - 1.0);
        let x0 = (ccx.floor() as i32).max(0) as usize;
        let y1 = (ccy.ceil() as i32 + 1).clamp(0, h) as usize;
        for y in 0..y1 {
            for x in x0..wu {
                let mut inside = 0usize;
                for sy in 0..SS {
                    for sx in 0..SS {
                        let fx = x as f64 + (sx as f64 + 0.5) / SS as f64;
                        let fy = y as f64 + (sy as f64 + 0.5) / SS as f64;
                        let out = fx > ccx && fy < ccy;
                        let d2 = (fx - ccx).powi(2) + (fy - ccy).powi(2);
                        if !out || d2 <= r * r {
                            inside += 1;
                        }
                    }
                }
                if inside < SS * SS {
                    let a = ((inside * 255) / (SS * SS)).max(1) as u32;
                    let i = (y * wu + x) * 4;
                    for k in 0..3 {
                        px[i + k] = ((u32::from(px[i + k]) * a) / 255) as u8;
                    }
                    px[i + 3] = a as u8;
                }
            }
        }
    }
    // 3. The circles.
    let l = layout(w, h, scale);
    let rim = (RIM_DIP * scale).max(0.5);
    for b in Button::ALL {
        let i = b.index();
        let (cx, cy) = l.centres[i];
        let r = l.d / 2.0;
        let bg = fill.at(cy as i32, h);
        let enabled = look.enabled[i];
        let lit = enabled && (look.active || look.hover);
        let mut pal = if lit {
            palette(b)
        } else {
            inactive(is_dark(bg))
        };
        if enabled && look.pressed == Some(b) {
            pal = Palette {
                fill: pal.fill.scaled(0.82),
                rim: pal.rim.scaled(0.82),
                glyph: pal.glyph.scaled(0.82),
            };
        }
        let glyph = enabled && look.hover;
        let bx = l.circle(b);
        for y in bx.top.max(0)..(bx.bottom + 1).min(h) {
            for x in bx.left.max(0)..(bx.right + 1).min(w) {
                let (mut sr, mut sg, mut sb, mut n) = (0u32, 0u32, 0u32, 0u32);
                for sy in 0..SS {
                    for sx in 0..SS {
                        let fx = f64::from(x) + (sx as f64 + 0.5) / SS as f64;
                        let fy = f64::from(y) + (sy as f64 + 0.5) / SS as f64;
                        let d = ((fx - cx).powi(2) + (fy - cy).powi(2)).sqrt();
                        if d > r {
                            continue;
                        }
                        let u = (fx - (cx - r)) * 12.0 / l.d;
                        let v = (fy - (cy - r)) * 12.0 / l.d;
                        let c = if glyph && in_glyph(b, u, v, look.zoomed, look.alt) {
                            pal.glyph
                        } else if d > r - rim {
                            pal.rim
                        } else {
                            pal.fill
                        };
                        sr += u32::from(c.0);
                        sg += u32::from(c.1);
                        sb += u32::from(c.2);
                        n += 1;
                    }
                }
                if n == 0 {
                    continue;
                }
                let total = (SS * SS) as u32;
                let k = ((y as usize) * wu + x as usize) * 4;
                let a = px[k + 3] as u32;
                // Source over destination, both premultiplied; the source colour is
                // the average of the covered samples times the coverage n/total.
                let blend = |src_sum: u32, dst: u8| -> u8 {
                    let src = src_sum / total; // premultiplied by coverage
                    (src + u32::from(dst) * (total - n) / total).min(255) as u8
                };
                px[k] = blend(sb, px[k]);
                px[k + 1] = blend(sg, px[k + 1]);
                px[k + 2] = blend(sr, px[k + 2]);
                px[k + 3] = (255 * n / total + a * (total - n) / total).min(255) as u8;
            }
        }
    }
    px
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hex_round_trips_and_colorref_is_bgr() {
        assert_eq!(Rgb(0xFF, 0x5F, 0x57).hex(), "#ff5f57");
        assert_eq!(Rgb::from_hex("#28C840"), Some(Rgb(0x28, 0xC8, 0x40)));
        assert_eq!(Rgb::from_hex("28c840"), None);
        assert_eq!(Rgb::from_hex("#28c84"), None);
        assert_eq!(Rgb(0x11, 0x22, 0x33).colorref(), 0x0033_2211);
    }

    #[test]
    fn corners_and_borders_left_by_a_crashed_helper_are_not_the_apps() {
        let dark = border_color(true).colorref();
        // YourMac's own round corner and border, left by a helper that crashed.
        assert_eq!(
            prior_dwm_values(Some(DWMWCP_ROUND_), Some(dark)),
            (Some(DWMWCP_DEFAULT_), Some(DWMWA_COLOR_DEFAULT_), true)
        );
        // An app's own choices stay its own.
        assert_eq!(
            prior_dwm_values(Some(1), Some(0x0000_00FF)),
            (Some(1), Some(0x0000_00FF), false)
        );
        assert_eq!(
            prior_dwm_values(Some(1), Some(border_color(false).colorref())),
            (Some(1), Some(DWMWA_COLOR_DEFAULT_), true)
        );
        // DWM did not say: unknown stays unknown.
        assert_eq!(prior_dwm_values(None, None), (None, None, false));
    }

    #[test]
    fn mac_palette_and_greys() {
        assert_eq!(palette(Button::Close).fill.hex(), "#ff5f57");
        assert_eq!(palette(Button::Minimize).fill.hex(), "#febc2e");
        assert_eq!(palette(Button::Zoom).fill.hex(), "#28c840");
        for b in Button::ALL {
            let p = palette(b);
            assert!(p.rim.luminance() < p.fill.luminance(), "rims are darker");
        }
        assert_eq!(inactive(false).fill.hex(), "#d1d1d6");
        assert_eq!(inactive(true).fill.hex(), "#4d4d52");
        assert!(is_dark(Rgb(0x20, 0x20, 0x20)));
        assert!(!is_dark(Rgb(0xF3, 0xF3, 0xF3)));
        assert!(!is_dark(Rgb(0xDE, 0xE1, 0xE6)), "Chrome's light frame");
        assert!(border_color(true).luminance() < border_color(false).luminance());
    }

    #[test]
    fn configure_arguments_are_validated() {
        let c = ChromeConfig::from_args(
            &json!({"trafficLights": true, "border": "mac", "appearance": "dark"}),
        )
        .unwrap();
        assert_eq!(
            c,
            ChromeConfig {
                traffic_lights: true,
                border: true,
                dark: true
            }
        );
        let off =
            ChromeConfig::from_args(&json!({"trafficLights": false, "border": "default"})).unwrap();
        assert!(!off.any());
        assert_eq!(ChromeConfig::from_args(&Value::Null).unwrap(), off);
        assert!(ChromeConfig::from_args(&json!({"trafficLights": "yes"})).is_err());
        assert!(ChromeConfig::from_args(&json!({"border": "round"})).is_err());
        assert!(ChromeConfig::from_args(&json!({"appearance": "auto"})).is_err());
        assert!(ChromeConfig::from_args(&json!([1])).is_err());
    }

    #[test]
    fn syscommands_match_windows_buttons() {
        assert_eq!(syscommand(Button::Close, false), 0xF060);
        assert_eq!(syscommand(Button::Minimize, true), 0xF020);
        assert_eq!(syscommand(Button::Zoom, false), 0xF030);
        assert_eq!(syscommand(Button::Zoom, true), 0xF120);
        assert_eq!(Button::Zoom.name(), "maximize");
    }

    #[test]
    fn nothing_works_while_a_modal_dialog_disables_the_window() {
        let all = [true; 3];
        assert_eq!(live_enabled(all, true, true), [true; 3]);
        // A Save As dialog is open: the owner is disabled, as Windows' own buttons are.
        assert_eq!(live_enabled(all, false, true), [false; 3]);
        // The app made close unavailable (CS_NOCLOSE or a greyed close button).
        assert_eq!(live_enabled(all, true, false), [false, true, true]);
        // A window without a maximize box keeps green off.
        assert_eq!(
            live_enabled([true, true, false], true, true),
            [true, true, false]
        );
    }

    /// A Chromium-like title bar: 1 px resize strip on top, then three 45 DIP
    /// buttons with 1 DIP between them, 29 DIP tall, flush with the right edge.
    fn chromium(frame: IRect, s: f64) -> impl FnMut(i32, i32) -> Option<u32> {
        let bw = dip(45.0, s);
        let sp = dip(1.0, s);
        let top = frame.top + 1;
        let bottom = frame.top + dip(29.0, s);
        let close = IRect::new(frame.right - bw, top, frame.right, bottom);
        let max = IRect::new(close.left - sp - bw, top, close.left - sp, bottom);
        let min = IRect::new(max.left - sp - bw, top, max.left - sp, bottom);
        move |x, y| {
            Some(if close.contains(x, y) {
                HTCLOSE
            } else if max.contains(x, y) {
                HTMAXBUTTON
            } else if min.contains(x, y) {
                HTMINBUTTON
            } else if y < top {
                12 // HTTOP
            } else {
                2 // HTCAPTION
            })
        }
    }

    #[test]
    fn probe_maps_chromium_buttons_within_budget_at_common_scales() {
        for s in [1.0, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0] {
            let frame = IRect::new(100, 50, 100 + dip(900.0, s), 50 + dip(600.0, s));
            let mut hit = chromium(frame, s);
            let (b, sent) = probe_hit_test(&frame, s, PROBE_BUDGET, &mut hit)
                .unwrap_or_else(|e| panic!("scale {s}: {e}"));
            let bw = dip(45.0, s);
            assert_eq!(b.close.right, frame.right, "scale {s}");
            assert_eq!(b.close.w(), bw, "scale {s}");
            assert_eq!(b.maximize.w(), bw, "scale {s}");
            assert_eq!(b.minimize.w(), bw, "scale {s}");
            assert_eq!(b.close.top, frame.top + 1, "scale {s}");
            assert_eq!(b.close.bottom, frame.top + dip(29.0, s), "scale {s}");
            assert_eq!(b.maximize.right + dip(1.0, s), b.close.left);
            assert!(sent <= PROBE_BUDGET, "scale {s}: {sent} messages");
        }
    }

    #[test]
    fn probe_fails_cleanly() {
        let frame = IRect::new(0, 0, 800, 600);
        // No buttons at all (a frameless app with HTML buttons).
        let mut caption = |_: i32, _: i32| Some(2u32);
        assert!(probe_hit_test(&frame, 1.0, PROBE_BUDGET, &mut caption).is_err());
        // A hung app: the first message times out.
        let mut hung = |_: i32, _: i32| None;
        let e = probe_hit_test(&frame, 1.0, PROBE_BUDGET, &mut hung).unwrap_err();
        assert!(e.contains("did not answer"), "{e}");
        // Window Controls Overlay web apps: only HTMAXBUTTON.
        let mut wco = chromium(frame, 1.0);
        let mut only_max =
            move |x: i32, y: i32| wco(x, y).map(|c| if c == HTMAXBUTTON { c } else { 1 });
        assert!(probe_hit_test(&frame, 1.0, PROBE_BUDGET, &mut only_max).is_err());
        // Budget exhausted.
        let mut ok = chromium(frame, 1.0);
        let e = probe_hit_test(&frame, 1.0, 10, &mut ok).unwrap_err();
        assert!(e.contains("gave up"), "{e}");
    }

    fn classic(frame: IRect) -> ButtonRects {
        // Windows 11 at 100%: 46 x 31 px buttons flush with the frame.
        let (t, b) = (frame.top + 1, frame.top + 31);
        ButtonRects {
            close: IRect::new(frame.right - 46, t, frame.right, b),
            maximize: IRect::new(frame.right - 92, t, frame.right - 46, b),
            minimize: IRect::new(frame.right - 138, t, frame.right - 92, b),
        }
    }

    #[test]
    fn titlebar_info_is_checked() {
        let frame = IRect::new(10, 10, 810, 610);
        let c = classic(frame);
        let mut rects = [IRect::default(); 6];
        rects[2] = c.minimize;
        rects[3] = c.maximize;
        rects[5] = c.close;
        let mut states = [0u32; 6];
        let (b, max_ok) = from_titlebar_info(&rects, &states, &frame, 1.0).unwrap();
        assert_eq!(b, c);
        assert!(max_ok);
        states[3] = STATE_SYSTEM_UNAVAILABLE;
        assert!(!from_titlebar_info(&rects, &states, &frame, 1.0).unwrap().1);
        states[2] = STATE_SYSTEM_INVISIBLE;
        assert!(from_titlebar_info(&rects, &states, &frame, 1.0).is_err());
    }

    #[test]
    fn validation_rejects_odd_layouts() {
        let frame = IRect::new(0, 0, 800, 600);
        let c = classic(frame);
        assert!(validate(&c, &frame, 1.0).is_ok());
        let mut far = c.offset(-40, 0);
        assert!(
            validate(&far, &frame, 1.0).is_err(),
            "not at the right edge"
        );
        far = c;
        far.minimize = far.minimize.offset(-10, 0);
        assert!(validate(&far, &frame, 1.0).is_err(), "gap");
        let mut tiny = c;
        tiny.close.left = tiny.close.right - 10;
        assert!(validate(&tiny, &frame, 1.0).is_err(), "too narrow");
    }

    #[test]
    fn dwm_bounds_split_in_three() {
        let frame = IRect::new(0, 0, 800, 600);
        let b = from_dwm_bounds(&IRect::new(800 - 138 - 8, 1, 800, 31), &frame, 1.0, 8.0).unwrap();
        assert_eq!(b.minimize.left, 800 - 138);
        assert_eq!(b.close.right, 800);
        assert!(from_dwm_bounds(&IRect::default(), &frame, 1.0, 0.0).is_err());
    }

    #[test]
    fn patch_is_inset_and_clipped() {
        let frame = IRect::new(0, 0, 800, 600);
        let mut c = classic(frame);
        c.close.right += 5; // a probe that reached into the border
        let p = patch_rect(&c, &frame);
        assert_eq!(p.right, 799);
        assert_eq!(p.top, 1);
        assert_eq!(p.left, 800 - 138);
        assert_eq!(p.bottom, 31);
    }

    #[test]
    fn eligibility_table() {
        let base = Candidate {
            class: "Notepad".into(),
            exe: "notepad.exe".into(),
            style: WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_MAXIMIZEBOX,
            ..Default::default()
        };
        assert_eq!(eligibility(&base), Ok(Kind::Classic));
        let with = |f: &dyn Fn(&mut Candidate)| {
            let mut c = base.clone();
            f(&mut c);
            eligibility(&c)
        };
        assert_eq!(with(&|c| c.ex_style = WS_EX_TOOLWINDOW), Err("toolWindow"));
        assert_eq!(with(&|c| c.elevated = true), Err("elevated"));
        assert_eq!(with(&|c| c.packaged = true), Err("packaged"));
        assert_eq!(
            with(&|c| c.class = "ApplicationFrameWindow".into()),
            Err("packaged")
        );
        assert_eq!(with(&|c| c.full_screen = true), Err("fullScreen"));
        assert_eq!(with(&|c| c.hung = true), Err("notResponding"));
        assert_eq!(
            with(&|c| c.style = WS_CAPTION | WS_SYSMENU),
            Err("noCaptionButtons")
        );
        assert_eq!(
            with(&|c| {
                c.class = "Chrome_WidgetWin_1".into();
                c.style = 0;
            }),
            Ok(Kind::Chromium)
        );
        assert_eq!(with(&|c| c.class = "OpusApp".into()), Ok(Kind::Office));
        assert_eq!(
            with(&|c| c.class = "CabinetWClass".into()),
            Ok(Kind::Explorer)
        );
        assert_eq!(
            with(&|c| c.class = "CASCADIA_HOSTING_WINDOW_CLASS".into()),
            Err("unsupported")
        );
        assert!(chrome_eligible(&base));
        assert!(!chrome_eligible(&Candidate {
            elevated: true,
            ..base.clone()
        }));
        assert_eq!(Kind::Chromium.sample_rule(), SampleRule::TopFlat);
        assert_eq!(Kind::Explorer.sample_rule(), SampleRule::PerRow);
    }

    #[test]
    fn full_screen_needs_no_caption_and_the_whole_monitor() {
        let mon = IRect::new(0, 0, 1920, 1080);
        assert!(is_full_screen(&mon, &mon, 0));
        assert!(
            !is_full_screen(&mon, &mon, WS_CAPTION),
            "maximized, taskbar hidden"
        );
        assert!(!is_full_screen(&IRect::new(0, 0, 1920, 1040), &mon, 0));
    }

    #[test]
    fn z_order_decision() {
        assert_eq!(z_after(Some(7), 7, false, false), After::Keep);
        assert_eq!(z_after(None, 7, false, false), After::Top);
        assert_eq!(z_after(Some(3), 7, false, true), After::Top, "dock above");
        assert_eq!(z_after(Some(3), 7, true, true), After::Below(3));
        assert_eq!(z_after(Some(3), 7, false, false), After::Below(3));
    }

    #[test]
    fn layout_puts_the_group_at_the_right_with_touching_slots() {
        let l = layout(138, 30, 1.0);
        assert_eq!(l.d, 12.0);
        assert_eq!(l.circle(Button::Zoom).right, 124); // 138 - 14
        assert_eq!(l.circle(Button::Close).left, 124 - 52); // a group of 52 DIP
        assert_eq!(l.group.w(), 60); // 3 slots of 20 DIP
        assert_eq!(l.group.right, 128);
        assert_eq!(l.slots[0].right, l.slots[1].left);
        assert_eq!(l.slots[1].right, l.slots[2].left);
        // Close, minimize, zoom from left to right, 20 DIP apart, centred vertically.
        assert!(l.centres[0].0 < l.centres[1].0 && l.centres[1].0 < l.centres[2].0);
        assert_eq!(l.centres[1].0 - l.centres[0].0, 20.0);
        assert_eq!(l.centres[0].1, 15.0);
        assert_eq!(l.hit(l.centres[0].0 as i32, 15), Some(Button::Close));
        assert_eq!(l.hit(l.centres[2].0 as i32, 0), Some(Button::Zoom));
        assert_eq!(l.hit(2, 15), None, "dead caption left of the group");
        let big = layout(276, 60, 2.0);
        assert_eq!(big.d, 24.0);
        assert_eq!(big.circle(Button::Zoom).right, 276 - 28);
        let narrow = layout(40, 20, 1.0);
        assert!(narrow.group.left >= -10 && narrow.group.right <= 50);
    }

    #[test]
    fn hover_press_and_click() {
        let l = layout(138, 30, 1.0);
        let (cx, cy) = (l.centres[1].0 as i32, l.centres[1].1 as i32);
        let mut s = Interaction::default();
        assert!(s.mouse_move(&l, cx, cy, false));
        assert!(s.hover);
        assert!(
            !s.mouse_move(&l, cx + 1, cy, false),
            "no change, no repaint"
        );
        assert!(s.down(&l, cx, cy));
        assert_eq!(s.shown_pressed(&l), Some(Button::Minimize));
        // Dragging off the button: no longer drawn pressed, no action on release.
        s.mouse_move(&l, l.centres[2].0 as i32, cy, false);
        assert_eq!(s.shown_pressed(&l), None);
        assert_eq!(s.up(&l, l.centres[2].0 as i32, cy), None);
        // A real click.
        s.down(&l, cx, cy);
        assert_eq!(s.up(&l, cx, cy), Some(Button::Minimize));
        assert!(s.pressed.is_none());
        // Pressing the dead caption area takes no capture.
        assert!(!s.down(&l, 1, 1));
        // Leaving clears hover.
        s.mouse_move(&l, cx, cy, true);
        assert!(s.alt);
        assert!(s.leave());
        assert!(!s.hover);
        s.down(&l, cx, cy);
        assert!(s.cancel());
    }

    #[test]
    fn sampling_rules() {
        let rows = vec![
            Rgb(200, 200, 200),
            Rgb(201, 200, 200),
            Rgb(202, 201, 200),
            Rgb(200, 200, 201),
            Rgb(199, 200, 200),
        ];
        assert_eq!(
            choose_fill(&rows, SampleRule::PerRow),
            Some(Fill::Flat(Rgb(200, 200, 200)))
        );
        let gradient: Vec<Rgb> = (0..10).map(|i| Rgb(180 + i * 4, 190, 200)).collect();
        assert!(matches!(
            choose_fill(&gradient, SampleRule::PerRow),
            Some(Fill::Rows(_))
        ));
        // Chromium: a tab reaching the lower rows does not change the colour.
        let mut chrome: Vec<Rgb> = vec![Rgb(222, 225, 230); 10];
        chrome.extend(vec![Rgb(255, 255, 255); 20]);
        assert_eq!(
            choose_fill(&chrome, SampleRule::TopFlat),
            Some(Fill::Flat(Rgb(222, 225, 230)))
        );
        assert_eq!(choose_fill(&[], SampleRule::Column), None);
        // Row medians of a BGRA capture.
        let cap = [10u8, 20, 30, 255, 10, 20, 30, 255, 0, 0, 0, 255];
        assert_eq!(row_medians(&cap, 3, 1), vec![Rgb(30, 20, 10)]);
        let f = Fill::Rows(vec![Rgb(1, 1, 1), Rgb(9, 9, 9)]);
        assert_eq!(f.at(0, 10), Rgb(1, 1, 1));
        assert_eq!(f.at(9, 10), Rgb(9, 9, 9));
    }

    fn px_at(buf: &[u8], w: i32, x: i32, y: i32) -> (Rgb, u8) {
        let i = ((y * w + x) * 4) as usize;
        (Rgb(buf[i + 2], buf[i + 1], buf[i]), buf[i + 3])
    }

    #[test]
    fn render_draws_mac_colours_on_the_patch() {
        let (w, h) = (138, 30);
        let patch = Rgb(0xFF, 0xFF, 0xFF);
        let look = Look::default();
        let buf = render(w, h, 1.0, &Fill::Flat(patch), &look);
        assert_eq!(buf.len(), (w * h * 4) as usize);
        let l = layout(w, h, 1.0);
        let at = |b: Button| {
            let (cx, cy) = l.centres[b.index()];
            px_at(&buf, w, cx as i32, cy as i32)
        };
        assert_eq!(at(Button::Close), (palette(Button::Close).fill, 255));
        assert_eq!(at(Button::Minimize), (palette(Button::Minimize).fill, 255));
        assert_eq!(at(Button::Zoom), (palette(Button::Zoom).fill, 255));
        // The patch between circles is the sampled colour, opaque.
        assert_eq!(px_at(&buf, w, 2, 2), (patch, 255));
        // Anti-aliased edges: some pixels of the circle's box blend the circle into
        // the patch (strictly between the rim/fill and white).
        let bx = l.circle(Button::Close);
        let mut blended = 0;
        for y in bx.top..bx.bottom {
            for x in bx.left..bx.right {
                let (c, _) = px_at(&buf, w, x, y);
                if c.1 > 100 && c.1 < 240 {
                    blended += 1;
                }
            }
        }
        assert!(blended >= 8, "{blended} anti-aliased pixels");
    }

    #[test]
    fn inactive_hover_pressed_and_disabled_looks() {
        let (w, h) = (138, 30);
        let l = layout(w, h, 1.0);
        let centre = |buf: &[u8], b: Button| {
            let (cx, cy) = l.centres[b.index()];
            px_at(buf, w, cx as i32, cy as i32).0
        };
        let light = Fill::Flat(Rgb(250, 250, 250));
        let dark = Fill::Flat(Rgb(30, 30, 30));
        let inact = Look {
            active: false,
            ..Look::default()
        };
        let buf = render(w, h, 1.0, &light, &inact);
        assert_eq!(centre(&buf, Button::Close), inactive(false).fill);
        let buf = render(w, h, 1.0, &dark, &inact);
        assert_eq!(centre(&buf, Button::Close), inactive(true).fill);
        // Hover lights an inactive window's buttons and draws the symbols: the
        // circle's pixels differ from the plain active look.
        let plain = render(w, h, 1.0, &light, &Look::default());
        let hover = render(
            w,
            h,
            1.0,
            &light,
            &Look {
                active: false,
                hover: true,
                ..Look::default()
            },
        );
        let bx = l.circle(Button::Close);
        let mut differ = 0;
        for y in bx.top..bx.bottom {
            for x in bx.left..bx.right {
                let (a, _) = px_at(&plain, w, x, y);
                let (b, _) = px_at(&hover, w, x, y);
                if max_diff(a, b) > 40 {
                    differ += 1;
                }
            }
        }
        assert!(differ >= 8, "the X glyph changes pixels ({differ})");
        // The centre of the close circle is under the X: glyph colour.
        assert_eq!(centre(&hover, Button::Close), palette(Button::Close).glyph);
        // Pressed darkens.
        let pressed = render(
            w,
            h,
            1.0,
            &light,
            &Look {
                pressed: Some(Button::Zoom),
                ..Look::default()
            },
        );
        assert_eq!(
            centre(&pressed, Button::Zoom),
            palette(Button::Zoom).fill.scaled(0.82)
        );
        // A window without a maximize box: grey green, even on hover.
        let disabled = render(
            w,
            h,
            1.0,
            &light,
            &Look {
                hover: true,
                enabled: [true, true, false],
                ..Look::default()
            },
        );
        assert_eq!(centre(&disabled, Button::Zoom), inactive(false).fill);
    }

    #[test]
    fn zoom_glyph_changes_when_maximized_or_with_alt() {
        let (w, h) = (138, 30);
        let f = Fill::Flat(Rgb(255, 255, 255));
        let hover = |zoomed: bool, alt: bool| {
            render(
                w,
                h,
                1.0,
                &f,
                &Look {
                    hover: true,
                    zoomed,
                    alt,
                    ..Look::default()
                },
            )
        };
        let (a, b, c) = (hover(false, false), hover(true, false), hover(false, true));
        assert_ne!(a, b);
        assert_ne!(a, c);
        assert_ne!(b, c);
    }

    #[test]
    fn rounded_corner_is_masked_but_still_takes_the_mouse() {
        let (w, h) = (138, 30);
        let f = Fill::Flat(Rgb(255, 255, 255));
        let buf = render(
            w,
            h,
            1.0,
            &f,
            &Look {
                round_corner: true,
                ..Look::default()
            },
        );
        let (_, a) = px_at(&buf, w, w - 1, 0);
        assert_eq!(a, 1, "outside the corner: invisible but hit-testable");
        let (_, a) = px_at(&buf, w, w - 12, 0);
        assert_eq!(a, 255);
        let (_, a) = px_at(&buf, w, w - 1, h - 1);
        assert_eq!(a, 255);
        // Premultiplied: no channel exceeds alpha.
        for p in buf.chunks(4) {
            assert!(p[0] <= p[3] && p[1] <= p[3] && p[2] <= p[3]);
        }
    }

    #[test]
    fn rect_helpers() {
        let r = IRect::new(10, 10, 20, 20);
        assert_eq!(r.dist2(15, 15), 0);
        assert_eq!(r.dist2(22, 10), 9);
        assert!(r.contains(10, 10) && !r.contains(20, 20));
        assert!(IRect::new(0, 0, 30, 30).contains_rect(&r));
        assert_eq!(r.offset(5, -5), IRect::new(15, 5, 25, 15));
    }
}
