// The saved unsent messages: what is written, what comes back, and what is
// removed. The storage is a map; timers are not waited for.

import assert from "node:assert/strict";
import { createUnsentStore, MAX_UNSENT_CHARS, MAX_UNSENT_ENTRIES, UNSENT_STORAGE_KEY, type UnsentEntry } from "../src/chat/unsentStore.js";
import { createUnsentWork } from "../src/application/unsentWork.js";
import type { UnsentRow } from "../src/chat/promptQueue.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { createStubMemento } from "./support/panelHost/stubs.js";
import { registryStub } from "./support/panelStubs.js";
import { chatViewState, fakeChat } from "./support/fakeChat.js";

function memory() {
  const state = createStubMemento();
  return {
    state,
    entries: () => (state.values.get(UNSENT_STORAGE_KEY) as { entries: UnsentEntry[] } | undefined)?.entries ?? [],
  };
}
const entry = (extra: Partial<UnsentEntry> = {}): UnsentEntry => ({ agentName: "a", cwd: "/ws", sessionId: "s", rows: [], ...extra });

describe("unsent messages: the store", () => {
  it("gives a session its draft and rows back once, and nothing to another agent, directory or session", async () => {
    const { state } = memory();
    const first = createUnsentStore(state, { enabled: () => true });
    first.put("c1", [entry({ draft: "half a thought", rows: [{ text: "one", missing: 2 }, { text: "two", sendAt: 5 }] })]);
    await first.close();
    first.put("c1", []); // a chat that closes during the shutdown
    await first.flush();
    const second = createUnsentStore(state, { enabled: () => true });
    assert.equal(second.take("b", "/ws", "s"), undefined);
    assert.equal(second.take("a", "/other", "s"), undefined);
    assert.equal(second.take("a", "/ws", "t"), undefined);
    assert.equal(second.take("a", "/ws"), undefined, "a new chat does not get a session's texts");
    assert.deepEqual(second.take("a", "/ws", "s"), { draft: "half a thought", rows: [{ text: "one", missing: 2 }, { text: "two", sendAt: 5 }] });
    assert.equal(second.take("a", "/ws", "s"), undefined);
  });

  it("the newest draft wins and the other ones stay", async () => {
    const { state } = memory();
    let now = 1;
    const store = createUnsentStore(state, { enabled: () => true, now: () => now++ });
    store.giveBack("c1", [entry({ draft: "older" })]);
    store.giveBack("c2", [entry({ draft: "newer" })]);
    assert.equal(store.take("a", "/ws", "s")?.draft, "newer");
    assert.equal(store.take("a", "/ws", "s")?.draft, "older");
  });

  it("switching it off removes what is saved, and nothing more is written", async () => {
    const { state, entries } = memory();
    let on = true;
    const store = createUnsentStore(state, { enabled: () => on });
    store.put("c1", [entry({ draft: "secret" })]);
    await store.flush();
    assert.equal(entries().length, 1);
    on = false;
    store.settingChanged();
    await store.flush();
    assert.deepEqual(entries(), []);
    store.put("c1", [entry({ draft: "secret 2" })]);
    await store.flush();
    assert.deepEqual(entries(), []);
    on = true;
    store.settingChanged();
    await store.flush();
    assert.equal(entries()[0]?.draft, "secret 2", "what is unsent now is saved again");
  });

  it("forgets a session, and stays within its limits", async () => {
    const { state, entries } = memory();
    let now = 1;
    const store = createUnsentStore(state, { enabled: () => true, now: () => now++ });
    store.giveBack("c", [entry({ draft: "x" })]);
    store.forget("a", "/ws", "s");
    await store.flush();
    assert.deepEqual(entries(), []);
    for (let index = 0; index < MAX_UNSENT_ENTRIES + 5; index += 1) store.giveBack(`c${index}`, [entry({ sessionId: `s${index}`, draft: "x" })]);
    await store.flush();
    assert.equal(entries().length, MAX_UNSENT_ENTRIES);
    assert.equal(store.take("a", "/ws", "s0"), undefined, "the oldest went");
    store.giveBack("big", [entry({ sessionId: "big", draft: "y".repeat(MAX_UNSENT_CHARS) })]);
    await store.flush();
    assert.deepEqual(entries().map(({ sessionId }) => sessionId), ["big"]);
  });

  it("an entry that does not fit leaves the older ones their room, and is named once without its text", async () => {
    const { state, entries } = memory();
    let now = 1;
    const recorded = createRecordingLog();
    const store = createUnsentStore(state, { enabled: () => true, now: () => now++, log: recorded.log });
    store.giveBack("old", [entry({ sessionId: "old", draft: "older draft" })]);
    for (const last of ["y", "z"]) {
      store.put("big", [entry({ sessionId: "big", rows: Array.from({ length: 11 }, () => ({ text: last.repeat(100_000) })) })]);
      await store.flush();
    }
    assert.deepEqual(entries().map(({ sessionId }) => sessionId), ["old"]);
    assert.equal(recorded.lines("warn").length, 1);
    assert.match(recorded.lines("warn")[0]!, /1100000 characters of a, session big, are not saved/);
    assert.ok(!recorded.lines().join().includes("yyy"));
  });

  it("ignores a damaged document", () => {
    for (const value of [5, { version: 2, entries: [] }, { version: 1, entries: [null, { agentName: "a" }, { ...entry({ draft: "x" }), at: "now" }, { ...entry(), at: 1, rows: [{ text: 5 }] }] }]) {
      const state = createStubMemento();
      state.values.set(UNSENT_STORAGE_KEY, value);
      const store = createUnsentStore(state, { enabled: () => true });
      assert.equal(store.take("a", "/ws", "s"), undefined);
    }
  });
});

