// 05-04 Task 1: session-options host traces — capture cache refresh and the
// serialized optimistic apply through the host panel harness.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import type { NewSessionResponse } from "@agentclientprotocol/sdk/unstable";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import { loadHostPanel, startChat, startChatted, waitForTrue } from "./support/panelHostHarness.js";
import { legacyModesPayload } from "./support/sessionUpdates.js";

const MODE_OPTION = {
  id: "mode", name: "Mode", category: "mode", type: "select" as const, currentValue: "a",
  options: [{ value: "a", name: "Ask" }, { value: "b", name: "Build" }],
};
const MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "x",
  options: [{ value: "x", name: "Small" }, { value: "y", name: "Large" }],
};
const BOOLEAN_OPTION = { id: "brave", name: "Brave", type: "boolean" as const, currentValue: true };

const withOptions = (extra: Partial<NewSessionResponse> = {}): NewSessionResponse =>
  ({ sessionId: "s1", configOptions: [MODE_OPTION, MODEL_OPTION, BOOLEAN_OPTION], ...legacyModesPayload(), ...extra }) as NewSessionResponse;

function showChatOptions(posts: Record<string, unknown>[]) {
  return ([...posts].reverse().find((p) => p.t === "view" && p.view === "show-chat") as
    { sessionOptions?: { source?: string; options?: { id: string; currentValue: string }[] } } | undefined)?.sessionOptions;
}

function lastSessionMeta(posts: Record<string, unknown>[]) {
  return [...posts].reverse().find((p) => p.t === "session-meta") as
    { sessionOptions?: { source?: string; options?: { id: string; currentValue: string }[]; currentId?: string | null } } | undefined;
}

