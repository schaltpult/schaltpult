// The palette Set Agent Mode/Model picker routes through the SAME
// selectSessionOption state machine as the in-pane picker: it clears the old
// failure, names the advertised option live, posts the rollback frame and
// raises the field-scoped failure.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { flushTwice, loadHostPanel, startChatted, waitUntil } from "./support/panelHostHarness.js";
import { optionFailureKey } from "../src/messages/optionFailures.js";

const MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "m1",
  options: [{ value: "m1", name: "One" }, { value: "m2", name: "Two" }],
};

function agentOptions(rejectSet: boolean) {
  return {
    newSession: () => ({ sessionId: "s1", configOptions: [MODEL_OPTION] }) as never,
    setConfigOption: () => {
      if (rejectSet) throw new RequestError(-32603, "refused by agent");
      return { configOptions: [MODEL_OPTION] } as never;
    },
  };
}

describe("palette option picker shares selectSessionOption", () => {
  it("a rejected palette pick posts option-error with the advertised name and raises the field failure", async () => {
    const h = loadHostPanel(() => agentOptions(true), undefined, {
      pickResult: { label: "Two", value: "m2" },
    });
    try {
      const chatId = await startChatted(h);
      await waitUntil(() => h.registry.get(chatId)!.chat.sessionOptions()?.source === "configOptions" ? true : undefined);
      const before = h.posts.length;

      await h.panel.commands.setAgentModel();
      await flushTwice();

      const frames = h.posts.slice(before);
      const error = frames.find((p) => p.t === "option-error") as
        | { t: string; chatId: string; optionName: string; reason: string }
        | undefined;
      assert.ok(error, "the rollback frame is posted");
      assert.equal(error!.chatId, chatId);
      assert.equal(error!.optionName, "Model", "the advertised option name, not the picker's cached copy");
      assert.equal(typeof error!.reason, "string");

      const raised = h.panel.messages.get(optionFailureKey(chatId));
      assert.ok(raised, "the field failure is raised through the shared center");
      assert.equal(raised!.code, "option.rejected");
      assert.deepEqual(raised!.scope, { kind: "field", chatId, field: "option:model" });
      assert.match(raised!.text, /^Couldn't set Model: /);
    } finally {
      await Promise.all(h.registry.all().map((entry) => entry.chat.dispose()));
      h.dispose();
    }
  });

  it("a successful palette pick sets the chosen value through the same path", async () => {
    const h = loadHostPanel(() => agentOptions(false), undefined, {
      pickResult: { label: "Two", value: "m2" },
    });
    try {
      const chatId = await startChatted(h);
      await waitUntil(() => h.registry.get(chatId)!.chat.sessionOptions()?.source === "configOptions" ? true : undefined);
      const before = h.posts.length;

      await h.panel.commands.setAgentModel();
      await flushTwice();

      const mock = h.toolsFor(chatId).mock;
      assert.equal(mock.received.setConfigOption.length, 1);
      assert.equal((mock.received.setConfigOption[0] as { configId?: string }).configId, "model");
      assert.equal((mock.received.setConfigOption[0] as { value?: string }).value, "m2");
      const frames = h.posts.slice(before);
      assert.equal(frames.some((p) => p.t === "option-error"), false, "no rollback frame");
      assert.equal(h.panel.messages.get(optionFailureKey(chatId)), undefined);
    } finally {
      await Promise.all(h.registry.all().map((entry) => entry.chat.dispose()));
      h.dispose();
    }
  });
});
