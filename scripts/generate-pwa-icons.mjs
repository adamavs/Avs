import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

// Colors (RGBA 0..255)
const BG = [11, 14, 17, 255]; // #0b0e11
const CARD = [20, 25, 33, 255]; // #141921
const CARD_BORDER = [43, 49, 57, 255]; // #2b3139
const GRID_LINE = [30, 37, 48, 255]; // #1e2530
const GOLD = [240, 185, 11, 255]; // #f0b90b
const GOLD_LIGHT = [252, 213, 53, 255]; // #fcd535
const GREEN = [14, 203, 129, 255]; // #0ecb81
const RED = [246, 70, 93, 255]; // #f6465d
const TEXT_LIGHT = [234, 236, 239, 255]; // #eaecef

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const crcInput = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    sig,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function blendPixel(buf, width, height, x, y, color, alphaMul = 1) {
  if (x < 0 || y < 0 || x >= width || y >= height) return;
  const a = (color[3] / 255) * alphaMul;
  if (a <= 0) return;
  const idx = (y * width + x) * 4;
  const invA = 1 - a;
  buf[idx] = Math.round(color[0] * a + buf[idx] * invA);
  buf[idx + 1] = Math.round(color[1] * a + buf[idx + 1] * invA);
  buf[idx + 2] = Math.round(color[2] * a + buf[idx + 2] * invA);
  buf[idx + 3] = 255;
}

function fillRect(buf, w, h, x0, y0, x1, y1, color, alpha = 1) {
  const ix0 = Math.max(0, Math.floor(x0));
  const iy0 = Math.max(0, Math.floor(y0));
  const ix1 = Math.min(w - 1, Math.ceil(x1));
  const iy1 = Math.min(h - 1, Math.ceil(y1));
  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      blendPixel(buf, w, h, x, y, color, alpha);
    }
  }
}

function fillRoundedRect(buf, w, h, x0, y0, x1, y1, radius, color, alpha = 1) {
  const ix0 = Math.max(0, Math.floor(x0));
  const iy0 = Math.max(0, Math.floor(y0));
  const ix1 = Math.min(w - 1, Math.ceil(x1));
  const iy1 = Math.min(h - 1, Math.ceil(y1));
  const r = Math.min(radius, (x1 - x0) / 2, (y1 - y0) / 2);

  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      const cx = Math.max(x0 + r, Math.min(x1 - r, x));
      const cy = Math.max(y0 + r, Math.min(y1 - r, y));
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      if (dist <= r - 0.5) {
        blendPixel(buf, w, h, x, y, color, alpha);
      } else if (dist < r + 0.5) {
        blendPixel(buf, w, h, x, y, color, alpha * (r + 0.5 - dist));
      }
    }
  }
}

function strokeRoundedRect(buf, w, h, x0, y0, x1, y1, radius, thickness, color) {
  const pad = Math.ceil(thickness) + 2;
  const ix0 = Math.max(0, Math.floor(x0 - pad));
  const iy0 = Math.max(0, Math.floor(y0 - pad));
  const ix1 = Math.min(w - 1, Math.ceil(x1 + pad));
  const iy1 = Math.min(h - 1, Math.ceil(y1 + pad));
  const r = Math.min(radius, (x1 - x0) / 2, (y1 - y0) / 2);
  const halfT = thickness / 2;

  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      const qx = Math.abs(x - (x0 + x1) / 2) - ((x1 - x0) / 2 - r);
      const qy = Math.abs(y - (y0 + y1) / 2) - ((y1 - y0) / 2 - r);
      const sdf = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
      const d = Math.abs(sdf);
      if (d <= halfT - 0.5) {
        blendPixel(buf, w, h, x, y, color, 1);
      } else if (d < halfT + 0.5) {
        blendPixel(buf, w, h, x, y, color, halfT + 0.5 - d);
      }
    }
  }
}

function drawCapsule(buf, w, h, ax, ay, bx, by, radius, color, alpha = 1) {
  const minX = Math.max(0, Math.floor(Math.min(ax, bx) - radius - 1));
  const maxX = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + radius + 1));
  const minY = Math.max(0, Math.floor(Math.min(ay, by) - radius - 1));
  const maxY = Math.min(h - 1, Math.ceil(Math.max(ay, by) + radius + 1));
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;

  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const t = lenSq > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / lenSq)) : 0;
      const px = ax + t * vx;
      const py = ay + t * vy;
      const d = Math.hypot(x - px, y - py);
      if (d <= radius - 0.5) {
        blendPixel(buf, w, h, x, y, color, alpha);
      } else if (d < radius + 0.5) {
        blendPixel(buf, w, h, x, y, color, alpha * (radius + 0.5 - d));
      }
    }
  }
}

function drawBitmapGlyph(buf, w, h, glyph, originX, originY, cellSize, color) {
  for (let r = 0; r < glyph.length; r++) {
    const row = glyph[r];
    for (let c = 0; c < row.length; c++) {
      if (row[c] === '#') {
        const x0 = originX + c * cellSize;
        const y0 = originY + r * cellSize;
        fillRoundedRect(
          buf,
          w,
          h,
          x0,
          y0,
          x0 + cellSize - 0.25,
          y0 + cellSize - 0.25,
          cellSize * 0.22,
          color,
          1
        );
      }
    }
  }
}