describe("session options", () => {
  describe("options cache pre-fill (HIST-07, 06-04)", () => {
    it("host trace: session/new capture flows to onSessionOptions (cache refresh seam)", async () => {
      const captured: SessionOptionsView[] = [];
      const h = loadHostPanel(
        () => ({ newSession: () => withOptions() }),
        undefined,
        { onSessionOptions: (v) => void captured.push(v) },
      );
      const chatId = await startChat(h);
      assert.equal(captured.length, 0, "nothing captured before the first session");
      await h.receive({ command: "chat/send", chatId, text: "hello" });
      assert.equal(captured.length, 1, "one capture per session/new");
      const first = captured[0];
      assert.ok(first);
      assert.equal(first.source, "configOptions");
    });
  });

  describe("serialized optimistic apply (host trace)", () => {
    it("set_config_option response replaces the WHOLE local state (cascade visible)", async () => {
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async (p) => ({ configOptions: [
          { ...MODE_OPTION, currentValue: (p as { value: string }).value },
          { ...MODEL_OPTION, currentValue: "y" }, // cascade: another option changed too
          BOOLEAN_OPTION,
        ] }),
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      const meta = lastSessionMeta(h.posts);
      assert.equal(meta?.sessionOptions?.source, "configOptions");
      assert.deepEqual(
        meta!.sessionOptions!.options!.map((o) => [o.id, o.currentValue]),
        [["mode", "b"], ["model", "y"], ["brave", "true"]],
        "complete-state replacement",
      );
    });

    it("an on/off option goes to the agent as a boolean", async () => {
      const sent: unknown[] = [];
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async (p) => {
          sent.push(p);
          return { configOptions: [MODE_OPTION, { ...BOOLEAN_OPTION, currentValue: false }] };
        },
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/option-select", chatId, configId: "brave", value: "false" });
      assert.deepEqual(sent, [{ sessionId: "s1", configId: "brave", type: "boolean", value: false }]);
      assert.deepEqual(lastSessionMeta(h.posts)!.sessionOptions!.options!.map((o) => [o.id, o.currentValue]), [["mode", "a"], ["brave", "false"]]);
    });

    it("RPC error → rollback to the last authoritative replay + inline error notice, no timeline modal", async () => {
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async () => { throw new RequestError(-32000, "agent refused"); },
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "webview/ready" }); // fresh tail: options captured at session/new
      const baseline = showChatOptions(h.posts);
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      const err = [...h.posts].reverse().find((p) => p.t === "option-error") as
        { optionName?: string; reason?: string } | undefined;
      assert.ok(err, "option-error posted to the panel");
      assert.equal(err!.optionName, "Mode");
      assert.ok(String(err!.reason).includes("agent refused"));
      const raised = [...h.posts].reverse().find((p) => p.t === "message/set" && (p.message as { code?: string }).code === "option.rejected") as
        { message: { text: string; scope: unknown; key: string } } | undefined;
      assert.ok(raised, "the field-scoped message is raised through the panel's center");
      assert.equal(raised!.message.text, "Couldn't set Mode: agent refused. Reverted.");
      assert.deepEqual(raised!.message.scope, { kind: "field", chatId, field: "option:mode" });
      assert.equal(raised!.message.key, `option-rejected:${chatId}`);
      assert.ok(lastSessionMeta(h.posts) !== undefined, "state replay pushed (rollback affordance)");
      await h.receive({ command: "webview/ready" });
      assert.deepEqual(
        showChatOptions(h.posts)!.options!.map((o) => [o.id, o.currentValue]),
        baseline!.options!.map((o) => [o.id, o.currentValue]),
        "local state unchanged — the agent-authoritative state stands",
      );
      assert.ok(!h.posts.some((p) => p.t === "close/confirm"), "never a modal");
    });

    it("a new pick and the closed panel clear the held option failure (4B)", async () => {
      let refuse = true;
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async () => {
          if (refuse) throw new RequestError(-32000, "agent refused");
          return { configOptions: [{ ...MODE_OPTION, currentValue: "b" }, MODEL_OPTION, BOOLEAN_OPTION] };
        },
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitForTrue(() => h.posts.some((p) => p.t === "message/set"
        && (p.message as { code?: string }).code === "option.rejected"), "failure message");

      refuse = false;
      const pickFrom = h.posts.length;
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitForTrue(() => h.posts.slice(pickFrom).some((p) => p.t === "message/clear"
        && p.key === `option-rejected:${chatId}`), "the new pick clears the failure");

      refuse = true;
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitForTrue(() => h.posts.some((p) => p.t === "message/set"
        && (p.message as { code?: string }).code === "option.rejected"
        && h.posts.indexOf(p) > pickFrom), "a second failure is raised");

      const closeFrom = h.posts.length;
      await h.receive({ command: "chat/popup-state", chatId, open: false });
      assert.ok(h.posts.slice(closeFrom).some((p) => p.t === "message/clear"
        && p.key === `option-rejected:${chatId}`), "closing the options panel clears it");

      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitForTrue(() => h.posts.some((p) => p.t === "message/set"
        && (p.message as { code?: string }).code === "option.rejected"
        && h.posts.indexOf(p) > closeFrom), "a failure after the panel closed");
      const switchFrom = h.posts.length;
      const otherChatId = await startChat(h);
      assert.notEqual(otherChatId, chatId);
      assert.ok(h.posts.slice(switchFrom).some((p) => p.t === "message/clear"
        && p.key === `option-rejected:${chatId}`),
      `switching chats clears the previous chat's failure: ${JSON.stringify(h.posts.slice(switchFrom).map((p) => [p.t, p.key, p.chatId]))}`);
    });

    it("WR-01: success without an echoed state still reconciles — the pick is applied locally", async () => {
      const h = loadHostPanel(() => ({
        newSession: () => withOptions(),
        setConfigOption: async () => ({ configOptions: [] }), // ok, but no state echo
      }));
      const chatId = await startChatted(h);
      await h.receive({ command: "chat/option-select", chatId, configId: "mode", value: "b" });
      await waitForTrue(
        () => (lastSessionMeta(h.posts)?.sessionOptions?.options ?? []).some((o) => o.id === "mode" && o.currentValue === "b"),
        "meta push carrying the applied pick",
      );
      const meta = lastSessionMeta(h.posts)!.sessionOptions!;
      assert.deepEqual(
        meta.options!.map((o) => [o.id, o.currentValue]),
        [["mode", "b"], ["model", "x"], ["brave", "true"]],
        "only the picked option changed; siblings keep their values",
      );
    });
  });
});
