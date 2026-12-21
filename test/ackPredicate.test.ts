// 48-04: the locked acknowledgment predicate and interaction gate, pure over
// measured inputs (UI-SPEC §10.3-§10.6, RESEARCH §8.3). No DOM, no transport.

import assert from "node:assert/strict";
import { createAckGate, eligible, visibleRatio, type AckInputs } from "../src/webapp/ackGate.js";

const base: AckInputs = {
  documentVisible: true,
  display: "live",
  drawerOpen: false,
  scrimOpen: false,
  visibleRatio: 0.5,
  chatId: "c",
  connection: "live",
};

const withInputs = (patch: Partial<AckInputs>): AckInputs => ({ ...base, ...patch });

const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });
const viewport = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });

describe("48-04 ack geometry — visibleRatio(rect, viewport)", () => {
  it("reports exactly 0.5 when half the rendered area intersects the viewport", () => {
    assert.equal(visibleRatio(rect(0, 0, 100, 100), viewport(0, 50, 100, 100)), 0.5);
  });

  it("keeps a 0.4999 overlap below the 0.5 threshold", () => {
    const ratio = visibleRatio(rect(0, 0, 100, 100), viewport(0, 50.01, 100, 100));
    assert.ok(ratio > 0.49 && ratio < 0.5, `expected just under 0.5, got ${ratio}`);
  });

  it("reports 1 when the rendered area is fully inside the viewport", () => {
    assert.equal(visibleRatio(rect(20, 20, 100, 100), viewport(0, 0, 400, 400)), 1);
  });

  it("reports 0 for disjoint rects", () => {
    assert.equal(visibleRatio(rect(200, 200, 100, 100), viewport(0, 0, 100, 100)), 0);
  });

  it("reports 0 for a zero-width or zero-height rendered area", () => {
    assert.equal(visibleRatio(rect(0, 0, 0, 100), viewport(0, 0, 100, 100)), 0);
    assert.equal(visibleRatio(rect(0, 0, 100, 0), viewport(0, 0, 100, 100)), 0);
  });

  it("reports 0 when any geometry input is non-finite", () => {
    assert.equal(visibleRatio(rect(Number.NaN, 0, 100, 100), viewport(0, 0, 100, 100)), 0);
    assert.equal(visibleRatio(rect(0, 0, Number.POSITIVE_INFINITY, 100), viewport(0, 0, 100, 100)), 0);
    assert.equal(visibleRatio(rect(0, 0, 100, 100), viewport(0, 0, Number.NaN, 100)), 0);
  });
});

describe("48-04 ack eligibility — eligible(inputs)", () => {
  it("is eligible only for visible, live, uncovered input at exactly half visible area", () => {
    assert.equal(eligible(base), true);
  });

  it("treats every non-live Chat display as ineligible", () => {
    for (const display of ["empty", "launcher", "consent", "stopped", "loading"] as const) {
      assert.equal(eligible(withInputs({ display })), false, `display ${display} must block`);
    }
  });

  it("blocks a hidden document", () => {
    assert.equal(eligible(withInputs({ documentVisible: false })), false);
  });

  it("blocks an open drawer even when the whole region is visible", () => {
    assert.equal(eligible(withInputs({ drawerOpen: true, visibleRatio: 1 })), false);
  });

  it("blocks an open scrim", () => {
    assert.equal(eligible(withInputs({ scrimOpen: true, visibleRatio: 1 })), false);
  });

  it("blocks a ratio below 0.5 but allows 0.5", () => {
    assert.equal(eligible(withInputs({ visibleRatio: 0.49 })), false);
    assert.equal(eligible(withInputs({ visibleRatio: 0.5 })), true);
  });

  it("requires a defined chat id", () => {
    assert.equal(eligible(withInputs({ chatId: undefined })), false);
  });

  it("blocks every non-live connection", () => {
    for (const connection of ["connecting", "reconnecting", "superseded", "stale", "offline"] as const) {
      assert.equal(eligible(withInputs({ connection })), false, `connection ${connection} must block`);
    }
  });
});

type Ack = { chatId: string; revision: number };

function createGate(): { gate: ReturnType<typeof createAckGate>; acks: Ack[] } {
  const acks: Ack[] = [];
  const gate = createAckGate((ack) => acks.push(ack));
  return { gate, acks };
}

