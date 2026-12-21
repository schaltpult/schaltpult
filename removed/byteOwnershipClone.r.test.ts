// Extracted from ./byteOwnershipClone.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-07 (UP-05): the pending-copy state machine as a pure unit. Reading is a
// real host state; a clone holds its own pending handle linked to the root;
// completion fans the accepted bytes out to every copy under its own id, a
// rejection or removal makes every copy unavailable, and onChange reports
// draft-owner transitions until unsubscribed.
import assert from "node:assert/strict";
import {
  createByteOwnership,
  type DraftOwner,
  type DraftDisplayFacts,
} from "../src/application/byteOwnership.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const draftA: DraftOwner = { kind: "draft", tabId: "tab-a", chatId: "chat-1" };
const draftB: DraftOwner = { kind: "draft", tabId: "tab-b", chatId: "chat-1" };

const notes: DraftDisplayFacts = { name: "notes.txt", size: Buffer.byteLength("hello"), kind: "file" };

const beginNotes = (store: ReturnType<typeof createByteOwnership>, owner: DraftOwner = draftA): string =>
  store.beginReading(owner, { ...notes, via: "picker" });

describe("55-07 byte ownership clone states (pure)", () => {
  it("holds no bytes and projects the reading state while an upload is still being read", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const id = beginNotes(store);
    assert.ok(id.length > 0, "beginReading mints an id");
    assert.equal(store.size(), 1);
    assert.deepEqual(store.draftsOf(draftA), [], "a reading entry is never a usable draft");
    assert.deepEqual(
      store.entriesOf(draftA).map(entry => [entry.id, entry.state, entry.name, entry.size]),
      [[id, "reading", "notes.txt", notes.size]],
      "the reading entry is projected with its display facts",
    );
    assert.deepEqual(store.entriesOf(draftB), [], "another owner sees nothing");
  });

  it("completes under the same id after the unchanged acceptance", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const id = beginNotes(store);
    const result = store.completeReading(draftA, id, { bytes: bytes("hello"), fileName: "notes.txt" });
    assert.deepEqual(result, { ok: true });
    const entries = store.entriesOf(draftA);
    assert.deepEqual(entries.map(entry => [entry.id, entry.state]), [[id, "ready"]]);
    assert.equal(entries[0]!.name, "notes.txt");
    assert.equal(entries[0]!.size, 5);
    const resolved = store.resolveDraft(draftA, [id]);
    assert.equal(resolved.ok, true, "the completed entry resolves for a send");
    assert.equal(store.draftsOf(draftA).length, 1);
  });
});
