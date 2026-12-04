// Renders the Griff brand assets from brand/griff-mark.mjs without native
// dependencies, so the same output is produced on Linux CI and on macOS.
//
// - A scanline rasteriser with exact horizontal span coverage and vertical
//   supersampling fills contours under the nonzero rule.
// - PNGs and the .icns container are written directly (an .icns file is a list
//   of tagged PNG chunks), so iconutil is not needed.

import { deflateSync, inflateSync } from 'node:zlib';
import {
  PALETTE,
  SHADOW,
  TRAY,
  glyphContours,
  opticalFor,
  oriented,
  squircle,
  trayContours,
} from '../../brand/griff-mark.mjs';

export const GENERATED_DIR = 'brand/generated';
export const ICNS_FILE = 'griff.icns';
export const ICON_PNG_FILE = 'griff-1024.png';
export const TRAY_FILE = 'griffTrayTemplate.png';
export const TRAY_2X_FILE = 'griffTrayTemplate@2x.png';
export const MARK_SVG_FILE = 'griff-mark.svg';
export const MARK_SMALL_SVG_FILE = 'griff-mark-small.svg';

// [OSType, pixel size, point size]. Each entry is drawn from the optical
// master for its point size, so 16@2x is a sharper silhouette, not a reduced
// 1024 drawing.
//
// The 16 and 32 px @1x slots hold ARGB (ic04/ic05), not PNG (icp4/icp5):
// macOS 15 Finder renders PNG payloads in those slots as noise on @1x displays.
// Every other slot holds a PNG.
export const ICNS_ENTRIES = Object.freeze([
  ['ic04', 16, 16],
  ['ic11', 32, 16],
  ['ic05', 32, 32],
  ['ic12', 64, 32],
  ['ic07', 128, 128],
  ['ic13', 256, 128],
  ['ic08', 256, 256],
  ['ic14', 512, 256],
  ['ic09', 512, 512],
  ['ic10', 1024, 512],
]);

// ─── Rasteriser ─────────────────────────────────────────────────────

const quantize = (v) => Math.round(v * 4096) / 4096;

/**
 * Coverage (0..1 per pixel) of `contours` drawn on a size × size canvas.
 * `scale` maps design units to pixels; (dx, dy) shifts in design units first.
 */
export function coverage(contours, size, scale, dx = 0, dy = 0) {
  const edges = [];
  for (const contour of contours) {
    const pts = contour.map(([x, y]) => [quantize((x + dx) * scale), quantize((y + dy) * scale)]);
    for (let i = 0; i < pts.length; i += 1) {
      const [x0, y0] = pts[i];
      const [x1, y1] = pts[(i + 1) % pts.length];
      if (y0 === y1) continue;
      edges.push(y0 < y1
        ? { ymin: y0, ymax: y1, x0, y0, slope: (x1 - x0) / (y1 - y0), dir: 1 }
        : { ymin: y1, ymax: y0, x0: x1, y0: y1, slope: (x0 - x1) / (y0 - y1), dir: -1 });
    }
  }
  edges.sort((a, b) => a.ymin - b.ymin);

  const ss = Math.max(16, Math.min(64, Math.round(2048 / size)));
  const weight = 1 / ss;
  const cov = new Float64Array(size * size);
  let next = 0;
  let active = [];
  const crossings = [];
  for (let row = 0; row < size * ss; row += 1) {
    const y = (row + 0.5) / ss;
    while (next < edges.length && edges[next].ymin <= y) active.push(edges[next++]);
    active = active.filter((e) => e.ymax > y);
    crossings.length = 0;
    for (const e of active) {
      if (e.ymin <= y) crossings.push([e.x0 + (y - e.y0) * e.slope, e.dir]);
    }
    if (crossings.length === 0) continue;
    crossings.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const base = Math.floor(row / ss) * size;
    let winding = 0;
    let start = 0;
    for (const [x, dir] of crossings) {
      const before = winding;
      winding += dir;
      if (before === 0 && winding !== 0) start = x;
      else if (before !== 0 && winding === 0) addSpan(cov, base, size, start, x, weight);
    }
  }
  for (let i = 0; i < cov.length; i += 1) cov[i] = Math.min(1, cov[i]);
  return cov;
}

function addSpan(cov, base, size, a, b, weight) {
  a = Math.max(0, a);
  b = Math.min(size, b);
  if (b <= a) return;
  const ia = Math.floor(a);
  const ib = Math.floor(b);
  if (ia === ib) {
    cov[base + ia] += (b - a) * weight;
    return;
  }
  cov[base + ia] += (ia + 1 - a) * weight;
  for (let i = ia + 1; i < ib; i += 1) cov[base + i] += weight;
  if (ib < size) cov[base + ib] += (b - ib) * weight;
}

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);

