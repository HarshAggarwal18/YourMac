//! Geometry of the Genie and Scale minimize effects for real Windows windows.
//!
//! Platform independent, so it is unit tested on any machine. The Windows
//! engine (win/genie.rs) draws the window as a stack of strips, each one a DWM
//! thumbnail of part of the window, and asks this module where every strip goes
//! on each frame.
//!
//! The Genie reproduces the DOM version in src/shell/motion.ts: the window's
//! outline bends into a funnel that ends at the Dock tile, then the content
//! slides down through the funnel's neck. Same easing, same phases, same
//! proportions. The difference is in how a row is narrowed: the DOM version clips
//! the window with a polygon, the native one squeezes each strip into the funnel's
//! width, which is how the effect looks on a Mac.
//!
//! All coordinates are physical screen pixels. For a Dock on the left or right
//! the computation runs in "dock space" (as motion.ts does): the main axis points
//! toward the Dock and the cross axis runs along it, so the strips become vertical.

use serde_json::Value;
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub const fn new(x: f64, y: f64, w: f64, h: f64) -> Rect {
        Rect { x, y, w, h }
    }
    pub fn right(&self) -> f64 {
        self.x + self.w
    }
    pub fn bottom(&self) -> f64 {
        self.y + self.h
    }
    pub fn union(&self, o: &Rect) -> Rect {
        let (x, y) = (self.x.min(o.x), self.y.min(o.y));
        Rect::new(
            x,
            y,
            self.right().max(o.right()) - x,
            self.bottom().max(o.bottom()) - y,
        )
    }
    /// The overlap of two rectangles, or None when they do not overlap.
    pub fn intersect(&self, o: &Rect) -> Option<Rect> {
        let (x, y) = (self.x.max(o.x), self.y.max(o.y));
        let (r, b) = (self.right().min(o.right()), self.bottom().min(o.bottom()));
        (r > x && b > y).then(|| Rect::new(x, y, r - x, b - y))
    }
    #[cfg(test)]
    pub fn contains(&self, o: &Rect, eps: f64) -> bool {
        o.x >= self.x - eps
            && o.y >= self.y - eps
            && o.right() <= self.right() + eps
            && o.bottom() <= self.bottom() + eps
    }
    fn is_usable(&self) -> bool {
        [self.x, self.y, self.w, self.h]
            .iter()
            .all(|v| v.is_finite())
            && self.w > 0.0
            && self.h > 0.0
            && self.w <= 65536.0
            && self.h <= 65536.0
            && self.x.abs() <= 1e6
            && self.y.abs() <= 1e6
    }
}

/// The Dock edge windows minimize toward.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Side {
    Bottom,
    Left,
    Right,
}

impl Side {
    pub fn parse(s: &str) -> Option<Side> {
        match s {
            "bottom" => Some(Side::Bottom),
            "left" => Some(Side::Left),
            "right" => Some(Side::Right),
            _ => None,
        }
    }
    pub fn name(self) -> &'static str {
        match self {
            Side::Bottom => "bottom",
            Side::Left => "left",
            Side::Right => "right",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    Genie,
    Scale,
}

impl Effect {
    pub fn name(self) -> &'static str {
        match self {
            Effect::Genie => "genie",
            Effect::Scale => "scale",
        }
    }
}

/// One horizontal (or, for a side Dock, vertical) piece of the window and where
/// it is drawn. `src` is relative to the window's visible frame (0,0 = its top
/// left corner), `dst` is in screen pixels.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Strip {
    pub src: Rect,
    pub dst: Rect,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Frame {
    pub strips: Vec<Strip>,
    /// Opacity of the whole window, 0..1.
    pub opacity: f64,
}

pub const DEFAULT_DURATION_MS: u32 = 560;
pub const MIN_DURATION_MS: u32 = 150;
pub const MAX_DURATION_MS: u32 = 3000;
/// Holding Shift when a minimize starts plays it this many times slower, as on a Mac.
pub const SLOW_FACTOR: u32 = 5;

pub fn clamp_duration(ms: f64) -> u32 {
    if !ms.is_finite() {
        return DEFAULT_DURATION_MS;
    }
    ms.round()
        .clamp(f64::from(MIN_DURATION_MS), f64::from(MAX_DURATION_MS)) as u32
}

fn clamp01(t: f64) -> f64 {
    if t.is_nan() {
        0.0
    } else {
        t.clamp(0.0, 1.0)
    }
}

