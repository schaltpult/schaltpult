// Extracted from ./browserActions.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 46-04 (ACT-01): the outcome matrix for the shared browser-action helper.
// Every outcome must come from the browser API result — an absent API, a
// rejected write, a null handle or a thrown opener is never a success claim.

import assert from "node:assert/strict";
import { createBrowserActions } from "../src/webapp/browserActions.js";

describe("browserActions.openSafeLink", () => {
  it("opens an http(s) URL once and severs the opener", () => {
    const opened: string[] = [];
    const handle = { opener: { retained: true } as unknown };
    const actions = createBrowserActions({
      openWindow: (url) => { opened.push(url); return handle; },
    });
    assert.equal(actions.openSafeLink("https://example.com/a?b=1"), "opened");
    assert.deepEqual(opened, ["https://example.com/a?b=1"]);
    assert.equal(handle.opener, null);
  });
});
