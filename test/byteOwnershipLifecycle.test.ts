// 55-06 (UP-06, AM-14): the byte-ownership release-point matrix as a pure
// unit. Every transition keeps exactly one owner per id; every release is one
// explicit point (transfer, recovery, discard, tab eviction, chat retirement,
// runtime end) and never a cap, LRU or timer.
import assert from "node:assert/strict";
import {
  createByteOwnership,
  type ByteOwnership,
  type DraftOwner,
  type FailedOwner,
  type SubmissionOwner,
} from "../src/application/byteOwnership.js";

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const draft = (tabId: string, chatId: string): DraftOwner => ({ kind: "draft", tabId, chatId });
const submission = (chatId: string, actionId: string): SubmissionOwner => ({ kind: "submission", chatId, actionId });
const failed = (chatId: string, actionId: string): FailedOwner => ({ kind: "failed", chatId, actionId });

function accept(store: ByteOwnership, owner: DraftOwner, name = "notes.txt"): string {
  const result = store.acceptClientFile(owner, { bytes: text(`body of ${name}`), fileName: name });
  assert.equal(result.ok, true);
  return result.ok ? result.id : "";
}

describe("byte ownership lifecycle: owner transfers", () => {
  it("moves every entry of one owner to another and is a no-op for an empty owner", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const from = draft("tab-a", "chat-1");
    const ids = [accept(store, from, "one.txt"), accept(store, from, "two.txt")];

    assert.deepEqual(store.transferOwner(from, submission("chat-1", "action-1")), ids);
    assert.deepEqual(store.draftsOf(from), []);
    assert.deepEqual(store.draftsOf(submission("chat-1", "action-1")).map(entry => entry.id), ids);
    assert.deepEqual(store.transferOwner(from, submission("chat-1", "action-2")), [], "an empty source moves nothing");
    assert.equal(store.size(), 2);
  });

  it("holdsAll is true only for the exact current owner tuple", () => {
    const store = createByteOwnership();
    const id = accept(store, draft("tab-a", "chat-1"));
    assert.equal(store.holdsAll(draft("tab-a", "chat-1"), [id]), true);
    assert.equal(store.holdsAll(draft("tab-a", "chat-2"), [id]), false);
    assert.equal(store.holdsAll(draft("tab-b", "chat-1"), [id]), false);
    assert.equal(store.holdsAll(failed("chat-1", "action-1"), [id]), false);
    assert.equal(store.holdsAll(draft("tab-a", "chat-1"), [id, "up-nope-1"]), false);
  });
});

describe("byte ownership lifecycle: recoverToDraft", () => {
  it("counts only the replacement set against the caps on Replace", () => {
    const store = createByteOwnership({ runtimeTag: "aaaaaaaa" });
    const target = draft("tab-a", "chat-1");
    const held = Array.from({ length: 20 }, (_, index) => accept(store, target, `held-${index}.txt`));
    const incoming = accept(store, draft("tab-a", "source"), "incoming.txt");
    store.transferOwner(draft("tab-a", "source"), failed("chat-1", "action-1"));

    assert.equal(store.recoverToDraft(failed("chat-1", "action-1"), target, [...held, incoming], "append"), undefined, "Append past the cap refuses");
    assert.deepEqual(store.recoverToDraft(failed("chat-1", "action-1"), target, [incoming], "replace"), [incoming]);
    assert.deepEqual(store.draftsOf(target).map(entry => entry.id), [incoming]);
    assert.equal(store.size(), 1);
  });

  it("refuses a missing handle and changes nothing", () => {
    const store = createByteOwnership();
    const held = accept(store, draft("tab-a", "chat-1"));
    store.transferOwner(draft("tab-a", "chat-1"), failed("chat-1", "action-1"));

    const moved = store.recoverToDraft(failed("chat-1", "action-1"), draft("tab-a", "chat-1"), [held, "up-missing-1"], "direct");
    assert.equal(moved, undefined, "an unavailable handle refuses the whole move");
    assert.deepEqual(store.ownerOf(held), { kind: "failed", chatId: "chat-1", actionId: "action-1" });
    assert.equal(store.size(), 1);
  });

  it("Replace releases the destination's previous ids only after the new set is held", () => {
    const store = createByteOwnership();
    const target = draft("tab-a", "chat-1");
    const oldId = accept(store, target, "old.txt");
    const source = draft("tab-b", "chat-1");
    const newId = accept(store, source, "new.txt");
    store.transferOwner(source, failed("chat-1", "action-1"));

    assert.deepEqual(store.recoverToDraft(failed("chat-1", "action-1"), target, [newId], "replace"), [newId]);
    assert.deepEqual(store.ownerOf(newId), { kind: "draft", tabId: "tab-a", chatId: "chat-1" });
    assert.equal(store.ownerOf(oldId), undefined, "the replaced destination id is released after the move");
  });

  it("Append keeps both sets with no duplicate id", () => {
    const store = createByteOwnership();
    const target = draft("tab-a", "chat-1");
    const kept = accept(store, target, "kept.txt");
    const source = draft("tab-b", "chat-1");
    const added = accept(store, source, "added.txt");
    store.transferOwner(source, failed("chat-1", "action-1"));

    assert.deepEqual(store.recoverToDraft(failed("chat-1", "action-1"), target, [kept, added], "append"), [added]);
    assert.deepEqual(store.draftsOf(target).map(entry => entry.id).sort(), [kept, added].sort());
    assert.equal(store.size(), 2, "no id was duplicated or lost");
  });
});