fn lerp(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// motion.ts `ease`: cubic ease-in-out.
pub fn ease(t: f64) -> f64 {
    if t < 0.5 {
        4.0 * t * t * t
    } else {
        1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
    }
}

/// motion.ts `smooth`: smoothstep.
pub fn smooth(t: f64) -> f64 {
    t * t * (3.0 - 2.0 * t)
}

/// CSS `cubic-bezier(x1, y1, x2, y2)` at time t (the curve the DOM Scale effect uses).
pub fn cubic_bezier(x1: f64, y1: f64, x2: f64, y2: f64, t: f64) -> f64 {
    let t = clamp01(t);
    let bez = |a: f64, b: f64, u: f64| {
        let v = 1.0 - u;
        3.0 * v * v * u * a + 3.0 * v * u * u * b + u * u * u
    };
    let dbez = |a: f64, b: f64, u: f64| {
        let v = 1.0 - u;
        3.0 * v * v * a + 6.0 * v * u * (b - a) + 3.0 * u * u * (1.0 - b)
    };
    // Newton first, bisection if the slope is too flat to trust.
    let mut u = t;
    for _ in 0..8 {
        let err = bez(x1, x2, u) - t;
        if err.abs() < 1e-7 {
            return bez(y1, y2, u);
        }
        let d = dbez(x1, x2, u);
        if d.abs() < 1e-6 {
            break;
        }
        u = clamp01(u - err / d);
    }
    let (mut lo, mut hi) = (0.0, 1.0);
    u = t;
    for _ in 0..60 {
        let x = bez(x1, x2, u);
        if (x - t).abs() < 1e-9 {
            break;
        }
        if x < t {
            lo = u;
        } else {
            hi = u;
        }
        u = (lo + hi) / 2.0;
    }
    bez(y1, y2, u)
}

/// How many strips a window is cut into: one per 8 px along the axis that points
/// at the Dock, at least 24 and at most 96.
pub fn strip_count(win: &Rect, side: Side) -> usize {
    let main = match side {
        Side::Bottom => win.h,
        Side::Left | Side::Right => win.w,
    };
    let n = if main.is_finite() {
        (main / 8.0).floor()
    } else {
        0.0
    };
    n.clamp(24.0, 96.0) as usize
}

/// A rectangle in dock space: c = cross axis (along the Dock), m = main axis
/// (growing toward the Dock).
#[derive(Clone, Copy, Debug, PartialEq)]
struct Local {
    c0: f64,
    c1: f64,
    m0: f64,
    m1: f64,
}

fn to_local(r: &Rect, side: Side) -> Local {
    match side {
        Side::Bottom => Local {
            c0: r.x,
            c1: r.right(),
            m0: r.y,
            m1: r.bottom(),
        },
        // motion.ts: left maps (x, y) to (y, -x), right maps it to (y, x).
        Side::Left => Local {
            c0: r.y,
            c1: r.bottom(),
            m0: -r.right(),
            m1: -r.x,
        },
        Side::Right => Local {
            c0: r.y,
            c1: r.bottom(),
            m0: r.x,
            m1: r.right(),
        },
    }
}

fn to_screen(l: &Local, side: Side) -> Rect {
    let (cw, mh) = (l.c1 - l.c0, l.m1 - l.m0);
    match side {
        Side::Bottom => Rect::new(l.c0, l.m0, cw, mh),
        Side::Left => Rect::new(-l.m1, l.c0, mh, cw),
        Side::Right => Rect::new(l.m0, l.c0, mh, cw),
    }
}

/// The Genie at progress t (0 = the window where it is, 1 = gone into the Dock tile).
///
/// Phases, as in motion.ts: `p1` bends the outline into a funnel that ends at the
/// tile (done 45% into the eased time); `p2` slides the content toward the neck,
/// a line 35% into the tile, and whatever crosses it has gone into the Dock.
///
/// A window that reaches past the neck (it overlaps the Dock, or is larger than
/// the screen) is first squeezed above the neck while the funnel forms, so the
/// start still shows the whole window and the end is still inside the tile.
pub fn genie_frame(win: Rect, dock: Rect, side: Side, t: f64) -> Frame {
    let t = clamp01(t);
    let w = to_local(&win, side);
    let d = to_local(&dock, side);
    let n = strip_count(&win, side);
    let height = (w.m1 - w.m0).max(1e-9);
    let neck = d.m0 + (d.m1 - d.m0) * 0.35;

    let e = ease(t);
    let p1 = smooth(clamp01(e / 0.45));
    let p2 = smooth(clamp01((e - 0.22) / 0.78));

    // Squeeze: the part of the window past the neck is folded in while the funnel forms.
    let overshoot = (w.m1 - neck).max(0.0);
    let length = (height - overshoot * p1).max(0.0);
    let squeeze = length / height;
    let travel = (neck - w.m0) * p2;
    let top = w.m0 + travel;
    // Content that slides past this line has gone into the Dock. Without an
    // overshoot it is the neck itself, as in motion.ts.
    let clip = neck + overshoot * (1.0 - p1);

    // The funnel: 0 at the window's sides, 1 at the tile's sides.
    let curve_top = w.m0 + length * 0.15 * p1;
    let span = neck - curve_top;
    let bend = |m: f64| -> f64 {
        let s = if span > 1e-9 {
            smooth(clamp01((m - curve_top) / span))
        } else if m >= neck {
            1.0
        } else {
            0.0
        };
        s * p1
    };

    let mut strips = Vec::with_capacity(n);
    for j in 0..n {
        let u0 = w.m0 + height * j as f64 / n as f64;
        let u1 = w.m0 + height * (j + 1) as f64 / n as f64;
        let a = top + (u0 - w.m0) * squeeze;
        let b = top + (u1 - w.m0) * squeeze;
        let (dm0, dm1, su0, su1) = if a >= clip {
            (clip, clip, u0, u0)
        } else if b > clip {
            // Partly through the neck: show only the part that has not gone in yet.
            (a, clip, u0, u0 + (clip - a) / squeeze)
        } else {
            (a, b, u0, u1)
        };
        let k = bend((dm0 + dm1) / 2.0);
        let dst = Local {
            c0: lerp(w.c0, d.c0, k),
            c1: lerp(w.c1, d.c1, k),
            m0: dm0,
            m1: dm1,
        };
        let src = Local {
            c0: w.c0,
            c1: w.c1,
            m0: su0,
            m1: su1,
        };
        let src = to_screen(&src, side);
        strips.push(Strip {
            src: Rect::new(src.x - win.x, src.y - win.y, src.w, src.h),
            dst: to_screen(&dst, side),
        });
    }
    let opacity = if e > 0.96 {
        (1.0 - (e - 0.96) / 0.04).max(0.0)
    } else {
        1.0
    };
    Frame { strips, opacity }
}

/// The Scale effect at progress t: the whole window shrinks into the tile
/// (motion.ts scaleInto: same curve, same fade to 20%). It ends fitted inside
/// the tile, keeping its proportions.
pub fn scale_frame(win: Rect, dock: Rect, t: f64) -> Frame {
    let q = cubic_bezier(0.4, 0.0, 0.2, 1.0, t);
    let fit = (dock.w / win.w.max(1e-9))
        .min(dock.h / win.h.max(1e-9))
        .max(0.0);
    let s = lerp(1.0, fit, q);
    let cx = lerp(win.x + win.w / 2.0, dock.x + dock.w / 2.0, q);
    let cy = lerp(win.y + win.h / 2.0, dock.y + dock.h / 2.0, q);
    let (w, h) = (win.w * s, win.h * s);
    Frame {
        strips: vec![Strip {
            src: Rect::new(0.0, 0.0, win.w, win.h),
            dst: Rect::new(cx - w / 2.0, cy - h / 2.0, w, h),
        }],
        opacity: lerp(1.0, 0.2, q),
    }
}

/// The strips for one frame. `reverse` plays the effect backwards (a restore out
/// of the Dock): reverse at t is exactly forward at 1 - t.
pub fn frame(effect: Effect, win: Rect, dock: Rect, side: Side, t: f64, reverse: bool) -> Frame {
    let t = clamp01(t);
    let t = if reverse { 1.0 - t } else { t };
    match effect {
        Effect::Genie => genie_frame(win, dock, side, t),
        Effect::Scale => scale_frame(win, dock, t),
    }
}

/// How many DWM thumbnails an effect needs for this window.
pub fn strips_needed(effect: Effect, win: &Rect, side: Side) -> usize {
    match effect {
        Effect::Genie => strip_count(win, side),
        Effect::Scale => 1,
    }
}

/// Reads a `{x, y, w, h}` rectangle (physical screen pixels).
pub fn rect_from_json(v: &Value) -> Result<Rect, String> {
    let num = |k: &str| v.get(k).and_then(Value::as_f64);
    match (num("x"), num("y"), num("w"), num("h")) {
        (Some(x), Some(y), Some(w), Some(h)) => {
            let r = Rect::new(x, y, w, h);
            if r.is_usable() {
                Ok(r)
            } else {
                Err("a rectangle needs a positive width and height".into())
            }
        }
        _ => Err("a rectangle is {x, y, w, h} in physical pixels".into()),
    }
}

/// An optional rectangle argument: missing or null is None, anything else must be valid.
pub fn rect_arg(args: &Value, key: &str) -> Result<Option<Rect>, String> {
    match args.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => rect_from_json(v)
            .map(Some)
            .map_err(|e| format!("{key}: {e}")),
    }
}

