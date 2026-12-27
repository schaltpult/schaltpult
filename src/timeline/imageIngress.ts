// Host-side validation of
// agent-sent image blocks. The agent's declared mimeType is never trusted
//  — sniffed magic bytes decide the data: URI mime. Caps are
// enforced BEFORE the payload is decoded (char-length cap strictly
// before Buffer.from); rejections are visible labeled reasons, never silent
// drops, and the raw base64 of a rejected block never reaches the webview.

import { createHash } from "node:crypto";
import { formatSize } from "../util/format.js";
import { canonicalMime, sniffImageMime } from "../attachments/sniff.js";

/** Decoded per-image cap (2 MiB). */
export const MAX_IMAGE_BYTES = 2_097_152;
/** Cumulative per-chat image budget (64 MiB). */
export const MAX_CHAT_IMAGE_BYTES = 67_108_864;
/** Max canonical (padded) base64 length for MAX_IMAGE_BYTES — checked before
 * any decode; unpadded strings of this length decode one byte over
 * and are caught by the post-decode byte cap, which is the binding gate. */
export const MAX_IMAGE_BASE64_CHARS = 2_796_204;
/** Pixel budget (~33 MP). */
const MAX_PIXELS = 33_554_432;
/** Per-side dimension cap. */
const MAX_SIDE = 32_768;
/** Cap on the marker-START offset of the walk — a segment header
 * beginning below the cap is parsed in full even if its end runs past it.
 * Large enough for real EXIF/ICC/MPF metadata, below MAX_IMAGE_BYTES. */
const JPEG_WALK_CAP = 1_048_576;
/** Cap on markers visited so many tiny segments cannot make the walk costly. */
const JPEG_MAX_SEGMENTS = 256;

export type ReasonKey =
  | "oversize-bytes"
  | "chat-budget"
  | "invalid-base64"
  | "unknown-magic"
  | "mime-mismatch"
  | "svg"
  | "oversize-dimensions"
  | "unreadable-dims";

/** Pinned reject copy (14-UI-SPEC Reason Table); interpolated values are
 * filled host-side by the builders below — the renderer consumes item.label
 * verbatim and never formats strings. */
export const IMAGE_REJECT_REASONS: Record<ReasonKey, string> = {
  "oversize-bytes": "Image not shown — {size} exceeds the 2 MiB per-image limit",
  "chat-budget": "Chat image budget (64 MB) reached — image not shown; earlier images are unchanged",
  "invalid-base64": "Image not shown — invalid base64 encoding",
  "unknown-magic": "Image not shown — unrecognized image format",
  "mime-mismatch": "Image not shown — declared {declared}, sniffed {sniffed}",
  "svg": "Image not shown — SVG images are not supported",
  "oversize-dimensions": "Image not shown — {width}×{height} exceeds the dimension budget",
  "unreadable-dims": "Image not shown — image dimensions could not be read",
};

function fill(template: string, vars: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");
}

/** `empty` (degenerate payload) folds into the invalid-base64 label. */
function labelFor(reason: ReasonKey | "empty"): string {
  return IMAGE_REJECT_REASONS[reason === "empty" ? "invalid-base64" : reason];
}

const CANONICAL_B64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface ImageBlockVerdictAccept {
  /** Host-built presentation strings — the renderer
   * consumes them verbatim and never formats. */
  accept: {
    src: string; width: number; height: number; size: number; hash: string;
    alt: string; title: string; animated: boolean; playLabel: string;
  };
}
export interface ImageBlockVerdictReject {
  reject: { reason: ReasonKey | "empty"; label: string };
}
export type ImageBlockVerdict = ImageBlockVerdictAccept | ImageBlockVerdictReject;

/** PNG IHDR: BE uint32 width at 16-19, height at 20-23; "IHDR" tag at 12-15. */
function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 24) return null;
  if (String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!) !== "IHDR") return null;
  const width = dv.getUint32(16);
  const height = dv.getUint32(20);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/** GIF logical screen descriptor: LE uint16 width at 6-7, height at 8-9. */
function gifDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 10) return null;
  const width = bytes[6]! | (bytes[7]! << 8);
  const height = bytes[8]! | (bytes[9]! << 8);
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

