import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, "..", "extension", "icons");
fs.mkdirSync(outDir, { recursive: true });

function crc32(buf) {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function renderIcon(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = size / 2;
  const cy = size / 2;
  const radius = size * 0.44;
  const inner = size * 0.24;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0;
    for (let x = 0; x < size; x++) {
      const px = x + 0.5;
      const py = y + 0.5;
      const dx = Math.abs(px - cx);
      const dy = Math.abs(py - cy);
      const dist = Math.hypot(px - cx, py - cy);
      const corner = size * 0.22;
      const boxLim = size * 0.46;
      const inBox = dx <= boxLim && dy <= boxLim && (dx <= boxLim - corner || dy <= boxLim - corner || Math.hypot(dx - (boxLim - corner), dy - (boxLim - corner)) <= corner);

      const off = rowStart + 1 + x * 4;
      if (!inBox) {
        raw[off] = 0;
        raw[off + 1] = 0;
        raw[off + 2] = 0;
        raw[off + 3] = 0;
        continue;
      }

      const t = (px + py) / (2 * size);
      let r = Math.round(37 + (79 - 37) * t);
      let g = Math.round(99 + (70 - 99) * t);
      let b = Math.round(235 + (229 - 235) * t);

      if (dist <= radius && dist >= radius - Math.max(1.5, size * 0.085)) {
        r = 255; g = 255; b = 255;
      } else if (dist <= inner) {
        r = 16; g = 185; b = 129;
      } else if (Math.abs(py - cy) <= Math.max(1, size * 0.04) && dist < radius) {
        r = 219; g = 234; b = 254;
      }

      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

for (const size of [16, 48, 128]) {
  const dest = path.join(outDir, `icon${size}.png`);
  fs.writeFileSync(dest, renderIcon(size));
  console.log(`Generated ${dest}`);
}