/// What `genie.configure` set. `effect: None` is "off".
#[derive(Clone, Debug, PartialEq)]
pub struct Config {
    pub effect: Option<Effect>,
    pub duration_ms: u32,
    pub side: Side,
    /// Where a window minimized outside YourMac goes when it has no target of its own.
    pub fallback: Option<Rect>,
    /// Per-window destinations for windows minimized outside YourMac.
    pub targets: HashMap<i64, Rect>,
}

impl Default for Config {
    fn default() -> Config {
        Config {
            effect: None,
            duration_ms: DEFAULT_DURATION_MS,
            side: Side::Bottom,
            fallback: None,
            targets: HashMap::new(),
        }
    }
}

impl Config {
    /// Applies a `genie.configure` request. `effect` is required. `durationMs`
    /// and `side` keep their previous values when left out. The destinations
    /// (`fallback`, `targets`) are a full snapshot whenever the effect is on:
    /// left out or null, they are cleared, so a Dock tile that is no longer
    /// meant (the "minimize into application icon" setting turned off, a Dock
    /// that could not be measured) never stays in force. With "off" they are
    /// only changed when given. Nothing changes if any field is invalid.
    pub fn apply(&mut self, args: &Value) -> Result<(), String> {
        let mut next = self.clone();
        next.effect = match args.get("effect").and_then(Value::as_str) {
            Some("genie") => Some(Effect::Genie),
            Some("scale") => Some(Effect::Scale),
            Some("off") => None,
            _ => return Err("effect must be genie, scale or off".into()),
        };
        let snapshot = next.effect.is_some();
        match args.get("durationMs") {
            None | Some(Value::Null) => {}
            Some(v) => {
                let ms = v.as_f64().ok_or("durationMs must be a number")?;
                next.duration_ms = clamp_duration(ms);
            }
        }
        match args.get("side") {
            None | Some(Value::Null) => {}
            Some(v) => {
                next.side = v
                    .as_str()
                    .and_then(Side::parse)
                    .ok_or("side must be bottom, left or right")?;
            }
        }
        if snapshot || args.get("fallback").is_some() {
            next.fallback = rect_arg(args, "fallback")?;
        }
        match args.get("targets") {
            None if !snapshot => {}
            None | Some(Value::Null) => next.targets.clear(),
            Some(Value::Object(map)) => {
                let mut targets = HashMap::with_capacity(map.len());
                for (k, v) in map {
                    let hwnd: i64 = k
                        .trim()
                        .parse()
                        .map_err(|_| format!("targets: {k:?} is not a window handle"))?;
                    let r = rect_from_json(v).map_err(|e| format!("targets[{k}]: {e}"))?;
                    targets.insert(hwnd, r);
                }
                next.targets = targets;
            }
            Some(_) => return Err("targets must be an object of hwnd -> {x, y, w, h}".into()),
        }
        *self = next;
        Ok(())
    }