describe("unsent messages: the live chats", () => {
  function setup() {
    const { state, entries } = memory();
    const store = createUnsentStore(state, { enabled: () => true });
    const sessions = new Map<string, string | undefined>();
    const rows = new Map<string, UnsentRow[]>();
    const registry = registryStub({
      get: (chatId: string) => sessions.has(chatId)
        ? {
          chatId,
          agentName: "a",
          cwd: "/ws",
          chat: fakeChat({
            unsentRows: () => rows.get(chatId) ?? [],
            state: () => chatViewState({ sessionId: sessions.get(chatId) }),
          }),
        }
        : undefined,
    });
    const work = createUnsentWork({ store, registry, restoreRows: (chatId, back) => { rows.set(chatId, [...back]); } });
    const open = (chatId: string, sessionId?: string): void => { sessions.set(chatId, sessionId); work.opened(chatId, sessionId); };
    const view = (text = "") => {
      const drafts = new Map<string, string>();
      return { text: () => drafts.get("c2") ?? text, draftOf: () => drafts.get("c2") ?? text, setDraft: (_id: string, next: string) => { drafts.set("c2", next); } };
    };
    return { store, entries, sessions, rows, work, open, view };
  }

  it("a text leaves the saved copy before the agent gets it", async () => {
    const { entries, rows, work, open, store } = setup();
    open("c1", "s");
    rows.set("c1", [{ text: "send me" }]);
    work.rowsChanged("c1");
    work.noteDraft("c1", "tab", "send me");
    await store.flush();
    assert.equal(entries().length, 1);
    rows.set("c1", []);
    work.rowsChanged("c1");
    await work.beforeHandOver("c1", "send me");
    assert.deepEqual(entries(), []);
  });

  it("keeps the newest non-empty draft of several tabs", async () => {
    const { entries, work, open, store } = setup();
    open("c1", "s");
    work.noteDraft("c1", "tab 1", "first");
    work.noteDraft("c1", "tab 2", "second");
    await store.flush();
    assert.equal(entries()[0]?.draft, "second");
    work.noteDraft("c1", "tab 2", "");
    await store.flush();
    assert.equal(entries()[0]?.draft, "first");
  });

  it("offers the draft of a chat without a session in the next new chat, and never writes over a text", async () => {
    const { work, open, view, store } = setup();
    store.giveBack("old", [{ agentName: "a", cwd: "/ws", draft: "never sent", rows: [] }]);
    open("c2");
    const busy = view("typed already");
    work.claimDraft("c2", busy);
    assert.equal(busy.text(), "typed already");
    const empty = view();
    work.claimDraft("c2", empty);
    assert.equal(empty.text(), "never sent");
    const other = view();
    work.claimDraft("c2", other);
    assert.equal(other.text(), "", "only once");
  });

  it("a chat that did not come up gives everything back; a closed one only what nobody saw", async () => {
    const { work, open, view, store, sessions } = setup();
    store.giveBack("old", [entry({ draft: "draft", rows: [{ text: "row" }] })]);
    open("c1", "s");
    work.failed("c1");
    sessions.delete("c1");
    open("c2", "s");
    work.chatsChanged(new Set());
    assert.deepEqual(store.take("a", "/ws", "s"), { draft: "draft", rows: [] });
    store.giveBack("old", [entry({ draft: "seen" })]);
    open("c2", "s");
    work.claimDraft("c2", view());
    work.chatsChanged(new Set());
    assert.equal(store.take("a", "/ws", "s"), undefined);
  });
});
