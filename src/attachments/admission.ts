// Shared attachment admission sequence and extension parsing. Pure: no DOM,
// no node. Per-path kind resolution, sniffing and exact rejection wording stay
// in the callers.

import { heldByteTotal, type AttachmentDraft, type AttachmentKind } from "./attachmentDraft.js";
import { MAX_CLIENT_FILE_BYTES, MAX_CLIENT_IMAGE_BYTES } from "./limits.js";

type AttachmentAdmissionCaps = {
  maxCount: number;
  perFileCap: number;
  totalCap: number;
};

type AttachmentAdmissionCopy = {
  count: string;
  perFile: string;
  total: string;
};

type AttachmentAdmission = { ok: true } | { ok: false; rejection: string };

/** Count, per-file and total caps, in that order. */
export function admitAttachment(
  existing: readonly AttachmentDraft[],
  byteLength: number,
  caps: AttachmentAdmissionCaps,
  copy: AttachmentAdmissionCopy,
): AttachmentAdmission {
  if (existing.length >= caps.maxCount) return { ok: false, rejection: copy.count };
  if (byteLength > caps.perFileCap) return { ok: false, rejection: copy.perFile };
  if (heldByteTotal(existing) + byteLength > caps.totalCap) return { ok: false, rejection: copy.total };
  return { ok: true };
}

/** Per-file byte cap by resolved attachment kind. */
export function perFileByteCap(kind: AttachmentKind): number {
  return kind === "image" ? MAX_CLIENT_IMAGE_BYTES : MAX_CLIENT_FILE_BYTES;
}

/** Lowercase extension after the last dot, or "" when the name has none. */
export function extensionOf(name: string): string {
  return name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
}
