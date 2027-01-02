//! Original Mac-inspired pointer designs, as vector shapes in a 32 x 32 grid.
//! Every shape is drawn at `size / 32` scale; nothing is traced from any OS
//! and no Apple artwork is used: the arrow has its own proportions (straight
//! left edge, right edge at about 46 degrees, a 3.1-unit tail at about 66
//! degrees) and the busy pointer is an original twin-arc spinner.
//!
//! Ported unchanged from the research prototype (cursor spec section 3).

use tiny_skia::{Color, Path, PathBuilder, Transform};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Arrow,
    Help,
    AppStarting,
    Wait,
    Crosshair,
    IBeam,
    NWPen,
    No,
    SizeNS,
    SizeWE,
    SizeNWSE,
    SizeNESW,
    SizeAll,
    UpArrow,
    Hand,
    Pin,
    Person,
}

pub const ROLES: [Role; 17] = [
    Role::Arrow,
    Role::Help,
    Role::AppStarting,
    Role::Wait,
    Role::Crosshair,
    Role::IBeam,
    Role::NWPen,
    Role::No,
    Role::SizeNS,
    Role::SizeWE,
    Role::SizeNWSE,
    Role::SizeNESW,
    Role::SizeAll,
    Role::UpArrow,
    Role::Hand,
    Role::Pin,
    Role::Person,
];

impl Role {
    /// Registry value name under HKCU\Control Panel\Cursors.
    pub fn value_name(self) -> &'static str {
        match self {
            Role::Arrow => "Arrow",
            Role::Help => "Help",
            Role::AppStarting => "AppStarting",
            Role::Wait => "Wait",
            Role::Crosshair => "Crosshair",
            Role::IBeam => "IBeam",
            Role::NWPen => "NWPen",
            Role::No => "No",
            Role::SizeNS => "SizeNS",
            Role::SizeWE => "SizeWE",
            Role::SizeNWSE => "SizeNWSE",
            Role::SizeNESW => "SizeNESW",
            Role::SizeAll => "SizeAll",
            Role::UpArrow => "UpArrow",
            Role::Hand => "Hand",
            Role::Pin => "Pin",
            Role::Person => "Person",
        }
    }
    pub fn animated(self) -> bool {
        matches!(self, Role::Wait | Role::AppStarting)
    }
    /// Hotspot in design units (32 grid). Scaled with floor(v * size / 32).
    pub fn hotspot(self) -> (f32, f32) {
        match self {
            Role::Arrow | Role::Help | Role::AppStarting | Role::No | Role::Pin | Role::Person => {
                (ARROW_TIP.0, ARROW_TIP.1)
            }
            Role::Hand => (13.0, 4.0),
            Role::UpArrow => (16.0, 4.0),
            Role::NWPen => (5.0, 5.0),
            _ => (16.0, 16.0),
        }
    }
}

#[derive(Clone, Copy)]
pub struct Style {
    pub body: Color,
    pub halo: Color,
    /// Halo (outline) width in design units, outside the body.
    pub halo_w: f32,
    pub shadow_alpha: f32,
    pub shadow_dy: f32,
    pub shadow_sigma: f32,
}

/// Black pointers with a white outline (the default, like a Mac).
pub fn graphite() -> Style {
    Style {
        body: Color::from_rgba8(0, 0, 0, 255),
        halo: Color::from_rgba8(255, 255, 255, 255),
        halo_w: 1.5,
        shadow_alpha: 0.30,
        shadow_dy: 0.8,
        shadow_sigma: 1.0,
    }
}

/// White pointers with a black outline: graphite with the two colours swapped.
/// The hand stays white with a black outline in both (see `Layer::inverted`).
pub fn snow() -> Style {
    let g = graphite();
    Style {
        body: g.halo,
        halo: g.body,
        ..g
    }
}

impl Style {
    /// The same style without the baked soft shadow.
    pub fn flat(self) -> Style {
        Style {
            shadow_alpha: 0.0,
            ..self
        }
    }
}

/// One primitive of a design.
pub enum Prim {
    /// Filled polygon/path; `round` = extra same-colour round-join stroke to soften corners.
    Fill(Path, f32),
    /// Stroked path with width and round caps/joins.
    Line(Path, f32),
}

