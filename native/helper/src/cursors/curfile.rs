//! .cur (ICO container, type 2) and .ani (RIFF ACON) writers and checkers.
//! No dependencies.
//!
//! The writers are the research prototype's, unchanged (layouts from Wine's
//! user32 and a Windhawk mod whose writer Windows accepts; Microsoft documents
//! only the .res forms). The checkers read files from pointer packs with the
//! limits of cursor spec section 7 before Windows' own LoadImageW test-load:
//! at most 8 MB, a cursor directory of 1-16 images of at most 256 px whose
//! data lies inside the file, at most 256 animation frames, each a valid .cur.

/// One image of a cursor: straight (non-premultiplied) RGBA, row 0 = top.
pub struct CurImage {
    pub size: u32,
    pub hot_x: u16,
    pub hot_y: u16,
    pub rgba: Vec<u8>,
}

fn w16(v: &mut Vec<u8>, x: u16) {
    v.extend_from_slice(&x.to_le_bytes());
}
fn w32(v: &mut Vec<u8>, x: u32) {
    v.extend_from_slice(&x.to_le_bytes());
}

fn mask_stride(w: u32) -> usize {
    (w as usize).div_ceil(32) * 4
}

/// BITMAPINFOHEADER + XOR (BGRA, bottom-up) + AND mask (1 bpp, bottom-up).
fn dib(img: &CurImage) -> Vec<u8> {
    let (w, h) = (img.size as usize, img.size as usize);
    let ms = mask_stride(img.size);
    let xor_len = w * h * 4;
    let and_len = ms * h;
    let mut v = Vec::with_capacity(40 + xor_len + and_len);
    w32(&mut v, 40); // biSize
    w32(&mut v, w as u32); // biWidth
    w32(&mut v, (h * 2) as u32); // biHeight: XOR + AND
    w16(&mut v, 1); // biPlanes
    w16(&mut v, 32); // biBitCount
    w32(&mut v, 0); // biCompression = BI_RGB
    w32(&mut v, (xor_len + and_len) as u32); // biSizeImage
    w32(&mut v, 0);
    w32(&mut v, 0);
    w32(&mut v, 0);
    w32(&mut v, 0);
    for y in (0..h).rev() {
        for x in 0..w {
            let p = &img.rgba[(y * w + x) * 4..][..4];
            v.extend_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
    }
    for y in (0..h).rev() {
        let start = v.len();
        v.resize(start + ms, 0);
        for x in 0..w {
            if img.rgba[(y * w + x) * 4 + 3] == 0 {
                v[start + x / 8] |= 0x80 >> (x % 8); // 1 = transparent
            }
        }
    }
    v
}

/// A complete .cur file holding every image (Windows picks the best size).
pub fn encode_cur(images: &[CurImage]) -> Vec<u8> {
    let n = images.len();
    let mut out = Vec::new();
    w16(&mut out, 0); // idReserved
    w16(&mut out, 2); // idType: 2 = cursor
    w16(&mut out, n as u16); // idCount
    let dibs: Vec<Vec<u8>> = images.iter().map(dib).collect();
    let mut offset = 6 + 16 * n;
    for (img, d) in images.iter().zip(&dibs) {
        let b = if img.size >= 256 { 0 } else { img.size as u8 };
        out.push(b); // bWidth (0 = 256)
        out.push(b); // bHeight
        out.push(0); // bColorCount
        out.push(0); // bReserved
        w16(&mut out, img.hot_x); // cursor: x hotspot (icon: planes)
        w16(&mut out, img.hot_y); // cursor: y hotspot (icon: bit count)
        w32(&mut out, d.len() as u32); // dwBytesInRes
        w32(&mut out, offset as u32); // dwImageOffset
        offset += d.len();
    }
    for d in dibs {
        out.extend_from_slice(&d);
    }
    out
}

fn chunk(out: &mut Vec<u8>, id: &[u8; 4], body: &[u8]) {
    out.extend_from_slice(id);
    w32(out, body.len() as u32);
    out.extend_from_slice(body);
    if body.len() % 2 == 1 {
        out.push(0); // RIFF chunks are word aligned
    }
}

/// A .ani file: each frame is a complete multi-image .cur. `jiffies[i]` is the
/// display time of frame i in 1/60 s.
pub fn encode_ani(frames: &[Vec<CurImage>], jiffies: &[u32]) -> Vec<u8> {
    assert_eq!(frames.len(), jiffies.len());
    assert!(!frames.is_empty(), "an animation has at least one frame");
    let n = frames.len() as u32;
    let mut body = Vec::new();
    body.extend_from_slice(b"ACON");
    let mut anih = Vec::new();
    for v in [36, n, n, 0, 0, 0, 0, jiffies[0], 1 /* AF_ICON */] {
        w32(&mut anih, v);
    }
    chunk(&mut body, b"anih", &anih);
    let mut rate = Vec::new();
    for &j in jiffies {
        w32(&mut rate, j);
    }
    chunk(&mut body, b"rate", &rate);
    let mut fram = Vec::new();
    fram.extend_from_slice(b"fram");
    for f in frames {
        chunk(&mut fram, b"icon", &encode_cur(f));
    }
    chunk(&mut body, b"LIST", &fram);
    let mut out = Vec::new();
    chunk(&mut out, b"RIFF", &body);
    out
}

// ---- checking files from pointer packs -----------------------------------------

/// Largest pointer file YourMac reads (cursor spec section 7).
pub const MAX_FILE_BYTES: usize = 8 * 1024 * 1024;
/// Images in one .cur (and in each .ani frame).
pub const MAX_IMAGES: usize = 16;
/// Frames in one .ani (the same limit as Windhawk's cursor-scheme-extension).
pub const MAX_FRAMES: usize = 256;
/// Steps in one .ani sequence.
pub const MAX_STEPS: usize = 1024;
/// Largest pointer image, in pixels.
pub const MAX_SIZE: u32 = 256;

const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
/// anih flags: frames are complete .cur files; a `seq ` chunk orders them.
pub const AF_ICON: u32 = 0x1;
pub const AF_SEQUENCE: u32 = 0x2;

/// What a file looks like from its first bytes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Cur,
    Ani,
    Png,
    Unknown,
}

