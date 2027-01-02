//! Pointer packs: the `pointers` section of a pack's pack.json (the one
//! versioned pack format shared with icon packs), and turning each listed
//! pointer into a .cur or .ani file YourMac can hand to Windows.
//!
//! Electron imports packs (through its own file dialog) into
//! %LOCALAPPDATA%\YourMac\Packs\<id>\ and writes the unified pack.json:
//!
//! ```json
//! { "format": "yourmac-pack", "version": 1, "name": "My pointers",
//!   "pointers": {
//!     "roles": {
//!       "Arrow": "arrow.cur",
//!       "Wait":  "busy.ani",
//!       "Hand":  { "png": ["hand32.png", "hand64.png"], "hotspot": [13, 4], "grid": 32 },
//!       "AppStarting": { "frames": ["f00.png", "f01.png"], "jiffies": 3, "hotspot": [6, 4], "grid": 32 } },
//!     "fallback": "yourmac" } }
//! ```
//!
//! Role keys are the 17 value names of HKCU\Control Panel\Cursors. A PNG
//! pointer's hotspot is in `grid` units (default: the first picture's width)
//! and scales with each picture. `fallback` says what roles the pack does not
//! list get: YourMac's own pointer ("yourmac", the default) or Windows' own
//! ("windows"). The helper checks every file with the limits of curfile.rs;
//! win/cursors.rs adds Windows' own LoadImageW test-load. Platform
//! independent: PNG decoding is passed in (the png crate is Windows only).

use super::curfile::{self, CurImage, Kind};
use super::design::{Role, ROLES};
use serde_json::Value;

pub const MANIFEST: &str = "pack.json";
/// PNG pictures for one pointer (one per size).
pub const MAX_PNG_SIZES: usize = 8;
/// Longest file name (relative path) a pack may use.
const MAX_PATH_CHARS: usize = 240;
const DEFAULT_JIFFIES: u32 = 3;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Fallback {
    YourMac,
    Windows,
}

/// Where one pointer of the pack comes from. Paths are relative to the pack folder.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Source {
    /// A .cur or .ani file, copied as it is.
    File(String),
    /// One picture per size, made into a .cur.
    Png {
        files: Vec<String>,
        hotspot: (u32, u32),
        grid: Option<u32>,
    },
    /// Animation frames (all the same size), made into an .ani.
    Frames {
        files: Vec<String>,
        jiffies: u32,
        hotspot: (u32, u32),
        grid: Option<u32>,
    },
}

/// One entry of `roles`: its key, the role (None for a key YourMac does not
/// know) and its source, or why it cannot be used.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub key: String,
    pub role: Option<Role>,
    pub source: Result<Source, String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PointerPack {
    pub name: String,
    pub entries: Vec<Entry>,
    pub fallback: Fallback,
}

impl PointerPack {
    /// The usable source for `role`, if the pack lists it.
    pub fn source(&self, role: Role) -> Option<&Source> {
        self.entries
            .iter()
            .find(|e| e.role == Some(role))
            .and_then(|e| e.source.as_ref().ok())
    }
}

pub fn role_from_name(name: &str) -> Option<Role> {
    ROLES
        .iter()
        .copied()
        .find(|r| r.value_name().eq_ignore_ascii_case(name))
}

/// A relative path inside the pack folder: 1-4 parts separated by / or \,
/// none empty, "." or "..", no drive, no colon, no control characters, and
/// no part ending in a dot or space (Windows would drop those).
pub fn safe_rel_path(p: &str) -> Result<Vec<String>, String> {
    let bad = || {
        format!(
            "\"{}\" is not a file name inside the pack",
            p.chars().take(60).collect::<String>()
        )
    };
    if p.is_empty() || p.chars().count() > MAX_PATH_CHARS {
        return Err(bad());
    }
    let parts: Vec<&str> = p.split(['/', '\\']).collect();
    if parts.len() > 4 {
        return Err(bad());
    }
    for part in &parts {
        if part.is_empty()
            || *part == "."
            || *part == ".."
            || part.ends_with('.')
            || part.ends_with(' ')
            || part
                .chars()
                .any(|c| c.is_control() || matches!(c, ':' | '*' | '?' | '"' | '<' | '>' | '|'))
        {
            return Err(bad());
        }
    }
    Ok(parts.into_iter().map(String::from).collect())
}

