// Host-side acceptance of renderer-picked file
// bytes. The webview reads the LOCAL file and ships base64; here the
// bytes are decoded once, size is recomputed from the buffer (declared size
// never exists to trust), image/audio mime is re-sniffed from magic bytes by
// the host sniffer, and the caps are enforced BEFORE the buffer is
// retained. Rejections are visible returned strings, never silent drops.

import {
  heldByteTotal,
  mintAttachmentId,
  sanitizeBasename,
  type AttachmentDraft,
} from "./attachmentDraft.js";
import { canonicalMime, sniffAudioMime, sniffImageMime } from "./sniff.js";
import type { AttachmentKind } from "./attachmentDraft.js";
import { attachmentKind } from "./blockBuilder.js";
import { MAX_ATTACHMENTS_PER_CHAT, MAX_CLIENT_FILE_BYTES, MAX_CLIENT_IMAGE_BYTES, MAX_CLIENT_FILE_TOTAL_BYTES } from "./limits.js";


/** The bytes path can only accept magic-byte-sniffable images
 * (PNG/JPEG/GIF/WebP) — svg/bmp/avif/ico would dead-end at the sniff, so they
 * resolve as plain files here. The dialog path keeps the wider IMAGE_EXT. */
const SNIFFABLE_IMAGE_EXT = new Set(["png", "jpg", "jpeg", "gif", "webp"]);
const SNIFFABLE_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export function resolveClientFileKind(name: string, declared?: string): AttachmentKind {
  const declaredMime = declared === undefined ? undefined : canonicalMime(declared);
  const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  const sniffable =
    SNIFFABLE_IMAGE_EXT.has(ext) ||
    (declaredMime !== undefined && SNIFFABLE_IMAGE_MIME.has(declaredMime)) ||
    (ext === "" && declaredMime !== undefined && declaredMime.startsWith("image/"));
  if (sniffable) return "image";
  const kind = attachmentKind(name, declaredMime);
  return kind === "image" ? "file" : kind;
}

/** Append one renderer-picked file to a chat's draft after caps + image/audio
 * sniff; on rejection the existing list is returned unchanged and the buffer
 * dropped. */
export function appendClientFile(
  existing: readonly AttachmentDraft[],
  input: { bytes: Uint8Array; fileName?: string; declaredMime?: string },
): { list: AttachmentDraft[]; accepted?: AttachmentDraft; rejection?: string } {
  if (existing.length >= MAX_ATTACHMENTS_PER_CHAT) {
    return {
      list: [...existing],
      rejection: `Only ${MAX_ATTACHMENTS_PER_CHAT} attachments per chat — the file was not added.`,
    };
  }
  const name = sanitizeBasename(input.fileName ?? "");
  // Amendment: the per-kind cap applies POST-kind-resolution — kind is
  // derived from the sanitized name + declared mime (untrusted hint).
  const kind = resolveClientFileKind(name, input.declaredMime);
  // Size is recomputed from the decoded byte length — declared size
  // is never read (there is none on the intent).
  const perFileCap = kind === "image" ? MAX_CLIENT_IMAGE_BYTES : MAX_CLIENT_FILE_BYTES;
  if (input.bytes.byteLength > perFileCap) {
    return {
      list: [...existing],
      rejection: kind === "image"
        ? "The file is larger than 8 MB and was not added."
        : "The file is larger than 2 MB and was not added.",
    };
  }
  const total = heldByteTotal(existing);
  if (total + input.bytes.byteLength > MAX_CLIENT_FILE_TOTAL_BYTES) {
    return { list: [...existing], rejection: "Attachments exceed the total budget for this chat — the file was not added." };
  }
  let mimeType: string | undefined;
  if (kind === "image") {
    // The sniffed magic bytes decide — declared mime is discarded.
    const sniffed = sniffImageMime(input.bytes);
    if (sniffed === null) {
      return { list: [...existing], rejection: "The file is not a supported image (PNG, JPEG, GIF or WebP) and was not added." };
    }
    mimeType = sniffed;
  } else if (kind === "audio") {
    // The held bytes authorize audio; the extension/declared MIME
    // only routed the claim into this branch. Nothing is retained on failure.
    const sniffed = sniffAudioMime(input.bytes);
    if (sniffed.status === "not-audio") {
      return { list: [...existing], rejection: "The file contents do not match an audio file." };
    }
    if (sniffed.status === "unsupported") {
      return {
        list: [...existing],
        rejection: "This file is not a supported audio file (MP3, WAV, OGG, FLAC, M4A, AAC or Opus).",
      };
    }
    mimeType = sniffed.mimeType;
  } else if (input.declaredMime !== undefined && !canonicalMime(input.declaredMime).startsWith("image/")) {
    mimeType = input.declaredMime;
  }
  const accepted: AttachmentDraft = {
    id: mintAttachmentId(),
    name,
    size: input.bytes.byteLength,
    kind,
    bytes: input.bytes,
    ...(mimeType !== undefined ? { mimeType } : {}),
  };
  return { list: [...existing, accepted], accepted };
}
