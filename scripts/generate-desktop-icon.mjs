import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;
const SCALE = SIZE / 64; // 16px per SVG unit

function buildCrcTable() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}

const CRC_TABLE = buildCrcTable();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    const idx = (crc ^ byte) & 0xff;
    crc = (CRC_TABLE[idx] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBytes = Buffer.from(type, 'ascii');
  const lengthBytes = Buffer.alloc(4);
  lengthBytes.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBytes, data]);
  const crcBytes = Buffer.alloc(4);
  crcBytes.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lengthBytes, typeBytes, data, crcBytes]);
}

function encodePngRgba(width, height, rgba) {
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0;
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw, { level: 9 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', idat),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(value) {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function smoothCoverage(dist, feather = 1.5) {
  return clamp01(0.5 - dist / feather);
}

function roundedBoxSdf(px, py, cx, cy, halfW, halfH, radius) {
  const dx = Math.abs(px - cx) - halfW + radius;
  const dy = Math.abs(py - cy) - halfH + radius;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - radius;
}

function segmentSdf(px, py, ax, ay, bx, by, radius) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const t = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  return Math.hypot(pax - bax * t, pay - bay * t) - radius;
}

function squareSegmentSdf(px, py, ax, ay, bx, by, halfWidth) {
  const mx = (ax + bx) * 0.5;
  const my = (ay + by) * 0.5;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const vx = -uy;
  const vy = ux;
  const rx = px - mx;
  const ry = py - my;
  const projU = Math.abs(rx * ux + ry * uy) - len * 0.5;
  const projV = Math.abs(rx * vx + ry * vy) - halfWidth;
  return Math.hypot(Math.max(projU, 0), Math.max(projV, 0)) + Math.min(Math.max(projU, projV), 0);
}

function geminiSparkSdf(px, py, cx, cy, radius) {
  const box = roundedBoxSdf(px, py, cx, cy, radius, radius, 0);
  const cornerDist = radius * 1.0;
  const cutRadius = radius * 0.96;
  const c1 = Math.hypot(px - (cx - cornerDist), py - (cy - cornerDist)) - cutRadius;
  const c2 = Math.hypot(px - (cx + cornerDist), py - (cy - cornerDist)) - cutRadius;
  const c3 = Math.hypot(px - (cx - cornerDist), py - (cy + cornerDist)) - cutRadius;
  const c4 = Math.hypot(px - (cx + cornerDist), py - (cy + cornerDist)) - cutRadius;
  const cut = Math.min(c1, c2, c3, c4);
  return Math.max(box, -cut);
}

function blendOver(dst, idx, r, g, b, alpha) {
  const a = clamp01(alpha);
  if (a <= 0) return;
  const dstA = (dst[idx + 3] ?? 0) / 255;
  const outA = a + dstA * (1 - a);
  if (outA <= 0) return;
  const invOutA = 1 / outA;
  dst[idx] = Math.round((r * a + (dst[idx] ?? 0) * dstA * (1 - a)) * invOutA);
  dst[idx + 1] = Math.round((g * a + (dst[idx + 1] ?? 0) * dstA * (1 - a)) * invOutA);
  dst[idx + 2] = Math.round((b * a + (dst[idx + 2] ?? 0) * dstA * (1 - a)) * invOutA);
  dst[idx + 3] = Math.round(outA * 255);
}

function lerpColor(c1, c2, t) {
  const k = clamp01(t);
  return [
    Math.round(c1[0] * (1 - k) + c2[0] * k),
    Math.round(c1[1] * (1 - k) + c2[1] * k),
    Math.round(c1[2] * (1 - k) + c2[2] * k),
  ];
}

const INACTIVE_CELLS = [
  [17 * SCALE, 17 * SCALE],
  [32 * SCALE, 17 * SCALE],
  [17 * SCALE, 32 * SCALE],
  [47 * SCALE, 32 * SCALE],
  [47 * SCALE, 47 * SCALE],
];

const ACTIVE_CELLS = [
  { cx: 17 * SCALE, cy: 47 * SCALE, color: [36, 193, 224] }, // #24C1E0 Cyan
  { cx: 32 * SCALE, cy: 47 * SCALE, color: [66, 133, 244] }, // #4285F4 Blue
  { cx: 32 * SCALE, cy: 32 * SCALE, color: [142, 117, 255] }, // #8E75FF Violet
];