fn has_ext(p: &str, exts: &[&str]) -> bool {
    let l = p.to_ascii_lowercase();
    exts.iter().any(|e| l.ends_with(e))
}

fn file_list(v: &Value, what: &str, max: usize) -> Result<Vec<String>, String> {
    let list = v
        .as_array()
        .ok_or(format!("{what} must be a list of .png files"))?;
    if list.is_empty() || list.len() > max {
        return Err(format!("{what} lists 1 to {max} pictures"));
    }
    list.iter()
        .map(|f| {
            let f = f
                .as_str()
                .ok_or(format!("{what} must be a list of .png files"))?;
            safe_rel_path(f)?;
            if !has_ext(f, &[".png"]) {
                return Err(format!("{f} is not a .png picture"));
            }
            Ok(f.to_string())
        })
        .collect()
}

fn hotspot_of(o: &serde_json::Map<String, Value>) -> Result<((u32, u32), Option<u32>), String> {
    let grid = match o.get("grid") {
        None | Some(Value::Null) => None,
        Some(g) => Some(
            g.as_u64()
                .filter(|g| (1..=256).contains(g))
                .ok_or("grid must be a number from 1 to 256")? as u32,
        ),
    };
    let hs = match o.get("hotspot") {
        None | Some(Value::Null) => (0, 0),
        Some(Value::Array(a)) if a.len() == 2 => {
            let c = |v: &Value| v.as_u64().filter(|n| *n < 256).map(|n| n as u32);
            match (c(&a[0]), c(&a[1])) {
                (Some(x), Some(y)) => (x, y),
                _ => return Err("hotspot must be [x, y] with whole numbers from 0 to 255".into()),
            }
        }
        Some(_) => return Err("hotspot must be [x, y]".into()),
    };
    if let Some(g) = grid {
        if hs.0 >= g || hs.1 >= g {
            return Err(format!(
                "hotspot [{}, {}] lies outside the {g} grid",
                hs.0, hs.1
            ));
        }
    }
    Ok((hs, grid))
}

fn parse_source(v: &Value) -> Result<Source, String> {
    match v {
        Value::String(f) => {
            safe_rel_path(f)?;
            if !has_ext(f, &[".cur", ".ani"]) {
                return Err(format!("{f} is not a pointer file (.cur or .ani)"));
            }
            Ok(Source::File(f.clone()))
        }
        Value::Object(o) => {
            let (hotspot, grid) = hotspot_of(o)?;
            if let Some(p) = o.get("png") {
                Ok(Source::Png {
                    files: file_list(p, "png", MAX_PNG_SIZES)?,
                    hotspot,
                    grid,
                })
            } else if let Some(f) = o.get("frames") {
                let jiffies = match o.get("jiffies") {
                    None | Some(Value::Null) => DEFAULT_JIFFIES,
                    Some(j) => j
                        .as_u64()
                        .filter(|j| (1..=600).contains(j))
                        .ok_or("jiffies must be a number from 1 to 600 (1/60 s each)")?
                        as u32,
                };
                Ok(Source::Frames {
                    files: file_list(f, "frames", curfile::MAX_FRAMES)?,
                    jiffies,
                    hotspot,
                    grid,
                })
            } else {
                Err("a pointer is a .cur/.ani file name, or {\"png\": [...]} or {\"frames\": [...]}".into())
            }
        }
        _ => Err(
            "a pointer is a .cur/.ani file name, or {\"png\": [...]} or {\"frames\": [...]}".into(),
        ),
    }
}

