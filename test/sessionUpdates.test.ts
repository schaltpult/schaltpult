// Focused tests for the shared permission-request and usage-update fixtures.

import assert from "node:assert/strict";
import {
  chunk,
  cursor,
  idle,
  image,
  legacyModesPayload,
  legacyModesView,
  optionsViewConfigs,
  permissionRequest,
  running,
  toolCallUpdate,
  usageUpdate,
} from "./support/sessionUpdates.js";
import { PNG_1X1_B64 } from "./support/png.js";

describe("support/sessionUpdates", () => {
  it("permissionRequest builds allow/deny defaults and merges toolCall overrides", () => {
    assert.deepEqual(permissionRequest("child-1"), {
      sessionId: "child-1",
      toolCall: { toolCallId: "t1", title: "Sandbox" },
      options: [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
        { optionId: "deny", name: "Deny", kind: "reject_once" },
      ],
    });
    const custom = permissionRequest("child-2", {
      toolCall: { toolCallId: "t9", title: "Child tool", kind: "execute", status: "pending" },
    });
    assert.equal(custom.sessionId, "child-2");
    assert.equal(custom.toolCall.toolCallId, "t9");
    assert.equal(custom.toolCall.title, "Child tool");
    assert.equal(custom.options.length, 2);
    const merged = permissionRequest("c", { toolCall: { toolCallId: "t2" } });
    assert.equal(merged.toolCall.title, "Sandbox", "partial toolCall keeps the default title");
  });

  it("usageUpdate carries size 200 and omits cost unless provided", () => {
    assert.deepEqual(usageUpdate(42), { sessionUpdate: "usage_update", used: 42, size: 200 });
    assert.deepEqual(usageUpdate(7, { amount: 0.3, currency: "USD" }), {
      sessionUpdate: "usage_update", used: 7, size: 200, cost: { amount: 0.3, currency: "USD" },
    });
    assert.deepEqual(usageUpdate(1, undefined, 999), { sessionUpdate: "usage_update", used: 1, size: 999 });
  });

  it("cursor/chunk/image/idle/running build the shared session updates", () => {
    const messageCursor = cursor("c1", "user_message", "m1", "before");
    assert.deepEqual(messageCursor, {
      sessionUpdate: "cursor_update",
      cursorId: "c1",
      capabilities: { fork: {} },
      anchor: { type: "user_message", position: "before", messageId: "m1" },
    });
    const toolCursor = cursor("t1", "tool_call", "call-1", "after", { capabilities: undefined, extra: { note: 1 } });
    assert.deepEqual(toolCursor.anchor, { type: "tool_call", position: "after", toolCallId: "call-1" });
    assert.equal(toolCursor.capabilities, undefined, "an explicit undefined capability is kept");
    assert.equal(toolCursor.note, 1);
    assert.deepEqual(chunk("user", "m2", "hello"), {
      sessionUpdate: "user_message_chunk", messageId: "m2", content: { type: "text", text: "hello" },
    });
    assert.deepEqual(image("agent", "m3"), {
      sessionUpdate: "agent_message_chunk",
      messageId: "m3",
      content: { type: "image", data: PNG_1X1_B64, mimeType: "image/png" },
    });
    assert.deepEqual(idle("end_turn"), { sessionUpdate: "state_update", state: "idle", stopReason: "end_turn" });
    assert.deepEqual(running, { sessionUpdate: "state_update", state: "running" });
    assert.equal(toolCallUpdate("call-2").sessionUpdate, "tool_call");
  });

  it("legacyModesPayload/legacyModesView/optionsViewConfigs share the options shapes", () => {
    assert.deepEqual(legacyModesPayload(), {
      modes: {
        currentModeId: "m1",
        availableModes: [{ id: "m1", name: "Plan" }, { id: "m2", name: "Code" }],
      },
    });
    assert.equal(legacyModesPayload("m2").modes.currentModeId, "m2");
    assert.deepEqual(legacyModesView(), {
      source: "modes",
      currentId: "m1",
      available: [{ id: "m1", name: "Plan" }, { id: "m2", name: "Code" }],
    });
    const m2 = legacyModesView("m2");
    assert.equal(m2.source === "modes" ? m2.currentId : undefined, "m2");
    const configOptions = { source: "configOptions" as const, options: [] };
    assert.equal(optionsViewConfigs(configOptions), configOptions);
    assert.equal(optionsViewConfigs(legacyModesView()), undefined);
    assert.equal(optionsViewConfigs(undefined), undefined);
  });
});
