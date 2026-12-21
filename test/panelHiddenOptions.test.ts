// Native panel host: hiddenOptions filters the options frame (captured and
// cached prefill), re-pushes on an agents-config change without reconnecting,
// and refuses a forged select on a hidden id.

import assert from "node:assert/strict";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { flushTwice, loadHostPanel, startChat, startChatted, waitFor } from "./support/panelHostHarness.js";

const MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "m1",
  options: [{ value: "m1", name: "One" }, { value: "m2", name: "Two" }],
};
const THOUGHT_OPTION = {
  id: "thought", name: "Thought", category: "thought_level", type: "select" as const, currentValue: "on",
  options: [{ value: "on", name: "On" }, { value: "off", name: "Off" }],
};
const CACHED: SessionOptionsView = {
  source: "configOptions",
  options: [
    { id: "model", name: "Model", category: "model", currentValue: "m1", values: [{ value: "m1", label: "One" }, { value: "m2", label: "Two" }] },
    { id: "thought", name: "Thought", category: "thought_level", currentValue: "on", values: [{ value: "on", label: "On" }, { value: "off", label: "Off" }] },
  ],
};

function catalogWith(hiddenOptions?: string[]): CatalogEntry[] {
  return [{
    name: "demo-agent",
    agentDefinition: { command: "mock", ...(hiddenOptions === undefined ? {} : { hiddenOptions }) },
  }];
}

function agentOptions() {
  return {
    newSession: () => ({ sessionId: "s1", configOptions: [MODEL_OPTION, THOUGHT_OPTION] }) as never,
    setConfigOption: () => ({ configOptions: [MODEL_OPTION, THOUGHT_OPTION] }) as never,
  };
}

function lastOptionsFrame(posts: Record<string, unknown>[], chatId: string): SessionOptionsView | null {
  const show = [...posts].reverse().find(p => p.t === "view" && p.view === "show-chat" && p.chatId === chatId) as
    { sessionOptions?: SessionOptionsView | null } | undefined;
  return show?.sessionOptions ?? null;
}

function lastMetaOptions(posts: Record<string, unknown>[], chatId: string): SessionOptionsView | null {
  const meta = [...posts].reverse().find(p => p.t === "session-meta" && p.chatId === chatId) as
    { sessionOptions?: SessionOptionsView | null } | undefined;
  return meta?.sessionOptions ?? null;
}

function optionIds(view: SessionOptionsView | null): string[] {
  return view?.source === "configOptions" ? view.options.map(option => option.id) : [];
}

describe("native panel hiddenOptions", () => {
  it("filters captured and cached-prefill options frames", async () => {
    const h = loadHostPanel(agentOptions, undefined, {
      catalog: catalogWith(["thought"]),
      cachedOptions: () => CACHED,
    });
    try {
      const chatId = await startChat(h);
      assert.deepEqual(optionIds(lastOptionsFrame(h.posts, chatId)), ["model"], "cached prefill is filtered");
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      await waitFor(() => {
        const view = lastMetaOptions(h.posts, chatId);
        return view?.source === "configOptions" && optionIds(view).length === 1 ? view : undefined;
      });
      assert.deepEqual(optionIds(lastMetaOptions(h.posts, chatId)), ["model"], "captured options frame is filtered");
      assert.equal(h.registry.get(chatId)?.chat.sessionOptions()?.source, "configOptions");
      assert.equal(
        optionIds(h.registry.get(chatId)?.chat.sessionOptions() ?? null).join(","),
        "model,thought",
        "the aggregate keeps the full option list",
      );
    } finally {
      await Promise.all(h.registry.all().map(entry => entry.chat.dispose()));
      h.dispose();
    }
  });

  it("re-pushes the options frame when the agent definition changes without reconnecting", async () => {
    const catalog = catalogWith();
    const h = loadHostPanel(agentOptions, undefined, { catalog });
    try {
      const chatId = await startChatted(h);
      await waitFor(() => optionIds(lastMetaOptions(h.posts, chatId)).length === 2 || undefined);
      assert.deepEqual(optionIds(lastMetaOptions(h.posts, chatId)), ["model", "thought"]);
      const before = h.posts.length;
      catalog[0]!.agentDefinition.hiddenOptions = ["thought"];
      h.panel.onAgentsConfigChanged();
      await flushTwice();
      await waitFor(() => optionIds(lastMetaOptions(h.posts.slice(before), chatId)).length === 1 || undefined);
      assert.deepEqual(optionIds(lastMetaOptions(h.posts.slice(before), chatId)), ["model"]);
      const mock = h.toolsFor(chatId).mock;
      assert.equal(mock.received.initialize.length, 1, "the live connection was not reconnected");
      assert.equal(mock.received.sessionNew.length, 1);
    } finally {
      await Promise.all(h.registry.all().map(entry => entry.chat.dispose()));
      h.dispose();
    }
  });

  it("refuses a select intent for a hidden option id while a visible option still works", async () => {
    const h = loadHostPanel(agentOptions, undefined, { catalog: catalogWith(["thought"]) });
    try {
      const chatId = await startChatted(h);
      await waitFor(() => optionIds(lastMetaOptions(h.posts, chatId)).length === 1 || undefined);
      const mock = h.toolsFor(chatId).mock;
      await h.receive({ command: "chat/option-select", chatId, configId: "thought", value: "off" });
      await flushTwice();
      assert.equal(mock.received.setConfigOption.length, 0, "the hidden id never reaches the agent");
      await h.receive({ command: "chat/option-select", chatId, configId: "model", value: "m2" });
      await waitFor(() => mock.received.setConfigOption.length === 1 || undefined);
      assert.equal((mock.received.setConfigOption[0] as { configId?: string }).configId, "model");
    } finally {
      await Promise.all(h.registry.all().map(entry => entry.chat.dispose()));
      h.dispose();
    }
  });

  it("the palette Set Agent Model reports a hidden model as hidden by the definition", async () => {
    const h = loadHostPanel(agentOptions, undefined, { catalog: catalogWith(["model"]) });
    try {
      const chatId = await startChatted(h);
      await waitFor(() => (h.registry.get(chatId)!.chat.sessionOptions()?.source === "configOptions" ? true : undefined));
      await h.panel.commands.setAgentModel();
      assert.equal(
        h.panel.messages.get("options.hidden-model:app")?.text,
        "This agent's model options are hidden by its agent definition.",
      );
      assert.equal(h.panel.messages.get("options.none-model:app"), undefined, "not reported as absent");
    } finally {
      await Promise.all(h.registry.all().map(entry => entry.chat.dispose()));
      h.dispose();
    }
  });

  it("the palette Set Agent Model still reports an absent model with the none message", async () => {
    const thoughtOnly = () => ({
      newSession: () => ({ sessionId: "s1", configOptions: [THOUGHT_OPTION] }) as never,
    });
    const h = loadHostPanel(thoughtOnly, undefined, { catalog: catalogWith() });
    try {
      const chatId = await startChatted(h);
      await waitFor(() => (h.registry.get(chatId)!.chat.sessionOptions()?.source === "configOptions" ? true : undefined));
      await h.panel.commands.setAgentModel();
      assert.equal(h.panel.messages.get("options.none-model:app")?.text, "This agent has no model options.");
      assert.equal(h.panel.messages.get("options.hidden-model:app"), undefined);
    } finally {
      await Promise.all(h.registry.all().map(entry => entry.chat.dispose()));
      h.dispose();
    }
  });
});
