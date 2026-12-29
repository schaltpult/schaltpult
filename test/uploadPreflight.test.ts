// 55-02 (UP-02): the synchronous pre-acceptance representability check. A
// byte this connection cannot represent must refuse the whole send; these
// cases pin the verdict and the exact frame measurement the channel shares
// with the real prompt build.
import assert from "node:assert/strict";
import { preflightUpload } from "../src/attachments/uploadPreflight.js";
import { buildBlocks } from "../src/attachments/blockBuilder.js";
import { PROMPT_SESSION_ID_RESERVE_BYTES, promptFrameBytes } from "../src/attachments/promptBudget.js";
import { ALL_CAPABILITIES, textDraft } from "./support/uploadFixtures.js";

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

  it("measures an attachments-only message with the same block omission as buildBlocks", () => {
    const draft = textDraft();
    const verdict = preflightUpload({
      text: "",
      drafts: [draft],
      capabilities: ALL_CAPABILITIES,
    });
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    const built = buildBlocks({ text: "", attachments: [draft], capabilities: ALL_CAPABILITIES });
    assert.equal(
      verdict.frameBytes,
      promptFrameBytes("", built.blocks) + PROMPT_SESSION_ID_RESERVE_BYTES,
      "preflight measures exactly the prompt the send would build (no empty text block)",
    );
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

});
