// Extracted from ./reconnectState.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 49-05: the pure browser reconnect state machine, driven only by injected
// clock/timer ports (D-05, UI-SPEC §7.1, §15 reconnect-timing backstop).

import assert from "node:assert/strict";
import { RECONNECT_BACKOFF_MS, RECONNECT_STATUS_DELAY_MS } from "../src/webapp/reconnect.js";

describe("49-05 reconnect state machine — one close → reconnect → install episode", () => {
  it("pins the published backoff and debounce constants", () => {
    assert.deepEqual([...RECONNECT_BACKOFF_MS], [250, 500, 1000, 2000, 4000]);
    assert.equal(RECONNECT_STATUS_DELAY_MS, 250);
  });
});
