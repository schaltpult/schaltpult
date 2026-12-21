// Extracted from ./resumeToken.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 49-05: the only module that touches resume storage. It holds opaque resume
// tokens and pending action ids — never draft text, form values or titles
// (D-01/D-12, UI-SPEC §17).

import assert from "node:assert/strict";
import { PENDING_ACTIONS_KEY, RESUME_KEY, forgetPendingAction, mintActionId, pendingActions, rememberPendingAction, type StorageLike } from "../src/webapp/resumeToken.js";

const TOKEN = "A".repeat(22);

const throwing = (): StorageLike => ({
  getItem: () => {
    throw new Error("denied");
  },
  setItem: () => {
    throw new Error("denied");
  },
  removeItem: () => {
    throw new Error("denied");
  },
});

describe("49-05 resume tokens — text-free per-project storage", () => {
  it("pins the two storage keys", () => {
    assert.equal(RESUME_KEY, "schaltpult.resume");
    assert.equal(PENDING_ACTIONS_KEY, "schaltpult.pendingActions");
  });
});

describe("49-05 pending action ids — text-free per-project storage", () => {

  it("treats any storage exception as absent and never throws", () => {
    const storage = throwing();
    assert.doesNotThrow(() => rememberPendingAction(storage, { projectId: "p1", chatId: "c1", actionId: "a1" }));
    assert.doesNotThrow(() => forgetPendingAction(storage, "a1"));
    assert.deepEqual(pendingActions(storage, "p1"), []);
  });
});

describe("49-05 mintActionId", () => {

  it("accepts an injected random source", () => {
    assert.equal(mintActionId(() => "fixed-id"), "fixed-id");
  });
});
