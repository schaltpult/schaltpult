// Pixel-level checks for browser specs: decode a Playwright PNG screenshot and
// find the rows that carry text ink inside a page-coordinate rectangle.
import { inflateSync } from "node:zlib";

export interface Raster {
  width: number;
  height: number;
  channels: number;
  data: Buffer;
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InkRows {
  background: readonly [number, number, number];
  /** Raster y rows holding at least one ink pixel, ascending. */
  rows: number[];
  min: number;
  max: number;
}

const PNG_SIGNATURE = "89504e470d0a1a0a";

/** Decode an 8-bit, non-interlaced RGB/RGBA PNG (what Chromium screenshots produce). */
export function decodePng(buffer: Buffer): Raster {
  if (buffer.subarray(0, 8).toString("hex") !== PNG_SIGNATURE) throw new Error("not a PNG");
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  const idats: Buffer[] = [];
  while (offset < buffer.length) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString("ascii", offset + 4, offset + 8);
    const chunk = buffer.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      width = chunk.readUInt32BE(0);
      height = chunk.readUInt32BE(4);
      bitDepth = chunk[8] ?? 0;
      colorType = chunk[9] ?? 0;
      interlace = chunk[12] ?? 0;
    } else if (type === "IDAT") {
      idats.push(chunk);
    } else if (type === "IEND") {
      break;
    }
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : 0;
  if (bitDepth !== 8 || channels === 0 || interlace !== 0) {
    throw new Error(`unsupported PNG (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace})`);
  }
  const raw = inflateSync(Buffer.concat(idats));
  const stride = width * channels;
  const data = Buffer.alloc(height * stride);
  let previous = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)] ?? 0;
    const line = raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride);
    const current = Buffer.alloc(stride);
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? current[x - channels]! : 0;
      const up = previous[x]!;
      const upLeft = x >= channels ? previous[x - channels]! : 0;
      let value = line[x]!;
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += Math.floor((left + up) / 2);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left);
        const pb = Math.abs(p - up);
        const pc = Math.abs(p - upLeft);
        value += pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
      }
      current[x] = value & 0xff;
    }
    current.copy(data, y * stride);
    previous = current;
  }
  return { width, height, channels, data };
}

/** Rows containing pixels that differ from the region's dominant (background) colour. */
export function inkRows(raster: Raster, screenshot: Box, region: Box, threshold = 48): InkRows {
  const scaleX = raster.width / screenshot.width;
  const scaleY = raster.height / screenshot.height;
  const x0 = Math.max(0, Math.floor((region.x - screenshot.x) * scaleX));
  const x1 = Math.min(raster.width, Math.ceil((region.x + region.width - screenshot.x) * scaleX));
  const y0 = Math.max(0, Math.floor((region.y - screenshot.y) * scaleY));
  const y1 = Math.min(raster.height, Math.ceil((region.y + region.height - screenshot.y) * scaleY));
  const counts = new Map<string, number>();
  const keyAt = (x: number, y: number): string => {
    const index = (y * raster.width + x) * raster.channels;
    return `${raster.data[index]},${raster.data[index + 1]},${raster.data[index + 2]}`;
  };
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const key = keyAt(x, y);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let backgroundKey = "";
  let backgroundCount = -1;
  for (const entry of counts) {
    if (entry[1] > backgroundCount) {
      backgroundCount = entry[1];
      backgroundKey = entry[0];
    }
  }
  const background = backgroundKey.split(",").map(Number) as [number, number, number];
  const rows: number[] = [];
  for (let y = y0; y < y1; y++) {
    let ink = 0;
    for (let x = x0; x < x1; x++) {
      const index = (y * raster.width + x) * raster.channels;
      const distance =
        Math.abs(raster.data[index]! - background[0]) +
        Math.abs(raster.data[index + 1]! - background[1]) +
        Math.abs(raster.data[index + 2]! - background[2]);
      if (distance > threshold) ink++;
    }
    if (ink > 0) rows.push(y);
  }
  if (rows.length === 0) throw new Error("no ink found in the measured region");
  return { background, rows, min: rows[0]!, max: rows[rows.length - 1]! };
}
