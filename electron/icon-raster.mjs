/**
 * Picture conversion for custom icons. Both functions run inside a page:
 * the hidden, sandboxed converter window of electron/icons.cjs (no preload,
 * its own in-memory session, every network request cancelled), or the page
 * itself in the browser build. They are sent to the converter with
 * Function.prototype.toString(), so each must be self-contained.
 */

/**
 * Where the visible pixels of an RGBA bitmap are and whether all four corner
 * blocks are opaque: the same rule as electron/iconmeta.cjs analyzeAlpha,
 * with its constants passed in. Returns { content: {x,y,w,h} | null, opaqueCorners }.
 */
export function analyzeRgba(data, width, height, visible, corner, opaque) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  const stride = width * 4;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] >= visible) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const content = maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  const bw = Math.min(corner, width);
  const bh = Math.min(corner, height);
  const mean = (x0, y0) => {
    let s = 0;
    for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) s += data[y * stride + x * 4 + 3];
    return s / (bw * bh);
  };
  const opaqueCorners =
    width > 0 &&
    height > 0 &&
    [
      [0, 0],
      [width - bw, 0],
      [0, height - bh],
      [width - bw, height - bh],
    ].every(([x, y]) => mean(x, y) >= opaque);
  return { content, opaqueCorners };
}

/**
 * Decodes a picture (base64 bytes of the given MIME type) and draws it, whole
 * and centred, on a transparent size x size canvas. Returns
 * { ok: true, png: <base64>, srcW, srcH, meta } or { ok: false, error }.
 * Cropping and the squircle mask happen when the icon is drawn (src/icons/iconFit.ts).
 * `analyze` is analyzeRgba; in the converter page it is window.__analyzeRgba.
 */
export async function convertInPage(b64, mime, size, rules, analyze) {
  let url = '';
  try {
    const fn = analyze || window.__analyzeRgba;
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const srcW = img.naturalWidth || size;
    const srcH = img.naturalHeight || size;
    const k = Math.min(size / srcW, size / srcH);
    const w = Math.max(1, Math.round(srcW * k));
    const h = Math.max(1, Math.round(srcH * k));
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, Math.round((size - w) / 2), Math.round((size - h) / 2), w, h);
    const meta = fn(g.getImageData(0, 0, size, size).data, size, size, rules.visible, rules.corner, rules.opaque);
    const png = canvas.toDataURL('image/png').slice('data:image/png;base64,'.length);
    return { ok: true, png, srcW: img.naturalWidth, srcH: img.naturalHeight, meta };
  } catch (err) {
    // A rejected decode() is a DOMException; it would not cross executeJavaScript as an Error.
    return { ok: false, error: String((err && err.name) || err) };
  } finally {
    if (url) URL.revokeObjectURL(url);
  }
}
