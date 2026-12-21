// 56-12 (SUB-16, T-56-37): the child-aware acknowledgment gate. Pure
// arithmetic — no DOM, storage, transport or timer — so the suite is P.
//
// A gate observed on a displayed child acknowledges only that child's own
// rendered revision, once per higher value. A root render while a child is
// displayed, a sibling's render, a late child render after returning to the
// root and any child render the gate was not observed on are inert, and each
// (chat, child) pair keeps its own posted floor.
import assert from "node:assert/strict";
import { createAckGate, eligible, type Ack, type AckGate, type AckInputs } from "../src/webapp/ackGate.js";

const base: AckInputs = {
  documentVisible: true,
  display: "live",
  drawerOpen: false,
  scrimOpen: false,
  visibleRatio: 0.5,
  chatId: "root-1",
  connection: "live",
};

const observed = (childId?: string, patch: Partial<AckInputs> = {}): AckInputs => ({
  ...base,
  ...(childId !== undefined ? { childId } : {}),
  ...patch,
});

function createGate(): { gate: AckGate; acks: Ack[] } {
  const acks: Ack[] = [];
  return { gate: createAckGate((ack) => acks.push(ack)), acks };
}

describe("56-12 child ack gate — the pair identity and per-child floors", () => {

  it("keeps the shipped eligibility predicate unchanged for a child observation", () => {
    assert.equal(eligible(observed("c1")), true);
    assert.equal(eligible(observed("c1", { documentVisible: false })), false);
    assert.equal(eligible(observed("c1", { drawerOpen: true })), false);
    assert.equal(eligible(observed("c1", { scrimOpen: true })), false);
    assert.equal(eligible(observed("c1", { visibleRatio: 0.49 })), false);
    assert.equal(eligible(observed("c1", { connection: "reconnecting" })), false);
  });

  it("posts one child-scoped ack on interaction and each higher revision once", () => {
    const { gate, acks } = createGate();
    gate.observe(observed("c1"));
    gate.rendered("root-1", 4, "c1");
    assert.deepEqual(acks, [], "a render alone never acks");

    gate.interacted();
    assert.deepEqual(acks, [{ chatId: "root-1", revision: 4, childId: "c1" }]);

    gate.rendered("root-1", 5, "c1");
    assert.deepEqual(acks, [
      { chatId: "root-1", revision: 4, childId: "c1" },
      { chatId: "root-1", revision: 5, childId: "c1" },
    ], "a newer child revision acknowledges once");

    gate.rendered("root-1", 5, "c1");
    gate.rendered("root-1", 3, "c1");
    assert.equal(acks.length, 2, "a repeated or older child revision is not acknowledged again");
  });

  it("keeps independent floors for two children with identical revision numbers", () => {
    const { gate, acks } = createGate();
    gate.observe(observed("c1"));
    gate.rendered("root-1", 4, "c1");
    gate.interacted();
    assert.deepEqual(acks, [{ chatId: "root-1", revision: 4, childId: "c1" }]);

    gate.observe(observed("c2"));
    gate.rendered("root-1", 4, "c2");
    gate.interacted();
    assert.deepEqual(acks, [
      { chatId: "root-1", revision: 4, childId: "c1" },
      { chatId: "root-1", revision: 4, childId: "c2" },
    ], "c2's identical revision is its own first ack");

    // c1's floor is retained across the switch.
    gate.observe(observed("c1"));
    gate.rendered("root-1", 4, "c1");
    gate.interacted();
    assert.equal(acks.length, 2, "returning to c1 never reposts its floor");
    gate.rendered("root-1", 5, "c1");
    assert.equal(acks.at(-1)?.revision, 5);
  });

  it("ignores a root render and a sibling render while a child is displayed", () => {
    const { gate, acks } = createGate();
    gate.observe(observed("c1"));
    gate.rendered("root-1", 9);
    gate.rendered("root-1", 9, "c2");
    gate.interacted();
    assert.deepEqual(acks, [], "neither a root nor a sibling render acknowledges the displayed child");

    gate.rendered("root-1", 2, "c1");
    assert.deepEqual(acks, [{ chatId: "root-1", revision: 2, childId: "c1" }]);
  });

  it("is inert after returning to the root: a late child render posts nothing", () => {
    const { gate, acks } = createGate();
    gate.observe(observed("c1"));
    gate.rendered("root-1", 4, "c1");
    gate.interacted();
    assert.equal(acks.length, 1);

    gate.observe(observed());
    assert.equal(gate.state(), "closed", "a different display closes the gate");
    gate.rendered("root-1", 8, "c1");
    assert.equal(acks.length, 1, "a late child render is inert");

    gate.rendered("root-1", 8);
    gate.interacted();
    assert.deepEqual(acks.at(-1), { chatId: "root-1", revision: 8 }, "the root acknowledges only its own revision");
  });

  it("closes on an ineligible child observation and needs a new interaction", () => {
    const { gate, acks } = createGate();
    gate.observe(observed("c1"));
    gate.rendered("root-1", 4, "c1");
    gate.interacted();
    assert.equal(gate.state(), "open");

    gate.observe(observed("c1", { documentVisible: false }));
    assert.equal(gate.state(), "closed");
    gate.rendered("root-1", 5, "c1");
    gate.interacted();
    assert.equal(acks.length, 1, "an ineligible child interaction never acks");
  });
});
