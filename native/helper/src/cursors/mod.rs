//! YourMac's Mac-style pointers for Windows: original designs (design.rs),
//! drawn with tiny-skia (raster.rs, BSD-3-Clause, see THIRD_PARTY_NOTICES.md),
//! written as .cur/.ani files (curfile.rs), the registry scheme and its
//! restore rule (scheme.rs), and pointer packs (pack.rs).
//!
//! Platform independent and unit tested; win/cursors.rs applies the scheme.
//!
//! Every file is made at one size, the pointer size Windows uses now (the
//! critique's K4: single-size files, made again when the size or the display
//! scale changes). Animated pointers have 24 frames of 2/60 s (0.8 s a turn).

pub mod curfile;
pub mod design;
pub mod pack;
pub mod raster;
pub mod scheme;

use design::{Role, Style};

pub const FRAMES: usize = 24;
pub const JIFFIES: u32 = 2;
/// The loop phase used for still pictures of the animated pointers (previews).
pub const PREVIEW_PHASE: f32 = 0.15;

/// The built-in styles.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Builtin {
    Graphite,
    Snow,
}

impl Builtin {
    pub fn style(self, shadow: bool) -> Style {
        let st = match self {
            Builtin::Graphite => design::graphite(),
            Builtin::Snow => design::snow(),
        };
        if shadow {
            st
        } else {
            st.flat()
        }
    }
}

/// The hotspot at `size`: floor(design value * size / 32).
pub fn hotspot(role: Role, size: u32) -> (u16, u16) {
    let (hx, hy) = role.hotspot();
    let s = size as f32 / 32.0;
    ((hx * s).floor() as u16, (hy * s).floor() as u16)
}

/// One picture of a role at `size`, loop phase `t` for animated ones.
pub fn image(role: Role, st: &Style, size: u32, t: f32) -> curfile::CurImage {
    let pm = raster::render(&design::design(role, t), size, st);
    let (hot_x, hot_y) = hotspot(role, size);
    curfile::CurImage {
        size,
        hot_x,
        hot_y,
        rgba: raster::straight_rgba(&pm),
    }
}

/// The file name of a role in a pointer folder: `Arrow.cur`, `Wait.ani`.
pub fn file_name(role: Role, ext: &str) -> String {
    format!("{}.{ext}", role.value_name())
}

/// The complete file of a role at `size`: (extension, bytes).
pub fn role_file(role: Role, st: &Style, size: u32) -> (&'static str, Vec<u8>) {
    if role.animated() {
        let frames: Vec<Vec<curfile::CurImage>> = (0..FRAMES)
            .map(|k| vec![image(role, st, size, k as f32 / FRAMES as f32)])
            .collect();
        ("ani", curfile::encode_ani(&frames, &[JIFFIES; FRAMES]))
    } else {
        ("cur", curfile::encode_cur(&[image(role, st, size, 0.0)]))
    }
}

#[cfg(test)]
mod tests {
    use super::curfile::{decode_dib32, kind_of, parse_ani, parse_cur, Kind};
    use super::design::ROLES;
    use super::*;

    #[test]
    fn every_role_has_ink_at_its_hotspot_at_every_size() {
        for st in [Builtin::Graphite.style(true), Builtin::Snow.style(false)] {
            for size in [32u32, 48, 64, 96, 128] {
                for role in ROLES {
                    let img = image(role, &st, size, PREVIEW_PHASE);
                    let (x, y) = (img.hot_x as usize, img.hot_y as usize);
                    assert!(x < size as usize && y < size as usize);
                    let a = img.rgba[(y * size as usize + x) * 4 + 3];
                    assert!(a > 0, "{role:?} at {size}px: hotspot ({x},{y}) has no ink");
                }
            }
        }
    }

    #[test]
    fn hotspots_scale_with_floor() {
        assert_eq!(hotspot(Role::Arrow, 32), (6, 4));
        assert_eq!(hotspot(Role::Arrow, 48), (9, 6));
        assert_eq!(hotspot(Role::Arrow, 64), (12, 8));
        assert_eq!(hotspot(Role::Arrow, 40), (7, 5));
        assert_eq!(hotspot(Role::Hand, 32), (13, 4));
        assert_eq!(hotspot(Role::SizeAll, 96), (48, 48));
    }

    #[test]
    fn graphite_is_black_with_a_white_outline_and_snow_the_reverse() {
        let g = image(Role::Arrow, &Builtin::Graphite.style(false), 32, 0.0);
        let s = image(Role::Arrow, &Builtin::Snow.style(false), 32, 0.0);
        // Inside the arrow body, a little below the tip.
        let at = |img: &curfile::CurImage| {
            let i = (14 * 32 + 8) * 4;
            [
                img.rgba[i],
                img.rgba[i + 1],
                img.rgba[i + 2],
                img.rgba[i + 3],
            ]
        };
        assert_eq!(at(&g), [0, 0, 0, 255]);
        assert_eq!(at(&s), [255, 255, 255, 255]);
        // The hand is white with a black outline in both.
        let hg = image(Role::Hand, &Builtin::Graphite.style(false), 32, 0.0);
        let hs = image(Role::Hand, &Builtin::Snow.style(false), 32, 0.0);
        let palm = (23 * 32 + 18) * 4;
        assert_eq!(&hg.rgba[palm..palm + 4], &[255, 255, 255, 255]);
        assert_eq!(&hs.rgba[palm..palm + 4], &[255, 255, 255, 255]);
    }

