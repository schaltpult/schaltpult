// Byte-level image fixtures with no file I/O, so unit tests can import them cheaply.

/** Minimal PNG with the given IHDR dimensions (shared by the image suites). */
export function pngWith(width: number, height: number): Buffer {
  const b = Buffer.alloc(8 + 4 + 4 + 13);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  b.writeUInt32BE(13, 8);
  b.write("IHDR", 12, "latin1");
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b.writeUInt8(8, 24);
  b.writeUInt8(0, 25);
  return b;
}

/** Base64 of `buf` (the image suites' wire encoding). */
export function b64(buf: Uint8Array): string {
  return Buffer.from(buf).toString("base64");
}

/** Real-encoder 1x1 PNG; the shared paste/attachment/image fixture. */
export const PNG_1X1_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
export const PNG_1X1 = Buffer.from(PNG_1X1_B64, "base64");

/** `PNG_1X1` padded with zero bytes to at least `bytes` bytes. */
export function pngOf(bytes: number): Buffer {
  return Buffer.concat([PNG_1X1, Buffer.alloc(Math.max(0, bytes - PNG_1X1.length))]);
}

/** GIF logical screen descriptor with LE u16 width/height at 6-9. */
export function gifWith(width: number, height: number): Buffer {
  const b = Buffer.alloc(13); // header + LSD + one trailing byte
  b.write("GIF89a", 0, "latin1");
  b.writeUInt16LE(width, 6);
  b.writeUInt16LE(height, 8);
  return b;
}

/** SOF0 segment (height/width BE u16) for the JPEG builder. */
export function sof0(width: number, height: number): number[] {
  return [
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff,
    (width >> 8) & 0xff, width & 0xff,
    3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1,
  ];
}

/** JPEG container wrapping marker segments. */
export function jpegFrom(parts: number[][]): Buffer {
  return Buffer.from([0xff, 0xd8, ...parts.flat(), 0xff, 0xd9]);
}

/** RIFF/WEBP container wrapping one chunk. */
export function webpChunk(fourcc: string, payload: number[]): Buffer {
  const body = Buffer.alloc(12 + 8 + payload.length);
  body.write("RIFF", 0, "latin1");
  body.writeUInt32LE(4 + 8 + payload.length, 4);
  body.write("WEBP", 8, "latin1");
  body.write(fourcc, 12, "latin1");
  body.writeUInt32LE(payload.length, 16);
  Buffer.from(payload).copy(body, 20);
  return body;
}

/** VP8 lossy keyframe payload (frame tag + start code + 14-bit dims;
 * the 14-bit fields hold the actual dimensions — no −1 convention). */
export function vp8Payload(width: number, height: number): number[] {
  return [
    0x30, 0x01, 0x00, // keyframe frame tag
    0x9d, 0x01, 0x2a, // keyframe start code
    width & 0xff, (width >> 8) & 0xff,
    height & 0xff, (height >> 8) & 0xff,
  ];
}

/** VP8L payload: 0x2F signature + LE32 word (w-1 bits 0-13, h-1 bits 14-27). */
export function vp8lPayload(width: number, height: number): number[] {
  const word = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  return [0x2f, word & 0xff, (word >> 8) & 0xff, (word >> 16) & 0xff, (word >> 24) & 0xff];
}

/** VP8X payload: flags/reserved 4 bytes + 24-bit LE canvas-1 fields. */
export function vp8xPayload(width: number, height: number): number[] {
  const w = width - 1;
  const h = height - 1;
  return [
    0x10, 0, 0, 0, // alpha flag + reserved
    w & 0xff, (w >> 8) & 0xff, (w >> 16) & 0xff,
    h & 0xff, (h >> 8) & 0xff, (h >> 16) & 0xff,
  ];
}