/// One layer: body primitives get a halo (outline) and the shadow; details are
/// drawn on top. Layers are painted in order (a badge layer sits on the arrow).
pub struct Layer {
    pub body: Vec<Prim>,
    /// Painted in the halo colour as part of the halo (badge discs).
    pub halo_only: Vec<Prim>,
    /// Drawn in the halo colour on top of the body (glyphs, separations).
    pub detail_halo_colour: Vec<Prim>,
    /// Drawn in the body colour on top of everything.
    pub detail_body_colour: Vec<Prim>,
    /// true = always a white body with a black outline, whatever the style
    /// (the hand). In graphite this swaps the colours, as in the prototype.
    pub inverted: bool,
    pub halo_w: Option<f32>,
}

impl Layer {
    fn new() -> Self {
        Layer {
            body: vec![],
            halo_only: vec![],
            detail_halo_colour: vec![],
            detail_body_colour: vec![],
            inverted: false,
            halo_w: None,
        }
    }
}

pub type Design = Vec<Layer>;

fn poly(pts: &[(f32, f32)]) -> Path {
    let mut pb = PathBuilder::new();
    pb.move_to(pts[0].0, pts[0].1);
    for p in &pts[1..] {
        pb.line_to(p.0, p.1);
    }
    pb.close();
    pb.finish().unwrap()
}

fn seg(a: (f32, f32), b: (f32, f32)) -> Path {
    let mut pb = PathBuilder::new();
    pb.move_to(a.0, a.1);
    pb.line_to(b.0, b.1);
    pb.finish().unwrap()
}

fn circle(c: (f32, f32), r: f32) -> Path {
    PathBuilder::from_circle(c.0, c.1, r).unwrap()
}

/// Arc of a circle as cubic segments (angles in degrees, 0 = +x, clockwise on screen).
fn arc(c: (f32, f32), r: f32, a0: f32, a1: f32) -> Path {
    let mut pb = PathBuilder::new();
    let n = (((a1 - a0).abs() / 90.0).ceil() as usize).max(1);
    let step = (a1 - a0) / n as f32;
    let k = 4.0 / 3.0 * (step.to_radians() / 4.0).tan();
    let pt = |a: f32| {
        (
            c.0 + r * a.to_radians().cos(),
            c.1 + r * a.to_radians().sin(),
        )
    };
    let (x0, y0) = pt(a0);
    pb.move_to(x0, y0);
    for i in 0..n {
        let s = a0 + step * i as f32;
        let e = s + step;
        let (sx, sy) = pt(s);
        let (ex, ey) = pt(e);
        let (sr, er) = (s.to_radians(), e.to_radians());
        pb.cubic_to(
            sx - k * r * sr.sin(),
            sy + k * r * sr.cos(),
            ex + k * r * er.sin(),
            ey - k * r * er.cos(),
            ex,
            ey,
        );
    }
    pb.finish().unwrap()
}

fn xf(p: Path, t: Transform) -> Path {
    p.transform(t).unwrap()
}

pub const ARROW_TIP: (f32, f32) = (6.0, 4.0);

/// The arrow body, tip at ARROW_TIP.
pub fn arrow_path() -> Path {
    poly(&[
        (6.0, 4.0),   // tip
        (6.0, 22.5),  // bottom of the straight left edge
        (10.3, 18.6), // inner notch, left of the tail
        (13.2, 25.0), // tail end, left
        (16.1, 23.8), // tail end, right
        (13.3, 17.6), // inner notch, right of the tail
        (19.0, 17.6), // right barb
    ])
}

fn arrow_layer() -> Layer {
    let mut l = Layer::new();
    l.body.push(Prim::Fill(arrow_path(), 0.8));
    l
}

/// Twin-arc spinner (original busy design): two opposing arcs that rotate and
/// breathe, around an optional centre dot. `t` in [0, 1) is the loop phase.
fn twin_arcs(c: (f32, f32), r: f32, w: f32, dot: f32, t: f32, halo_w: f32) -> Layer {
    use std::f32::consts::TAU;
    let mut l = Layer::new();
    l.halo_w = Some(halo_w);
    let rot = 180.0 * (t - 0.35 * (TAU * t).sin() / TAU); // eased, loops every 180 deg
    let len = 100.0 + 40.0 * (TAU * t).sin(); // arc length breathes 60..140 deg
    for base in [0.0f32, 180.0] {
        let a0 = -90.0 + base + rot - len / 2.0;
        l.body.push(Prim::Line(arc(c, r, a0, a0 + len), w));
    }
    if dot > 0.0 {
        l.body.push(Prim::Fill(circle(c, dot), 0.0));
    }
    l
}

