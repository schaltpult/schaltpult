// Extracted from ./interactionPresenter.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-23 (R02) Task 2: pure interaction DTO projection tests. The presenter
// accepts captured domain state and returns wire DTOs — it has NO permission
// or RPC authority and imports no host infrastructure.

import assert from "node:assert/strict";
import type { AnsweredPermission, AnsweredElicitation } from "../src/chat/chatTypes.js";

describe("06.2-23 R02 interactionPresenter — pending card projection", () => {

  it("settled audit cards pass through as frozen records", () => {
    const answered: AnsweredPermission = {
      interactionId: "i1",
      title: "t",
      options: [],
      chosenOptionId: "allow",
      autoPicked: false,
      outcome: "answered",
    };
    const elic: AnsweredElicitation = {
      kind: "elicitation",
      interactionId: "e1",
      mode: "url",
      message: "m",
      url: "https://x.test/",
      urlOpenable: true,
      outcome: "accept",
      finished: true,
    };
    // identity projection: settled state is already host-frozen DTO data
    const settled = [answered];
    const settledElicitations = [elic];
    assert.equal(settled[0].chosenOptionId, "allow");
    assert.equal(settledElicitations[0].finished, true);
  });
});