/// Reads a pack.json. Ok(None) when the pack has no pointers. Accepts the
/// unified format (`"format": "yourmac-pack"`, version 1) and the earlier
/// pointer-only form (`"type": "pointers"`, roles at the top level).
pub fn parse_manifest(text: &str) -> Result<Option<PointerPack>, String> {
    let v: Value =
        serde_json::from_str(text).map_err(|e| format!("pack.json is not valid JSON: {e}"))?;
    let obj = v.as_object().ok_or("pack.json must be an object")?;
    let name = obj
        .get("name")
        .and_then(Value::as_str)
        .map(|s| s.chars().take(80).collect::<String>())
        .unwrap_or_default();
    let section = match obj.get("format").and_then(Value::as_str) {
        Some("yourmac-pack") => {
            let version = obj.get("version").and_then(Value::as_u64).unwrap_or(0);
            if version == 0 {
                return Err("pack.json has no version".into());
            }
            if version > 1 {
                return Err(format!(
                    "this pack is for a newer YourMac (pack version {version})"
                ));
            }
            match obj.get("pointers") {
                None | Some(Value::Null) => return Ok(None),
                Some(p) => p,
            }
        }
        Some(other) => {
            return Err(format!(
                "pack.json has an unknown format \"{}\"",
                other.chars().take(40).collect::<String>()
            ))
        }
        None if obj.get("type").and_then(Value::as_str) == Some("pointers") => &v,
        None => {
            return Err("pack.json is not a YourMac pack (no \"format\": \"yourmac-pack\")".into())
        }
    };
    let sec = section.as_object().ok_or("pointers must be an object")?;
    let fallback = match sec.get("fallback").and_then(Value::as_str) {
        None | Some("yourmac") => Fallback::YourMac,
        Some("windows") => Fallback::Windows,
        Some(_) => return Err("fallback must be \"yourmac\" or \"windows\"".into()),
    };
    let roles = sec
        .get("roles")
        .and_then(Value::as_object)
        .ok_or("pointers.roles must be an object of pointers")?;
    if roles.len() > 64 {
        return Err("pointers.roles lists too many pointers".into());
    }
    let mut entries = Vec::new();
    for (key, val) in roles {
        let role = role_from_name(key);
        let source = match role {
            None => Err(format!(
                "\"{}\" is not a pointer YourMac knows (use Arrow, Help, AppStarting, Wait, Crosshair, IBeam, NWPen, No, SizeNS, SizeWE, SizeNWSE, SizeNESW, SizeAll, UpArrow, Hand, Pin or Person)",
                key.chars().take(40).collect::<String>()
            )),
            Some(r) if entries.iter().any(|e: &Entry| e.role == Some(r)) => Err(format!("{} is listed twice", r.value_name())),
            Some(_) => parse_source(val),
        };
        entries.push(Entry {
            key: key.clone(),
            role,
            source,
        });
    }
    Ok(Some(PointerPack {
        name,
        entries,
        fallback,
    }))
}