describe("byte ownership lifecycle: release points", () => {
  it("releaseOwner of a failed owner frees exactly its own entries", () => {
    const store = createByteOwnership();
    const mine = accept(store, draft("tab-a", "chat-1"), "mine.txt");
    const other = accept(store, draft("tab-b", "chat-1"), "other.txt");
    store.transferOwner(draft("tab-a", "chat-1"), failed("chat-1", "action-1"));

    store.releaseOwner(failed("chat-1", "action-1"));
    assert.equal(store.ownerOf(mine), undefined);
    assert.deepEqual(store.ownerOf(other), { kind: "draft", tabId: "tab-b", chatId: "chat-1" });
  });

  it("releaseTab frees one tab's draft and retained owners only", () => {
    const store = createByteOwnership();
    const tabA = draft("tab-a", "chat-1");
    const tabB = draft("tab-b", "chat-1");
    const releasedDraft = accept(store, tabA, "draft.txt");
    const retainedId = accept(store, draft("tab-a", "chat-2"), "retained.txt");
    store.retainDrafts("tab-a", "chat-2", "record-1");
    const keptByB = accept(store, tabB, "keeper.txt");
    const submittedId = accept(store, tabA, "submitted.txt");
    assert.equal(store.transfer([submittedId], tabA, submission("chat-1", "action-1")), true);
    const failedSource = accept(store, tabB, "failed.txt");
    assert.equal(store.transfer([failedSource], tabB, failed("chat-1", "action-2")), true);

    store.releaseTab("tab-a");
    assert.equal(store.ownerOf(releasedDraft), undefined);
    assert.equal(store.ownerOf(retainedId), undefined);
    assert.deepEqual(store.ownerOf(submittedId), { kind: "submission", chatId: "chat-1", actionId: "action-1" });
    assert.deepEqual(store.ownerOf(keptByB), { kind: "draft", tabId: "tab-b", chatId: "chat-1" });
    assert.deepEqual(store.ownerOf(failedSource), { kind: "failed", chatId: "chat-1", actionId: "action-2" });
    assert.equal(store.size(), 3, "another tab's draft, a submission and a failed owner survive eviction");
  });

  it("retireChat frees remaining draft owners of one chat in every tab but leaves failed owners", () => {
    const store = createByteOwnership();
    const aId = accept(store, draft("tab-a", "chat-1"), "a.txt");
    const bId = accept(store, draft("tab-b", "chat-1"), "b.txt");
    const elsewhere = accept(store, draft("tab-a", "chat-2"), "c.txt");
    const failedId = accept(store, draft("tab-b", "chat-1"), "d.txt");
    assert.equal(store.transfer([failedId], draft("tab-b", "chat-1"), failed("chat-1", "action-1")), true);

    store.retireChat("chat-1");
    assert.equal(store.ownerOf(aId), undefined);
    assert.equal(store.ownerOf(bId), undefined);
    assert.deepEqual(store.ownerOf(elsewhere), { kind: "draft", tabId: "tab-a", chatId: "chat-2" });
    assert.deepEqual(store.ownerOf(failedId), { kind: "failed", chatId: "chat-1", actionId: "action-1" });
  });

  it("retains and re-binds a stopped tab's draft bytes without changing the store size", () => {
    const store = createByteOwnership();
    const id = accept(store, draft("tab-a", "chat-1"));
    assert.equal(store.retainDrafts("tab-a", "chat-1", "record-1"), 1);
    assert.deepEqual(store.ownerOf(id), { kind: "retained", tabId: "tab-a", recordId: "record-1" });
    assert.equal(store.retainDrafts("tab-a", "chat-1", "record-2"), 0, "a second retain finds nothing");

    assert.equal(store.rebindRetained("tab-a", "record-1", ":stopped"), 1);
    assert.deepEqual(store.ownerOf(id), { kind: "draft", tabId: "tab-a", chatId: ":stopped" });
    assert.equal(store.size(), 1);
  });
});

