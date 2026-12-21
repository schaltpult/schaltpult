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
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";

const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);

const draftA: DraftOwner = { kind: "draft", tabId: "tab-a", chatId: "chat-1" };
const draftAOtherChat: DraftOwner = { kind: "draft", tabId: "tab-a", chatId: "chat-2" };
const draftB: DraftOwner = { kind: "draft", tabId: "tab-b", chatId: "chat-1" };

const heldBytes = (draft: AttachmentDraft): Uint8Array | undefined =>
  "bytes" in draft ? draft.bytes : "imageBytes" in draft ? draft.imageBytes : undefined;

const notes: DraftDisplayFacts = { name: "notes.txt", size: Buffer.byteLength("hello"), kind: "file" };

const beginNotes = (store: ReturnType<typeof createByteOwnership>, owner: DraftOwner = draftA): string =>
  store.beginReading(owner, { ...notes, via: "picker" });

describe("55-07 byte ownership clone states (pure)", () => {

  it("removes a rejected reading entry and returns the shared rejection", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const id = store.beginReading(draftA, { name: "song.mp3", size: 5, kind: "audio", via: "picker" });
    const result = store.completeReading(draftA, id, { bytes: bytes("hello"), fileName: "song.mp3" });
    assert.equal(result?.ok, false);
    assert.equal(
      result !== undefined && result.ok === false ? result.rejection : "",
      "The file contents do not match an audio file.",
      "the shared acceptance owns the rejection copy",
    );
    assert.deepEqual(store.entriesOf(draftA), []);
    assert.equal(store.size(), 0);
  });

  it("links a copy of a reading root, and a copy of a copy, to the same root", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const rootId = beginNotes(store);
    const copyB = store.cloneDraft(draftA, rootId, draftB, notes);
    assert.ok(copyB, "the copy gets its own id");
    const copyOther = store.cloneDraft(draftB, copyB!, draftAOtherChat, notes);
    assert.ok(copyOther, "a copy of a copy gets its own id too");
    assert.equal(new Set([rootId, copyB, copyOther]).size, 3, "every id is distinct");

    for (const [owner, id] of [[draftA, rootId], [draftB, copyB!], [draftAOtherChat, copyOther!]] as const) {
      const resolution = store.resolveDraft(owner, [id]);
      assert.equal(resolution.ok, false, "a pending handle never resolves");
      assert.equal(resolution.ok === false ? resolution.reason : "", "pending");
    }
    assert.deepEqual(store.entriesOf(draftB).map(entry => [entry.state, entry.reason]), [["copy-pending", "copy"]]);

    // The root completes: every linked copy becomes ready under its own id.
    assert.deepEqual(store.completeReading(draftA, rootId, { bytes: bytes("hello"), fileName: "notes.txt" }), { ok: true });
    for (const [owner, id] of [[draftA, rootId], [draftB, copyB!], [draftAOtherChat, copyOther!]] as const) {
      assert.deepEqual(store.entriesOf(owner).map(entry => [entry.id, entry.state]), [[id, "ready"]]);
      const resolved = store.resolveDraft(owner, [id]);
      assert.equal(resolved.ok, true);
      assert.equal(resolved.ok === true ? resolved.drafts[0]!.name : "", "notes.txt");
    }
    const shared = store.resolveDraft(draftA, [rootId]);
    const copied = store.resolveDraft(draftB, [copyB!]);
    const copiedTwice = store.resolveDraft(draftAOtherChat, [copyOther!]);
    assert.equal(
      shared.ok && copied.ok && heldBytes(shared.drafts[0]!) === heldBytes(copied.drafts[0]!),
      true,
      "copies share only the immutable host bytes",
    );
    assert.equal(copied.ok && copiedTwice.ok && heldBytes(copied.drafts[0]!) === heldBytes(copiedTwice.drafts[0]!), true);

    // Removing one copy unlinks only that copy.
    assert.equal(store.remove(draftB, copyB!), true);
    assert.equal(store.resolveDraft(draftA, [rootId]).ok, true, "the root is untouched");
    assert.equal(store.resolveDraft(draftAOtherChat, [copyOther!]).ok, true, "the chained copy is untouched");
    assert.equal(store.size(), 2);
  });

  it("makes every linked copy unavailable when the root is rejected", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const rootId = beginNotes(store);
    const copyB = store.cloneDraft(draftA, rootId, draftB, notes)!;
    const result = store.completeReading(draftA, rootId, { bytes: bytes("not a png"), fileName: "photo.png" });
    assert.equal(result?.ok, false);
    assert.deepEqual(store.entriesOf(draftA), [], "the rejected root leaves nothing behind");
    const copy = store.entriesOf(draftB)[0]!;
    assert.deepEqual([copy.id, copy.state, copy.reason, copy.name, copy.size], [copyB, "unavailable", "snapshot", "notes.txt", notes.size]);
    const resolved = store.resolveDraft(draftB, [copyB]);
    assert.equal(resolved.ok === false ? resolved.reason : "", "unavailable");
    assert.equal(store.remove(draftB, copyB), true, "the copy can be removed");
    assert.equal(store.size(), 0);
  });

  it("makes every linked copy unavailable when the reading source is removed", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const rootId = beginNotes(store);
    const copyB = store.cloneDraft(draftA, rootId, draftB, notes)!;
    assert.equal(store.remove(draftA, rootId), true);
    assert.deepEqual(store.entriesOf(draftB).map(entry => [entry.id, entry.state, entry.reason]), [[copyB, "unavailable", "snapshot"]]);
    assert.equal(store.size(), 1);
  });

  it("clones an unavailable placeholder when the source no longer holds the attachment", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const id = store.cloneDraft(draftA, "up-missing-1", draftB, { name: "gone.txt", size: 7, kind: "file" });
    assert.ok(id, "a lost source still yields an explicit placeholder");
    assert.deepEqual(
      store.entriesOf(draftB).map(entry => [entry.id, entry.state, entry.reason, entry.name, entry.size]),
      [[id!, "unavailable", "snapshot", "gone.txt", 7]],
    );
    const resolved = store.resolveDraft(draftB, [id!]);
    assert.equal(resolved.ok === false ? resolved.reason : "", "unavailable");
  });

  it("reports draft-owner transitions until unsubscribed", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const events: Array<{ tabId: string; chatId: string }> = [];
    const unsubscribe = store.onChange(event => events.push(event));
    const rootId = beginNotes(store);
    const copyB = store.cloneDraft(draftA, rootId, draftB, notes)!;
    store.completeReading(draftA, rootId, { bytes: bytes("hello"), fileName: "notes.txt" });
    store.remove(draftB, copyB);
    assert.deepEqual(events, [
      { tabId: "tab-a", chatId: "chat-1" }, // the read began
      { tabId: "tab-b", chatId: "chat-1" }, // the copy was minted
      { tabId: "tab-a", chatId: "chat-1" }, // the root completed
      { tabId: "tab-b", chatId: "chat-1" }, // the linked copy completed
      { tabId: "tab-b", chatId: "chat-1" }, // the copy was removed
    ]);
    unsubscribe();
    beginNotes(store);
    assert.equal(events.length, 5, "an unsubscribed listener receives nothing");
  });
});