pub fn kind_of(b: &[u8]) -> Kind {
    if b.len() >= 12 && &b[0..4] == b"RIFF" && &b[8..12] == b"ACON" {
        Kind::Ani
    } else if b.starts_with(&PNG_SIGNATURE) {
        Kind::Png
    } else if b.len() >= 4 && b[0..4] == [0, 0, 2, 0] {
        Kind::Cur
    } else {
        Kind::Unknown
    }
}

fn r16(b: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?))
}

fn r32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(at..at + 4)?.try_into().ok()?))
}

/// One image of a .cur file, as its directory and image header describe it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CurEntry {
    pub width: u32,
    pub height: u32,
    pub hot_x: u16,
    pub hot_y: u16,
    /// Where the image data lies in the file.
    pub offset: usize,
    pub len: usize,
    /// A PNG-compressed image instead of a DIB.
    pub png: bool,
    /// Bits per pixel of a DIB image (32 for PNG).
    pub bit_count: u16,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CurInfo {
    pub images: Vec<CurEntry>,
}

/// Checks a .cur file's structure: header, directory, and that every image
/// lies inside the file with a size and hotspot Windows can use.
pub fn parse_cur(b: &[u8]) -> Result<CurInfo, String> {
    if b.len() > MAX_FILE_BYTES {
        return Err("the file is larger than 8 MB".into());
    }
    if b.len() < 6 {
        return Err("the file is too short to be a pointer (.cur)".into());
    }
    let (reserved, kind, count) = (
        r16(b, 0).unwrap_or(1),
        r16(b, 2).unwrap_or(0),
        r16(b, 4).unwrap_or(0) as usize,
    );
    if reserved != 0 || kind != 2 {
        return Err(if kind == 1 && reserved == 0 {
            "this is an icon (.ico), not a pointer (.cur)".into()
        } else {
            "not a pointer file (.cur)".into()
        });
    }
    if count == 0 || count > MAX_IMAGES {
        return Err(format!(
            "a pointer file holds 1 to {MAX_IMAGES} images, this one says {count}"
        ));
    }
    if b.len() < 6 + 16 * count {
        return Err("the pointer file is cut off (its directory is incomplete)".into());
    }
    let mut images = Vec::with_capacity(count);
    for i in 0..count {
        let e = 6 + 16 * i;
        let dim = |v: u8| if v == 0 { 256 } else { u32::from(v) };
        let h = dim(b[e + 1]);
        let hot_x = r16(b, e + 4).unwrap_or(0);
        let hot_y = r16(b, e + 6).unwrap_or(0);
        let len = r32(b, e + 8).unwrap_or(0) as usize;
        let offset = r32(b, e + 12).unwrap_or(0) as usize;
        if len == 0
            || offset < 6 + 16 * count
            || offset.checked_add(len).is_none_or(|end| end > b.len())
        {
            return Err(format!(
                "image {} of the pointer file lies outside the file (the file is cut off or damaged)",
                i + 1
            ));
        }
        let data = &b[offset..offset + len];
        let entry = if data.starts_with(&PNG_SIGNATURE) {
            // IHDR: length(4) "IHDR"(4) width(4, big-endian) height(4).
            if data.len() < 24 || &data[12..16] != b"IHDR" {
                return Err(format!("image {} is a damaged PNG", i + 1));
            }
            let pw = u32::from_be_bytes(data[16..20].try_into().unwrap_or([0; 4]));
            let ph = u32::from_be_bytes(data[20..24].try_into().unwrap_or([0; 4]));
            CurEntry {
                width: pw,
                height: ph,
                hot_x,
                hot_y,
                offset,
                len,
                png: true,
                bit_count: 32,
            }
        } else {
            let bi_size = r32(data, 0).unwrap_or(0) as usize;
            if !(40..=len).contains(&bi_size) {
                return Err(format!("image {} has no valid bitmap header", i + 1));
            }
            let bw = r32(data, 4).unwrap_or(0) as i32;
            let bh = r32(data, 8).unwrap_or(0) as i32;
            let bits = r16(data, 14).unwrap_or(0);
            let compression = r32(data, 16).unwrap_or(99);
            if bw <= 0 || bh <= 0 {
                return Err(format!("image {} has an invalid size", i + 1));
            }
            let (bw, bh) = (bw as u32, bh as u32);
            // The height counts the colour image and its mask (usually 2h).
            let ih = if bh == 2 * h || bh == h {
                h
            } else if bh % 2 == 0 {
                bh / 2
            } else {
                bh
            };
            if !matches!(bits, 1 | 4 | 8 | 16 | 24 | 32) {
                return Err(format!(
                    "image {} has an unsupported colour depth ({bits} bits)",
                    i + 1
                ));
            }
            if !(compression == 0 || (compression == 3 && (bits == 16 || bits == 32))) {
                return Err(format!("image {} uses an unsupported compression", i + 1));
            }
            if bw > MAX_SIZE || ih > MAX_SIZE {
                return Err(format!(
                    "image {} is {bw}x{ih} px; pointers can be at most {MAX_SIZE} px",
                    i + 1
                ));
            }
            let colours = if bits <= 8 {
                match r32(data, 32).unwrap_or(0) {
                    0 => 1usize << bits,
                    n => n as usize,
                }
            } else if compression == 3 {
                3 // the three bit-field masks
            } else {
                0
            };
            let stride = (bw as usize * bits as usize).div_ceil(32) * 4;
            let need = bi_size + colours * 4 + stride * ih as usize;
            if need > len {
                return Err(format!("image {} is cut off", i + 1));
            }
            CurEntry {
                width: bw,
                height: ih,
                hot_x,
                hot_y,
                offset,
                len,
                png: false,
                bit_count: bits,
            }
        };
        if entry.width == 0
            || entry.height == 0
            || entry.width > MAX_SIZE
            || entry.height > MAX_SIZE
        {
            return Err(format!(
                "image {} is {}x{} px; pointers can be 1 to {MAX_SIZE} px",
                i + 1,
                entry.width,
                entry.height
            ));
        }
        if u32::from(entry.hot_x) >= entry.width || u32::from(entry.hot_y) >= entry.height {
            return Err(format!(
                "image {} has its hotspot ({}, {}) outside the {}x{} picture",
                i + 1,
                entry.hot_x,
                entry.hot_y,
                entry.width,
                entry.height
            ));
        }
        images.push(entry);
    }
    Ok(CurInfo { images })
}