/// A decoded picture: straight RGBA, row 0 = top.
pub struct Decoded {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

/// A pointer file made from a pack entry.
#[derive(Debug)]
pub struct Built {
    /// "cur" or "ani".
    pub ext: &'static str,
    pub bytes: Vec<u8>,
}

fn square(d: &Decoded, f: &str) -> Result<(), String> {
    if d.width != d.height || d.width == 0 || d.width > curfile::MAX_SIZE {
        return Err(format!(
            "{f} is {}x{} px; pointer pictures must be square, 1 to {} px",
            d.width,
            d.height,
            curfile::MAX_SIZE
        ));
    }
    if d.rgba.len() != d.width as usize * d.height as usize * 4 {
        return Err(format!("{f} could not be read"));
    }
    Ok(())
}

fn scaled(hotspot: (u32, u32), grid: u32, size: u32) -> (u16, u16) {
    let s = |v: u32| {
        ((u64::from(v) * u64::from(size) / u64::from(grid.max(1))) as u32).min(size - 1) as u16
    };
    (s(hotspot.0), s(hotspot.1))
}

/// Makes the .cur/.ani file for one entry. `read` returns a file's bytes by
/// its relative path (and refuses files over 8 MB); `decode_png` decodes a
/// PNG to RGBA.
pub fn build(
    source: &Source,
    read: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    decode_png: &dyn Fn(&[u8]) -> Result<Decoded, String>,
) -> Result<Built, String> {
    let decode = |f: &str| -> Result<Decoded, String> {
        let bytes = read(f)?;
        if bytes.len() > curfile::MAX_FILE_BYTES {
            return Err(format!("{f} is larger than 8 MB"));
        }
        let d = decode_png(&bytes).map_err(|e| format!("{f}: {e}"))?;
        square(&d, f)?;
        Ok(d)
    };
    match source {
        Source::File(f) => {
            let bytes = read(f)?;
            let kind = curfile::check_pointer_file(&bytes).map_err(|e| format!("{f}: {e}"))?;
            Ok(Built {
                ext: if kind == Kind::Ani { "ani" } else { "cur" },
                bytes,
            })
        }
        Source::Png {
            files,
            hotspot,
            grid,
        } => {
            let mut images: Vec<CurImage> = Vec::new();
            let mut grid = *grid;
            for f in files {
                let d = decode(f)?;
                let g = *grid.get_or_insert(d.width);
                if images.iter().any(|i| i.size == d.width) {
                    return Err(format!("two pictures are {} px", d.width));
                }
                let (hot_x, hot_y) = scaled(*hotspot, g, d.width);
                images.push(CurImage {
                    size: d.width,
                    hot_x,
                    hot_y,
                    rgba: d.rgba,
                });
            }
            if hotspot.0 >= grid.unwrap_or(1) || hotspot.1 >= grid.unwrap_or(1) {
                return Err(format!(
                    "hotspot [{}, {}] lies outside the picture",
                    hotspot.0, hotspot.1
                ));
            }
            images.sort_by_key(|i| i.size);
            Ok(Built {
                ext: "cur",
                bytes: curfile::encode_cur(&images),
            })
        }
        Source::Frames {
            files,
            jiffies,
            hotspot,
            grid,
        } => {
            let mut frames = Vec::new();
            let mut size = None;
            for f in files {
                let d = decode(f)?;
                if *size.get_or_insert(d.width) != d.width {
                    return Err(format!("{f} is not the same size as the first frame"));
                }
                let g = grid.unwrap_or(d.width);
                if hotspot.0 >= g || hotspot.1 >= g {
                    return Err(format!(
                        "hotspot [{}, {}] lies outside the picture",
                        hotspot.0, hotspot.1
                    ));
                }
                let (hot_x, hot_y) = scaled(*hotspot, g, d.width);
                frames.push(vec![CurImage {
                    size: d.width,
                    hot_x,
                    hot_y,
                    rgba: d.rgba,
                }]);
            }
            let j = vec![*jiffies; frames.len()];
            Ok(Built {
                ext: "ani",
                bytes: curfile::encode_ani(&frames, &j),
            })
        }
    }
}

/// The result of checking one entry, as cursors.validatePack reports it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct RoleCheck {
    pub name: String,
    pub ok: bool,
    pub reason: Option<String>,
}

