// Extracted from ./uploadPreflight.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-02 (UP-02): the synchronous pre-acceptance representability check. A
// byte this connection cannot represent must refuse the whole send; these
// cases pin the verdict and the exact frame measurement the channel shares
// with the real prompt build.
import assert from "node:assert/strict";
import { preflightUpload } from "../src/attachments/uploadPreflight.js";
import { PROMPT_SESSION_ID_RESERVE_BYTES, promptFrameBytes } from "../src/attachments/promptBudget.js";

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

const ALL_CAPABILITIES = { embeddedContext: true, promptImage: true, promptAudio: true };

describe("preflightUpload (55-02)", () => {

  it("measures an empty attachment list over the text block alone", () => {
    const verdict = preflightUpload({
      text: "only text",
      drafts: [],
      capabilities: ALL_CAPABILITIES,
    });
    assert.equal(verdict.ok, true);
    if (!verdict.ok) return;
    const expected = promptFrameBytes("", [{ type: "text", text: "only text" }]) + PROMPT_SESSION_ID_RESERVE_BYTES;
    assert.equal(verdict.frameBytes, expected);
  });
});