    /// Where a minimize from YourMac goes: the request's own rectangle, else the
    /// window's target, else the fallback.
    pub fn destination(&self, hwnd: i64, to: Option<Rect>) -> Option<Rect> {
        to.or_else(|| self.targets.get(&hwnd).copied())
            .or(self.fallback)
    }

    /// Where a window minimized outside YourMac goes.
    pub fn external_destination(&self, hwnd: i64) -> Option<Rect> {
        self.destination(hwnd, None)
    }
}

/// The window's invisible resize borders (left, top, right, bottom), given the
/// visible frame size and the full size DWM draws for the window. Windows 10 and
/// 11 put them on the left, right and bottom of a normal window and on every side
/// of a maximized one.
pub fn guess_insets(frame_w: i32, frame_h: i32, full_w: i32, full_h: i32) -> [i32; 4] {
    let (dx, dy) = (full_w - frame_w, full_h - frame_h);
    if !(0..=128).contains(&dx) || !(0..=128).contains(&dy) {
        return [0; 4];
    }
    let (l, r) = (dx / 2, dx - dx / 2);
    if dy > 0 && (dy - dx).abs() <= 2 {
        [l, dy / 2, r, dy - dy / 2]
    } else {
        [l, 0, r, dy]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const EPS: f64 = 1e-6;
    const SCREEN: Rect = Rect::new(0.0, 0.0, 1920.0, 1080.0);

    fn ts() -> Vec<f64> {
        (0..=50).map(|i| i as f64 / 50.0).collect()
    }

    fn assert_tiles(frame: &Frame, win: &Rect, side: Side) {
        assert_eq!(frame.opacity, 1.0);
        let n = frame.strips.len();
        assert_eq!(n, strip_count(win, side));
        for (i, s) in frame.strips.iter().enumerate() {
            // At rest every strip is drawn at its own place, unscaled.
            assert!((s.dst.x - (win.x + s.src.x)).abs() < EPS, "strip {i} {s:?}");
            assert!((s.dst.y - (win.y + s.src.y)).abs() < EPS, "strip {i} {s:?}");
            assert!((s.dst.w - s.src.w).abs() < EPS && (s.dst.h - s.src.h).abs() < EPS);
        }
        match side {
            Side::Bottom => {
                for s in &frame.strips {
                    assert!((s.dst.x - win.x).abs() < EPS && (s.dst.w - win.w).abs() < EPS);
                }
                // Top to bottom without gaps or overlaps.
                assert!((frame.strips[0].dst.y - win.y).abs() < EPS);
                for p in frame.strips.windows(2) {
                    assert!((p[0].dst.bottom() - p[1].dst.y).abs() < EPS, "{p:?}");
                }
                assert!((frame.strips[n - 1].dst.bottom() - win.bottom()).abs() < EPS);
            }
            Side::Left | Side::Right => {
                for s in &frame.strips {
                    assert!((s.dst.y - win.y).abs() < EPS && (s.dst.h - win.h).abs() < EPS);
                }
                let mut xs: Vec<(f64, f64)> = frame
                    .strips
                    .iter()
                    .map(|s| (s.dst.x, s.dst.right()))
                    .collect();
                xs.sort_by(|a, b| a.0.total_cmp(&b.0));
                assert!((xs[0].0 - win.x).abs() < EPS);
                for p in xs.windows(2) {
                    assert!((p[0].1 - p[1].0).abs() < EPS, "{p:?}");
                }
                assert!((xs[n - 1].1 - win.right()).abs() < EPS);
            }
        }
        let area: f64 = frame.strips.iter().map(|s| s.dst.w * s.dst.h).sum();
        assert!((area - win.w * win.h).abs() < 1e-3 * win.w * win.h);
    }

    fn assert_inside_dock(frame: &Frame, dock: &Rect) {
        assert!(frame.opacity.abs() < EPS, "fully faded at the end");
        for s in &frame.strips {
            assert!(dock.contains(&s.dst, EPS), "{s:?} not inside {dock:?}");
        }
    }

    fn assert_sane(frame: &Frame, win: &Rect) {
        assert!((0.0..=1.0).contains(&frame.opacity));
        let bounds = Rect::new(0.0, 0.0, win.w, win.h);
        for s in &frame.strips {
            for v in [
                s.src.x, s.src.y, s.src.w, s.src.h, s.dst.x, s.dst.y, s.dst.w, s.dst.h,
            ] {
                assert!(v.is_finite(), "{s:?}");
            }
            assert!(
                s.dst.w >= -EPS && s.dst.h >= -EPS,
                "negative destination {s:?}"
            );
            assert!(s.src.w >= -EPS && s.src.h >= -EPS, "negative source {s:?}");
            assert!(
                bounds.contains(&s.src, 1e-6),
                "source outside the window {s:?}"
            );
        }
    }

    fn check_all(win: Rect, dock: Rect, side: Side) {
        assert_tiles(&genie_frame(win, dock, side, 0.0), &win, side);
        assert_inside_dock(&genie_frame(win, dock, side, 1.0), &dock);
        let host = win.union(&dock);
        for t in ts() {
            let f = genie_frame(win, dock, side, t);
            assert_sane(&f, &win);
            for s in &f.strips {
                assert!(host.contains(&s.dst, 1e-6), "t={t} {s:?} leaves {host:?}");
            }
        }
    }

    fn bottom_dock() -> Rect {
        Rect::new(928.0, 1010.0, 64.0, 64.0)
    }

    #[test]
    fn at_rest_the_strips_tile_the_window_exactly() {
        let win = Rect::new(300.0, 120.0, 900.0, 700.0);
        let f = genie_frame(win, bottom_dock(), Side::Bottom, 0.0);
        assert_tiles(&f, &win, Side::Bottom);
        assert_eq!(f.strips.len(), 87, "700 / 8");
    }

    #[test]
    fn at_the_end_every_strip_is_inside_the_dock_tile() {
        let win = Rect::new(300.0, 120.0, 900.0, 700.0);
        assert_inside_dock(
            &genie_frame(win, bottom_dock(), Side::Bottom, 1.0),
            &bottom_dock(),
        );
    }

    #[test]
    fn strip_count_is_one_per_8_px_between_24_and_96() {
        assert_eq!(
            strip_count(&Rect::new(0.0, 0.0, 500.0, 100.0), Side::Bottom),
            24
        );
        assert_eq!(
            strip_count(&Rect::new(0.0, 0.0, 500.0, 400.0), Side::Bottom),
            50
        );
        assert_eq!(
            strip_count(&Rect::new(0.0, 0.0, 500.0, 4000.0), Side::Bottom),
            96
        );
        assert_eq!(
            strip_count(&Rect::new(0.0, 0.0, 400.0, 4000.0), Side::Left),
            50
        );
        assert_eq!(
            strip_count(&Rect::new(0.0, 0.0, f64::NAN, 10.0), Side::Right),
            24
        );
    }

    #[test]
    fn destinations_never_have_negative_size() {
        let cases = [
            (Rect::new(300.0, 120.0, 900.0, 700.0), bottom_dock()),
            (Rect::new(10.0, 10.0, 60.0, 40.0), bottom_dock()),
            (Rect::new(1500.0, 900.0, 400.0, 170.0), bottom_dock()),
        ];
        for (win, dock) in cases {
            check_all(win, dock, Side::Bottom);
        }
    }

    #[test]
    fn reverse_is_forward_played_backwards() {
        let win = Rect::new(300.0, 120.0, 900.0, 700.0);
        for effect in [Effect::Genie, Effect::Scale] {
            for t in ts() {
                assert_eq!(
                    frame(effect, win, bottom_dock(), Side::Bottom, t, true),
                    frame(effect, win, bottom_dock(), Side::Bottom, 1.0 - t, false),
                    "{effect:?} t={t}"
                );
            }
        }
    }

    #[test]
    fn left_dock_uses_vertical_strips() {
        let dock = Rect::new(4.0, 500.0, 64.0, 64.0);
        let win = Rect::new(400.0, 100.0, 800.0, 600.0);
        check_all(win, dock, Side::Left);
        let f = genie_frame(win, dock, Side::Left, 0.0);
        assert_eq!(f.strips.len(), 96, "800 px wide / 8, capped");
        // The strip farthest from the Dock (the right edge) comes first.
        assert!((f.strips[0].dst.right() - win.right()).abs() < EPS);
        // Later on the content has moved toward the Dock, i.e. to the left.
        let mid = genie_frame(win, dock, Side::Left, 0.6);
        let right_edge = mid
            .strips
            .iter()
            .filter(|s| s.dst.w > 0.0)
            .map(|s| s.dst.right())
            .fold(f64::MIN, f64::max);
        assert!(
            mid.strips.iter().any(|s| s.dst.w > 1.0),
            "part of it is still visible"
        );
        assert!(right_edge < win.right() - 50.0, "{right_edge}");
    }

    #[test]
    fn right_dock_uses_vertical_strips() {
        let dock = Rect::new(1852.0, 500.0, 64.0, 64.0);
        let win = Rect::new(200.0, 100.0, 800.0, 600.0);
        check_all(win, dock, Side::Right);
        let mid = genie_frame(win, dock, Side::Right, 0.6);
        let left_edge = mid
            .strips
            .iter()
            .filter(|s| s.dst.w > 0.0)
            .map(|s| s.dst.x)
            .fold(f64::MAX, f64::min);
        assert!(
            mid.strips.iter().any(|s| s.dst.w > 1.0),
            "part of it is still visible"
        );
        assert!(
            left_edge > win.x + 50.0,
            "moves right, toward the Dock: {left_edge}"
        );
    }

    #[test]
    fn a_window_larger_than_the_screen_still_starts_whole_and_ends_in_the_tile() {
        let win = Rect::new(-200.0, -150.0, 2400.0, 1400.0);
        check_all(win, bottom_dock(), Side::Bottom);
        // Its bottom is far below the neck: it must not be cut off at the start.
        let early = genie_frame(win, bottom_dock(), Side::Bottom, 0.02);
        let lowest = early
            .strips
            .iter()
            .map(|s| s.dst.bottom())
            .fold(f64::MIN, f64::max);
        assert!(lowest > 1200.0, "{lowest}");
        assert!(!SCREEN.contains(&win, 0.0));
    }

    #[test]
    fn a_window_overlapping_the_dock_is_squeezed_not_cut() {
        // Bottom edge below the tile's neck, as with an auto-hiding Dock.
        let win = Rect::new(500.0, 300.0, 800.0, 780.0);
        check_all(win, bottom_dock(), Side::Bottom);
        let f = genie_frame(win, bottom_dock(), Side::Bottom, 0.5);
        let shown: f64 = f.strips.iter().map(|s| s.src.h).sum();
        assert!(
            shown > 0.5 * win.h,
            "most of the window is still on screen: {shown}"
        );
    }

    #[test]
    fn a_window_below_the_tile_collapses_into_it() {
        let win = Rect::new(900.0, 1040.0, 300.0, 200.0);
        check_all(win, bottom_dock(), Side::Bottom);
    }

    #[test]
    fn a_dock_tile_far_to_the_right_bends_the_funnel_right() {
        let win = Rect::new(100.0, 100.0, 800.0, 600.0);
        let dock = Rect::new(3000.0, 900.0, 64.0, 64.0);
        check_all(win, dock, Side::Bottom);
        let f = genie_frame(win, dock, Side::Bottom, 0.5);
        let visible: Vec<&Strip> = f.strips.iter().filter(|s| s.dst.h > 0.0).collect();
        let (first, last) = (visible[0], visible[visible.len() - 1]);
        assert!(last.dst.x > first.dst.x, "lower rows lean toward the tile");
        assert!(last.dst.w < first.dst.w + EPS, "and get narrower");
    }

    #[test]
    fn content_slides_down_through_the_neck() {
        let win = Rect::new(300.0, 120.0, 900.0, 700.0);
        let dock = bottom_dock();
        let neck = dock.y + dock.h * 0.35;
        let mut last_top = f64::MIN;
        let mut last_shown = f64::MAX;
        for t in ts() {
            let f = genie_frame(win, dock, Side::Bottom, t);
            let top = f.strips[0].dst.y;
            let shown: f64 = f.strips.iter().map(|s| s.src.h).sum();
            assert!(
                top >= last_top - EPS,
                "the window only moves toward the Dock"
            );
            assert!(
                shown <= last_shown + EPS,
                "content only goes in, never comes back"
            );
            for s in &f.strips {
                assert!(
                    s.dst.bottom() <= neck + EPS,
                    "nothing is drawn past the neck"
                );
            }
            last_top = top;
            last_shown = shown;
        }
        // Early on only the outline bends; the content has barely moved.
        let early = genie_frame(win, dock, Side::Bottom, 0.3);
        assert!(early.strips[0].dst.y - win.y < 5.0);
    }

    #[test]
    fn follows_the_dom_outline() {
        // A direct port of the polygon in motion.ts genie(), for one frame.
        let win = Rect::new(300.0, 120.0, 900.0, 700.0);
        let dock = bottom_dock();
        for t in [0.2, 0.45, 0.6, 0.8] {
            let e = ease(t);
            let p1 = smooth(clamp01(e / 0.45));
            let p2 = smooth(clamp01((e - 0.22) / 0.78));
            let neck = dock.y + dock.h * 0.35;
            let travel = (neck - win.y) * p2;
            let curve_top = lerp(win.y, win.y + win.h * 0.15, p1);
            let dom_left = |m: f64| {
                let s = smooth(clamp01((m - curve_top) / (neck - curve_top).max(1.0)));
                lerp(win.x, dock.x, s * p1)
            };
            let dom_top = win.y + travel;
            let dom_bottom = (win.bottom() + travel).min(neck);
            let f = genie_frame(win, dock, Side::Bottom, t);
            let visible: Vec<&Strip> = f.strips.iter().filter(|s| s.dst.h > EPS).collect();
            assert!((visible[0].dst.y - dom_top).abs() < 1e-6, "t={t}");
            assert!((visible[visible.len() - 1].dst.bottom() - dom_bottom).abs() < 1e-6);
            for s in visible {
                let mid = s.dst.y + s.dst.h / 2.0;
                assert!((s.dst.x - dom_left(mid)).abs() < 1e-6, "t={t} {s:?}");
            }
        }
    }

    #[test]
    fn scale_moves_the_whole_window_into_the_tile() {
        let win = Rect::new(300.0, 120.0, 900.0, 700.0);
        let dock = bottom_dock();
        let start = scale_frame(win, dock, 0.0);
        assert_eq!(start.strips.len(), 1);
        assert_eq!(start.strips[0].dst, win);
        assert_eq!(start.strips[0].src, Rect::new(0.0, 0.0, 900.0, 700.0));
        assert_eq!(start.opacity, 1.0);
        let end = scale_frame(win, dock, 1.0);
        assert!(
            dock.contains(&end.strips[0].dst, 1e-6),
            "{:?}",
            end.strips[0]
        );
        assert!((end.opacity - 0.2).abs() < 1e-9);
        // Proportions are kept all the way.
        for t in ts() {
            let d = scale_frame(win, dock, t).strips[0].dst;
            assert!(d.w > 0.0 && d.h > 0.0);
            assert!((d.w / d.h - win.w / win.h).abs() < 1e-9);
            assert!(win.union(&dock).contains(&d, 1e-6));
        }
    }

    #[test]
    fn cubic_bezier_matches_known_points() {
        assert!(cubic_bezier(0.4, 0.0, 0.2, 1.0, 0.0).abs() < 1e-9);
        assert!((cubic_bezier(0.4, 0.0, 0.2, 1.0, 1.0) - 1.0).abs() < 1e-9);
        // The linear curve is the identity.
        for t in ts() {
            assert!((cubic_bezier(0.25, 0.25, 0.75, 0.75, t) - t).abs() < 1e-6);
        }
        // Material "standard" curve: about 0.78 at half time, and monotonic.
        let mid = cubic_bezier(0.4, 0.0, 0.2, 1.0, 0.5);
        assert!((mid - 0.7755).abs() < 0.01, "{mid}");
        let mut last = -1.0;
        for t in ts() {
            let v = cubic_bezier(0.4, 0.0, 0.2, 1.0, t);
            assert!(v >= last - 1e-9);
            last = v;
        }
    }

    #[test]
    fn easing_matches_motion_ts() {
        assert_eq!(ease(0.0), 0.0);
        assert_eq!(ease(1.0), 1.0);
        assert!((ease(0.25) - 0.0625).abs() < 1e-12);
        assert!((ease(0.5) - 0.5).abs() < 1e-12);
        assert!((ease(0.75) - 0.9375).abs() < 1e-12);
        assert_eq!(smooth(0.5), 0.5);
    }

    #[test]
    fn durations_are_clamped() {
        assert_eq!(clamp_duration(560.0), 560);
        assert_eq!(clamp_duration(10.0), 150);
        assert_eq!(clamp_duration(99999.0), 3000);
        assert_eq!(clamp_duration(f64::NAN), DEFAULT_DURATION_MS);
    }

    #[test]
    fn rectangles_are_read_from_json() {
        assert_eq!(
            rect_from_json(&json!({ "x": 1, "y": -2.5, "w": 64, "h": 48 })),
            Ok(Rect::new(1.0, -2.5, 64.0, 48.0))
        );
        for bad in [
            json!({ "x": 1, "y": 2, "w": 0, "h": 48 }),
            json!({ "x": 1, "y": 2, "w": -5, "h": 48 }),
            json!({ "x": 1, "y": 2, "width": 5, "height": 48 }),
            json!({ "x": "1", "y": 2, "w": 5, "h": 48 }),
            json!([1, 2, 3, 4]),
        ] {
            assert!(rect_from_json(&bad).is_err(), "{bad}");
        }
        assert_eq!(rect_arg(&json!({}), "to"), Ok(None));
        assert_eq!(rect_arg(&json!({ "to": null }), "to"), Ok(None));
        assert!(rect_arg(&json!({ "to": 5 }), "to").is_err());
    }

    #[test]
    fn configure_sets_and_keeps_fields() {
        let mut c = Config::default();
        assert!(c.apply(&json!({})).is_err(), "effect is required");
        c.apply(&json!({
            "effect": "genie",
            "durationMs": 20000,
            "side": "left",
            "fallback": { "x": 10, "y": 20, "w": 30, "h": 40 },
            "targets": { "65552": { "x": 1, "y": 2, "w": 3, "h": 4 } },
        }))
        .unwrap();
        assert_eq!(c.effect, Some(Effect::Genie));
        assert_eq!(c.duration_ms, 3000);
        assert_eq!(c.side, Side::Left);
        assert_eq!(
            c.destination(65552, None),
            Some(Rect::new(1.0, 2.0, 3.0, 4.0))
        );
        assert_eq!(
            c.external_destination(7),
            Some(Rect::new(10.0, 20.0, 30.0, 40.0))
        );
        let to = Rect::new(5.0, 5.0, 5.0, 5.0);
        assert_eq!(
            c.destination(65552, Some(to)),
            Some(to),
            "an explicit rect wins"
        );

        // With "off", left-out destinations are kept...
        c.apply(&json!({ "effect": "off" })).unwrap();
        assert!(c.fallback.is_some() && c.targets.len() == 1);
        // ...but with the effect on every configure is a full snapshot of them:
        // targets that are left out are gone, and the fallback is used again.
        c.apply(&json!({
            "effect": "scale",
            "fallback": { "x": 10, "y": 20, "w": 30, "h": 40 },
        }))
        .unwrap();
        assert_eq!(c.effect, Some(Effect::Scale));
        assert_eq!((c.duration_ms, c.side), (3000, Side::Left), "kept");
        assert!(c.targets.is_empty());
        assert_eq!(
            c.destination(65552, None),
            Some(Rect::new(10.0, 20.0, 30.0, 40.0))
        );
        // A left-out fallback is cleared too.
        c.apply(&json!({ "effect": "genie", "targets": { "65552": { "x": 1, "y": 2, "w": 3, "h": 4 } } }))
            .unwrap();
        assert_eq!(c.fallback, None);
        assert_eq!(c.external_destination(7), None);
        assert_eq!(c.targets.len(), 1);
        c.apply(&json!({ "effect": "genie", "fallback": { "x": 10, "y": 20, "w": 30, "h": 40 }, "targets": {} }))
            .unwrap();
        assert!(c.targets.is_empty());
        assert_eq!(c.external_destination(65552), c.fallback);
        c.apply(&json!({ "effect": "scale", "fallback": { "x": 10, "y": 20, "w": 30, "h": 40 }, "targets": { "65552": { "x": 1, "y": 2, "w": 3, "h": 4 } } }))
            .unwrap();

        // A bad field changes nothing at all.
        let before = c.clone();
        assert!(c.apply(&json!({ "effect": "off", "side": "top" })).is_err());
        assert!(c
            .apply(&json!({ "effect": "off", "targets": { "abc": {} } }))
            .is_err());
        assert!(c
            .apply(&json!({ "effect": "off", "fallback": { "x": 0 } }))
            .is_err());
        assert_eq!(c, before);

        c.apply(&json!({ "effect": "off", "fallback": null, "targets": null }))
            .unwrap();
        assert_eq!(c.effect, None);
        assert_eq!(c.destination(65552, None), None);
    }

    #[test]
    fn insets_are_guessed_from_the_full_size() {
        // A normal Windows 11 window at 100%: 7 px left, right and bottom.
        assert_eq!(guess_insets(800, 600, 814, 607), [7, 0, 7, 7]);
        // Maximized: 8 px on every side.
        assert_eq!(guess_insets(1920, 1040, 1936, 1056), [8, 8, 8, 8]);
        // No borders, or nonsense.
        assert_eq!(guess_insets(800, 600, 800, 600), [0, 0, 0, 0]);
        assert_eq!(guess_insets(800, 600, 160, 28), [0, 0, 0, 0]);
    }
}
