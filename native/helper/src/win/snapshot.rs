//! Window snapshots for Mission Control and the app switcher, via PrintWindow
//! with PW_RENDERFULLCONTENT (works for GPU-drawn apps such as browsers).

use super::util::*;
use std::ffi::c_void;
use windows::Win32::Foundation::RECT;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::Storage::Xps::{PrintWindow, PRINT_WINDOW_FLAGS};
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowRect, IsHungAppWindow, IsIconic, IsWindow, PW_RENDERFULLCONTENT,
};

pub struct Shot {
    pub png: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

struct Dib {
    dc: HDC,
    bmp: HBITMAP,
    old: HGDIOBJ,
    bits: *mut u8,
    w: i32,
    h: i32,
}

impl Dib {
    unsafe fn new(screen: HDC, w: i32, h: i32) -> Option<Dib> {
        let dc = unsafe { CreateCompatibleDC(Some(screen)) };
        if dc.is_invalid() {
            return None;
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // top-down
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits: *mut c_void = std::ptr::null_mut();
        let bmp =
            match unsafe { CreateDIBSection(Some(dc), &bmi, DIB_RGB_COLORS, &mut bits, None, 0) } {
                Ok(b) => b,
                Err(_) => {
                    unsafe {
                        let _ = DeleteDC(dc);
                    }
                    return None;
                }
            };
        let old = unsafe { SelectObject(dc, bmp.into()) };
        Some(Dib {
            dc,
            bmp,
            old,
            bits: bits as *mut u8,
            w,
            h,
        })
    }
}

impl Drop for Dib {
    fn drop(&mut self) {
        unsafe {
            SelectObject(self.dc, self.old);
            let _ = DeleteObject(self.bmp.into());
            let _ = DeleteDC(self.dc);
        }
    }
}

pub fn snapshot(hwnd: i64, max_w: u32, max_h: u32) -> Result<Shot, String> {
    let h = hwnd_from_i64(hwnd);
    unsafe {
        if !IsWindow(Some(h)).as_bool() {
            return Err("window is gone".into());
        }
        if IsIconic(h).as_bool() {
            return Err("window is minimized".into());
        }
        if IsHungAppWindow(h).as_bool() {
            return Err("window is not responding".into());
        }
        let mut outer = RECT::default();
        GetWindowRect(h, &mut outer).map_err(|e| e.to_string())?;
        let frame = frame_rect(h);
        let (w, hgt) = (outer.right - outer.left, outer.bottom - outer.top);
        if w <= 0 || hgt <= 0 || w > 16384 || hgt > 16384 {
            return Err("window has no size".into());
        }
        let screen = GetDC(None);
        let full = Dib::new(screen, w, hgt).ok_or("could not allocate a bitmap")?;
        let printed = PrintWindow(h, full.dc, PRINT_WINDOW_FLAGS(PW_RENDERFULLCONTENT)).as_bool();
        if !printed {
            ReleaseDC(None, screen);
            return Err("PrintWindow failed".into());
        }
        // Crop the invisible resize borders, then scale to fit.
        let (cx, cy) = (
            (frame.left - outer.left).max(0),
            (frame.top - outer.top).max(0),
        );
        let (cw, ch) = (
            (frame.right - frame.left).min(w - cx).max(1),
            (frame.bottom - frame.top).min(hgt - cy).max(1),
        );
        let scale = (f64::from(max_w.max(16)) / f64::from(cw))
            .min(f64::from(max_h.max(16)) / f64::from(ch))
            .min(1.0);
        let (tw, th) = (
            ((f64::from(cw) * scale).round() as i32).max(1),
            ((f64::from(ch) * scale).round() as i32).max(1),
        );
        let small = Dib::new(screen, tw, th).ok_or("could not allocate a bitmap")?;
        SetStretchBltMode(small.dc, HALFTONE);
        let _ = SetBrushOrgEx(small.dc, 0, 0, None);
        let _ = StretchBlt(
            small.dc,
            0,
            0,
            tw,
            th,
            Some(full.dc),
            cx,
            cy,
            cw,
            ch,
            SRCCOPY,
        );
        let _ = GdiFlush();
        ReleaseDC(None, screen);

        let n = (small.w * small.h) as usize;
        let src = std::slice::from_raw_parts(small.bits, n * 4);
        let mut rgba = Vec::with_capacity(n * 4);
        for px in src.as_chunks::<4>().0 {
            rgba.extend_from_slice(&[px[2], px[1], px[0], 255]);
        }
        let mut png = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png, tw as u32, th as u32);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.set_compression(png::Compression::Fast);
            let mut writer = enc.write_header().map_err(|e| e.to_string())?;
            writer.write_image_data(&rgba).map_err(|e| e.to_string())?;
        }
        Ok(Shot {
            png,
            width: tw as u32,
            height: th as u32,
        })
    }
}
