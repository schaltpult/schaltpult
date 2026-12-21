// CHAT-09 / CON-06: pure lifecycle machine — auth transitions and
// invalid-source no-ops.

import assert from "node:assert";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { isAuthIntent } from "../src/util/errors.js";
import { lifecycleEvent, type LifecycleState } from "../src/connection/lifecycle.js";

const classifiers = { isAuthIntent: () => false };

function at(phase: LifecycleState["phase"]): LifecycleState {
  return { phase };
}

describe("lifecycleEvent auth transitions", () => {
  it("authInitiated moves auth-required or error → authenticating; other sources no-op", () => {
    assert.deepStrictEqual(
      lifecycleEvent(at("auth-required"), { type: "authInitiated" }, classifiers),
      at("authenticating"),
    );
    // REVIEW CR-01: after a failed method the chat is in `error`; a re-issued
    // explicit authenticate must be able to revive it.
    assert.deepStrictEqual(
      lifecycleEvent(at("error"), { type: "authInitiated" }, classifiers),
      at("authenticating"),
    );
    for (const phase of ["initial", "connecting", "ready", "crashed", "closed"] as const) {
      assert.deepStrictEqual(
        lifecycleEvent(at(phase), { type: "authInitiated" }, classifiers),
        at(phase),
        `authInitiated from ${phase} must no-op`,
      );
    }
  });

  it("a failed sign-in can be retried: error → authInitiated → authSucceeded → ready", () => {
    let s = lifecycleEvent(at("error"), { type: "authInitiated" }, classifiers);
    assert.deepStrictEqual(s, at("authenticating"));
    s = lifecycleEvent(s, { type: "authSucceeded", freshConnection: false }, classifiers);
    assert.deepStrictEqual(s, at("ready"), "the retried sign-in revives the chat");
  });

  it("authSucceeded: freshConnection → connecting (terminal), same connection → ready (agent)", () => {
    assert.deepStrictEqual(
      lifecycleEvent(at("authenticating"), { type: "authSucceeded", freshConnection: true }, classifiers),
      at("connecting"),
    );
    assert.deepStrictEqual(
      lifecycleEvent(at("authenticating"), { type: "authSucceeded", freshConnection: false }, classifiers),
      at("ready"),
    );
    // invalid sources no-op
    for (const phase of ["initial", "connecting", "ready", "auth-required", "error", "crashed", "closed"] as const) {
      assert.deepStrictEqual(
        lifecycleEvent(at(phase), { type: "authSucceeded", freshConnection: true }, classifiers),
        at(phase),
      );
    }
  });

  it("authFailed from authenticating or auth-required → error; other sources no-op", () => {
    assert.deepStrictEqual(lifecycleEvent(at("authenticating"), { type: "authFailed" }, classifiers), at("error"));
    assert.deepStrictEqual(lifecycleEvent(at("auth-required"), { type: "authFailed" }, classifiers), at("error"));
    for (const phase of ["initial", "connecting", "ready", "error", "crashed", "closed"] as const) {
      assert.deepStrictEqual(lifecycleEvent(at(phase), { type: "authFailed" }, classifiers), at(phase));
    }
  });

  it("auth flow chains: errorRaised(auth) → authInitiated → authSucceeded(fresh) → connectionEstablished", () => {
    const authClassifiers = { isAuthIntent: () => true };
    let s: LifecycleState = at("connecting");
    s = lifecycleEvent(s, { type: "connectionEstablished" }, classifiers);
    assert.deepStrictEqual(s, at("ready"));
    s = lifecycleEvent(s, { type: "errorRaised", error: new Error("x") }, authClassifiers);
    assert.deepStrictEqual(s, at("auth-required"));
    s = lifecycleEvent(s, { type: "authInitiated" }, classifiers);
    assert.deepStrictEqual(s, at("authenticating"));
    s = lifecycleEvent(s, { type: "authSucceeded", freshConnection: true }, classifiers);
    assert.deepStrictEqual(s, at("connecting"));
    s = lifecycleEvent(s, { type: "connectionEstablished" }, classifiers);
    assert.deepStrictEqual(s, at("ready"));
  });

  it("isAuthIntent classifier still governs errorRaised into auth-required", () => {
    assert.deepStrictEqual(
      lifecycleEvent(at("ready"), { type: "errorRaised", error: new Error("e") }, { isAuthIntent: () => true }),
      at("auth-required"),
    );
    assert.deepStrictEqual(
      lifecycleEvent(at("ready"), { type: "errorRaised", error: new Error("e") }, classifiers),
      at("error"),
    );
  });

  it("the broad isAuthIntent classifier maps message-shaped auth errors to auth-required", () => {
    const broad = { isAuthIntent: isAuthIntent };
    for (const phase of ["connecting", "ready"] as const) {
      for (const error of [
        new RequestError(-32001, "Please log in to continue"),
        new RequestError(-32001, "invalid credentials"),
        new RequestError(-32000, "Authentication required"),
      ]) {
        assert.deepStrictEqual(
          lifecycleEvent(at(phase), { type: "errorRaised", error }, broad),
          at("auth-required"),
          `${phase} + ${String(error)}`,
        );
      }
    }
  });

  it("cancellation and session-gone never classify as auth-required through the broad classifier", () => {
    const broad = { isAuthIntent: isAuthIntent };
    for (const error of [
      new RequestError(-32800, "Authentication cancelled by the user"),
      new RequestError(-32002, "credential resource not found"),
    ]) {
      assert.deepStrictEqual(
        lifecycleEvent(at("ready"), { type: "errorRaised", error }, broad),
        at("error"),
        String(error),
      );
    }
  });
});
