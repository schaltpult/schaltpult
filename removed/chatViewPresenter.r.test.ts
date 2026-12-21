// Extracted from ./chatViewPresenter.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import { strict as assert } from "node:assert";

describe("channel op delivery (49 D-11)", () => {
  it("drops a buffered ChatOpMessage the base revision covers and keeps the newer one", () => {
    type ChatOpMessage = Extract<import("../src/wire/protocol.js").HostMessage, { t: "op" }>;
    const { createSnapshotDelivery } = require("../src/presentation/chatViewPresenter.js") as typeof import("../src/presentation/chatViewPresenter.js");
    const delivered: ChatOpMessage[] = [];
    const delivery = createSnapshotDelivery<ChatOpMessage>((op) => delivered.push(op), (op) => op.rev);
    delivery.begin();
    delivery.deliver({ t: "op", chatId: "chat", rev: 7, op: { kind: "append" } });
    delivery.deliver({ t: "op", chatId: "chat", rev: 8, op: { kind: "append" } });
    delivery.finish(() => {}, { baseRev: 7 });
    assert.deepEqual(delivered.map((op) => op.rev), [8]);
  });
});
