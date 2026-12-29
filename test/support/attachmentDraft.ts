// The full host attachment-draft shape, pinned once for projection fixtures
// that only read lengths and counts.
import type { AttachmentDraft } from "../../src/attachments/attachmentDraft.js";

export function descriptor(
  id: string,
  name: string,
  kind: AttachmentDraft["kind"] = "file",
): AttachmentDraft {
  const bytes = new Uint8Array(0);
  return { id, name, size: bytes.byteLength, kind, bytes };
}