    #[test]
    fn the_soft_shadow_can_be_left_out() {
        let with = image(Role::Arrow, &Builtin::Graphite.style(true), 32, 0.0);
        let without = image(Role::Arrow, &Builtin::Graphite.style(false), 32, 0.0);
        let visible = |img: &curfile::CurImage| img.rgba.chunks(4).filter(|p| p[3] > 0).count();
        assert!(visible(&with) > visible(&without) + 20);
        // Below the arrow's tail only the shadow has ink.
        let below = (28 * 32 + 14) * 4 + 3;
        assert!(with.rgba[below] > 0 && without.rgba[below] == 0);
    }

    #[test]
    fn written_files_parse_back_and_round_trip_their_pixels() {
        let st = Builtin::Graphite.style(true);
        for size in [32u32, 48, 256] {
            let img = image(Role::Arrow, &st, size, 0.0);
            let (ext, bytes) = role_file(Role::Arrow, &st, size);
            assert_eq!(ext, "cur");
            assert_eq!(kind_of(&bytes), Kind::Cur);
            let info = parse_cur(&bytes).unwrap();
            assert_eq!(info.images.len(), 1);
            let e = &info.images[0];
            assert_eq!(
                (e.width, e.height, e.hot_x, e.hot_y, e.bit_count),
                (size, size, img.hot_x, img.hot_y, 32)
            );
            // Width byte 0 means 256; biHeight is twice the height (colour + mask).
            assert_eq!(bytes[6], if size == 256 { 0 } else { size as u8 });
            let bi_height =
                u32::from_le_bytes(bytes[e.offset + 8..e.offset + 12].try_into().unwrap());
            assert_eq!(bi_height, 2 * size);
            assert_eq!(
                decode_dib32(&bytes, e).unwrap(),
                img.rgba,
                "pixels survive the round trip"
            );
            // The AND mask marks exactly the fully transparent pixels (1 = transparent).
            let stride = (size as usize).div_ceil(32) * 4;
            let mask = &bytes[e.offset + 40 + (size * size * 4) as usize..e.offset + e.len];
            assert_eq!(mask.len(), stride * size as usize);
            let (x, y) = (0usize, 0usize); // top-left corner is empty
            let row = size as usize - 1 - y;
            assert_eq!(mask[row * stride + x / 8] & (0x80 >> (x % 8)), 0x80);
            let (hx, hy) = (e.hot_x as usize, e.hot_y as usize);
            let row = size as usize - 1 - hy;
            assert_eq!(
                mask[row * stride + hx / 8] & (0x80 >> (hx % 8)),
                0,
                "the hotspot is opaque"
            );
        }
    }

    #[test]
    fn animated_files_have_24_frames_of_two_jiffies() {
        let st = Builtin::Snow.style(true);
        let (ext, bytes) = role_file(Role::Wait, &st, 32);
        assert_eq!(ext, "ani");
        let riff = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        assert_eq!(riff, bytes.len() - 8);
        let ani = parse_ani(&bytes).unwrap();
        assert_eq!(
            (ani.frames.len(), ani.steps, ani.jiffies, ani.flags),
            (FRAMES, FRAMES, JIFFIES, 1)
        );
        for f in &ani.frames {
            assert_eq!(f.images.len(), 1);
            assert_eq!(
                (f.images[0].width, f.images[0].hot_x, f.images[0].hot_y),
                (32, 16, 16)
            );
        }
        // anih = [36, n, n, 0, 0, 0, 0, jiffies, AF_ICON]
        let anih: Vec<u32> = (0..9)
            .map(|i| u32::from_le_bytes(bytes[20 + 4 * i..24 + 4 * i].try_into().unwrap()))
            .collect();
        assert_eq!(&bytes[12..16], b"anih");
        assert_eq!(anih, vec![36, 24, 24, 0, 0, 0, 0, 2, 1]);
        // Frames differ: it moves.
        let (a, b) = (ani.frame_ranges[0], ani.frame_ranges[6]);
        assert_ne!(&bytes[a.0..a.0 + a.1], &bytes[b.0..b.0 + b.1]);
    }

    #[test]
    fn damaged_files_are_refused() {
        let (_, cur) = role_file(Role::Arrow, &Builtin::Graphite.style(false), 32);
        assert!(parse_cur(&cur[..cur.len() / 2])
            .unwrap_err()
            .contains("outside the file"));
        assert!(parse_cur(&cur[..10]).is_err());
        let mut ico = cur.clone();
        ico[2] = 1;
        assert!(parse_cur(&ico).unwrap_err().contains("icon"));
        let mut many = cur.clone();
        many[4] = 17;
        assert!(parse_cur(&many).is_err());
        let mut hot = cur.clone();
        hot[10] = 40; // x hotspot beyond 32 px
        assert!(parse_cur(&hot).unwrap_err().contains("hotspot"));
        let mut big = cur.clone();
        let off = u32::from_le_bytes(cur[18..22].try_into().unwrap()) as usize;
        big[off + 4..off + 8].copy_from_slice(&300u32.to_le_bytes());
        assert!(parse_cur(&big).is_err());

        let (_, ani) = role_file(Role::Wait, &Builtin::Graphite.style(false), 16);
        assert!(parse_ani(&ani[..ani.len() - 100]).is_err());
        let mut no_icon = ani.clone();
        no_icon[20 + 32] = 0; // anih flags without AF_ICON
        assert!(parse_ani(&no_icon).unwrap_err().contains("raw"));
        let mut more = ani.clone();
        more[24..28].copy_from_slice(&25u32.to_le_bytes()); // says 25 frames, holds 24
        assert!(parse_ani(&more).is_err());
        assert!(parse_ani(&cur).is_err());
        assert!(curfile::check_pointer_file(b"\x89PNG\r\n\x1a\nxxxx")
            .unwrap_err()
            .contains("PNG"));
    }
}
