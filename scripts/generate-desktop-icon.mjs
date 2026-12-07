import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const SIZE = 1024;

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

function smoothCoverage(dist, feather = 1.25) {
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

function circleSdf(px, py, cx, cy, radius) {
  return Math.hypot(px - cx, py - cy) - radius;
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

function renderIconRgba() {
  const rgba = Buffer.alloc(SIZE * SIZE * 4);
  const center = SIZE / 2;
  const halfBox = 448;
  const cornerRadius = 216;

  for (let y = 0; y < SIZE; y++) {
    const t = y / (SIZE - 1);
    const bgR = Math.round(6 * (1 - t) + 4 * t);
    const bgG = Math.round(166 * (1 - t) + 120 * t);
    const bgB = Math.round(118 * (1 - t) + 87 * t);

    for (let x = 0; x < SIZE; x++) {
      const idx = (y * SIZE + x) * 4;
      const px = x + 0.5;
      const py = y + 0.5;

      const boxDist = roundedBoxSdf(px, py, center, center, halfBox, halfBox, cornerRadius);
      const boxAlpha = smoothCoverage(boxDist, 1.8);
      if (boxAlpha <= 0) {
        continue;
      }

      blendOver(rgba, idx, bgR, bgG, bgB, boxAlpha);

      // Subtle inner edge highlight to echo clean Magpie card borders
      const innerRimDist = Math.abs(boxDist + 7) - 3;
      const rimAlpha = smoothCoverage(innerRimDist, 1.5) * 0.16 * boxAlpha;
      if (rimAlpha > 0) {
        blendOver(rgba, idx, 255, 255, 255, rimAlpha);
      }

      // Crisp geometric ">_" prompt + remote link dot in white
      const upperChevron = segmentSdf(px, py, 272, 344, 468, 492, 38);
      const lowerChevron = segmentSdf(px, py, 468, 492, 272, 640, 38);
      const underscoreBar = segmentSdf(px, py, 514, 648, 728, 648, 36);
      const pulseNode = circleSdf(px, py, 724, 356, 46);
      const glyphDist = Math.min(upperChevron, lowerChevron, underscoreBar, pulseNode);
      const glyphAlpha = smoothCoverage(glyphDist, 1.6) * boxAlpha;

      if (glyphAlpha > 0) {
        blendOver(rgba, idx, 255, 255, 255, glyphAlpha);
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
