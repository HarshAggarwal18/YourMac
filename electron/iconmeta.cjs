'use strict';
/**
 * What is in an app icon picture, so the renderer can draw it the way a Mac
 * would (src/icons/iconFit.ts): where the visible pixels are, and whether the
 * icon brings its own square plate.
 *
 * The helper reports both when it draws an icon (`--apps-icons`: "content" and
 * "opaqueCorners"). Icons it drew before it did are measured here from the
 * PNG, with the same rules. The result travels to the renderer in the icon
 * URL's query (main.cjs ignores the query when serving the file).
 */

const ALPHA_VISIBLE = 16; // a pixel counts as part of the icon from this alpha
const CORNER = 8; // corner blocks are 8x8 pixels
const CORNER_OPAQUE = 200; // mean alpha of each corner block for "its own plate"

/**
 * Measures a raw 32-bit bitmap with alpha in the 4th byte of each pixel (BGRA
 * or RGBA, as Electron's nativeImage.toBitmap() gives it).
 * Returns { content: {x,y,w,h} | null, opaqueCorners: boolean }.
 */
function analyzeAlpha(bitmap, width, height, stride = width * 4) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0; x < width; x++) {
      if (bitmap[row + x * 4 + 3] >= ALPHA_VISIBLE) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const content = maxX < 0 ? null : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
  const bw = Math.min(CORNER, width);
  const bh = Math.min(CORNER, height);
  const mean = (x0, y0) => {
    let s = 0;
    for (let y = y0; y < y0 + bh; y++) for (let x = x0; x < x0 + bw; x++) s += bitmap[y * stride + x * 4 + 3];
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
    ].every(([x, y]) => mean(x, y) >= CORNER_OPAQUE);
  return { content, opaqueCorners };
}

const isInt = (v) => Number.isInteger(v) && v >= 0 && v <= 4096;

/** A metadata record { w, h, content, opaqueCorners } if `m` is a valid one, else null. */
function validMeta(m) {
  if (!m || typeof m !== 'object' || !isInt(m.w) || !isInt(m.h) || m.w < 1 || m.h < 1 || typeof m.opaqueCorners !== 'boolean') return null;
  const c = m.content;
  if (c !== null) {
    if (!c || !isInt(c.x) || !isInt(c.y) || !isInt(c.w) || !isInt(c.h) || c.w < 1 || c.h < 1 || c.x + c.w > m.w || c.y + c.h > m.h) return null;
  }
  return { w: m.w, h: m.h, content: c === null ? null : { x: c.x, y: c.y, w: c.w, h: c.h }, opaqueCorners: m.opaqueCorners };
}

/** The metadata in one `--apps-icons` reply line, or null if that helper does not report it. */
function metaFromHelper(msg, size) {
  if (!msg || !('content' in msg) || typeof msg.opaqueCorners !== 'boolean') return null;
  return validMeta({
    w: isInt(msg.w) ? msg.w : size,
    h: isInt(msg.h) ? msg.h : size,
    content: msg.content,
    opaqueCorners: msg.opaqueCorners,
  });
}

/** "s=256x256&box=12,10,232,236&oc=1" (box=none for an empty picture). Read by src/icons/iconFit.ts. */
function iconQuery(m) {
  const box = m.content ? `${m.content.x},${m.content.y},${m.content.w},${m.content.h}` : 'none';
  return `s=${m.w}x${m.h}&box=${box}&oc=${m.opaqueCorners ? 1 : 0}`;
}

module.exports = { analyzeAlpha, validMeta, metaFromHelper, iconQuery, ALPHA_VISIBLE, CORNER, CORNER_OPAQUE };
