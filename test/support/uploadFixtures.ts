// Shared attachment-draft builders and the all-capabilities table for the
// upload budget/preflight/ingress suites.
import type { AttachmentDraft } from "../../src/attachments/attachmentDraft.js";
import type { ByteCapabilities } from "../../src/attachments/blockBuilder.js";

export const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

export const ALL_CAPABILITIES: ByteCapabilities = {
  embeddedContext: true,
  promptImage: true,
  promptAudio: true,
};

export const imageDraft = (id: string, bytes: Uint8Array): AttachmentDraft => ({
  id,
  name: `${id}.png`,
  size: bytes.byteLength,
  kind: "image",
  bytes,
});

export const fileDraft = (id: string, bytes: Uint8Array, mimeType?: string): AttachmentDraft => ({
  id,
  name: `${id}.bin`,
  size: bytes.byteLength,
  kind: "file",
  bytes,
  ...(mimeType !== undefined ? { mimeType } : {}),
});

export const audioDraft = (id: string, bytes: Uint8Array, mimeType?: string): AttachmentDraft => ({
  id,
  name: `${id}.mp3`,
  size: bytes.byteLength,
  kind: "audio",
  bytes,
  ...(mimeType !== undefined ? { mimeType } : {}),
});

export const textDraft = (overrides: Partial<AttachmentDraft> = {}): AttachmentDraft => ({
  id: "att-1",
  name: "notes.txt",
  size: 5,
  kind: "file",
  bytes: encode("hello"),
  mimeType: "text/plain",
  ...overrides,
});