/**
 * JPEG SOF walk (ITU-T T.81 §B.2.2): skip 0xFF fill bytes; standalone
 * markers 0xD0–0xD7 and 0x01 carry no length; stop at SOS 0xDA or the
 * walk/segment cap; first SOF wins; truncated segment → null.
 */
function jpegDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 2; // after FF D8
  let segments = 0;
  while (pos < bytes.byteLength && pos < JPEG_WALK_CAP) {
    if (++segments > JPEG_MAX_SEGMENTS) return null;
    if (bytes[pos] !== 0xff) return null; // expected a marker prefix
    pos++;
    while (pos < bytes.byteLength && bytes[pos] === 0xff) pos++; // fill bytes
    if (pos >= bytes.byteLength) return null;
    const marker = bytes[pos]!;
    pos++;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue; // standalone
    if (marker === 0xda || marker === 0xd9) return null; // SOS/EOI without SOF
    if (pos + 2 > bytes.byteLength) return null; // truncated length
    const length = dv.getUint16(pos);
    if (length < 2 || pos + length > bytes.byteLength) return null;
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
    if (isSof) {
      if (pos + 7 > bytes.byteLength) return null;
      const height = dv.getUint16(pos + 3);
      const width = dv.getUint16(pos + 5);
      if (width <= 0 || height <= 0) return null;
      return { width, height };
    }
    pos += length;
  }
  return null;
}

/** WebP (RIFF container): first chunk FourCC at 12 picks the sub-format;
 * chunk payload starts at 20 (8-byte chunk header). */
function webpDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (bytes.byteLength < 16) return null;
  const fourcc = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
  const dims = (width: number, height: number): { width: number; height: number } | null =>
    width <= 0 || height <= 0 ? null : { width, height };
  if (fourcc === "VP8X") {
    // canvas-1 as 24-bit LE at payload+4..6 / +7..9
    if (bytes.byteLength < 30) return null;
    return dims(1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)),
      1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)));
  }
  if (fourcc === "VP8 ") {
    // RFC 6386 §9.1 keyframe: start code 9D 01 2A at payload+3..5, 14-bit
    // w/h (+2 scale bits) at payload+6/+8 — the fields hold the actual
    // dimensions (no −1 convention; unlike VP8L/VP8X), proven against
    // real-encoder fixtures (test/fixtures/webp/)
    if (bytes.byteLength < 30) return null;
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return dims(dv.getUint16(26, true) & 0x3fff, dv.getUint16(28, true) & 0x3fff);
  }
  if (fourcc === "VP8L") {
    // 0x2F signature then LE32 word: w-1 bits 0-13, h-1 bits 14-27
    if (bytes.byteLength < 25) return null;
    if (bytes[20] !== 0x2f) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const word = dv.getUint32(21, true);
    return dims((word & 0x3fff) + 1, ((word >>> 14) & 0x3fff) + 1);
  }
  return null;
}

/** SVG text-prefix detection: case-insensitive `<?xml` / `<svg`
 * after an optional BOM and leading whitespace; runs only after a null
 * magic sniff so SVG never falls to unknown-magic. */
function looksLikeSvg(bytes: Uint8Array): boolean {
  let start = 0;
  // UTF-8 BOM (EF BB BF) at the byte level
  if (bytes.byteLength >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) start = 3;
  // only the first 256 bytes are inspected; a long XML prolog falls through
  // to unknown-magic — still a reject, just a different reason
  let text = "";
  const end = Math.min(bytes.byteLength, start + 256);
  for (let i = start; i < end; i++) text += String.fromCharCode(bytes[i]!);
  text = text.trimStart();
  const lower = text.toLowerCase();
  return lower.startsWith("<?xml") || lower.startsWith("<svg");
}

/**
 * Ordered gates (14-RESEARCH diagram): empty → char cap → canonical
 * alphabet → strict decode → decoded-byte cap → sniff → svg →
 * mime-mismatch → dims → pixel/side budget → chat budget. Strict canonical
 * base64 only — there is no normalize-and-accept branch.
 */
