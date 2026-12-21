// 49-13 (D-06/D-10, UI-SPEC §7.5): the resume install's browser-owned rules —
// local-newer-wins draft reconciliation and the per-root revision handoff.
// Pure modules; the composition root owns the DOM and the wire.

import assert from "node:assert/strict";
import { createLocalDraft, createRevisionTracker } from "../src/webapp/resumeInstall.js";

describe("resumeInstall (49-13)", () => {
  describe("createLocalDraft", () => {
    it("keeps text typed after the disconnect when it differs from the host draft", () => {
      const draft = createLocalDraft();
      draft.edited("c", "abc"); // reached the host before the loss
      draft.connectionLost();
      draft.edited("c", "abcd"); // buffered locally only
      assert.deepEqual(draft.reconcile("c", { draft: "abc" }), { kind: "keep-local", text: "abcd" });
    });

    it("accepts the host draft when nothing was typed while disconnected", () => {
      const draft = createLocalDraft();
      draft.edited("c", "abc");
      draft.connectionLost();
      assert.deepEqual(draft.reconcile("c", { draft: "abc" }), { kind: "accept-server" });
    });

    it("accepts the host draft when the local text already equals it", () => {
      const draft = createLocalDraft();
      draft.connectionLost();
      draft.edited("c", "same");
      assert.deepEqual(draft.reconcile("c", { draft: "same" }), { kind: "accept-server" });
    });

    it("accepts the host draft for a different root", () => {
      const draft = createLocalDraft();
      draft.connectionLost();
      draft.edited("c", "local text");
      assert.deepEqual(draft.reconcile("d", { draft: "host text" }), { kind: "accept-server" });
    });

    it("keeps a locally cleared composer over a stale host draft", () => {
      const draft = createLocalDraft();
      draft.connectionLost();
      draft.edited("c", "");
      assert.deepEqual(draft.reconcile("c", { draft: "stale" }), { kind: "keep-local", text: "" });
    });

    it("only the first reconcile sees the local text; the next resume starts clean", () => {
      const draft = createLocalDraft();
      draft.connectionLost();
      draft.edited("c", "abcd");
      assert.equal(draft.reconcile("c", { draft: "abc" }).kind, "keep-local");
      assert.equal(draft.reconcile("c", { draft: "abc" }).kind, "accept-server");
    });

    it("a fresh document (a reload) has no local text to keep", () => {
      const draft = createLocalDraft();
      assert.deepEqual(draft.reconcile("c", { draft: "host text" }), { kind: "accept-server" });
    });

    it("a restored connection shares edits again", () => {
      const draft = createLocalDraft();
      draft.connectionLost();
      draft.edited("c", "buffered");
      draft.connectionRestored();
      draft.edited("c", "sent to the host");
      // Neither the old buffer nor the post-restore edit is unshared.
      assert.deepEqual(draft.reconcile("c", { draft: "host" }), { kind: "accept-server" });
    });

    it("a gap buffer no resume reconcile consumed never outranks a later episode's host draft", () => {
      // WR-14: the resume was fresh (or presented another surface), so no
      // tab/restore ever arrived for this root. A later resync's reconcile
      // must accept the host draft instead of resurrecting stale offline text.
      const draft = createLocalDraft();
      draft.connectionLost();
      draft.edited("c", "stale offline text");
      draft.connectionRestored();
      draft.settleEpisode();
      assert.deepEqual(draft.reconcile("c", { draft: "host draft" }), { kind: "accept-server" });
    });

    it("clear() forgets every root's local text", () => {
      const draft = createLocalDraft();
      draft.connectionLost();
      draft.edited("c", "abcd");
      draft.clear();
      assert.deepEqual(draft.reconcile("c", { draft: "abc" }), { kind: "accept-server" });
    });
  });

  describe("createRevisionTracker", () => {
    it("drops a revision the root already installed", () => {
      const tracker = createRevisionTracker();
      tracker.installed("c", 5);
      assert.equal(tracker.classify("c", 5), "drop");
      assert.equal(tracker.classify("c", 4), "drop");
    });

    it("applies exactly the next revision and advances the base", () => {
      const tracker = createRevisionTracker();
      tracker.installed("c", 5);
      assert.equal(tracker.classify("c", 6), "apply");
      assert.equal(tracker.classify("c", 6), "drop");
      assert.equal(tracker.classify("c", 7), "apply");
    });

    it("reports a gap past the next revision and never advances the base", () => {
      const tracker = createRevisionTracker();
      tracker.installed("c", 5);
      assert.equal(tracker.classify("c", 8), "gap");
      assert.equal(tracker.classify("c", 6), "apply", "the base did not move on the gap");
    });

    it("reports a gap for a root with no installed base", () => {
      const tracker = createRevisionTracker();
      assert.equal(tracker.classify("x", 1), "gap");
    });

    it("a new base resets the root's revision", () => {
      const tracker = createRevisionTracker();
      tracker.installed("c", 5);
      tracker.installed("c", 9);
      assert.equal(tracker.classify("c", 9), "drop");
      assert.equal(tracker.classify("c", 10), "apply");
    });

    it("forget() makes the root unknown again", () => {
      const tracker = createRevisionTracker();
      tracker.installed("c", 5);
      tracker.forget("c");
      assert.equal(tracker.classify("c", 6), "gap");
    });

    it("keeps each root's base independent", () => {
      const tracker = createRevisionTracker();
      tracker.installed("c", 2);
      tracker.installed("d", 7);
      assert.equal(tracker.classify("d", 8), "apply");
      assert.equal(tracker.classify("c", 3), "apply");
    });
  });
});
