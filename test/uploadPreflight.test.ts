// 55-02 (UP-02): the synchronous pre-acceptance representability check. A
// byte this connection cannot represent must refuse the whole send; these
// cases pin the verdict and the exact frame measurement the channel shares
// with the real prompt build.
import assert from "node:assert/strict";
import type { AttachmentDraft, FileAttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { preflightUpload } from "../src/attachments/uploadPreflight.js";
import { PROMPT_SESSION_ID_RESERVE_BYTES, promptFrameBytes } from "../src/attachments/promptBudget.js";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const textDraft = (overrides: Partial<AttachmentDraft> = {}): AttachmentDraft => ({
  id: "att-1",
  name: "notes.txt",
  size: 5,
  kind: "file",
  bytes: encode("hello"),
  mimeType: "text/plain",
  ...overrides,
});

const ALL_CAPABILITIES = { embeddedContext: true, promptImage: true, promptAudio: true };

describe("preflightUpload (55-02)", () => {
  it("refuses a text draft when this agent cannot embed file context", () => {
    const verdict = preflightUpload({
      text: "read this",
      drafts: [textDraft()],
      capabilities: { embeddedContext: false },
    });
    assert.equal(verdict.ok, false);
    if (verdict.ok) return;
    assert.equal(verdict.refusal, "unrepresentable");
    assert.equal(verdict.attachmentId, "att-1");
    assert.equal(verdict.reason, "this agent does not support file attachments");
  });

  it("accepts every representable draft and reports the exact measured frame", () => {
    const verdict = preflightUpload({
      text: "read this",
      drafts: [textDraft()],
      capabilities: ALL_CAPABILITIES,
    });
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    const expected = promptFrameBytes("", [
      { type: "text", text: "read this" },
      {
        type: "resource",
        resource: { uri: "attachment://att-1/notes.txt", text: "hello", mimeType: "text/plain" },
      },
    ]) + PROMPT_SESSION_ID_RESERVE_BYTES;
    assert.equal(verdict.frameBytes, expected);
  });

  it("refuses a draft that carries no host-held bytes", () => {
    const draft: FileAttachmentDraft = {
      id: "att-2",
      name: "linked.txt",
      uri: "file:///tmp/linked.txt",
      fsPath: "/tmp/linked.txt",
    };
    const verdict = preflightUpload({
      text: "read this",
      drafts: [draft],
      capabilities: ALL_CAPABILITIES,
    });
    assert.equal(verdict.ok, false);
    if (verdict.ok) return;
    assert.equal(verdict.refusal, "unrepresentable");
    assert.equal(verdict.attachmentId, "att-2");
  });

  it("never mutates or retains the drafts", () => {
    const drafts = [textDraft()];
    const snapshot = structuredClone(drafts);
    preflightUpload({ text: "read this", drafts, capabilities: ALL_CAPABILITIES });
    assert.deepEqual(drafts, snapshot);
  });
});
