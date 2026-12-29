// 33-01 (SC-1) / host display defaults: the per-{chatId, scope} view-only
// visibility store — locked cycle order, scope independence, the change-listener
// seam (D-02/D-04/D-07) and the host-pushed defaults adoption.

import assert from "node:assert/strict";
import { ChatVisibility, type VisibilityKey } from "../src/webview/chatVisibility.js";
import type { VisibilityMode } from "../src/wire/visibilityMode.js";

const root: VisibilityKey = { chatId: "c1", scope: "root" };
const other: VisibilityKey = { chatId: "c1", scope: "child-1" };
const otherChat: VisibilityKey = { chatId: "c2", scope: "root" };

describe("chatVisibility store (33-01 SC-1)", () => {

  it("the reasoning mode cycles auto → collapsed → show → hide → auto in the locked order (D-02)", () => {
    const store = new ChatVisibility();
    const seen: string[] = [store.reasoningMode(root)];
    for (let i = 0; i < 4; i++) {
      store.cycleReasoningMode(root);
      seen.push(store.reasoningMode(root));
    }
    assert.deepEqual(seen, ["auto", "collapsed", "show", "hide", "auto"]);
  });

  it("distinct {chatId, scope} keys hold independent state (W-03)", () => {
    const store = new ChatVisibility();
    store.cycleReasoningMode(root); // auto → collapsed
    store.cycleReasoningMode(root); // collapsed → show
    assert.equal(store.reasoningMode(other), "auto", "the child scope is untouched");
    assert.equal(store.reasoningMode(otherChat), "auto", "another chat is untouched");
    store.cycleToolMode(other);
    assert.equal(store.toolMode(root), "auto", "tool visibility never bleeds across scopes");
  });

  it("a subscriber is notified on every change for its key with the new state (D-07 seam)", () => {
    const store = new ChatVisibility();
    const events: { reasoningMode: string; toolMode: string }[] = [];
    const unsubscribe = store.subscribe(root, (state) => { events.push({ ...state }); });
    store.cycleReasoningMode(root);
    store.cycleReasoningMode(root);
    store.cycleToolMode(root);
    assert.deepEqual(events, [
      { reasoningMode: "collapsed", toolMode: "auto" },
      { reasoningMode: "show", toolMode: "auto" },
      { reasoningMode: "show", toolMode: "collapsed" },
    ]);
    assert.equal(store.reasoningMode(other), "auto", "no surprise changes elsewhere");
    unsubscribe();
    store.cycleReasoningMode(root);
    assert.equal(events.length, 3, "an unsubscribed listener hears nothing");
  });

  it("a subscriber registered for one key is not notified for a sibling key's changes", () => {
    const store = new ChatVisibility();
    let calls = 0;
    store.subscribe(other, () => { calls++; });
    store.cycleReasoningMode(root);
    assert.equal(calls, 0, "scope-root changes do not reach the child subscriber");
    store.cycleReasoningMode(other);
    assert.equal(calls, 1);
  });
});

