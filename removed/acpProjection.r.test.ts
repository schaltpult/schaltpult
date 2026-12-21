// Extracted from ./acpProjection.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-18 (R04/A07): the canonical pure ACP projection — payload/options/
// commands parsing shared by the host wire handlers and the browser status
// bar, with reducer/status-bar agreement proven from real notification
// fixtures (unknown/malformed variants, empty values, cascades).

import assert from "node:assert/strict";
import { captureSessionOptions, parseConfigOptions, type SessionOptionsView } from "../src/domain/acpProjection.js";
import { buildOptionsPanel } from "../src/chat/sessionOptions.js";
import { buildPanelLite } from "../src/webview/statusBar.js";

const MODE_OPTION = {
  id: "mode", name: "Mode", category: "mode", type: "select" as const, currentValue: "a",
  options: [{ value: "a", name: "Ask" }, { value: "b", name: "Build" }],
};
const GROUPED_MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "x",
  options: [
    { group: "Fast", name: "Small", options: [{ value: "x", name: "Small" }] },
    { group: "Smart", name: "Large", options: [{ value: "y", name: "Large" }] },
  ],
};
const LEGACY_MODES = {
  modes: { currentModeId: "m1", availableModes: [
    { id: "m1", name: "Plan" }, { id: "m2", name: "Code" },
  ] },
};

describe("acpProjection (R04/A07 canonical pure module)", () => {

  it("unknown/malformed option entries drop, never crash or clear state", () => {
    const parsed = parseConfigOptions([
      MODE_OPTION,
      null,
      "nope",
      { id: 1, name: 2 },
      { id: "x", name: "X", type: "boolean", currentValue: true, options: [] },
      { id: "y", name: "Y", type: "select", currentValue: "z", options: [] }, // empty values → dropped
    ]);
    assert.deepEqual(parsed?.map((o) => o.id), ["mode"]);
    assert.equal(parseConfigOptions("junk"), undefined, "non-array is malformed (undefined, keep old state)");
    assert.equal(parseConfigOptions(undefined), undefined);
  });

  it("status bar consumes the canonical projection — no forked Lite semantics (A07)", () => {
    const captured = captureSessionOptions({ sessionId: "s1", configOptions: [MODE_OPTION, GROUPED_MODEL_OPTION] });
    const views: (SessionOptionsView | null)[] = [
      captured,
      captureSessionOptions({ sessionId: "s1", ...LEGACY_MODES }),
      { source: "none" },
      null,
    ];
    for (const view of views) {
      assert.deepEqual(buildPanelLite(view), buildOptionsPanel(view), "bar and options panel agree");
    }
    const { blocks } = buildPanelLite(captured);
    assert.deepEqual(blocks.map((b) => b.category), ["Mode", "Model"]);
  });
});
