import { strict as assert } from "node:assert";
import { compareEvictionOrder, createTabContextStore } from "../src/server/tabContext.js";

const owner = (tabId: string) => ({ tabId, notifySuperseded() {}, deliverReceipt() {} });

describe("tab context store", () => {
  it("mints a 22-character token bound to the store project at the launcher surface", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    assert.match(context.token, /^[A-Za-z0-9_-]{22}$/);
    assert.equal(context.projectId, "p-1");
    assert.deepEqual(context.surface, { kind: "launcher" });
    assert.equal(context.owner, undefined);
    assert.equal(store.get(context.token), context);
  });

  it("keeps one record across detach, moving the same view context and read state", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    const first = owner("tab-a");
    assert.equal(store.attach(context.token, first), context);
    assert.equal(store.get(context.token)?.owner?.tabId, "tab-a");
    assert.equal(store.detach(context.token, owner("tab-b")), false);
    assert.equal(store.get(context.token)?.owner, first);
    assert.equal(store.detach(context.token, first), true);
    const after = store.get(context.token);
    assert.equal(after?.owner, undefined);
    assert.equal(after?.viewContext, context.viewContext);
    assert.equal(after?.readStates, context.readStates);
    assert.equal(after?.seenChats, context.seenChats);
    assert.equal(after?.retainedStop, context.retainedStop);
  });

  it("ignores a late pagehide beacon from a document a newer owner replaced", () => {
    const store = createTabContextStore({ projectId: "p-1" });
    const context = store.mint();
    const current = owner("tab-new");
    store.attach(context.token, current);
    assert.equal(store.markPagehide(context.token, "tab-old"), false, "the stale beacon is rejected");
    assert.equal(store.resumeInputs(context.token, "p-1").beaconRecorded, false);
    assert.equal(store.markPagehide(context.token, "tab-new"), true, "the owner's own beacon is recorded");
    assert.equal(store.resumeInputs(context.token, "p-1").beaconRecorded, true);
  });
});

