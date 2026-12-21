// Extracted from ./stoppedWork.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
import assert from "node:assert/strict";
import { createStoppedWorkStore, type RetainedDraft } from "../src/application/stoppedWork.js";

const live: RetainedDraft = { kind: "present", text: "unsent", revision: 4 };
const transcript = { rev: 9, items: [{ id: "one" }, { id: "two" }] } as never;

function retain(store: ReturnType<typeof createStoppedWorkStore>, tabId: string, draft: RetainedDraft = live, chatId = "chat") {
  return store.retain({ projectId: "p", chatId, tabId, agentName: "agent", draft, transcript });
}

describe("40-14 stopped work — private retained text", () => {

  it("never replaces nonempty destination text without overwrite across unrelated revisions", () => {
    const store = createStoppedWorkStore();
    for (const sourceRevision of [0, 1, 2, 5, 99]) {
      const record = retain(store, "tab-a", { kind: "present", text: `source-${sourceRevision}`, revision: sourceRevision });
      for (const destinationRevision of [0, 1, 2, 5, 99]) {
        let committed: string | undefined;
        const outcome = store.recover("tab-a", record.recordId, { kind: "present", text: "existing", revision: destinationRevision }, draft => { committed = draft.text; });
        assert.equal(outcome.kind, "conflict", `source ${sourceRevision} / destination ${destinationRevision}`);
        assert.equal(committed, undefined);
      }
      assert.equal(store.discard("tab-a", record.recordId).kind, "discarded");
    }
  });
});
