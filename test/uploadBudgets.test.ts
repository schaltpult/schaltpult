// 55-02 (UP-03): the send-time budget and wire authorization proofs. The
// exact serialized frame decides representability, audio is authorized by the
// host sniff at acceptance and again at the wire, and the per-kind/combined
// caps stay the shipped values.
import assert from "node:assert/strict";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { MAX_CLIENT_FILE_BYTES } from "../src/attachments/limits.js";
import { preflightUpload, type PreflightVerdict } from "../src/attachments/uploadPreflight.js";
import { PROMPT_SESSION_ID_RESERVE_BYTES, promptFrameBytes } from "../src/attachments/promptBudget.js";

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

const imageDraft = (id: string, bytes: Uint8Array): AttachmentDraft => ({
  id,
  name: `${id}.png`,
  size: bytes.byteLength,
  kind: "image",
  bytes,
});

const fileDraft = (id: string, bytes: Uint8Array, mimeType?: string): AttachmentDraft => ({
  id,
  name: `${id}.bin`,
  size: bytes.byteLength,
  kind: "file",
  bytes,
  ...(mimeType !== undefined ? { mimeType } : {}),
});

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

const refusalOf = (verdict: PreflightVerdict): Extract<PreflightVerdict, { ok: false }> => {
  assert.equal(verdict.ok, false, "expected a refusal");
  return verdict as Extract<PreflightVerdict, { ok: false }>;
};

const unrepresentableOf = (verdict: PreflightVerdict): Extract<PreflightVerdict, { ok: false; refusal: "unrepresentable" }> => {
  assert.equal(verdict.ok, false, "expected a refusal");
  if (verdict.ok || verdict.refusal !== "unrepresentable") throw new Error("expected an unrepresentable refusal");
  return verdict;
};

describe("upload budgets (55-02)", () => {
  it("refuses 20 MiB of images plus 8 MiB of text and accepts the same images with 100k chars", () => {
    const drafts = [imageDraft("a", IMAGE_8A), imageDraft("b", IMAGE_8B), imageDraft("c", IMAGE_4)];
    const tooLarge = refusalOf(preflightUpload({
      text: "a".repeat(8 * MIB),
      drafts,
      capabilities: ALL,
    }));
    assert.equal(tooLarge.refusal, "too-large");
    if (tooLarge.refusal !== "too-large") return;
    assert.ok(tooLarge.frameBytes > 33_554_432, "the measured frame exceeds 32 MiB");

    const accepted = preflightUpload({ text: "a".repeat(100_000), drafts, capabilities: ALL });
    assert.equal(accepted.ok, true);
  });

  it("accepts the exact frame limit and refuses one character over it", () => {
    const base = promptFrameBytes("", [{ type: "text", text: "" }]) + PROMPT_SESSION_ID_RESERVE_BYTES;
    const limit = base + 1_000;
    const atLimit = preflightUpload({
      text: "a".repeat(1_000),
      drafts: [],
      capabilities: ALL,
      maxFrameBytes: limit,
    });
    assert.equal(atLimit.ok, true);
    if (!atLimit.ok) return;
    assert.equal(atLimit.frameBytes, limit);

    const over = refusalOf(preflightUpload({
      text: "a".repeat(1_001),
      drafts: [],
      capabilities: ALL,
      maxFrameBytes: limit,
    }));
    assert.equal(over.refusal, "too-large");
  });

  it("refuses invalid UTF-8 text and a missing capability at the wire", () => {
    const binary = unrepresentableOf(preflightUpload({
      text: "read",
      drafts: [fileDraft("bin", new Uint8Array([0xff, 0xfe]))],
      capabilities: ALL,
    }));
    assert.equal(binary.reason, "this agent cannot receive binary files without a shared filesystem");

    const noImage = unrepresentableOf(preflightUpload({
      text: "look",
      drafts: [imageDraft("img", IMAGE_1)],
      capabilities: { embeddedContext: true, promptImage: false, promptAudio: true },
    }));
    assert.equal(noImage.reason, "this agent does not support image attachments");

    const noAudio = unrepresentableOf(preflightUpload({
      text: "listen",
      drafts: [audioDraft("aud", MP3)],
      capabilities: { embeddedContext: true, promptImage: true, promptAudio: false },
    }));
    assert.equal(noAudio.reason, "this agent does not support audio attachments");
  });

  it("refuses a per-kind over-cap draft and a running total over 20 MiB", () => {
    const overFile = unrepresentableOf(preflightUpload({
      text: "read",
      drafts: [fileDraft("big", new Uint8Array(MAX_CLIENT_FILE_BYTES + 1))],
      capabilities: ALL,
    }));
    assert.equal(overFile.reason, "this file is larger than 2 MB");

    const overTotal = unrepresentableOf(preflightUpload({
      text: "look",
      drafts: [imageDraft("a", IMAGE_8A), imageDraft("b", IMAGE_8B), imageDraft("c", IMAGE_4), imageDraft("d", IMAGE_1)],
      capabilities: ALL,
    }));
    assert.equal(overTotal.attachmentId, "d");
    assert.equal(overTotal.reason, "attachments exceed the total budget for this message");
  });
});