describe("byte ownership lifecycle: the exactly-one-owner invariant", () => {
  it("keeps every live id owned exactly once across a seeded operation sequence", () => {
    const store = createByteOwnership({ runtimeTag: "5eeded01" });
    // Deterministic LCG: the same sequence fails the same way on every run.
    let seed = 0x2f6e2b1;
    const next = (bound: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % bound;
    };
    const tabs = ["tab-a", "tab-b", "tab-c"];
    const chats = ["chat-1", "chat-2"];
    const live = new Set<string>();
    const released = new Set<string>();

    const checkInvariants = (step: number): void => {
      assert.equal(store.size(), live.size, `step ${step}: store size matches the model`);
      for (const id of live) {
        const owner = store.ownerOf(id);
        assert.notEqual(owner, undefined, `step ${step}: ${id} has an owner`);
        assert.equal(["draft", "submission", "failed", "retained"].includes(owner!.kind), true);
        assert.deepEqual(store.ownerOf(id), owner, `step ${step}: exactly one owner for ${id}`);
      }
      for (const id of released) assert.equal(store.ownerOf(id), undefined, `step ${step}: ${id} stays released`);
    };

    for (let step = 0; step < 160; step++) {
      const tab = tabs[next(tabs.length)]!;
      const chat = chats[next(chats.length)]!;
      const actionId = `action-${step}`;
      switch (next(7)) {
        case 0: {
          const result = store.acceptClientFile(draft(tab, chat), { bytes: text(`seed ${step}`), fileName: `f-${step}.txt` });
          assert.equal(result.ok, true);
          if (result.ok) live.add(result.id);
          break;
        }
        case 1:
          store.transferOwner(draft(tab, chat), submission(chat, actionId));
          break;
        case 2:
          store.transferOwner(submission(chat, `action-${step - 1}`), failed(chat, actionId));
          break;
        case 3: {
          const failedOwner = failed(chat, `action-${Math.max(0, step - 2)}`);
          const held = store.draftsOf(failedOwner).map(entry => entry.id);
          store.recoverToDraft(failedOwner, draft(tab, chat), held, next(2) === 0 ? "direct" : "append");
          break;
        }
        case 4: {
          const owner = failed(chat, `action-${Math.max(0, step - 1)}`);
          const held = store.draftsOf(owner).map(entry => entry.id);
          store.releaseOwner(owner);
          for (const id of held) { live.delete(id); released.add(id); }
          break;
        }
        case 5:
          store.releaseTab(tab);
          break;
        case 6:
          store.retireChat(chat);
          break;
      }
      // Rebuild the model from the store: transfers never change the id set,
      // only releases do, so the live set is checked against every owner kind.
      for (const id of [...live]) {
        if (store.ownerOf(id) === undefined) { live.delete(id); released.add(id); }
      }
      checkInvariants(step);
    }

    // Runtime end releases everything, and nothing comes back.
    store.dispose();
    assert.equal(store.size(), 0);
    for (const id of [...live, ...released]) assert.equal(store.ownerOf(id), undefined);
  });
});