function renderIconRgba() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const center = SIZE / 2;
  const halfBox = 472;
  const cornerRadius = 120;
  const cellHalf = 5 * SCALE; // 80
  const cellRadius = 16;

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const idx = (y * SIZE + x) * 4;
      const px = x + 0.5;
      const py = y + 0.5;

      const boxDist = roundedBoxSdf(px, py, center, center, halfBox, halfBox, cornerRadius);
      const boxAlpha = smoothCoverage(boxDist, 1.8);
      if (boxAlpha <= 0) {
        continue;
      }

      // Cosmic Obsidian background (#0B0F1A)
      blendOver(rgba, idx, 11, 15, 26, boxAlpha);

      // Subtle architectural frame border (#2A344B)
      const rimDist = Math.abs(boxDist + 16) - 14;
      const rimAlpha = smoothCoverage(rimDist, 1.5) * boxAlpha;
      if (rimAlpha > 0) {
        blendOver(rgba, idx, 42, 52, 75, rimAlpha);
      }

      // Inactive 3x3 grid slots (#252F47 stroke)
      for (const [cx, cy] of INACTIVE_CELLS) {
        const cellDist = roundedBoxSdf(px, py, cx, cy, cellHalf, cellHalf, cellRadius);
        const strokeDist = Math.abs(cellDist + 14) - 14;
        const alpha = smoothCoverage(strokeDist, 1.5) * boxAlpha;
        if (alpha > 0) {
          blendOver(rgba, idx, 37, 47, 71, alpha);
        }
      }

      // Orthogonal connectors (#F8FAFF)
      const hConn = segmentSdf(px, py, 22 * SCALE, 47 * SCALE, 27 * SCALE, 47 * SCALE, 24);
      const vConn = segmentSdf(px, py, 32 * SCALE, 42 * SCALE, 32 * SCALE, 37 * SCALE, 24);
      const connAlpha = smoothCoverage(Math.min(hConn, vConn), 1.5) * boxAlpha;
      if (connAlpha > 0) {
        blendOver(rgba, idx, 248, 250, 255, connAlpha);
      }

      // Diagonal tunnel bridge (#A8C7FA)
      const diagBridge = squareSegmentSdf(
        px,
        py,
        36 * SCALE,
        28 * SCALE,
        42.5 * SCALE,
        21.5 * SCALE,
        27,
      );
      const bridgeAlpha = smoothCoverage(diagBridge, 1.5) * boxAlpha;
      if (bridgeAlpha > 0) {
        blendOver(rgba, idx, 168, 199, 250, bridgeAlpha);
      }

      // Active routed blocks
      for (const cell of ACTIVE_CELLS) {
        const d = roundedBoxSdf(px, py, cell.cx, cell.cy, cellHalf, cellHalf, cellRadius);
        const a = smoothCoverage(d, 1.5) * boxAlpha;
        if (a > 0) {
          blendOver(rgba, idx, cell.color[0], cell.color[1], cell.color[2], a);
        }
      }

      // Gemini 4-point Spark target at top-right (47*16, 17*16)
      const sparkCx = 47 * SCALE;
      const sparkCy = 17 * SCALE;
      const sparkR = 8 * SCALE; // 128
      const sparkDist = geminiSparkSdf(px, py, sparkCx, sparkCy, sparkR);
      const sparkAlpha = smoothCoverage(sparkDist, 1.5) * boxAlpha;
      if (sparkAlpha > 0) {
        const gradT = clamp01((px - (sparkCx - sparkR) + (py - (sparkCy - sparkR))) / (4 * sparkR));
        const rgb =
          gradT < 0.5
            ? lerpColor([168, 199, 250], [142, 117, 255], gradT * 2)
            : lerpColor([142, 117, 255], [232, 107, 146], (gradT - 0.5) * 2);
        blendOver(rgba, idx, rgb[0], rgb[1], rgb[2], sparkAlpha);
      }

      // Crisp inner pixel core inside Spark (#F8FAFF)
      const coreDist = roundedBoxSdf(px, py, sparkCx, sparkCy, 24, 24, 6);
      const coreAlpha = smoothCoverage(coreDist, 1.5) * boxAlpha;
      if (coreAlpha > 0) {
        blendOver(rgba, idx, 248, 250, 255, coreAlpha);
      }
    }
  }

  return rgba;
}

const outPath = resolve(process.argv[2] ?? 'packages/desktop/src-tauri/icons/app-icon.png');
mkdirSync(dirname(outPath), { recursive: true });
const pngBuffer = encodePngRgba(SIZE, SIZE, renderIconRgba());
writeFileSync(outPath, pngBuffer);
process.stdout.write(`Generated desktop source icon (${SIZE}x${SIZE}): ${outPath}\n`);