// Clean 5x7 geometric pixel glyphs for "S" and "B"
const GLYPH_S = [
  ' ####',
  '#    ',
  '#    ',
  ' ### ',
  '    #',
  '    #',
  '#### ',
];

const GLYPH_B = [
  '#### ',
  '#   #',
  '#   #',
  '#### ',
  '#   #',
  '#   #',
  '#### ',
];

function renderIconRgba(size) {
  const buf = Buffer.alloc(size * size * 4);
  // Fill full-bleed dark background (#0b0e11) for clean maskable safe-zone cropping
  for (let i = 0; i < size * size; i++) {
    buf[i * 4] = BG[0];
    buf[i * 4 + 1] = BG[1];
    buf[i * 4 + 2] = BG[2];
    buf[i * 4 + 3] = 255;
  }

  const s = size / 512;

  // Inner dark terminal badge centered strictly inside the 72% maskable safe zone
  // (margin ~14% on every side -> safely inside Android's 80% circular mask!)
  const boxX0 = 72 * s;
  const boxY0 = 72 * s;
  const boxX1 = 440 * s;
  const boxY1 = 440 * s;
  fillRoundedRect(buf, size, size, boxX0, boxY0, boxX1, boxY1, 64 * s, CARD, 1);
  strokeRoundedRect(buf, size, size, boxX0, boxY0, boxX1, boxY1, 64 * s, 5 * s, CARD_BORDER);

  // Subtle horizontal chart gridlines inside the upper chart region
  for (const gy of [168, 226, 284]) {
    fillRect(buf, size, size, 108 * s, gy * s, 404 * s, (gy + 2) * s, GRID_LINE, 0.9);
  }

  // Stylized Binance Spot candlesticks (upper-left to right rising trend)
  const candles = [
    { x: 146, wickTop: 222, wickBot: 300, bodyTop: 244, bodyBot: 286, color: RED },
    { x: 198, wickTop: 204, wickBot: 282, bodyTop: 224, bodyBot: 266, color: GREEN },
    { x: 250, wickTop: 186, wickBot: 262, bodyTop: 206, bodyBot: 248, color: GREEN },
    { x: 302, wickTop: 194, wickBot: 256, bodyTop: 212, bodyBot: 240, color: RED },
    { x: 354, wickTop: 136, wickBot: 226, bodyTop: 154, bodyBot: 210, color: GOLD },
  ];

  for (const c of candles) {
    // Wick
    drawCapsule(buf, size, size, c.x * s, c.wickTop * s, c.x * s, c.wickBot * s, 3.2 * s, c.color, 0.95);
    // Body
    fillRoundedRect(
      buf,
      size,
      size,
      (c.x - 14) * s,
      c.bodyTop * s,
      (c.x + 14) * s,
      c.bodyBot * s,
      5 * s,
      c.color,
      1
    );
  }

  // Rising gold equity curve overlay across the candlesticks
  const pts = [
    [122, 294],
    [194, 248],
    [252, 224],
    [304, 232],
    [388, 134],
  ];
  for (let i = 0; i < pts.length - 1; i++) {
    drawCapsule(
      buf,
      size,
      size,
      pts[i][0] * s,
      pts[i][1] * s,
      pts[i + 1][0] * s,
      pts[i + 1][1] * s,
      6.5 * s,
      GOLD_LIGHT,
      0.98
    );
  }
  // Peak dot on equity curve
  drawCapsule(buf, size, size, 388 * s, 134 * s, 388 * s, 134 * s, 12 * s, GOLD, 1);
  drawCapsule(buf, size, size, 388 * s, 134 * s, 388 * s, 134 * s, 5.5 * s, TEXT_LIGHT, 1);

  // Subtle gold divider rule above SB monogram
  fillRoundedRect(buf, size, size, 126 * s, 316 * s, 386 * s, 320 * s, 2 * s, GOLD, 0.35);

  // Crisp centered "SB" monogram in the bottom safe band
  const cell = 11.5 * s;
  const glyphW = 5 * cell;
  const gap = 18 * s;
  const totalW = glyphW * 2 + gap;
  const startX = (size - totalW) / 2;
  const startY = 338 * s;

  drawBitmapGlyph(buf, size, size, GLYPH_S, startX, startY, cell, GOLD);
  drawBitmapGlyph(buf, size, size, GLYPH_B, startX + glyphW + gap, startY, cell, TEXT_LIGHT);

  return buf;
}

export function ensurePwaIcons(force = false) {
  fs.mkdirSync(PUBLIC_DIR, { recursive: true });
  const specs = [
    { name: 'icon-192.png', size: 192 },
    { name: 'icon-512.png', size: 512 },
  ];

  for (const { name, size } of specs) {
    const outPath = path.join(PUBLIC_DIR, name);
    if (!force && fs.existsSync(outPath) && fs.statSync(outPath).size > 512) {
      continue;
    }
    const rgba = renderIconRgba(size);
    const png = encodePng(size, size, rgba);
    fs.writeFileSync(outPath, png);
  }
}

// Run directly when invoked as CLI script
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  ensurePwaIcons(true);
  console.log('Generated public/icon-192.png and public/icon-512.png');
}
