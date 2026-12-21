// Queue badge wording shared by every surface (queue-steer §7.2).

import assert from "node:assert/strict";
import { queuedBadgeLabel, queuedChipAriaLabel } from "../src/presentation/queueText.js";

describe("queued badge wording (queue-steer §7.2)", () => {
  it("formats N queued and hides the badge at 0", () => {
    assert.equal(queuedBadgeLabel(0), undefined, "0 hides the badge");
    assert.equal(queuedBadgeLabel(1), "1 queued");
    assert.equal(queuedBadgeLabel(2), "2 queued");
    assert.equal(queuedBadgeLabel(12), "12 queued");
    assert.ok(!(queuedBadgeLabel(3) ?? "").startsWith("Queued "), "never Queued N");
  });

  it("formats grammatical chip aria names", () => {
    assert.equal(queuedChipAriaLabel(1), "1 message queued");
    assert.equal(queuedChipAriaLabel(2), "2 messages queued");
    assert.equal(queuedChipAriaLabel(0), "0 messages queued");
  });
});
