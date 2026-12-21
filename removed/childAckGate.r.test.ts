// Extracted from ./childAckGate.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 56-12 (SUB-16, T-56-37): the child-aware acknowledgment gate. Pure
// arithmetic — no DOM, storage, transport or timer — so the suite is P.
//
// A gate observed on a displayed child acknowledges only that child's own
// rendered revision, once per higher value. A root render while a child is
// displayed, a sibling's render, a late child render after returning to the
// root and any child render the gate was not observed on are inert, and each
// (chat, child) pair keeps its own posted floor.
import assert from "node:assert/strict";
import { createAckGate, type Ack, type AckGate, type AckInputs } from "../src/webapp/ackGate.js";

const base: AckInputs = {
  documentVisible: true,
  display: "live",
  drawerOpen: false,
  scrimOpen: false,
  visibleRatio: 0.5,
  chatId: "root-1",
  connection: "live",
};

function createGate(): { gate: AckGate; acks: Ack[] } {
  const acks: Ack[] = [];
  return { gate: createAckGate((ack) => acks.push(ack)), acks };
}

describe("56-12 child ack gate — the pair identity and per-child floors", () => {
  it("keeps every root behavior byte-for-byte when no child id is observed", () => {
    const { gate, acks } = createGate();
    gate.observe(base);
    gate.rendered("root-1", 4);
    assert.deepEqual(acks, [], "a render alone never acks");

    gate.interacted();
    assert.deepEqual(acks, [{ chatId: "root-1", revision: 4 }], "a root ack carries no child id");

    gate.rendered("root-1", 5);
    gate.rendered("root-1", 3);
    assert.deepEqual(acks, [
      { chatId: "root-1", revision: 4 },
      { chatId: "root-1", revision: 5 },
    ], "a repeated or older root revision is never acknowledged again");
  });
});