describe("chatVisibility host defaults", () => {
  const pristine: VisibilityKey = { chatId: "c3", scope: "root" };

  it("a fresh key starts from the adopted defaults", () => {
    const store = new ChatVisibility();
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" }), false, "no state existed");
    assert.equal(store.reasoningMode(pristine), "collapsed");
    assert.equal(store.toolMode(pristine), "hide");
    assert.equal(store.toolMode(root), "hide", "every key reads the same defaults");
  });

  it("a key still at the previous defaults is moved and its subscriber hears the new state once", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" });
    assert.equal(store.reasoningMode(root), "collapsed", "the key is read under the first defaults");
    const events: { reasoningMode: string; toolMode: string }[] = [];
    store.subscribe(root, (state) => { events.push({ ...state }); });
    assert.equal(store.setDefaults({ reasoningMode: "auto", toolMode: "show" }), true);
    assert.equal(store.reasoningMode(root), "auto");
    assert.equal(store.toolMode(root), "show");
    assert.deepEqual(events, [{ reasoningMode: "auto", toolMode: "show" }]);
  });

  it("a key cycled in either slot keeps BOTH modes and hears nothing", () => {
    const store = new ChatVisibility();
    assert.equal(store.reasoningMode(root), "auto");
    store.setDefaults({ reasoningMode: "show", toolMode: "hide" });
    store.cycleToolMode(root); // hide → auto
    assert.equal(store.reasoningMode(root), "show", "followed before the cycle");
    assert.equal(store.toolMode(root), "auto");
    const events: VisibilityMode[] = [];
    store.subscribe(root, (state) => { events.push(state.reasoningMode); });
    store.subscribe(other, (state) => { events.push(state.toolMode); });
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "collapsed" }), false);
    assert.equal(store.reasoningMode(root), "show", "the untouched slot keeps its mode too");
    assert.equal(store.toolMode(root), "auto");
    assert.deepEqual(events, []);
  });

  it("a key the user cycled keeps its modes even when the cycle landed on the defaults", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "show", toolMode: "hide" });
    for (let i = 0; i < 4; i++) store.cycleToolMode(root); // a full cycle from hide
    assert.equal(store.toolMode(root), "hide", "back at the previous defaults");
    store.setDefaults({ reasoningMode: "collapsed", toolMode: "collapsed" });
    assert.equal(store.toolMode(root), "hide", "an explicit choice is not rewritten");
    assert.equal(store.reasoningMode(root), "show");
    assert.equal(store.toolMode(pristine), "collapsed", "an untouched key follows");
  });

  it("a malformed or absent incoming field becomes auto", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" });
    assert.equal(store.reasoningMode(root), "collapsed", "the stored key sits at the previous defaults");
    assert.equal(store.setDefaults({ reasoningMode: "bogus", toolMode: "hide" }), true, "the stored key follows");
    assert.equal(store.reasoningMode(pristine), "auto", "a malformed field");
    assert.equal(store.toolMode(pristine), "hide", "the valid field");
    assert.equal(store.setDefaults({ toolMode: null }), true, "auto/hide → auto/auto is a change");
    assert.equal(store.reasoningMode(root), "auto", "an absent field");
    assert.equal(store.toolMode(root), "auto", "a null field");
    assert.equal(store.setDefaults({}), false, "auto/auto again");
  });

  it("the same defaults again are a no-op: false, no notification; a different value still moves", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" });
    assert.equal(store.reasoningMode(root), "collapsed", "the scope sits at the defaults");
    let calls = 0;
    store.subscribe(root, () => { calls++; });
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "hide" }), false);
    assert.equal(calls, 0, "an unchanged push notifies nobody");
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "show" }), true);
    assert.equal(calls, 1, "a changed push still moves the scope once");
    assert.equal(store.toolMode(root), "show");
  });

  it("auto is a legal default: a scope at show follows a push back to auto", () => {
    const store = new ChatVisibility();
    store.setDefaults({ reasoningMode: "show", toolMode: "hide" });
    assert.equal(store.reasoningMode(root), "show");
    assert.equal(store.setDefaults({ reasoningMode: "auto", toolMode: "auto" }), true);
    assert.equal(store.reasoningMode(root), "auto");
    assert.equal(store.toolMode(root), "auto");
  });

  it("setDefaults creates no state for a key that was never read", () => {
    const store = new ChatVisibility();
    let calls = 0;
    store.subscribe(pristine, () => { calls++; });
    store.setDefaults({ reasoningMode: "hide", toolMode: "hide" });
    assert.equal(calls, 0, "a never-read key has no state to move or notify");
    assert.equal(store.setDefaults({ reasoningMode: "collapsed", toolMode: "collapsed" }), false);
    assert.equal(calls, 0);
    assert.equal(store.reasoningMode(pristine), "collapsed", "first read starts from the latest defaults");
    assert.equal(store.setDefaults({ reasoningMode: "hide", toolMode: "hide" }), true, "the read created the state");
  });
});

