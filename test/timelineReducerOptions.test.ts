// Characterization: applyOptions preserves both independent patches when a
// single normalized update carries configOptions and currentModeId set together.
import assert from "node:assert/strict";
import { createTimelineReducer } from "../src/timeline/reducer.js";
import { KEEP, set, type NormalizedOptions } from "../src/protocol/normalized.js";
import type { ConfigOptionView } from "../src/domain/acpProjection.js";
import type { Envelope } from "../src/timeline/types.js";

const options: ConfigOptionView[] = [
  { id: "model", name: "Model", currentValue: "a", values: [{ value: "a", label: "A" }] },
];
const make = () => createTimelineReducer("options-chat", { now: () => 1 });
const optionsOp = (env: Envelope | null) => {
  assert.ok(env !== null && env.op.kind === "options", "an options envelope is emitted");
  return env.op;
};

describe("timeline reducer: applyOptions patches", () => {
  it("keeps both configOptions and currentModeId when both are set in one update", () => {
    const env = make().apply({
      kind: "options",
      configOptions: set(options),
      currentModeId: set("code"),
    } satisfies NormalizedOptions);
    const op = optionsOp(env);
    assert.deepEqual(op.configOptions, options);
    assert.equal(op.currentModeId, "code");
  });

  it("keeps single-patch behaviour identical", () => {
    const configOnly = optionsOp(make().apply({ kind: "options", configOptions: set(options), currentModeId: KEEP }));
    assert.deepEqual(configOnly.configOptions, options);
    assert.equal("currentModeId" in configOnly, false);

    const modeOnly = optionsOp(make().apply({ kind: "options", configOptions: KEEP, currentModeId: set("plan") }));
    assert.equal(modeOnly.currentModeId, "plan");
    assert.equal("configOptions" in modeOnly, false);

    assert.equal(make().apply({ kind: "options", configOptions: KEEP, currentModeId: KEEP }), null);
  });
});
