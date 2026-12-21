// Extracted from ./uploadBudgets.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-02 (UP-03): the send-time budget and wire authorization proofs. The
// exact serialized frame decides representability, audio is authorized by the
// host sniff at acceptance and again at the wire, and the per-kind/combined
// caps stay the shipped values.
import assert from "node:assert/strict";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { representByteAttachment } from "../src/attachments/blockBuilder.js";
import { appendClientFile } from "../src/attachments/clientFile.js";
import { preflightUpload, type PreflightVerdict } from "../src/attachments/uploadPreflight.js";

const MIB = 1024 * 1024;
const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Valid PNG header then zero fill — built once, reused by every case. */
const png = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size);
  bytes.set(PNG_HEADER.slice(0, Math.min(PNG_HEADER.length, size)), 0);
  return bytes;
};

const IMAGE_8A = png(8 * MIB);
const IMAGE_8B = png(8 * MIB);
const IMAGE_4 = png(4 * MIB);
const IMAGE_1 = png(1);

const audioDraft = (id: string, bytes: Uint8Array, mimeType?: string): AttachmentDraft => ({
  id,
  name: `${id}.mp3`,
  size: bytes.byteLength,
  kind: "audio",
  bytes,
  ...(mimeType !== undefined ? { mimeType } : {}),
});

const ALL = { embeddedContext: true, promptImage: true, promptAudio: true };

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A frame-less ID3v2 tag: the tag itself is valid MP3 evidence. */
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 0, 0, 0, 0, 0, 0, 0]);

const unrepresentableOf = (verdict: PreflightVerdict): Extract<PreflightVerdict, { ok: false; refusal: "unrepresentable" }> => {
  assert.equal(verdict.ok, false, "expected a refusal");
  if (verdict.ok || verdict.refusal !== "unrepresentable") throw new Error("expected an unrepresentable refusal");
  return verdict;
};

describe("upload budgets (55-02)", () => {

  it("rejects spoofed audio at acceptance and again at the wire", () => {
    const rejected = appendClientFile([], {
      bytes: encode("not audio"),
      fileName: "song.mp3",
      declaredMime: "audio/mpeg",
    });
    assert.equal(rejected.rejection, "The file contents do not match an audio file.");
    assert.equal(rejected.accepted, undefined);

    // A draft that bypassed acceptance is still refused at the wire.
    const spoofed = unrepresentableOf(preflightUpload({
      text: "listen",
      drafts: [audioDraft("spoof", encode("not audio"), "audio/mpeg")],
      capabilities: ALL,
    }));
    assert.equal(spoofed.refusal, "unrepresentable");
    assert.equal(spoofed.reason, "the file contents do not match an audio file");
  });

  it("builds an audio block with the sniffed mime, never the declared one", () => {
    const result = representByteAttachment(
      { id: "att-a", name: "song.mp3", kind: "audio", bytes: MP3, mimeType: "audio/x-declared" },
      ALL,
      { bytes: 0 },
    );
    assert.equal(result.status, "sent");
    if (result.status !== "sent") return;
    assert.equal(result.block.type, "audio");
    assert.equal((result.block as { mimeType?: string }).mimeType, "audio/mpeg");
  });
});
