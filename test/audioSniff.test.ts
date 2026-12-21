// FIX-20 (29-03): the host audio signature allowlist. Every accept and every
// audio wire block is authorized here — never by a filename or declared MIME.

import assert from "node:assert/strict";
import {
  sniffAudioMime,
  sniffImageMime,
  sniffImageMime as sniffImageMimeViaPasteImage,
} from "../src/attachments/sniff.js";

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const TEXT = Buffer.from("this is not audio, it is a sentence\n", "utf8");

const wav = (): Buffer => Buffer.concat([Buffer.from("RIFF\x24\x00\x00\x00WAVEfmt "), Buffer.alloc(32)]);
const id3 = (): Buffer => Buffer.concat([Buffer.from([0x49, 0x44, 0x33]), Buffer.alloc(64)]);
/** ID3v2 header (syncsafe size 0) followed by an arbitrary payload. */
const id3Prefixed = (payload: Buffer): Buffer =>
  Buffer.concat([Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1"), payload]);
const ID3_HEADER = Buffer.from("ID3\x04\x00\x00\x00\x00\x00\x00", "latin1");
/** `byteLength` of chained zero-size ID3v2 headers (10 bytes each). */
const repeatedId3Headers = (byteLength: number, tail?: Buffer): Buffer => {
  const count = Math.floor(byteLength / 10);
  const headers = Buffer.alloc(count * 10);
  for (let i = 0; i < count; i++) ID3_HEADER.copy(headers, i * 10);
  return tail === undefined ? headers : Buffer.concat([headers, tail]);
};
/** ID3v2 header declaring a maximal syncsafe size, i.e. past any real buffer. */
const id3Oversized = (payload: Buffer): Buffer =>
  Buffer.concat([Buffer.from("ID3\x04\x00\x00\x7f\x7f\x7f\x7f", "latin1"), payload]);
/** MPEG-1 Layer III frame sync (0xFF 0xFB). */
const mp3FrameSync = (): Buffer => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(64)]);
const flac = (): Buffer => Buffer.concat([Buffer.from("fLaC"), Buffer.alloc(64)]);
/** One Ogg page: 27-byte header + `segments` lacing bytes + the payload. */
const ogg = (payload: string, segments = 1, headerType = 0): Buffer => {
  const head = Buffer.alloc(27);
  head.write("OggS", 0, "latin1");
  head[5] = headerType; // 0x01 = continued packet
  head[26] = segments;
  return Buffer.concat([head, Buffer.alloc(segments), Buffer.from(payload, "latin1")]);
};
/** ISO-base-media `ftyp` box: major brand + minor version + compatible brands. */
const ftyp = (major: string, ...compatible: string[]): Buffer => {
  const brands = [major, "\x00\x00\x00\x00", ...compatible].join("");
  const body = Buffer.from(`ftyp${brands}`, "latin1");
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length + 4);
  return Buffer.concat([size, body]);
};

describe("sniffImageMime stays shared through sniff.ts (moved, not duplicated)", () => {
  it("the pasteImage re-export is the same sniffer and still classifies bitmaps", () => {
    assert.equal(sniffImageMimeViaPasteImage, sniffImageMime, "one implementation, re-exported");
    assert.equal(sniffImageMimeViaPasteImage(PNG_1X1), "image/png");
    assert.equal(sniffImageMimeViaPasteImage(TEXT), null);
  });
});