describe("tab context caps", () => {
  const tokens = () => {
    let next = 0;
    return () => `token-${String(++next).padStart(16, "0")}`;
  };
  const draft = (store: ReturnType<typeof createTabContextStore>, text: string, tabId: string) => {
    const context = store.mint();
    context.viewContext.select({ kind: "chat", chatId: "chat" });
    context.viewContext.setDraft({ kind: "present", text });
    const source = owner(tabId);
    store.attach(context.token, source);
    store.detach(context.token, source);
    return context;
  };

  it("evicts exactly the least-recently-detached context past the disconnected cap", () => {
    const evicted: string[] = [];
    const store = createTabContextStore({ projectId: "p-1", mintToken: tokens(), onEvict: context => evicted.push(context.token) });
    const contexts = Array.from({ length: 33 }, () => store.mint());
    for (const [index, context] of contexts.entries()) {
      const source = owner(`tab-${index}`);
      store.attach(context.token, source);
      store.detach(context.token, source);
    }
    assert.deepEqual(evicted, [contexts[0].token]);
    assert.equal(store.get(contexts[0].token), undefined);
    assert.deepEqual(store.resumeInputs(contexts[0].token, "p-1"), {
      known: false, evicted: true, ownerLive: false, beaconRecorded: false, projectMatches: true,
    });
    assert.equal(store.get(contexts[1].token), contexts[1]);
  });

  it("never evicts a context whose owner is live", () => {
    const evicted: string[] = [];
    const store = createTabContextStore({ projectId: "p-1", mintToken: tokens(), maxDisconnected: 1, onEvict: context => evicted.push(context.token) });
    const live = store.mint();
    store.attach(live.token, owner("tab-a"));
    const detached = store.mint();
    store.mint();
    assert.deepEqual(evicted, [detached.token]);
    assert.equal(store.get(live.token), live);
  });

  it("evicts the older detached context when the retained character cap is exceeded", () => {
    const evicted: string[] = [];
    const store = createTabContextStore({ projectId: "p-1", mintToken: tokens(), maxRetainedChars: 10, onEvict: context => evicted.push(context.token) });
    const first = draft(store, "aaaaaa", "tab-a");
    const second = draft(store, "bbbbbb", "tab-b");
    assert.deepEqual(evicted, [first.token]);
    assert.equal(store.get(first.token), undefined);
    assert.equal(store.get(second.token), second);
  });

  it("counts injected external characters and still spares the live context", () => {
    const evicted: string[] = [];
    const store = createTabContextStore({
      projectId: "p-1",
      mintToken: tokens(),
      maxRetainedChars: 10,
      externalChars: () => 6,
      onEvict: context => evicted.push(context.token),
    });
    const live = store.mint();
    store.attach(live.token, owner("tab-a"));
    const detached = store.mint();
    assert.deepEqual(evicted, [detached.token]);
    assert.equal(store.get(live.token), live);
  });

  it("never evicts the context mint just created for its owner", () => {
    const evicted: string[] = [];
    const store = createTabContextStore({
      projectId: "p-1",
      mintToken: tokens(),
      maxRetainedChars: 10,
      externalChars: () => 6,
      onEvict: context => evicted.push(context.token),
    });
    const live = store.mint();
    store.attach(live.token, owner("tab-a"));
    const fresh = store.mint(owner("tab-b"));
    assert.equal(store.get(fresh.token), fresh, "the new context survives its own mint");
    assert.deepEqual(evicted, [], "no disconnected victim is available");
  });

  it("keeps a just-detached context when owned contexts alone exceed the cap", () => {
    const evicted: string[] = [];
    const store = createTabContextStore({
      projectId: "p-1",
      mintToken: tokens(),
      maxRetainedChars: 10,
      // Each context carries 12 retained chars through its acceptance records.
      externalChars: () => 12,
      onEvict: context => evicted.push(context.token),
    });
    const liveOwner = owner("tab-a");
    store.mint(liveOwner);
    const otherOwner = owner("tab-b");
    const other = store.mint(otherOwner);
    // WR-10: the owned contexts already exceed the cap, so evicting the context
    // this detach just released would free nothing — a refresh must not lose
    // the context it is about to resume.
    assert.equal(store.detach(other.token, otherOwner), true);
    assert.equal(store.get(other.token), other, "the detached context survives");
    assert.deepEqual(evicted, []);
  });

  it("orders eviction by detach sequence, then creation, then token", () => {
    const older = { lastDetachSeq: 4, createdSeq: 9, token: "zzz" };
    const younger = { lastDetachSeq: 5, createdSeq: 1, token: "aaa" };
    assert.equal(compareEvictionOrder(younger, older) > 0, true);
    const sameDetachNewer = { lastDetachSeq: 4, createdSeq: 10, token: "aaa" };
    assert.equal(compareEvictionOrder(older, sameDetachNewer) < 0, true);
    const sameSeq = { lastDetachSeq: 4, createdSeq: 9, token: "aaa" };
    assert.equal(compareEvictionOrder(sameSeq, older) < 0, true);
    assert.equal(compareEvictionOrder(older, older), 0);
  });

  it("bounds evicted-token memory, forgetting the oldest token first", () => {
    const store = createTabContextStore({ projectId: "p-1", mintToken: tokens(), maxDisconnected: 1, maxEvictedTokens: 2 });
    const [first, second, third, fourth] = [store.mint(), store.mint(), store.mint(), store.mint()];
    assert.equal(store.resumeInputs(first.token, "p-1").evicted, false);
    assert.equal(store.resumeInputs(second.token, "p-1").evicted, true);
    assert.equal(store.resumeInputs(third.token, "p-1").evicted, true);
    assert.equal(store.get(fourth.token), fourth);
  });

  it("disposes the whole store, so a later lookup is unknown, not evicted", () => {
    const store = createTabContextStore({ projectId: "p-1", mintToken: tokens(), maxDisconnected: 1 });
    const first = store.mint();
    const second = store.mint();
    assert.equal(store.resumeInputs(first.token, "p-1").evicted, true);
    store.dispose();
    assert.equal(store.get(second.token), undefined);
    assert.deepEqual(store.resumeInputs(first.token, "p-1"), {
      known: false, evicted: false, ownerLive: false, beaconRecorded: false, projectMatches: false,
    });
  });
});
