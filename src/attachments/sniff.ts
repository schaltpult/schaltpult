// One pure magic-byte sniffer owns every attachment MIME the
// host is willing to authorize. Bytes are the only trustworthy source —
// filenames and declared MIMEs merely route a claim into a branch.
// No dependency: only signature prefixes and one ftyp
// brand walk are needed for trust decisions; this is not a demuxer.

function startsWith(bytes: Uint8Array, sig: readonly number[]): boolean {
  return sig.every((b, i) => bytes[i] === b);
}

function ascii(bytes: Uint8Array, at: number, len: number): string {
  if (at + len > bytes.length) return "";
  let out = "";
  for (let i = 0; i < len; i++) out += String.fromCharCode(bytes[at + i]!);
  return out;
}

function u32be(bytes: Uint8Array, at: number): number {
  if (at + 4 > bytes.length) return 0;
  return (
    ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0
  );
}

/** End offset of the ID3v2 tag at `at` (10-byte header + syncsafe size), or
 * null when the header is truncated or the declared body overruns `bytes`. */
function id3TagEnd(bytes: Uint8Array, at: number): number | null {
  if (at + 10 > bytes.length) return null;
  const size =
    ((bytes[at + 6]! & 0x7f) << 21) |
    ((bytes[at + 7]! & 0x7f) << 14) |
    ((bytes[at + 8]! & 0x7f) << 7) |
    (bytes[at + 9]! & 0x7f);
  const end = at + 10 + size;
  return end <= bytes.length ? end : null;
}

/** A declared media type in the spelling `sniffImageMime` answers with: type
 * names ignore case, and `image/jpg` is a common wrong name for `image/jpeg`. */
export function canonicalMime(declared: string): string {
  const type = declared.toLowerCase();
  return type === "image/jpg" ? "image/jpeg" : type;
}

/** Magic-byte sniff over the allowlisted bitmap formats; SVG/text → null. */
export function sniffImageMime(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "image/png";
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return "image/gif";
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes.subarray(8), [0x57, 0x45, 0x42, 0x50])) {
    return "image/webp";
  }
  return null;
}

/** `unsupported` = a recognized audio container whose variant we refuse to
 * guess at; `not-audio` = no audio signature at all. */
export type AudioSniff =
  | { status: "ok"; mimeType: string }
  | { status: "unsupported" }
  | { status: "not-audio" };

/** Audio brands we accept inside an ISO-base-media `ftyp` box (generic
 * `isom`/`mp42`/`qt` stay ambiguous and are rejected). */
const AUDIO_MP4_BRANDS: ReadonlySet<string> = new Set(["M4A ", "M4B ", "F4A ", "M4P "]);

/** Host audio signature allowlist: MP3 (ID3 or frame sync), WAV, FLAC,
 * Ogg Opus/Vorbis, audio-branded M4A and AAC ADTS/ADIF. */
export function sniffAudioMime(bytes: Uint8Array): AudioSniff {
  // Tags may chain, so skip them iteratively — one recursion per
  // attacker-controlled tag would exhaust the stack. Each step advances by at
  // least the 10-byte header, so the loop is bounded by the buffer length.
  let at = 0;
  while (ascii(bytes, at, 3) === "ID3") {
    const tagEnd = id3TagEnd(bytes, at);
    // A truncated or overrunning tag is unverifiable, never proof of
    // MP3 — only a tag that ends inside the buffer may be skipped.
    if (tagEnd === null) return { status: "unsupported" };
    at = tagEnd;
  }
  if (at > 0) {
    // A tag-only/frame-less file still classifies as MP3: the ID3 tag itself
    // is the signal. Otherwise inspect the payload; `at` no longer points at
    // an ID3 header, so the nested call cannot re-enter this branch.
    if (at < bytes.length) {
      const inner = sniffAudioMime(bytes.subarray(at));
      if (inner.status !== "not-audio") return inner;
    }
    return { status: "ok", mimeType: "audio/mpeg" };
  }
  // /AAC: ADTS (layer 00) must win over the generic MPEG audio sync below.
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1]! & 0xf6) === 0xf0) {
    return { status: "ok", mimeType: "audio/aac" };
  }
  if (ascii(bytes, 0, 4) === "ADIF") return { status: "ok", mimeType: "audio/aac" };
  // MPEG-1/2/2.5 audio frame sync — validate the whole header.
  // Reserved version (01), reserved layer (00), free/invalid bitrate
  // (0/0xF) and reserved sample rate (03) are not audio frames.
  if (bytes.length >= 3 && bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0) {
    const b1 = bytes[1]!;
    const b2 = bytes[2]!;
    const version = (b1 >> 3) & 0x03;
    const layer = (b1 >> 1) & 0x03;
    const bitrate = (b2 >> 4) & 0x0f;
    const sampleRate = (b2 >> 2) & 0x03;
    if (version !== 0x01 && layer !== 0x00 && bitrate !== 0x00 && bitrate !== 0x0f && sampleRate !== 0x03) {
      return { status: "ok", mimeType: "audio/mpeg" };
    }
  }
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WAVE") {
    return { status: "ok", mimeType: "audio/wav" };
  }
  if (ascii(bytes, 0, 4) === "fLaC") return { status: "ok", mimeType: "audio/flac" };
  if (ascii(bytes, 0, 4) === "OggS") {
    // The page header is 27 bytes plus the page_segments table;
    // the first packet starts after it (multi-segment/continued pages too).
    const segments = bytes[26] ?? 0;
    const payloadAt = 27 + segments;
    if (ascii(bytes, payloadAt, 8) === "OpusHead") return { status: "ok", mimeType: "audio/opus" };
    if (ascii(bytes, payloadAt, 7) === "\x01vorbis") return { status: "ok", mimeType: "audio/ogg" };
    return { status: "unsupported" }; // Theora and other Ogg payloads
  }
  if (ascii(bytes, 4, 4) === "ftyp") {
    // Major brand at 8; compatible brands start at 16 (offset 12 is
    // the minor-version field, not a brand).
    if (AUDIO_MP4_BRANDS.has(ascii(bytes, 8, 4))) return { status: "ok", mimeType: "audio/mp4" };
    const size = u32be(bytes, 0);
    const end = Math.min(bytes.length, size === 0 ? bytes.length : Math.max(16, size));
    for (let at = 16; at + 4 <= end; at += 4) {
      if (AUDIO_MP4_BRANDS.has(ascii(bytes, at, 4))) return { status: "ok", mimeType: "audio/mp4" };
    }
    return { status: "unsupported" }; // isom/mp42/qt/avif/heic — do not guess
  }
  return { status: "not-audio" };
}