export function validateImageBlock(
  block: Record<string, unknown>,
  budget: { usedBytes: number },
): ImageBlockVerdict {
  const data = block.data;
  if (typeof data !== "string" || data.length === 0) {
    return { reject: { reason: "empty", label: labelFor("empty") } };
  }
  // Char-length cap BEFORE Buffer.from; floor-estimate the decoded
  // size from the char count (decoding is forbidden here) — floor(len*3/4)
  // is exact for multiples of 4 and never over-reports otherwise, where the
  // string may not even be canonical base64 yet.
  if (data.length > MAX_IMAGE_BASE64_CHARS) {
    return {
      reject: {
        reason: "oversize-bytes",
        label: fill(IMAGE_REJECT_REASONS["oversize-bytes"], {
          size: formatSize(Math.floor((data.length * 3) / 4)),
        }),
      },
    };
  }
  if (data.length % 4 !== 0 || !CANONICAL_B64.test(data)) {
    return { reject: { reason: "invalid-base64", label: labelFor("invalid-base64") } };
  }
  const decoded = Buffer.from(data, "base64");
  // strict decode: round-trip must reproduce the exact canonical string
  if (decoded.toString("base64") !== data) {
    return { reject: { reason: "invalid-base64", label: labelFor("invalid-base64") } };
  }
  if (decoded.byteLength > MAX_IMAGE_BYTES) {
    return {
      reject: {
        reason: "oversize-bytes",
        label: fill(IMAGE_REJECT_REASONS["oversize-bytes"], { size: formatSize(decoded.byteLength) }),
      },
    };
  }
  const sniffed = sniffImageMime(decoded);
  if (sniffed === null) {
    if (looksLikeSvg(decoded)) {
      return { reject: { reason: "svg", label: labelFor("svg") } };
    }
    return { reject: { reason: "unknown-magic", label: labelFor("unknown-magic") } };
  }
  const declaredRaw = block.mimeType;
  // MimeType is untrusted and unbounded — collapse control chars and
  // cap before echoing into the label/tooltip.
  const declared =
    typeof declaredRaw === "string"
      ? declaredRaw.replace(/[\r\n\t]/g, " ").slice(0, 64)
      : "";
  if (declared.length > 0 && canonicalMime(declared) !== sniffed) {
    return {
      reject: {
        reason: "mime-mismatch",
        label: fill(IMAGE_REJECT_REASONS["mime-mismatch"], { declared, sniffed }),
      },
    };
  }
  const dims =
    sniffed === "image/png" ? pngDimensions(decoded)
    : sniffed === "image/gif" ? gifDimensions(decoded)
    : sniffed === "image/jpeg" ? jpegDimensions(decoded)
    : webpDimensions(decoded);
  if (dims === null) {
    return { reject: { reason: "unreadable-dims", label: labelFor("unreadable-dims") } };
  }
  const { width, height } = dims;
  if (width * height > MAX_PIXELS || width > MAX_SIDE || height > MAX_SIDE) {
    return {
      reject: {
        reason: "oversize-dimensions",
        label: fill(IMAGE_REJECT_REASONS["oversize-dimensions"], { width: String(width), height: String(height) }),
      },
    };
  }
  if (budget.usedBytes + decoded.byteLength > MAX_CHAT_IMAGE_BYTES) {
    return { reject: { reason: "chat-budget", label: labelFor("chat-budget") } };
  }
  return {
    accept: {
      src: `data:${sniffed};base64,${data}`,
      width,
      height,
      size: decoded.byteLength,
      hash: createHash("sha256").update(decoded).digest("hex"),
      alt: `Image ${width}×${height}`,
      title: `Image ${width}×${height} · ${formatSize(decoded.byteLength)}`,
      // 15-CONTEXT: conservative gate — every sniffed GIF is treated
      // as may-animate, so static single-frame GIFs are also click-to-play
      // gated under reduced motion. Frame-count detection is out of scope
      // (a deliberate decision); the behavior is pinned by the imageIngress tests.
      animated: sniffed === "image/gif",
      playLabel: `Animated image ${width}×${height} — select to play`,
    },
  };
}
