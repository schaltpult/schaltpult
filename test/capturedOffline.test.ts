// 54-11 (FILE-05/FILE-06): the shell's local backstop for a captured command
// that cannot reach an open socket. Pure rows only — no DOM, no socket.
import assert from "node:assert/strict";
import { capturedOfflineFrame } from "../src/client/capturedOffline.js";

const keys = (value: Record<string, unknown>): string[] => Object.keys(value).sort();

describe("captured offline backstop (54-11)", () => {
  it("maps a dropped raw captured/body to a bounded unavailable refusal", () => {
    const frame = capturedOfflineFrame(
      { command: "captured/body", chatId: "c1", toolCallId: "t1", field: "output", tabId: "tab" },
      "p1",
    );
    assert.deepEqual(frame, {
      t: "captured/refused",
      projectId: "p1",
      chatId: "c1",
      toolCallId: "t1",
      kind: "raw",
      reason: "unavailable",
      field: "output",
    });
    assert.deepEqual(keys(frame as Record<string, unknown>),
      ["chatId", "field", "kind", "projectId", "reason", "t", "toolCallId"]);
  });

  it("maps a dropped diff captured/body to a bounded unavailable refusal", () => {
    const frame = capturedOfflineFrame(
      { command: "captured/body", chatId: "c1", toolCallId: "t1", diffIndex: 2 },
      "p1",
    );
    assert.deepEqual(frame, {
      t: "captured/refused",
      projectId: "p1",
      chatId: "c1",
      toolCallId: "t1",
      kind: "diff",
      reason: "unavailable",
      diffIndex: 2,
    });
  });

  it("maps captured/copy and captured/resolve the same way without their token", () => {
    const copy = capturedOfflineFrame(
      { command: "captured/copy", chatId: "c1", toolCallId: "t1", field: "input", token: "opaque" },
      "p1",
    );
    assert.equal(copy?.kind, "raw");
    assert.equal(copy?.field, "input");
    assert.equal("token" in (copy as Record<string, unknown>), false, "no token is copied");
    const resolve = capturedOfflineFrame(
      { command: "captured/resolve", chatId: "c1", toolCallId: "t1", diffIndex: 0, token: "opaque" },
      "p1",
    );
    assert.equal(resolve?.kind, "diff");
    assert.equal(resolve?.diffIndex, 0);
    assert.equal("token" in (resolve as Record<string, unknown>), false);
  });

  it("normalizes any non-output field to input", () => {
    for (const field of [undefined, "", "other", 7]) {
      const frame = capturedOfflineFrame(
        { command: "captured/body", chatId: "c1", toolCallId: "t1", field },
        "p1",
      );
      assert.equal(frame?.field, "input", `field ${String(field)}`);
    }
  });

  it("maps a dropped captured/copy-result to a failed copy outcome", () => {
    const frame = capturedOfflineFrame(
      { command: "captured/copy-result", chatId: "c1", toolCallId: "t1", field: "output", outcome: "copied" },
      "p1",
    );
    assert.deepEqual(frame, {
      t: "captured/copy-outcome",
      chatId: "c1",
      toolCallId: "t1",
      field: "output",
      outcome: "failed",
    });
    assert.deepEqual(keys(frame as Record<string, unknown>), ["chatId", "field", "outcome", "t", "toolCallId"]);
  });

  it("copies only named frame keys from a hostile command", () => {
    const hostile = "<script>alert(1)</script>";
    const frame = capturedOfflineFrame(
      {
        command: "captured/body",
        chatId: hostile,
        toolCallId: "t1",
        diffIndex: 0,
        token: "tok",
        text: "body",
        path: "/etc/passwd",
        oldText: "old",
        newText: "new",
        tabId: "tab",
      },
      "p1",
    );
    assert.deepEqual(frame, {
      t: "captured/refused",
      projectId: "p1",
      chatId: hostile,
      toolCallId: "t1",
      kind: "diff",
      reason: "unavailable",
      diffIndex: 0,
    });
    assert.deepEqual(keys(frame as Record<string, unknown>),
      ["chatId", "diffIndex", "kind", "projectId", "reason", "t", "toolCallId"]);
  });

  it("returns null for a command the shell does not answer locally", () => {
    assert.equal(capturedOfflineFrame({ command: "chat/send", chatId: "c1", toolCallId: "t1" }, "p1"), null);
    assert.equal(capturedOfflineFrame({ command: "captured/answer", chatId: "c1", toolCallId: "t1" }, "p1"), null);
  });

  it("returns null without non-empty string chatId and toolCallId", () => {
    const base = { command: "captured/body", field: "input" };
    assert.equal(capturedOfflineFrame({ ...base }, "p1"), null, "no ids");
    assert.equal(capturedOfflineFrame({ ...base, chatId: "", toolCallId: "t1" }, "p1"), null, "empty chatId");
    assert.equal(capturedOfflineFrame({ ...base, chatId: "c1", toolCallId: "" }, "p1"), null, "empty toolCallId");
    assert.equal(capturedOfflineFrame({ ...base, chatId: 3, toolCallId: "t1" }, "p1"), null, "non-string chatId");
    assert.equal(capturedOfflineFrame({ ...base, chatId: "c1", toolCallId: null }, "p1"), null, "non-string toolCallId");
  });
});