fn double_arrow_we() -> Path {
    poly(&[
        (5.0, 16.0),
        (10.5, 11.0),
        (10.5, 14.4),
        (21.5, 14.4),
        (21.5, 11.0),
        (27.0, 16.0),
        (21.5, 21.0),
        (21.5, 17.6),
        (10.5, 17.6),
        (10.5, 21.0),
    ])
}

fn about_centre(deg: f32, scale: f32) -> Transform {
    Transform::from_translate(16.0, 16.0)
        .pre_rotate(deg)
        .pre_scale(scale, scale)
        .pre_translate(-16.0, -16.0)
}

fn single(p: Prim) -> Design {
    let mut l = Layer::new();
    l.body.push(p);
    vec![l]
}

/// Upper half disc with its flat side at y = cy.
fn half_disc(cx: f32, cy: f32, r: f32) -> Path {
    let k = 0.552_284_8 * r;
    let mut pb = PathBuilder::new();
    pb.move_to(cx - r, cy);
    pb.cubic_to(cx - r, cy - k, cx - k, cy - r, cx, cy - r);
    pb.cubic_to(cx + k, cy - r, cx + r, cy - k, cx + r, cy);
    pb.close();
    pb.finish().unwrap()
}

pub fn design(role: Role, t: f32) -> Design {
    match role {
        Role::Arrow => vec![arrow_layer()],
        Role::Help => {
            let mut b = Layer::new();
            b.halo_w = Some(1.25);
            b.body.push(Prim::Fill(circle((22.5, 22.5), 5.5), 0.0));
            let mut pb = PathBuilder::new();
            pb.move_to(20.6, 20.9);
            pb.cubic_to(20.6, 19.3, 21.5, 18.5, 22.6, 18.5);
            pb.cubic_to(23.8, 18.5, 24.6, 19.3, 24.6, 20.3);
            pb.cubic_to(24.6, 21.4, 23.8, 21.8, 23.2, 22.2);
            pb.cubic_to(22.7, 22.6, 22.6, 23.0, 22.6, 23.8);
            b.detail_halo_colour
                .push(Prim::Line(pb.finish().unwrap(), 1.55));
            b.detail_halo_colour
                .push(Prim::Fill(circle((22.6, 26.0), 0.95), 0.0));
            vec![arrow_layer(), b]
        }
        Role::No => {
            let mut b = Layer::new();
            b.halo_only.push(Prim::Fill(circle((22.5, 22.5), 6.7), 0.0));
            b.detail_body_colour
                .push(Prim::Line(circle((22.5, 22.5), 4.6), 1.7));
            b.detail_body_colour
                .push(Prim::Line(seg((19.25, 19.25), (25.75, 25.75)), 1.7));
            vec![arrow_layer(), b]
        }
        Role::AppStarting => vec![
            arrow_layer(),
            twin_arcs((24.0, 24.0), 3.9, 2.0, 0.0, t, 1.1),
        ],
        Role::Wait => vec![twin_arcs((16.0, 16.0), 8.0, 3.4, 1.6, t, 1.25)],
        Role::Crosshair => {
            let mut l = Layer::new();
            for (a, b) in [
                ((16.0, 5.0), (16.0, 12.5)),
                ((16.0, 19.5), (16.0, 27.0)),
                ((5.0, 16.0), (12.5, 16.0)),
                ((19.5, 16.0), (27.0, 16.0)),
            ] {
                l.body.push(Prim::Line(seg(a, b), 1.5));
            }
            l.body.push(Prim::Fill(circle((16.0, 16.0), 1.1), 0.0));
            l.halo_w = Some(1.25);
            vec![l]
        }
        Role::IBeam => {
            let mut pb = PathBuilder::new();
            pb.move_to(12.5, 6.0);
            pb.quad_to(16.0, 6.0, 16.0, 9.0);
            pb.line_to(16.0, 23.0);
            pb.quad_to(16.0, 26.0, 12.5, 26.0);
            pb.move_to(19.5, 6.0);
            pb.quad_to(16.0, 6.0, 16.0, 9.0);
            pb.move_to(19.5, 26.0);
            pb.quad_to(16.0, 26.0, 16.0, 23.0);
            let mut l = Layer::new();
            l.body.push(Prim::Line(pb.finish().unwrap(), 1.5));
            l.halo_w = Some(1.25);
            vec![l]
        }
        Role::NWPen => {
            let mut l = Layer::new();
            l.body.push(Prim::Fill(
                poly(&[(5.0, 5.0), (11.6, 8.0), (8.0, 11.6)]),
                0.6,
            ));
            l.body
                .push(Prim::Line(seg((11.6, 11.6), (24.5, 24.5)), 5.0));
            l.detail_halo_colour
                .push(Prim::Line(seg((11.6, 8.6), (8.6, 11.6)), 0.9));
            vec![l]
        }
        Role::SizeWE => single(Prim::Fill(double_arrow_we(), 0.6)),
        Role::SizeNS => single(Prim::Fill(
            xf(double_arrow_we(), about_centre(90.0, 1.0)),
            0.6,
        )),
        Role::SizeNWSE => single(Prim::Fill(
            xf(double_arrow_we(), about_centre(45.0, 0.92)),
            0.6,
        )),
        Role::SizeNESW => single(Prim::Fill(
            xf(double_arrow_we(), about_centre(-45.0, 0.92)),
            0.6,
        )),
        Role::SizeAll => {
            let (c, a, l, h, w) = (16.0f32, 1.4f32, 11.8f32, 4.6f32, 3.5f32);
            let mut d = single(Prim::Fill(
                poly(&[
                    (c, c - l),
                    (c + w, c - l + h),
                    (c + a, c - l + h),
                    (c + a, c - a),
                    (c + l - h, c - a),
                    (c + l - h, c - w),
                    (c + l, c),
                    (c + l - h, c + w),
                    (c + l - h, c + a),
                    (c + a, c + a),
                    (c + a, c + l - h),
                    (c + w, c + l - h),
                    (c, c + l),
                    (c - w, c + l - h),
                    (c - a, c + l - h),
                    (c - a, c + a),
                    (c - l + h, c + a),
                    (c - l + h, c + w),
                    (c - l, c),
                    (c - l + h, c - w),
                    (c - l + h, c - a),
                    (c - a, c - a),
                    (c - a, c - l + h),
                    (c - w, c - l + h),
                ]),
                0.6,
            ));
            d[0].halo_w = Some(1.25);
            d
        }
        Role::UpArrow => single(Prim::Fill(
            poly(&[
                (16.0, 4.0),
                (23.0, 11.5),
                (18.0, 11.5),
                (18.0, 27.0),
                (14.0, 27.0),
                (14.0, 11.5),
                (9.0, 11.5),
            ]),
            0.6,
        )),
        Role::Hand => {
            let mut l = Layer::new();
            l.inverted = true;
            l.halo_w = Some(1.3);
            l.body.push(Prim::Line(seg((13.1, 5.6), (13.1, 17.0)), 4.2)); // index finger
            l.body
                .push(Prim::Line(seg((17.3, 12.6), (17.3, 17.5)), 4.0)); // middle
            l.body
                .push(Prim::Line(seg((21.2, 13.6), (21.2, 18.0)), 3.8)); // ring
            l.body
                .push(Prim::Line(seg((24.6, 15.2), (24.6, 19.5)), 3.3)); // little
            l.body.push(Prim::Line(seg((12.2, 21.6), (7.4, 16.9)), 3.8)); // thumb
            l.body.push(Prim::Fill(
                poly(&[
                    (11.0, 15.5),
                    (26.2, 16.0),
                    (26.2, 21.5),
                    (23.6, 27.5),
                    (13.4, 27.5),
                    (11.0, 23.0),
                ]),
                2.0,
            )); // palm
            for (a, b) in [
                ((15.25, 12.2), (15.25, 17.2)),
                ((19.3, 13.4), (19.3, 17.6)),
                ((23.0, 15.0), (23.0, 18.4)),
            ] {
                l.detail_body_colour.push(Prim::Line(seg(a, b), 0.9));
            }
            vec![l]
        }
        Role::Pin => {
            let mut b = Layer::new();
            b.halo_w = Some(1.25);
            b.body.push(Prim::Fill(circle((23.0, 19.6), 3.6), 0.0));
            b.body.push(Prim::Fill(
                poly(&[(23.0, 28.0), (26.253, 21.143), (19.747, 21.143)]),
                0.5,
            ));
            b.detail_halo_colour
                .push(Prim::Fill(circle((23.0, 19.6), 1.3), 0.0));
            vec![arrow_layer(), b]
        }
        Role::Person => {
            let mut b = Layer::new();
            b.halo_w = Some(1.25);
            b.body.push(Prim::Fill(circle((23.0, 18.6), 2.5), 0.0));
            b.body.push(Prim::Fill(half_disc(23.0, 27.6, 4.8), 0.5));
            vec![arrow_layer(), b]
        }
    }
}
