// S09-F7: one pure pick outcome for the optimistic fold, guarded overlay and in-effect check.
import assert from "node:assert/strict";
import { pickOutcome } from "../src/chat/optionPick.js";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";

const configOptions = (currentValue = "x"): SessionOptionsView => ({
  source: "configOptions",
  options: [{
    id: "model",
    name: "Model",
    currentValue,
    values: [{ value: "x", label: "Small" }, { value: "y", label: "Large" }],
  }],
});

const legacyModes = (currentId = "m1"): SessionOptionsView => ({
  source: "modes",
  currentId,
  available: [{ id: "m1", name: "Plan" }, { id: "m2", name: "Code" }],
});

describe("option pick outcome (S09-F7)", () => {
  it("folds a configOptions pick and reports applicability and in-effect separately", () => {
    const view = configOptions("x");
    const y = pickOutcome(view, "model", "y");
    assert.equal(y.applicable, true);
    assert.equal(y.inEffect, false);
    assert.deepEqual(y.next, configOptions("y"));

    const same = pickOutcome(view, "model", "x");
    assert.equal(same.applicable, true);
    assert.equal(same.inEffect, true);
    assert.deepEqual(same.next, view);

    const unadvertised = pickOutcome(view, "model", "z");
    assert.equal(unadvertised.applicable, false);
    assert.equal(unadvertised.inEffect, false);
    assert.deepEqual(unadvertised.next, configOptions("z"), "next is the unguarded optimistic fold");

    const unknown = pickOutcome(view, "other", "y");
    assert.equal(unknown.applicable, false);
    assert.equal(unknown.inEffect, false);
    assert.deepEqual(unknown.next, view);
  });

  it("keeps the legacy modes special case in one place", () => {
    const view = legacyModes("m1");
    const m2 = pickOutcome(view, "mode", "m2");
    assert.equal(m2.applicable, true);
    assert.equal(m2.inEffect, false);
    assert.deepEqual(m2.next, legacyModes("m2"));

    const same = pickOutcome(view, "mode", "m1");
    assert.equal(same.applicable, true);
    assert.equal(same.inEffect, true);

    const unknown = pickOutcome(view, "mode", "m9");
    assert.equal(unknown.applicable, false);
    assert.equal(unknown.inEffect, false);
    assert.deepEqual(unknown.next, legacyModes("m9"), "next is the unguarded optimistic fold");

    const otherId = pickOutcome(view, "model", "m2");
    assert.equal(otherId.applicable, false);
    assert.equal(otherId.inEffect, false);
    assert.equal(otherId.next, view);
  });

  it("never applies a pick to a view without options", () => {
    const view: SessionOptionsView = { source: "none" };
    const outcome = pickOutcome(view, "model", "y");
    assert.deepEqual(outcome, { applicable: false, inEffect: false, next: view });
  });
});
