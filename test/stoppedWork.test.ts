import assert from "node:assert/strict";
import { createStoppedWorkStore, type RetainedDraft } from "../src/application/stoppedWork.js";

const live: RetainedDraft = { kind: "present", text: "unsent", revision: 4 };
const absent: RetainedDraft = { kind: "absent", revision: 0 };
const transcript = { rev: 9, items: [{ id: "one" }, { id: "two" }] } as never;

function retain(store: ReturnType<typeof createStoppedWorkStore>, tabId: string, draft: RetainedDraft = live, chatId = "chat") {
  return store.retain({ projectId: "p", chatId, tabId, agentName: "agent", draft, transcript });
}

describe("40-14 stopped work — private retained text", () => {
  it("keeps records private to their originating tab", () => {
    const store = createStoppedWorkStore();
    const record = retain(store, "tab-a");
    assert.equal(store.get("tab-a", record.recordId)?.draft.kind, "present");
    assert.equal(store.get("tab-b", record.recordId), undefined);
    assert.deepEqual(store.summaries("tab-b"), []);
    let committed: string | undefined;
    const outcome = store.recover("tab-b", record.recordId, absent, draft => { committed = draft.text; });
    assert.equal(outcome.kind, "unknown");
    assert.equal(committed, undefined);
    assert.equal(store.discard("tab-b", record.recordId).kind, "unknown");
    assert.equal(store.get("tab-a", record.recordId)?.draft.kind, "present");
  });

  it("represents empty retained text as an explicit no-work state", () => {
    const store = createStoppedWorkStore();
    const record = retain(store, "tab-a", absent);
    assert.equal(store.summaries("tab-a")[0].draft, "absent");
    assert.equal(store.recover("tab-a", record.recordId, absent, () => assert.fail("must not commit")).kind, "no-work");
    assert.equal(store.get("tab-a", record.recordId), undefined);
  });

  it("round-trips Unicode, combining marks and NUL verbatim without normalization", () => {
    const store = createStoppedWorkStore();
    const text = "héllo 🌍 e\u0301\u0000tail  ";
    const record = retain(store, "tab-a", { kind: "present", text, revision: 1 });
    let committed: string | undefined;
    const outcome = store.recover("tab-a", record.recordId, absent, draft => { committed = draft.text; });
    assert.equal(outcome.kind, "recovered");
    assert.equal(committed, text);
    assert.deepEqual([...(committed ?? "")].map(ch => ch.codePointAt(0)), [...text].map(ch => ch.codePointAt(0)));
    assert.equal(committed, "héllo 🌍 e\u0301\u0000tail  ");
  });

  it("keeps the source until the destination commit succeeds", () => {
    const store = createStoppedWorkStore();
    const record = retain(store, "tab-a");
    assert.throws(() => store.recover("tab-a", record.recordId, absent, () => { throw new Error("destination refused"); }), /destination refused/);
    assert.equal(store.get("tab-a", record.recordId)?.draft.kind, "present");
    const outcome = store.recover("tab-a", record.recordId, absent, () => {});
    assert.equal(outcome.kind, "recovered");
    assert.equal(store.get("tab-a", record.recordId), undefined);
  });

  it("requires an explicit decision for any nonempty destination, including a lower cross-store revision", () => {
    const store = createStoppedWorkStore();
    const record = retain(store, "tab-a");
    let commits = 0;
    // Realistic values: the source chat incremented per keystroke (5); the
    // synthetic `:stopped` destination started at 0 and incremented once (1).
    const conflict = store.recover("tab-a", record.recordId, { kind: "present", text: "newer", revision: 1 }, () => { commits++; });
    assert.equal(conflict.kind, "conflict");
    assert.equal(commits, 0);
    assert.equal(store.get("tab-a", record.recordId)?.draft.kind, "present");
    const overwritten = store.recover("tab-a", record.recordId, { kind: "present", text: "newer", revision: 1 }, () => { commits++; }, "overwrite");
    assert.equal(overwritten.kind, "recovered");
    assert.equal(commits, 1);
  });

  it("is a single winner between recovery and discard; the transcript survives retention", () => {
    const store = createStoppedWorkStore();
    const record = retain(store, "tab-a");
    assert.equal(store.summaries("tab-a")[0].transcriptItems, 2);
    const recovered = store.recover("tab-a", record.recordId, absent, () => {});
    assert.equal(recovered.kind, "recovered");
    assert.equal(store.discard("tab-a", record.recordId).kind, "unknown");

    const second = retain(store, "tab-a");
    assert.equal(store.discard("tab-a", second.recordId).kind, "discarded");
    assert.equal(store.recover("tab-a", second.recordId, absent, () => {}).kind, "unknown");
  });
});