/// What a valid .ani holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct AniInfo {
    pub frames: Vec<CurInfo>,
    /// Where each frame's complete .cur lies in the file.
    pub frame_ranges: Vec<(usize, usize)>,
    pub steps: usize,
    /// Default display time of a step, in 1/60 s.
    pub jiffies: u32,
    pub flags: u32,
}

/// Iterates the chunks in `b[start..end]`: (id, data start, data length).
fn chunks(b: &[u8], start: usize, end: usize) -> Result<Vec<([u8; 4], usize, usize)>, String> {
    let mut out = Vec::new();
    let mut at = start;
    while at + 8 <= end {
        let id: [u8; 4] = b[at..at + 4].try_into().unwrap_or([0; 4]);
        let len = r32(b, at + 4).unwrap_or(u32::MAX) as usize;
        let data = at + 8;
        if data.checked_add(len).is_none_or(|e| e > end) {
            return Err("the animated pointer is cut off (a chunk runs past the end)".into());
        }
        out.push((id, data, len));
        // Chunks are word aligned: an odd length is followed by a pad byte.
        at = data + len + (len & 1);
        if out.len() > 4 * MAX_FRAMES + 64 {
            return Err("the animated pointer has too many parts".into());
        }
    }
    Ok(out)
}

/// Checks an .ani file: RIFF "ACON", an `anih` header, at most 256 frames,
/// every frame a valid .cur, and `rate`/`seq ` chunks that match the steps.
pub fn parse_ani(b: &[u8]) -> Result<AniInfo, String> {
    if b.len() > MAX_FILE_BYTES {
        return Err("the file is larger than 8 MB".into());
    }
    if kind_of(b) != Kind::Ani {
        return Err("not an animated pointer file (.ani)".into());
    }
    let riff = r32(b, 4).unwrap_or(0) as usize;
    if riff < 4 || riff + 8 > b.len() {
        return Err("the animated pointer is cut off".into());
    }
    let end = 8 + riff;
    let mut anih: Option<(usize, usize)> = None;
    let mut rate: Option<(usize, usize)> = None;
    let mut seq: Option<(usize, usize)> = None;
    let mut frames = Vec::new();
    let mut ranges = Vec::new();
    for (id, data, len) in chunks(b, 12, end)? {
        match &id {
            b"anih" => anih = Some((data, len)),
            b"rate" => rate = Some((data, len)),
            b"seq " => seq = Some((data, len)),
            b"LIST" if len >= 4 && &b[data..data + 4] == b"fram" => {
                for (sid, sdata, slen) in chunks(b, data + 4, data + len)? {
                    if &sid != b"icon" {
                        continue;
                    }
                    if frames.len() >= MAX_FRAMES {
                        return Err(format!(
                            "an animated pointer can have at most {MAX_FRAMES} frames"
                        ));
                    }
                    let info = parse_cur(&b[sdata..sdata + slen])
                        .map_err(|e| format!("frame {}: {e}", frames.len() + 1))?;
                    frames.push(info);
                    ranges.push((sdata, slen));
                }
            }
            _ => {}
        }
    }
    let (ad, al) = anih.ok_or("the animated pointer has no header (anih)")?;
    if al < 36 {
        return Err("the animated pointer's header is too short".into());
    }
    let field = |i: usize| r32(b, ad + 4 * i).unwrap_or(0);
    let (n_frames, n_steps, jiffies, flags) =
        (field(1) as usize, field(2) as usize, field(7), field(8));
    if flags & AF_ICON == 0 {
        return Err(
            "the animated pointer stores raw bitmaps; only .cur frames are supported".into(),
        );
    }
    if n_frames == 0 || n_frames > MAX_FRAMES {
        return Err(format!(
            "an animated pointer has 1 to {MAX_FRAMES} frames, this one says {n_frames}"
        ));
    }
    if frames.len() != n_frames {
        return Err(format!(
            "the animated pointer says {n_frames} frames but holds {}",
            frames.len()
        ));
    }
    if n_steps == 0 || n_steps > MAX_STEPS {
        return Err(format!(
            "the animated pointer has an invalid number of steps ({n_steps})"
        ));
    }
    if let Some((_, len)) = rate {
        if len < 4 * n_steps {
            return Err("the animated pointer's timing table (rate) is too short".into());
        }
    }
    match seq {
        Some((sd, len)) => {
            if len < 4 * n_steps {
                return Err("the animated pointer's sequence (seq) is too short".into());
            }
            if (0..n_steps).any(|i| r32(b, sd + 4 * i).unwrap_or(u32::MAX) as usize >= n_frames) {
                return Err(
                    "the animated pointer's sequence points at a frame it does not have".into(),
                );
            }
        }
        None if flags & AF_SEQUENCE != 0 => {
            return Err("the animated pointer says it has a sequence (seq) but has none".into());
        }
        None if n_steps > n_frames => {
            return Err("the animated pointer has more steps than frames and no sequence".into());
        }
        None => {}
    }
    Ok(AniInfo {
        frames,
        frame_ranges: ranges,
        steps: n_steps,
        jiffies,
        flags,
    })
}