/** Premultiplied float RGBA canvas with source-over painting. */
class Canvas {
  constructor(size) {
    this.size = size;
    this.px = new Float64Array(size * size * 4);
  }

  // color: [r,g,b] or (designY) => [r,g,b]; alpha: number or (designY) => number
  paint(cov, color, alpha = 1) {
    const { size, px } = this;
    for (let y = 0; y < size; y += 1) {
      const designY = ((y + 0.5) * 1024) / size;
      const rgb = typeof color === 'function' ? color(designY) : color;
      const a0 = typeof alpha === 'function' ? alpha(designY) : alpha;
      for (let x = 0; x < size; x += 1) {
        const i = y * size + x;
        const a = cov[i] * a0;
        if (a <= 0) continue;
        const o = i * 4;
        px[o] = rgb[0] * a + px[o] * (1 - a);
        px[o + 1] = rgb[1] * a + px[o + 1] * (1 - a);
        px[o + 2] = rgb[2] * a + px[o + 2] * (1 - a);
        px[o + 3] = a + px[o + 3] * (1 - a);
      }
    }
  }

  toRGBA() {
    const out = Buffer.alloc(this.size * this.size * 4);
    for (let i = 0; i < out.length; i += 4) {
      const a = this.px[i + 3];
      out[i + 3] = Math.round(a * 255);
      if (a <= 0) continue;
      for (let c = 0; c < 3; c += 1) out[i + c] = Math.round(Math.min(1, this.px[i + c] / a) * 255);
    }
    return out;
  }
}

// ─── App icon ───────────────────────────────────────────────────────

const TILE_TOP = 100;
const TILE_HEIGHT = 824;
const tileT = (y) => Math.min(1, Math.max(0, (y - TILE_TOP) / TILE_HEIGHT));
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const tileColor = (y) => lerp(hex(PALETTE.tileTop), hex(PALETTE.tileBottom), tileT(y));
// Top highlight: white, fading out over the upper 30% of the tile.
const highlightAlpha = (y) => 0.9 * Math.max(0, 1 - tileT(y) / 0.3);

function ring(width, steps) {
  return [squircle(steps, -width / 2), oriented(squircle(steps, width / 2)).slice().reverse()];
}

/** RGBA pixels of the app icon at `pixels` px for an icon of `points` pt. */
export function renderIcon(pixels, points = pixels) {
  const optical = opticalFor(points);
  const glyph = glyphContours(optical);
  const scale = pixels / 1024;
  const canvas = new Canvas(pixels);
  canvas.paint(coverage([squircle()], pixels, scale), tileColor);
  canvas.paint(coverage(ring(5, 720), pixels, scale), [1, 1, 1], highlightAlpha);
  canvas.paint(coverage(ring(2, 720), pixels, scale), [0, 0, 0], 0.08);
  const ink = hex(PALETTE.ink);
  if (optical.shadow) {
    const outer = coverage(glyph, pixels, scale, ...SHADOW.outer);
    const inner = coverage(glyph, pixels, scale, ...SHADOW.inner);
    const line = outer.map((v, i) => v * (1 - inner[i]));
    canvas.paint(line, ink, SHADOW.opacity);
  }
  canvas.paint(coverage(glyph, pixels, scale), ink);
  return canvas.toRGBA();
}

/** RGBA pixels of the menu bar template at 18 × scale px: black plus alpha. */
export function renderTray(scale) {
  const pixels = TRAY.size * scale;
  const canvas = new Canvas(pixels);
  canvas.paint(coverage(trayContours(), pixels, scale), [0, 0, 0]);
  return canvas.toRGBA();
}

// ─── SVG ────────────────────────────────────────────────────────────

const num = (v) => String(Math.round(v * 10) / 10);
const pathData = (contours) => contours
  .map((c) => 'M' + c.map(([x, y]) => `${num(x)} ${num(y)}`).join('L') + 'Z')
  .join('');