/// Checks every entry: its paths, and the file it makes. `test_load` is
/// Windows' own check of the made file (LoadImageW); pass `|_, _| Ok(())`
/// where there is none.
pub fn check(
    pack: &PointerPack,
    read: &dyn Fn(&str) -> Result<Vec<u8>, String>,
    decode_png: &dyn Fn(&[u8]) -> Result<Decoded, String>,
    test_load: &mut dyn FnMut(&str, &Built) -> Result<(), String>,
) -> Vec<RoleCheck> {
    pack.entries
        .iter()
        .map(|e| {
            let name = e.role.map_or(e.key.clone(), |r| r.value_name().to_string());
            let r = e
                .source
                .clone()
                .and_then(|s| build(&s, read, decode_png))
                .and_then(|b| test_load(&name, &b));
            RoleCheck {
                name,
                ok: r.is_ok(),
                reason: r.err(),
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn rgba(size: u32, alpha: u8) -> Vec<u8> {
        (0..size * size).flat_map(|_| [10, 20, 30, alpha]).collect()
    }

    /// A fake "PNG": b"IMG", size byte, alpha byte. Decoded by `fake_decode`.
    fn fake_png(size: u8) -> Vec<u8> {
        vec![b'I', b'M', b'G', size, 200]
    }

    fn fake_decode(b: &[u8]) -> Result<Decoded, String> {
        match b {
            [b'I', b'M', b'G', s, a] => {
                let s = if *s == 0 { 256 } else { u32::from(*s) };
                Ok(Decoded {
                    width: s,
                    height: s,
                    rgba: rgba(s, *a),
                })
            }
            _ => Err("not a picture".into()),
        }
    }

    fn arrow_cur(size: u32, hot: (u16, u16)) -> Vec<u8> {
        curfile::encode_cur(&[CurImage {
            size,
            hot_x: hot.0,
            hot_y: hot.1,
            rgba: rgba(size, 255),
        }])
    }

    fn files(map: HashMap<&'static str, Vec<u8>>) -> impl Fn(&str) -> Result<Vec<u8>, String> {
        move |p: &str| {
            map.get(p)
                .cloned()
                .ok_or_else(|| format!("{p} is missing from the pack"))
        }
    }

    #[test]
    fn reads_the_unified_manifest() {
        let p = parse_manifest(
            r#"{"format":"yourmac-pack","version":1,"name":"Mine","icons":{"x":1},
                "pointers":{"roles":{"arrow":"a/arrow.cur","Wait":"busy.ani",
                  "Hand":{"png":["h32.png","h64.png"],"hotspot":[13,4],"grid":32},
                  "AppStarting":{"frames":["f0.png","f1.png"],"jiffies":5}},
                "fallback":"windows"}}"#,
        )
        .unwrap()
        .unwrap();
        assert_eq!(p.name, "Mine");
        assert_eq!(p.fallback, Fallback::Windows);
        assert_eq!(
            p.source(Role::Arrow),
            Some(&Source::File("a/arrow.cur".into())),
            "keys ignore case"
        );
        assert_eq!(
            p.source(Role::Hand),
            Some(&Source::Png {
                files: vec!["h32.png".into(), "h64.png".into()],
                hotspot: (13, 4),
                grid: Some(32)
            })
        );
        assert!(matches!(
            p.source(Role::AppStarting),
            Some(Source::Frames { jiffies: 5, .. })
        ));
        assert!(p.source(Role::IBeam).is_none());
    }

    #[test]
    fn packs_without_pointers_and_other_forms() {
        assert_eq!(
            parse_manifest(
                r#"{"format":"yourmac-pack","version":1,"name":"Icons only","icons":{}}"#
            ),
            Ok(None)
        );
        let legacy =
            parse_manifest(r#"{"type":"pointers","name":"Old","roles":{"Arrow":"arrow.cur"}}"#)
                .unwrap()
                .unwrap();
        assert_eq!(legacy.fallback, Fallback::YourMac);
        assert!(
            parse_manifest(r#"{"format":"yourmac-pack","version":2,"pointers":{"roles":{}}}"#)
                .unwrap_err()
                .contains("newer")
        );
        assert!(parse_manifest(r#"{"format":"other"}"#).is_err());
        assert!(parse_manifest("not json").is_err());
        assert!(parse_manifest(
            r#"{"format":"yourmac-pack","version":1,"pointers":{"roles":{},"fallback":"mac"}}"#
        )
        .is_err());
    }

    #[test]
    fn bad_entries_are_reported_one_by_one() {
        let p = parse_manifest(
            r#"{"format":"yourmac-pack","version":1,"pointers":{"roles":{
                "Arrow":"../outside.cur","Help":"C:\\Windows\\x.cur","No":"nope.png","Cursor":"x.cur",
                "IBeam":{"png":[]},"Hand":{"png":["h.png"],"hotspot":[40,1],"grid":32},"UpArrow":"ok.cur"}}}"#,
        )
        .unwrap()
        .unwrap();
        let bad: Vec<&str> = p
            .entries
            .iter()
            .filter(|e| e.source.is_err())
            .map(|e| e.key.as_str())
            .collect();
        assert_eq!(bad.len(), 6, "{bad:?}");
        assert!(p
            .entries
            .iter()
            .find(|e| e.key == "Cursor")
            .unwrap()
            .role
            .is_none());
        assert!(p.source(Role::UpArrow).is_some());
    }

    #[test]
    fn relative_paths_stay_inside_the_pack() {
        assert!(safe_rel_path("arrow.cur").is_ok());
        assert_eq!(
            safe_rel_path(r"sub\arrow.cur").unwrap(),
            vec!["sub", "arrow.cur"]
        );
        for bad in [
            "",
            "..",
            "../a.cur",
            "a/../b.cur",
            r"C:\a.cur",
            "/abs.cur",
            "a//b.cur",
            "a./b.cur",
            "a \\b.cur",
            "a/b/c/d/e.cur",
            "con:x",
            "a\u{0}.cur",
        ] {
            assert!(safe_rel_path(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn builds_cur_and_ani_files_windows_can_read() {
        let read = files(HashMap::from([
            ("arrow.cur", arrow_cur(32, (6, 4))),
            ("h32.png", fake_png(32)),
            ("h64.png", fake_png(64)),
            ("f0.png", fake_png(48)),
            ("f1.png", fake_png(48)),
            ("odd.png", fake_png(32)),
        ]));
        let b = build(&Source::File("arrow.cur".into()), &read, &fake_decode).unwrap();
        assert_eq!(b.ext, "cur");

        let png = Source::Png {
            files: vec!["h64.png".into(), "h32.png".into()],
            hotspot: (13, 4),
            grid: Some(32),
        };
        let b = build(&png, &read, &fake_decode).unwrap();
        let info = curfile::parse_cur(&b.bytes).unwrap();
        let sizes: Vec<(u32, u16, u16)> = info
            .images
            .iter()
            .map(|e| (e.width, e.hot_x, e.hot_y))
            .collect();
        assert_eq!(
            sizes,
            vec![(32, 13, 4), (64, 26, 8)],
            "sorted, hotspot scaled per size"
        );

        let frames = Source::Frames {
            files: vec!["f0.png".into(), "f1.png".into()],
            jiffies: 4,
            hotspot: (24, 24),
            grid: None,
        };
        let b = build(&frames, &read, &fake_decode).unwrap();
        assert_eq!(b.ext, "ani");
        let ani = curfile::parse_ani(&b.bytes).unwrap();
        assert_eq!((ani.frames.len(), ani.steps, ani.jiffies), (2, 2, 4));
        assert_eq!(
            ani.frames[0].images[0].hot_x, 24,
            "no grid: the hotspot is in the picture's pixels"
        );

        let mixed = Source::Frames {
            files: vec!["f0.png".into(), "odd.png".into()],
            jiffies: 4,
            hotspot: (0, 0),
            grid: None,
        };
        assert!(build(&mixed, &read, &fake_decode)
            .unwrap_err()
            .contains("same size"));
        let missing = Source::File("gone.cur".into());
        assert!(build(&missing, &read, &fake_decode)
            .unwrap_err()
            .contains("missing"));
    }

    #[test]
    fn check_reports_each_role_and_windows_test_load() {
        let mut truncated = arrow_cur(32, (6, 4));
        truncated.truncate(truncated.len() / 2);
        let read = files(HashMap::from([
            ("good.cur", arrow_cur(32, (1, 1))),
            ("cut.cur", truncated),
        ]));
        let p = parse_manifest(r#"{"format":"yourmac-pack","version":1,"pointers":{"roles":{"Arrow":"good.cur","Hand":"cut.cur","Help":"good.cur"}}}"#)
            .unwrap()
            .unwrap();
        let mut loaded = Vec::new();
        let res = check(&p, &read, &fake_decode, &mut |name, _| {
            loaded.push(name.to_string());
            if name == "Help" {
                Err("Windows could not load it".into())
            } else {
                Ok(())
            }
        });
        let by: HashMap<&str, &RoleCheck> = res.iter().map(|r| (r.name.as_str(), r)).collect();
        assert!(by["Arrow"].ok);
        assert!(
            !by["Hand"].ok && by["Hand"].reason.as_deref().unwrap().contains("cut off"),
            "{:?}",
            by["Hand"]
        );
        assert_eq!(
            by["Help"].reason.as_deref(),
            Some("Windows could not load it")
        );
        assert!(
            !loaded.contains(&"Hand".to_string()),
            "a broken file never reaches Windows"
        );
    }
}
