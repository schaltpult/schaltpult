// 52-02 Task 1 (HEALTH-02): one pure projector maps every session-binding
// outcome to exactly one recovery kind. Auth-required is the shipped sign-in
// card's state and never a recovery kind; a non-failed-open binding is the
// explicit absent state ("none").

import assert from "node:assert/strict";
import type { BindingIntent, SessionBinding } from "../src/connection/sessionBinding.js";
import { provisionalBinding } from "../src/connection/sessionBinding.js";
import { recoveryGate, recoveryKindOf } from "../src/host/recoveryProjection.js";
import type { RecoveryKind } from "../src/wire/protocol.js";

const intents: readonly BindingIntent[] = [
  { kind: "first-send" },
  { kind: "historical-open", mode: "load" },
  { kind: "reconnect-restore" },
];

const failedOpen = (reason: "unsupported" | "gone" | "error" | "cancelled", intent: BindingIntent): SessionBinding =>
  ({ state: "failed-open", reason, intent, sessionId: "s1" });

describe("recovery projection (52-02, HEALTH-02)", () => {
  it("maps the full binding×reason×intent matrix to exactly one kind", () => {
    const cases: Array<[string, SessionBinding | undefined, RecoveryKind]> = [
      ["undefined binding", undefined, "none"],
      ["provisional", provisionalBinding(), "none"],
      ["established", { state: "established", sessionId: "s1", intent: { kind: "first-send" } }, "none"],
      ["opening-existing", { state: "opening-existing", sessionId: "s1", intent: { kind: "historical-open", mode: "resume" } }, "none"],
      [
        "restoration-required",
        { state: "restoration-required", sessionId: "s1", intent: { kind: "historical-open", mode: "load" }, transcript: "replace" },
        "none",
      ],
      ["auth-required (no session id)", { state: "auth-required", intent: { kind: "historical-open", mode: "load" } }, "none"],
      ["auth-required (retained session id)", { state: "auth-required", sessionId: "s1", intent: { kind: "first-send" } }, "none"],
    ];
    for (const intent of intents) {
      cases.push(["failed-open unsupported", failedOpen("unsupported", intent), "unsupported"]);
      cases.push(["failed-open gone", failedOpen("gone", intent), "gone"]);
      const failed = intent.kind === "reconnect-restore" ? "restore-failed" : "open-failed";
      cases.push(["failed-open error", failedOpen("error", intent), failed]);
      cases.push(["failed-open cancelled", failedOpen("cancelled", intent), failed]);
    }
    for (const [label, binding, expected] of cases) {
      assert.equal(recoveryKindOf(binding), expected, label);
    }
  });

  it("offers retry only for open-failed/restore-failed and a new session for every non-none kind", () => {
    assert.equal(recoveryGate(undefined, "c1"), undefined);
    assert.equal(recoveryGate(provisionalBinding(), "c1"), undefined);
    assert.equal(recoveryGate({ state: "auth-required", intent: { kind: "first-send" } }, "c1"), undefined);

    const gateOf = (binding: SessionBinding) => recoveryGate(binding, "c1");
    assert.deepEqual(gateOf(failedOpen("unsupported", { kind: "first-send" })), {
      chatId: "c1",
      retryable: false,
      offersNewSession: true,
    });
    assert.deepEqual(gateOf(failedOpen("gone", { kind: "reconnect-restore" })), {
      chatId: "c1",
      retryable: false,
      offersNewSession: true,
    });
    assert.deepEqual(gateOf(failedOpen("error", { kind: "first-send" })), {
      chatId: "c1",
      retryable: true,
      offersNewSession: true,
    });
    assert.deepEqual(gateOf(failedOpen("cancelled", { kind: "reconnect-restore" })), {
      chatId: "c1",
      retryable: true,
      offersNewSession: true,
    });
  });
});
