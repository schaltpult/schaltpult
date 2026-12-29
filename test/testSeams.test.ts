// The activation seam record is reset at each activation and defaults to
// "nothing recorded" so a disposed activation graph is never observed.

import assert from "node:assert/strict";
import {
  __attentionAdapterForTest,
  __authTerminalAdapterForTest,
  __chatRegistryForTest,
  __historyStoreForTest,
  recordActivation,
  resetActivation,
  seams,
} from "../src/vscode/testSeams.js";

describe("activation test seams", () => {
  it("resets to empty defaults and clears a previous activation's references", () => {
    resetActivation();
    const registry = { get: () => undefined } as never;
    const attention = async () => undefined;
    recordActivation({ registry, attentionAdapter: attention });
    assert.equal(seams().registry, registry);
    assert.equal(__chatRegistryForTest(), registry);
    assert.equal(__attentionAdapterForTest(), attention);

    resetActivation();
    assert.equal(seams().registry, undefined);
    assert.equal(__chatRegistryForTest(), undefined);
    assert.equal(__historyStoreForTest(), undefined);
    assert.equal(__attentionAdapterForTest(), undefined);
    assert.deepEqual(seams().autoApproveSetting(), { mode: "ask" });
    assert.equal(seams().sendNowDefault(), false);
    assert.throws(() => __authTerminalAdapterForTest(), /activate\(\) has not run/);
  });
});
