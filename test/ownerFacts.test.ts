// S09-F12: the shared live-owner / ready-established predicates and their
// explicit conjunct options.

import assert from "node:assert/strict";
import {
  boundOwner,
  connectedOwner,
  connectionAlive,
  liveOwner,
  readyEstablished,
  readyOwner,
  type CurrentOwnerRuntime,
  type OwnerRuntime,
} from "../src/chat/ownerFacts.js";
import type { GenerationOwner } from "../src/chat/chatTypes.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import { provisionalBinding, type SessionBinding } from "../src/connection/sessionBinding.js";

function makeOwner(over: Partial<{
  peerAborted: boolean;
  cancelAborted: boolean;
  connection: boolean;
  sessionId: string | undefined;
}> = {}): GenerationOwner {
  const peerSignal = new AbortController();
  const cancel = new AbortController();
  if (over.peerAborted === true) peerSignal.abort();
  if (over.cancelAborted === true) cancel.abort();
  const owner: Partial<GenerationOwner> = {
    identity: { chatId: "c", generation: 1 },
    cancellation: cancel,
    retired: false,
    ...(over.connection === false ? {} : {
      connection: {
        peer: { signal: peerSignal.signal } as never,
        close: () => {},
      },
    }),
    ...(over.sessionId !== undefined ? { sessionId: over.sessionId } : {}),
  };
  return owner as GenerationOwner;
}

function runtime(over: {
  owned?: boolean;
  disposed?: boolean;
  lifecycle?: LifecycleState;
  binding?: SessionBinding;
  current?: GenerationOwner | undefined;
} = {}): CurrentOwnerRuntime {
  return {
    owns: () => over.owned ?? true,
    isDisposed: () => over.disposed ?? false,
    lifecycle: () => over.lifecycle ?? { phase: "ready" },
    binding: () => over.binding ?? { state: "established", sessionId: "s1", intent: { kind: "first-send" } },
    current: () => over.current,
  };
}

const established: SessionBinding = { state: "established", sessionId: "s1", intent: { kind: "first-send" } };

describe("owner facts predicates (S09-F12)", () => {
  it("liveOwner: owned and not disposed", () => {
    const owner = makeOwner({ sessionId: "s1" });
    assert.equal(liveOwner(runtime(), owner), true);
    assert.equal(liveOwner(runtime({ owned: false }), owner), false);
    assert.equal(liveOwner(runtime({ disposed: true }), owner), false);
    assert.equal(liveOwner(runtime(), undefined), false);
  });

  it("connectedOwner / boundOwner: connection then session id", () => {
    const owner = makeOwner({ sessionId: "s1" });
    assert.equal(connectedOwner(runtime(), owner), true);
    assert.equal(boundOwner(runtime(), owner), true);
    assert.equal(boundOwner(runtime(), makeOwner()), false, "no session id");
    assert.equal(connectedOwner(runtime(), makeOwner({ connection: false })), false);
    assert.equal(boundOwner(runtime(), makeOwner({ connection: false, sessionId: "s1" })), false);
  });

  it("boundOwner: alive is explicit and checks both abort signals", () => {
    const owner = makeOwner({ sessionId: "s1" });
    const peerAborted = makeOwner({ sessionId: "s1", peerAborted: true });
    const cancelAborted = makeOwner({ sessionId: "s1", cancelAborted: true });
    assert.equal(boundOwner(runtime(), peerAborted), true, "alive is off unless requested");
    assert.equal(boundOwner(runtime(), peerAborted, { alive: true }), false);
    assert.equal(boundOwner(runtime(), cancelAborted, { alive: true }), false);
    assert.equal(connectionAlive(owner), true);
    assert.equal(connectionAlive(peerAborted), false);
    assert.equal(connectionAlive(cancelAborted), false);
  });

  it("readyEstablished: live + bound + alive + ready + established by default", () => {
    const owner = makeOwner({ sessionId: "s1" });
    assert.equal(readyEstablished(runtime(), owner), true);
    assert.equal(readyEstablished(runtime({ owned: false }), owner), false);
    assert.equal(readyEstablished(runtime({ disposed: true }), owner), false);
    assert.equal(readyEstablished(runtime({ lifecycle: { phase: "connecting" } }), owner), false);
    assert.equal(readyEstablished(runtime({ binding: provisionalBinding() }), owner), false);
    assert.equal(readyEstablished(runtime(), makeOwner()), false, "bound by default");
    assert.equal(readyEstablished(runtime(), makeOwner({ sessionId: "s1", peerAborted: true })), false, "alive by default");
  });

  it("readyEstablished: each omitted conjunct is an explicit option", () => {
    const owner = makeOwner({ sessionId: "s1" });
    const aborted = makeOwner({ sessionId: "s1", peerAborted: true });
    assert.equal(
      readyEstablished(runtime({ lifecycle: { phase: "auth-required" } }), owner, { lifecycleReady: false }),
      true,
    );
    assert.equal(
      readyEstablished(runtime({ binding: { state: "opening-existing", sessionId: "s1", intent: { kind: "first-send" } } }), owner, { established: false }),
      true,
    );
    assert.equal(readyEstablished(runtime(), aborted, { connectionAlive: false }), true);
    assert.equal(
      readyEstablished(runtime({ lifecycle: { phase: "connecting" }, binding: provisionalBinding() }), makeOwner({ connection: false }), { bound: false }),
      false,
      "lifecycle and binding still apply when bound is false",
    );
    assert.equal(
      readyEstablished(runtime({ lifecycle: { phase: "ready" }, binding: { state: "established", sessionId: "s1", intent: { kind: "first-send" } } }), makeOwner({ connection: false }), { bound: false }),
      true,
      "bound false ignores connection and session id",
    );
  });

  it("readyOwner: only the current owner when it satisfies the predicate", () => {
    const owner = makeOwner({ sessionId: "s1" });
    assert.equal(readyOwner(runtime({ current: owner }), {}), owner);
    assert.equal(readyOwner(runtime({ current: owner, lifecycle: { phase: "connecting" } })), undefined);
    assert.equal(readyOwner(runtime({ current: undefined })), undefined);
    const disconnected = makeOwner({ connection: false });
    assert.equal(readyOwner(runtime({ current: disconnected }), { bound: false }), disconnected, "bound false still needs only liveOwner");
    assert.equal(readyOwner(runtime({ current: disconnected, owned: false }), { bound: false }), undefined);
  });
});
