// Host-side acceptance of renderer-provided paste bytes. The renderer's
// declared mime is never trusted — the sniffed magic bytes decide.
// Caps are enforced BEFORE the buffer is accepted; rejections are
// visible reasons, never silent drops.

import {
  heldByteTotal,
  mintAttachmentId,
  sanitizeBasename,
  type AttachmentDraft,
} from "./attachmentDraft.js";
import { MAX_ATTACHMENTS_PER_CHAT, MAX_CLIENT_FILE_TOTAL_BYTES, MAX_CLIENT_IMAGE_BYTES } from "./limits.js";
import { sniffImageMime } from "./sniff.js";

const EXT_OF: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

let pasteSeq = 0;

/** Test seam: names derive from a per-host counter (exact-value assertions). */
export function resetPasteCounterForTests(): void {
  pasteSeq = 0;
}

/** Append one pasted image to a chat's draft after caps + sniff; on
 * rejection the existing list is returned unchanged and the buffer is
 * dropped (never retained, never rendered). */
export function appendPastedImage(
  existing: readonly AttachmentDraft[],
  input: { bytes: Uint8Array; declaredMime?: string; fileName?: string },
): { list: AttachmentDraft[]; accepted?: AttachmentDraft; rejection?: string } {
  if (existing.length >= MAX_ATTACHMENTS_PER_CHAT) {
    return {
      list: [...existing],
      rejection: `Only ${MAX_ATTACHMENTS_PER_CHAT} attachments per chat — the pasted image was not added.`,
    };
  }
  if (input.bytes.byteLength > MAX_CLIENT_IMAGE_BYTES) {
    return { list: [...existing], rejection: "The pasted image is larger than 8 MB and was not added." };
  }
  const total = heldByteTotal(existing);
  if (total + input.bytes.byteLength > MAX_CLIENT_FILE_TOTAL_BYTES) {
    return { list: [...existing], rejection: "Attachments exceed the 20 MB total budget for this chat — the pasted image was not added." };
  }
  const sniffed = sniffImageMime(input.bytes);
  if (sniffed === null) {
    return { list: [...existing], rejection: "The pasted content is not a supported image (PNG, JPEG, GIF or WebP) and was not added." };
  }
  const name = input.fileName !== undefined && input.fileName.length > 0
    ? sanitizeBasename(input.fileName)
    : `pasted-image-${++pasteSeq}.${EXT_OF[sniffed]!}`;
  const accepted: AttachmentDraft = {
    id: mintAttachmentId(),
    name,
    size: input.bytes.byteLength,
    kind: "image",
    bytes: input.bytes,
    mimeType: sniffed,
  };
  return { list: [...existing, accepted], accepted };
}
