// Draws the PMT icon (rounded square + download arrow into a tray) and writes PNGs
// at 16/32/48/128 px into extension/icons/. No dependencies: tiny rasterizer + PNG encoder.
import { deflateSync } from 'node:zlib';
import { writeFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'extension', 'icons');
mkdirSync(outDir, { recursive: true });

// Geometry in a 0..1 unit square.
const inRoundRect = (x, y, x0, y0, x1, y1, r) => {
  if (x < x0 || x > x1 || y < y0 || y > y1) return false;
  const cx = Math.min(Math.max(x, x0 + r), x1 - r);
  const cy = Math.min(Math.max(y, y0 + r), y1 - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
};
const inPoly = (x, y, pts) => {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};
const arrow = [
  [0.43, 0.2], [0.57, 0.2], [0.57, 0.47], [0.7, 0.47], [0.5, 0.67], [0.3, 0.47], [0.43, 0.47],
];
const glyph = (x, y) =>
  inPoly(x, y, arrow) ||
  inRoundRect(x, y, 0.22, 0.72, 0.78, 0.8, 0.04) || // tray bottom
  inRoundRect(x, y, 0.22, 0.58, 0.3, 0.8, 0.04) || // tray left wall
  inRoundRect(x, y, 0.7, 0.58, 0.78, 0.8, 0.04); // tray right wall

function render(size) {
  const ss = 4;
  const px = Buffer.alloc(size * size * 4);
  const c0 = [14, 116, 144]; // teal-700
  const c1 = [79, 70, 229]; // indigo-600
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      let bg = 0, fg = 0;
      for (let sy = 0; sy < ss; sy++) {
        for (let sx = 0; sx < ss; sx++) {
          const x = (pxi + (sx + 0.5) / ss) / size;
          const y = (py + (sy + 0.5) / ss) / size;
          if (inRoundRect(x, y, 0.02, 0.02, 0.98, 0.98, 0.22)) {
            bg++;
            if (glyph(x, y)) fg++;
          }
        }
      }
      const n = ss * ss;
      const t = (pxi + py) / (2 * size);
      const base = c0.map((v, i) => v + (c1[i] - v) * t);
      const a = bg / n;
      const f = bg ? fg / bg : 0;
      const col = base.map((v) => Math.round(v + (255 - v) * f));
      const o = (py * size + pxi) * 4;
      px[o] = col[0];
      px[o + 1] = col[1];
      px[o + 2] = col[2];
      px[o + 3] = Math.round(a * 255);
    }
  }
  return px;
}

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
function png(size, rgba) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const size of [16, 32, 48, 128]) {
  writeFileSync(join(outDir, `icon-${size}.png`), png(size, render(size)));
  console.log(`icons/icon-${size}.png`);
}