describe("sniffAudioMime: the advertised format matrix", () => {
  const accepted: [string, () => Buffer, string][] = [
    ["MP3 with an ID3 tag", id3, "audio/mpeg"],
    ["MP3 frame sync", mp3FrameSync, "audio/mpeg"],
    ["WAV (RIFF/WAVE)", wav, "audio/wav"],
    ["FLAC", flac, "audio/flac"],
    ["Ogg Opus", () => ogg("OpusHead"), "audio/opus"],
    ["Ogg Opus (multi-segment page)", () => ogg("OpusHead", 2), "audio/opus"],
    ["Ogg Opus (continued page)", () => ogg("OpusHead", 1, 0x01), "audio/opus"],
    ["Ogg Vorbis", () => ogg("\x01vorbis"), "audio/ogg"],
    ["Ogg Vorbis (multi-segment page)", () => ogg("\x01vorbis", 3), "audio/ogg"],
    ["M4A (major brand)", () => ftyp("M4A "), "audio/mp4"],
    ["M4A (compatible brand)", () => ftyp("mp42", "M4A "), "audio/mp4"],
    ["M4B audiobook", () => ftyp("M4B "), "audio/mp4"],
    ["AAC ADTS (MPEG-4)", () => Buffer.from([0xff, 0xf1, 0x50, 0x80, 0x00, 0x1f, 0xfc]), "audio/aac"],
    ["AAC ADTS (MPEG-2)", () => Buffer.from([0xff, 0xf9, 0x50, 0x80, 0x00, 0x1f, 0xfc]), "audio/aac"],
    ["AAC ADIF", () => Buffer.from("ADIF\x00\x00\x00\x00", "latin1"), "audio/aac"],
  ];
  for (const [label, bytes, mime] of accepted) {
    it(`accepts ${label} as ${mime}`, () => {
      assert.deepEqual(sniffAudioMime(bytes()), { status: "ok", mimeType: mime });
    });
  }

  const rejected: [string, () => Buffer, "not-audio" | "unsupported"][] = [
    ["empty bytes", () => Buffer.alloc(0), "not-audio"],
    ["plain text", () => TEXT, "not-audio"],
    ["PNG bytes", () => Buffer.from(PNG_1X1), "not-audio"],
    ["Ogg Theora", () => ogg("\x80theora"), "unsupported"],
    ["generic ftyp isom", () => ftyp("isom"), "unsupported"],
    ["generic ftyp mp42", () => ftyp("mp42"), "unsupported"],
    ["QuickTime ftyp qt", () => ftyp("qt  "), "unsupported"],
    // WR-03: frame-sync lookalikes with reserved/invalid header fields.
    ["MPEG reserved version", () => Buffer.from([0xff, 0xea, 0x90, 0x64]), "not-audio"],
    ["MPEG free bitrate index", () => Buffer.from([0xff, 0xfb, 0x00, 0x64]), "not-audio"],
    ["MPEG invalid bitrate index", () => Buffer.from([0xff, 0xfb, 0xf0, 0x64]), "not-audio"],
    ["MPEG reserved sample-rate index", () => Buffer.from([0xff, 0xfb, 0x9c, 0x64]), "not-audio"],
  ];
  for (const [label, bytes, status] of rejected) {
    it(`rejects ${label} as ${status}`, () => {
      assert.deepEqual(sniffAudioMime(bytes()), { status });
    });
  }

  // IN-05: the ID3 tag is skipped, not used as a blanket MP3 authorization.
  it("re-runs the container checks after an ID3v2 tag", () => {
    assert.deepEqual(sniffAudioMime(id3Prefixed(flac())), { status: "ok", mimeType: "audio/flac" });
    assert.notEqual(
      (sniffAudioMime(id3Prefixed(flac())) as { mimeType?: string }).mimeType,
      "audio/mpeg",
    );
  });

  // CR-02: chained tags must be skipped iteratively — recursing once per
  // attacker-controlled header overflowed the stack (~50 KB was enough).
  it("skips repeated ID3 headers without throwing (CR-02)", () => {
    const bytes = repeatedId3Headers(100 * 1024);
    assert.doesNotThrow(() => sniffAudioMime(bytes));
    assert.deepEqual(sniffAudioMime(bytes), { status: "ok", mimeType: "audio/mpeg" });
  });

  it("skips repeated ID3 headers up to the 2 MiB audio cap (CR-02)", () => {
    const bytes = repeatedId3Headers(2 * 1024 * 1024);
    assert.doesNotThrow(() => sniffAudioMime(bytes));
    assert.deepEqual(sniffAudioMime(bytes), { status: "ok", mimeType: "audio/mpeg" });
  });

  it("re-sniffs the payload that follows repeated ID3 headers (CR-02)", () => {
    assert.deepEqual(sniffAudioMime(repeatedId3Headers(100 * 1024, flac())), {
      status: "ok",
      mimeType: "audio/flac",
    });
  });

  // IN-09: a declared size past the buffer is unverifiable, not blanket MP3.
  it("rejects an ID3 tag whose declared size exceeds the buffer (IN-09)", () => {
    assert.deepEqual(sniffAudioMime(id3Oversized(TEXT)), { status: "unsupported" });
    // Declared syncsafe size 2048 in a 10-byte buffer.
    assert.deepEqual(sniffAudioMime(Buffer.from("ID3\x04\x00\x00\x00\x00\x10\x00", "latin1")), {
      status: "unsupported",
    });
  });

  it("rejects a truncated ID3 header (IN-09)", () => {
    assert.deepEqual(sniffAudioMime(Buffer.from("ID3\x04\x00", "latin1")), {
      status: "unsupported",
    });
  });
});