describe("48-04 ack gate — interaction-gated, monotonic acknowledgment", () => {
  it("starts closed and an eligible observation alone never acknowledges", () => {
    const { gate, acks } = createGate();
    assert.equal(gate.state(), "closed");
    gate.observe(base);
    assert.equal(gate.state(), "closed");
    assert.deepEqual(acks, []);
  });

  it("acks the displayed revision on first interaction, then each newer revision once", () => {
    const { gate, acks } = createGate();
    gate.observe(base);
    gate.rendered("c", 4);
    assert.deepEqual(acks, [], "a render alone never acks");

    gate.interacted();
    assert.deepEqual(acks, [{ chatId: "c", revision: 4 }]);
    assert.equal(gate.state(), "open");

    gate.rendered("c", 5);
    assert.deepEqual(acks, [{ chatId: "c", revision: 4 }, { chatId: "c", revision: 5 }]);

    gate.rendered("c", 5);
    gate.rendered("c", 3);
    assert.equal(acks.length, 2, "a repeated or older revision is not acknowledged again");
  });

  it("never posts from an ineligible interaction", () => {
    const ineligible: Array<Partial<AckInputs>> = [
      { documentVisible: false },
      { drawerOpen: true },
      { scrimOpen: true },
      { display: "consent" },
      { display: "launcher" },
      { display: "stopped" },
      { display: "empty" },
      { display: "loading" },
      { visibleRatio: 0.3 },
      { chatId: undefined },
      { connection: "reconnecting" },
      { connection: "connecting" },
      { connection: "superseded" },
      { connection: "stale" },
      { connection: "offline" },
    ];
    for (const patch of ineligible) {
      const { gate, acks } = createGate();
      gate.observe(withInputs(patch));
      gate.rendered("c", 4);
      gate.interacted();
      assert.deepEqual(acks, [], `interaction must not ack with ${JSON.stringify(patch)}`);
      assert.equal(gate.state(), "closed");
    }
  });

  it("closes on an ineligible observation and needs a new interaction after return", () => {
    const { gate, acks } = createGate();
    gate.observe(base);
    gate.rendered("c", 4);
    gate.interacted();
    assert.equal(gate.state(), "open");

    gate.observe(withInputs({ documentVisible: false }));
    assert.equal(gate.state(), "closed");

    gate.observe(base);
    assert.equal(gate.state(), "closed", "becoming eligible again is not an ack");
    gate.rendered("c", 5);
    assert.deepEqual(acks, [{ chatId: "c", revision: 4 }]);

    gate.interacted();
    assert.deepEqual(acks, [{ chatId: "c", revision: 4 }, { chatId: "c", revision: 5 }]);
    assert.equal(gate.state(), "open");
  });

  it("closes on a root switch and ignores renders for other roots", () => {
    const { gate, acks } = createGate();
    gate.observe(base);
    gate.rendered("c", 4);
    gate.interacted();
    assert.deepEqual(acks, [{ chatId: "c", revision: 4 }]);

    gate.observe(withInputs({ chatId: "d" }));
    assert.equal(gate.state(), "closed");
    gate.rendered("c", 9);
    assert.equal(acks.length, 1, "another root's render is ignored");

    gate.rendered("d", 7);
    gate.interacted();
    assert.deepEqual(acks, [{ chatId: "c", revision: 4 }, { chatId: "d", revision: 7 }]);
  });

  it("opens without posting when interaction precedes any rendered revision", () => {
    const { gate, acks } = createGate();
    gate.observe(base);
    gate.interacted();
    assert.equal(gate.state(), "open");
    assert.deepEqual(acks, []);

    gate.rendered("c", 1);
    assert.deepEqual(acks, [{ chatId: "c", revision: 1 }]);
  });

  it("never posts a revision at or below one already posted for that root", () => {
    const { gate, acks } = createGate();
    gate.observe(base);
    gate.rendered("c", 4);
    gate.interacted();

    gate.observe(withInputs({ display: "consent" }));
    gate.observe(base);
    gate.rendered("c", 3);
    gate.interacted();
    assert.deepEqual(acks, [{ chatId: "c", revision: 4 }], "an older revision is never posted");

    gate.rendered("c", 6);
    assert.deepEqual(acks, [{ chatId: "c", revision: 4 }, { chatId: "c", revision: 6 }]);
  });
});
