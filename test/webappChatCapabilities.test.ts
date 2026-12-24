import assert from "node:assert/strict";
import { createWebappChatCapabilities } from "../src/webapp/chatCapabilities.js";

describe("webapp chat capabilities (54 Nyquist)", () => {
  it("enables only the browser renderer affordances and forwards copy text to the host port", async () => {
    const seen: string[] = [];
    const caps = createWebappChatCapabilities(async (text) => {
      seen.push(text);
      return "copied";
    });

    assert.equal(caps.hostConfirmedCopy, true);
    assert.equal(caps.enableDiffViewer, true);
    assert.equal(caps.hostDiffReview, undefined, "the browser never offers the host diff editor");
    assert.equal(caps.sharedQueue, true);
    assert.equal(caps.viewportReports, true);
    assert.equal(caps.sessionOptions, true);
    assert.equal(caps.autoApprove, true);
    assert.equal(caps.openLocation, true, "the browser resolves stored locations itself and opens the Files panel");

    assert.ok(caps.copyText, "host-confirmed copy requires the clipboard bridge");
    const outcome = await caps.copyText!("captured <b>literal</b> text");
    assert.equal(outcome, "copied");
    assert.deepEqual(seen, ["captured <b>literal</b> text"], "text must reach the port verbatim");
  });

});