/** Self-contained SVG logo: tile, glyph and (large master only) shadow line. */
export function markSvg(points) {
  const optical = opticalFor(points);
  const glyph = pathData(glyphContours(optical));
  const steps = 256;
  const [ox, oy] = SHADOW.outer;
  const [ix, iy] = SHADOW.inner;
  const shadow = optical.shadow
    ? `<mask id="s" maskUnits="userSpaceOnUse" x="0" y="0" width="1024" height="1024">`
      + `<use href="#g" transform="translate(${ox} ${oy})" fill="#fff"/>`
      + `<use href="#g" transform="translate(${ix} ${iy})" fill="#000"/></mask>`
    : '';
  const shadowLayer = optical.shadow
    ? `<rect width="1024" height="1024" fill="${PALETTE.ink}" fill-opacity="${SHADOW.opacity}" mask="url(#s)"/>`
    : '';
  return [
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">',
    '<defs>',
    `<linearGradient id="t" gradientUnits="userSpaceOnUse" x1="0" y1="${TILE_TOP}" x2="0" y2="${TILE_TOP + TILE_HEIGHT}">`
      + `<stop offset="0" stop-color="${PALETTE.tileTop}"/><stop offset="1" stop-color="${PALETTE.tileBottom}"/></linearGradient>`,
    `<linearGradient id="h" gradientUnits="userSpaceOnUse" x1="0" y1="${TILE_TOP}" x2="0" y2="${TILE_TOP + TILE_HEIGHT}">`
      + '<stop offset="0" stop-color="#fff" stop-opacity=".9"/><stop offset=".3" stop-color="#fff" stop-opacity="0"/></linearGradient>',
    `<path id="g" d="${glyph}"/>`,
    shadow,
    '</defs>',
    `<path d="${pathData([squircle(steps)])}" fill="url(#t)"/>`,
    `<path d="${pathData(ring(5, steps))}" fill="url(#h)"/>`,
    `<path d="${pathData(ring(2, steps))}" fill="#000" fill-opacity=".08"/>`,
    shadowLayer,
    `<use href="#g" fill="${PALETTE.ink}"/>`,
    '</svg>',
    '',
  ].filter((line) => line !== '').join('\n') + '\n';
}

// ─── PNG / ICNS ─────────────────────────────────────────────────────

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

/** Encode 8-bit RGBA as PNG, choosing each row's filter by least absolute sum. */
export function encodePng(rgba, width, height = width) {
  const stride = width * 4;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const cur = rgba.subarray(y * stride, (y + 1) * stride);
    const prev = y ? rgba.subarray((y - 1) * stride, y * stride) : Buffer.alloc(stride);
    let best = null;
    let bestScore = Infinity;
    for (let f = 0; f < 5; f += 1) {
      const row = Buffer.alloc(stride + 1);
      row[0] = f;
      let score = 0;
      for (let i = 0; i < stride; i += 1) {
        const a = i >= 4 ? cur[i - 4] : 0;
        const b = prev[i];
        const c = i >= 4 ? prev[i - 4] : 0;
        const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c);
        const v = (cur[i] - pred) & 0xff;
        row[i + 1] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        best = row;
      }
    }
    rows.push(best);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/** Decode an 8-bit RGBA PNG (the only kind this module writes). */
export function decodePng(png) {
  if (!png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    throw new Error('Not a PNG');
  }
  // Strict: exactly IHDR, IDAT…, IEND in that order, nothing after IEND, the
  // one layout this module writes (8-bit RGBA, no interlace).
  let offset = 8;
  let width = 0;
  let height = 0;
  const types = [];
  const idat = [];
  while (offset < png.length) {
    if (offset + 12 > png.length) throw new Error('Truncated PNG chunk');
    const length = png.readUInt32BE(offset);
    const type = png.toString('ascii', offset + 4, offset + 8);
    if (offset + 12 + length > png.length) throw new Error(`Truncated ${type}`);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (crc32(png.subarray(offset + 4, offset + 8 + length)) !== png.readUInt32BE(offset + 8 + length)) {
      throw new Error(`Bad CRC in ${type}`);
    }
    types.push(type);
    if (type === 'IHDR') {
      if (length !== 13) throw new Error('Bad IHDR length');
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[9] !== 6 || data[10] !== 0 || data[11] !== 0 || data[12] !== 0) {
        throw new Error('Expected non-interlaced 8-bit RGBA');
      }
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      if (length !== 0) throw new Error('Bad IEND');
    }
    offset += 12 + length;
  }
  const layout = types.join(',');
  if (!/^IHDR(,IDAT)+,IEND$/.test(layout)) throw new Error(`Unexpected PNG chunks: ${layout}`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * 4;
  if (!width || !height || raw.length !== (stride + 1) * height) throw new Error('PNG data length mismatch');
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const f = raw[y * (stride + 1)];
    if (f > 4) throw new Error(`Bad PNG filter ${f}`);
    for (let i = 0; i < stride; i += 1) {
      const v = raw[y * (stride + 1) + 1 + i];
      const a = i >= 4 ? out[y * stride + i - 4] : 0;
      const b = y ? out[(y - 1) * stride + i] : 0;
      const c = i >= 4 && y ? out[(y - 1) * stride + i - 4] : 0;
      const pred = f === 0 ? 0 : f === 1 ? a : f === 2 ? b : f === 3 ? (a + b) >> 1 : paeth(a, b, c);
      out[y * stride + i] = (v + pred) & 0xff;
    }
  }
  return { width, height, rgba: out };
}

