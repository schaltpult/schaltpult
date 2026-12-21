// queue-steer stage 2 (§4/§6.1/§10): strict wire mode for chat/send and the
// includeNext flag for chat/queue-clear, plus the stored acceptance mode.

import assert from "node:assert/strict";
import { validatePanelIntent, type PanelHostState } from "../src/wire/intentValidator.js";
import { createSubmissionAcceptance } from "../src/application/submissionAcceptance.js";
import { noopLog } from "../src/util/log.js";

const STATE = {
  view: "show-chat",
  chatId: "c1",
  live: true,
} as unknown as PanelHostState;

describe("send-now wire validation (queue-steer §10)", () => {
  it("accepts queue and send-now modes and defaults to queue when absent", () => {
    for (const mode of ["queue", "send-now"] as const) {
      const verdict = validatePanelIntent({ command: "chat/send", chatId: "c1", text: "hi", mode }, STATE);
      assert.equal(verdict.accepted, true, `${mode} accepted`);
      if (verdict.accepted) assert.equal((verdict.intent as { mode?: string }).mode, mode);
    }
    const plain = validatePanelIntent({ command: "chat/send", chatId: "c1", text: "hi" }, STATE);
    assert.equal(plain.accepted, true);
    if (plain.accepted) assert.equal("mode" in plain.intent, false, "absent stays default queue");
  });

  it("refuses any other mode value as a malformed intent", () => {
    for (const mode of ["steer", "queue ", "", 2, true, null, ["send-now"]] as unknown[]) {
      const verdict = validatePanelIntent({ command: "chat/send", chatId: "c1", text: "hi", mode }, STATE);
      assert.equal(verdict.accepted, false, `${JSON.stringify(mode)} refused`);
      if (!verdict.accepted) assert.equal(verdict.reason, "invalid submission mode");
    }
  });

  it("validates chat/queue-clear includeNext strictly", () => {
    const withTrue = validatePanelIntent({ command: "chat/queue-clear", chatId: "c1", includeNext: true }, STATE);
    assert.equal(withTrue.accepted, true);
    if (withTrue.accepted) assert.equal((withTrue.intent as { includeNext?: boolean }).includeNext, true);
    const plain = validatePanelIntent({ command: "chat/queue-clear", chatId: "c1" }, STATE);
    assert.equal(plain.accepted, true);
    if (plain.accepted) assert.equal("includeNext" in plain.intent, false);
    for (const bad of ["true", 1, false, null, {}] as unknown[]) {
      const verdict = validatePanelIntent({ command: "chat/queue-clear", chatId: "c1", includeNext: bad }, STATE);
      assert.equal(verdict.accepted, false, `${JSON.stringify(bad)} refused`);
      if (!verdict.accepted) assert.equal(verdict.reason, "invalid includeNext");
    }
  });

  it("stores the mode on the acceptance record and refuses malformed modes", () => {
    const acceptance = createSubmissionAcceptance({ busy: () => false, log: noopLog });
    const identity = { runtimeId: "rt", projectId: "p", chatId: "c", tabId: "t" };
    const queued = acceptance.accept({
      identity,
      actionId: "a-queue",
      text: "one",
      draftRevision: 1,
      mode: "queue",
    });
    assert.equal(queued.status, "accepted");
    if (queued.status === "accepted") assert.equal(queued.record.mode, "queue");
    const sendNow = acceptance.accept({
      identity,
      actionId: "a-now",
      text: "two",
      draftRevision: 1,
      mode: "send-now",
    });
    assert.equal(sendNow.status, "accepted");
    if (sendNow.status === "accepted") assert.equal(sendNow.record.mode, "send-now");

    const replay = acceptance.accept({
      identity,
      actionId: "a-now",
      text: "two",
      draftRevision: 1,
      mode: "send-now",
    });
    assert.equal(replay.status, "replayed");
    const conflict = acceptance.accept({
      identity,
      actionId: "a-now",
      text: "two",
      draftRevision: 1,
      mode: "queue",
    });
    assert.equal(conflict.status, "refused");
    if (conflict.status === "refused") assert.equal(conflict.reason, "action-conflict");

    const malformed = acceptance.accept({
      identity,
      actionId: "a-bad",
      text: "three",
      draftRevision: 1,
      mode: "steer" as never,
    });
    assert.equal(malformed.status, "refused");
    if (malformed.status === "refused") assert.equal(malformed.reason, "malformed-mode");
  });
});