/// Checks a .cur or .ani file by its content.
pub fn check_pointer_file(b: &[u8]) -> Result<Kind, String> {
    match kind_of(b) {
        Kind::Cur => parse_cur(b).map(|_| Kind::Cur),
        Kind::Ani => parse_ani(b).map(|_| Kind::Ani),
        Kind::Png => Err("a PNG picture, not a pointer file".into()),
        Kind::Unknown => Err("not a pointer file (.cur or .ani)".into()),
    }
}

/// Decodes a 32-bit BI_RGB image of a .cur file (what `encode_cur` writes)
/// back to straight RGBA, row 0 = top. None for any other kind of image.
#[cfg(test)]
pub fn decode_dib32(file: &[u8], e: &CurEntry) -> Option<Vec<u8>> {
    if e.png || e.bit_count != 32 {
        return None;
    }
    let data = file.get(e.offset..e.offset + e.len)?;
    let bi_size = r32(data, 0)? as usize;
    if r32(data, 16)? != 0 {
        return None;
    }
    let (w, h) = (e.width as usize, e.height as usize);
    let px = data.get(bi_size..bi_size + w * h * 4)?;
    let mut out = vec![0u8; w * h * 4];
    for y in 0..h {
        let src = (h - 1 - y) * w * 4; // bottom-up
        for x in 0..w {
            let p = &px[src + x * 4..src + x * 4 + 4];
            out[(y * w + x) * 4..][..4].copy_from_slice(&[p[2], p[1], p[0], p[3]]);
        }
    }
    Some(out)
}