// ic04/ic05 payload: 'ARGB', then the A, R, G and B planes, each compressed
// with the icns PackBits variant (0–127: n+1 literals; 128–255: next byte
// repeated n−125 times).
export const ARGB_TYPES = new Set(['ic04', 'ic05']);

function packBits(plane) {
  const out = [];
  let i = 0;
  while (i < plane.length) {
    let run = 1;
    while (i + run < plane.length && run < 130 && plane[i + run] === plane[i]) run += 1;
    if (run >= 3) {
      out.push(run + 125, plane[i]);
      i += run;
      continue;
    }
    const start = i;
    while (i < plane.length && i - start < 128) {
      if (i + 2 < plane.length && plane[i] === plane[i + 1] && plane[i] === plane[i + 2]) break;
      i += 1;
    }
    out.push(i - start - 1, ...plane.subarray(start, i));
  }
  return Buffer.from(out);
}

export function encodeArgb(rgba) {
  const n = rgba.length / 4;
  const planes = [3, 0, 1, 2].map((c) => {
    const plane = Buffer.alloc(n);
    for (let i = 0; i < n; i += 1) plane[i] = rgba[i * 4 + c];
    return packBits(plane);
  });
  return Buffer.concat([Buffer.from('ARGB', 'ascii'), ...planes]);
}

export function decodeArgb(buf, pixels) {
  if (buf.toString('ascii', 0, 4) !== 'ARGB') throw new Error('Not an ARGB icns payload');
  const n = pixels * pixels;
  const rgba = Buffer.alloc(n * 4);
  let offset = 4;
  for (const c of [3, 0, 1, 2]) {
    let i = 0;
    while (i < n) {
      if (offset >= buf.length) throw new Error('Truncated ARGB payload');
      const control = buf[offset++];
      if (control < 128) {
        for (let k = 0; k <= control; k += 1) rgba[(i++) * 4 + c] = buf[offset++];
      } else {
        const value = buf[offset++];
        for (let k = 0; k < control - 125; k += 1) rgba[(i++) * 4 + c] = value;
      }
      if (i > n) throw new Error('ARGB plane overruns the image');
    }
  }
  if (offset !== buf.length) throw new Error('Trailing bytes in ARGB payload');
  return { width: pixels, height: pixels, rgba };
}

/** Decode one .icns entry payload (ARGB or PNG) to RGBA. */
export function decodeIcnsImage(type, payload) {
  const entry = ICNS_ENTRIES.find(([t]) => t === type);
  if (!entry) throw new Error(`Unexpected icns entry ${type}`);
  return ARGB_TYPES.has(type) ? decodeArgb(payload, entry[1]) : decodePng(payload);
}

export function encodeIcns(entries) {
  const parts = entries.map(([type, png]) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([head, png]);
  });
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(8 + parts.reduce((n, p) => n + p.length, 0), 4);
  return Buffer.concat([head, ...parts]);
}

export function decodeIcns(buf) {
  if (buf.toString('ascii', 0, 4) !== 'icns') throw new Error('Not an icns file');
  if (buf.readUInt32BE(4) !== buf.length) throw new Error('icns length mismatch');
  const entries = [];
  let offset = 8;
  while (offset < buf.length) {
    const type = buf.toString('ascii', offset, offset + 4);
    const length = buf.readUInt32BE(offset + 4);
    if (length < 8 || offset + length > buf.length) throw new Error(`Bad icns entry ${type}`);
    entries.push([type, buf.subarray(offset + 8, offset + length)]);
    offset += length;
  }
  return entries;
}

// ─── All assets ─────────────────────────────────────────────────────

/** Every generated file, keyed by its name under brand/generated/. */
export function renderBrandAssets() {
  const pngs = new Map();
  const iconPng = (pixels, points) => {
    const key = `${pixels}/${points}`;
    if (!pngs.has(key)) pngs.set(key, encodePng(renderIcon(pixels, points), pixels));
    return pngs.get(key);
  };
  return new Map([
    [ICNS_FILE, encodeIcns(ICNS_ENTRIES.map(([type, pixels, points]) => [
      type,
      ARGB_TYPES.has(type) ? encodeArgb(renderIcon(pixels, points)) : iconPng(pixels, points),
    ]))],
    [ICON_PNG_FILE, iconPng(1024, 512)],
    [TRAY_FILE, encodePng(renderTray(1), TRAY.size)],
    [TRAY_2X_FILE, encodePng(renderTray(2), TRAY.size * 2)],
    [MARK_SVG_FILE, Buffer.from(markSvg(1024))],
    [MARK_SMALL_SVG_FILE, Buffer.from(markSvg(16))],
  ]);
}
