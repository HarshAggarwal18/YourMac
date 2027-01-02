//! Renders a Design at a pixel size with halo (outline), soft shadow and body.
//! Ported unchanged from the research prototype.

use super::design::{Design, Layer, Prim, Style};
use tiny_skia::{
    Color, FillRule, LineCap, LineJoin, Paint, Pixmap, PremultipliedColorU8, Stroke, Transform,
};

fn paint(c: Color) -> Paint<'static> {
    let mut p = Paint::default();
    p.set_color(c);
    p.anti_alias = true;
    p
}

fn stroke(w: f32) -> Stroke {
    Stroke {
        width: w,
        line_cap: LineCap::Round,
        line_join: LineJoin::Round,
        ..Stroke::default()
    }
}

fn draw_prims(pm: &mut Pixmap, prims: &[Prim], c: Color, grow: f32, tf: Transform) {
    let p = paint(c);
    for prim in prims {
        match prim {
            Prim::Fill(path, round) => {
                pm.fill_path(path, &p, FillRule::Winding, tf, None);
                let w = round + 2.0 * grow;
                if w > 0.0 {
                    pm.stroke_path(path, &p, &stroke(w), tf, None);
                }
            }
            Prim::Line(path, w) => pm.stroke_path(path, &p, &stroke(w + 2.0 * grow), tf, None),
        }
    }
}

fn draw_halo(pm: &mut Pixmap, l: &Layer, c: Color, st: &Style, tf: Transform) {
    let hw = l.halo_w.unwrap_or(st.halo_w);
    draw_prims(pm, &l.body, c, hw, tf);
    draw_prims(pm, &l.halo_only, c, 0.0, tf);
}

/// Separable Gaussian blur of an 8-bit alpha plane.
fn blur(a: &[f32], n: usize, sigma: f32) -> Vec<f32> {
    let r = (sigma * 3.0).ceil() as isize;
    let k: Vec<f32> = (-r..=r)
        .map(|i| (-(i * i) as f32 / (2.0 * sigma * sigma)).exp())
        .collect();
    let sum: f32 = k.iter().sum();
    let k: Vec<f32> = k.iter().map(|v| v / sum).collect();
    let mut tmp = vec![0.0; n * n];
    let mut out = vec![0.0; n * n];
    for y in 0..n {
        for x in 0..n {
            let mut acc = 0.0;
            for (j, kv) in k.iter().enumerate() {
                let xx = x as isize + j as isize - r;
                if xx >= 0 && (xx as usize) < n {
                    acc += a[y * n + xx as usize] * kv;
                }
            }
            tmp[y * n + x] = acc;
        }
    }
    for y in 0..n {
        for x in 0..n {
            let mut acc = 0.0;
            for (j, kv) in k.iter().enumerate() {
                let yy = y as isize + j as isize - r;
                if yy >= 0 && (yy as usize) < n {
                    acc += tmp[yy as usize * n + x] * kv;
                }
            }
            out[y * n + x] = acc;
        }
    }
    out
}

pub fn render(d: &Design, size: u32, st: &Style) -> Pixmap {
    let s = size as f32 / 32.0;
    let tf = Transform::from_scale(s, s);
    let n = size as usize;
    let mut out = Pixmap::new(size, size).expect("a pointer size above zero");

    // 1. Soft shadow: union of every halo, blurred, moved down, at low opacity.
    if st.shadow_alpha > 0.0 {
        let mut sil = Pixmap::new(size, size).expect("a pointer size above zero");
        for l in d {
            draw_halo(&mut sil, l, Color::BLACK, st, tf);
        }
        let a: Vec<f32> = sil
            .pixels()
            .iter()
            .map(|p| p.alpha() as f32 / 255.0)
            .collect();
        let b = blur(&a, n, (st.shadow_sigma * s).max(0.6));
        let dy = ((st.shadow_dy * s).round() as usize).max(1);
        let px = out.pixels_mut();
        for y in dy..n {
            for x in 0..n {
                let v = (b[(y - dy) * n + x] * st.shadow_alpha * 255.0)
                    .round()
                    .clamp(0.0, 255.0) as u8;
                px[y * n + x] =
                    PremultipliedColorU8::from_rgba(0, 0, 0, v).expect("black is premultiplied");
            }
        }
    }

    // 2. Layers in order: halo, body, details.
    for l in d {
        let (body, halo) = if l.inverted {
            (Color::WHITE, Color::BLACK)
        } else {
            (st.body, st.halo)
        };
        draw_halo(&mut out, l, halo, st, tf);
        draw_prims(&mut out, &l.body, body, 0.0, tf);
        draw_prims(&mut out, &l.detail_halo_colour, halo, 0.0, tf);
        draw_prims(&mut out, &l.detail_body_colour, body, 0.0, tf);
    }
    out
}

/// Premultiplied Pixmap -> straight RGBA (what .cur files store).
pub fn straight_rgba(pm: &Pixmap) -> Vec<u8> {
    let mut v = Vec::with_capacity(pm.pixels().len() * 4);
    for p in pm.pixels() {
        let c = p.demultiply();
        v.extend_from_slice(&[c.red(), c.green(), c.blue(), c.alpha()]);
    }
    v
}
