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
