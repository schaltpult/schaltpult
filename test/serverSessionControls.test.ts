// 50-01 (COMP-03/COMP-04): the standalone server's session-controls path over
// real sockets and a real stdio agent.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { messageText } from "../src/messages/catalog.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import {
  commandsOf,
  establishedOptions,
  isShowChat,
  launch,
  launchGranted,
  metaFor,
  modelValue,
  optionsOf,
  promptOnce,
  sessionServer,
} from "./support/sessionControlsHarness.js";

describe("server session controls (50-01, COMP-03/COMP-04)", function () {
  this.timeout(120_000);
  it("accepts one advertised select and cascades the agent's complete list to every tab of that chat only", async function () {
    const server = await sessionServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      const established = await establishedOptions(a, chatId);
      assert.equal(modelValue(established), "m1", "the agent's initial model is authoritative");

      // A second tab of the SAME chat: its own show-chat tail already carries
      // the live aggregate options, and it joins the cascade below.
      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      const shown = await b.waitFor(isShowChat, "second tab show-chat", bFrom);
      assert.equal(shown.chatId, chatId);
      assert.equal(optionsOf(shown)?.source, "configOptions", "the show-chat tail carries the live session options");

      // Another chat of the same project, and a tab bound to another project.
      c = await connectClient(server.origin, server.cookie);
      const otherChatId = await launch(c, server, "two");
      assert.notEqual(otherChatId, chatId);
      const cFrom = c.frames.length;
      d = await connectClient(server.origin, server.cookie);
      await launch(d, server, "two", server.otherProjectId);
      const dFrom = d.frames.length;

      const before = await server.setConfigCount();
      const aFrom = a.frames.length;
      const bSelectFrom = b.frames.length;
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "model", value: "m2" });

      const cascadeA = await a.waitFor(frame => metaFor(frame, chatId) && modelValue(frame) === "m2", "authoritative cascade (acting tab)", aFrom);
      const cascadeB = await b.waitFor(frame => metaFor(frame, chatId) && modelValue(frame) === "m2", "authoritative cascade (second tab)", bSelectFrom);
      assert.deepEqual(cascadeB.sessionOptions, cascadeA.sessionOptions, "both tabs of the chat receive the identical authoritative list");
      assert.equal(modelValue(cascadeA, "thought"), "off", "the complete replacement list carries the agent's cascade");
      assert.equal(await server.setConfigCount(), before + 1, "exactly one set_config_option reached the agent");
      assert.match((await server.markerLines()).filter(line => line.startsWith("set-config-option:")).at(-1)!, /"value":"m2"/);

      await c.sync();
      await d.sync();
      assert.deepEqual(c.frames.slice(cFrom).filter(frame => metaFor(frame, chatId)), [], "another chat's tab receives no meta for this chat");
      assert.deepEqual(d.frames.slice(dFrom).filter(frame => frame.t === "session-meta"), [], "another project's tab receives none");

      // Boundary: a foreign chat, another project, an unadvertised value and an
      // unknown config id are refused before dispatch — zero agent RPCs.
      const framesBefore = a.frames.length;
      const rpcBefore = await server.setConfigCount();
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId: otherChatId, configId: "model", value: "m2" });
      a.send({ command: "chat/option-select", projectId: server.otherProjectId, chatId, configId: "model", value: "m2" });
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "model", value: "m9" });
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "nope", value: "m2" });
      await a.sync();
      assert.equal(await server.setConfigCount(), rpcBefore, "no refused intent reaches the agent");
      // No effect frame: an unrelated roots publish may still arrive.
      assert.deepEqual(
        a.frames.slice(framesBefore).filter(frame => frame.t === "session-meta" || frame.t === "option-error"),
        [],
        "no refused intent emits a session frame",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      await server.dispose();
    }
  });

  it("reports one option-error with the advertised name and re-sends the unchanged authoritative view", async function () {
    const server = await sessionServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "refuse");
      await promptOnce(a, server, chatId, "establish");
      const established = await establishedOptions(a, chatId);
      assert.equal(modelValue(established), "m1");

      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await b.waitFor(isShowChat, "second same-chat tab", bFrom);

      const aFrom = a.frames.length;
      const bSelectFrom = b.frames.length;
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "model", value: "m2" });

      const error = await a.waitFor(frame => frame.t === "option-error" && frame.chatId === chatId, "option-error", aFrom);
      assert.equal(error.optionName, "Model", "the frame names the advertised option, never the config id");
      assert.equal(typeof error.reason, "string");
      const raised = await a.waitFor(
        frame => frame.t === "message/set"
          && (frame.message as { code?: string }).code === "option.rejected"
          && (frame.message as { scope?: { chatId?: string } }).scope?.chatId === chatId,
        "field-scoped option failure",
        aFrom,
      );
      assert.equal((raised.message as { text?: string }).text, messageText("option.rejected", { optionName: "Model", reason: String(error.reason) }));
      assert.equal((raised.message as { severity?: string }).severity, "error");
      assert.deepEqual((raised.message as { scope?: unknown }).scope, { kind: "field", chatId, field: "option:model" });
      assert.ok(String((raised.message as { key?: string }).key).startsWith(`option-rejected:${chatId}:tab:`), "keyed for the acting tab");
      assert.deepEqual(
        b.frames.slice(bSelectFrom).filter(frame => frame.t === "message/set"
          && (frame.message as { code?: string }).code === "option.rejected"),
        [],
        "the failure message reaches only the acting tab",
      );

      const rollbackA = await a.waitFor(frame => metaFor(frame, chatId), "authoritative rollback (acting tab)", aFrom);
      assert.equal(modelValue(rollbackA), "m1", "the authoritative view keeps the pre-select value");
      assert.equal(modelValue(rollbackA, "thought"), "on");
      const rollbackB = await b.waitFor(frame => metaFor(frame, chatId), "authoritative rollback (second tab)", bSelectFrom);
      assert.deepEqual(rollbackB.sessionOptions, rollbackA.sessionOptions);
      assert.deepEqual(b.frames.slice(bSelectFrom).filter(frame => frame.t === "option-error"), [], "the rollback notice reaches only the acting connection");

      await a.sync();
      assert.equal(a.frames.slice(aFrom).filter(frame => metaFor(frame, chatId)).length, 1, "exactly one authoritative rollback frame");

      // The rejection does not poison the path: a later successful select cascades.
      // A new pick is also the moment the previous failure clears.
      const later = a.frames.length;
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "model", value: "m3" });
      await a.waitFor(frame => frame.t === "message/clear" && String(frame.key).startsWith(`option-rejected:${chatId}:tab:`), "failure cleared by the next pick", later);
      const cascade = await a.waitFor(frame => metaFor(frame, chatId) && modelValue(frame) === "m3", "later cascade", later);
      assert.equal(modelValue(cascade, "thought"), "on");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("falls back to the bare config id when a legacy modes refusal has no advertised name", async function () {
    const server = await sessionServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "legacy");
      await promptOnce(a, server, chatId, "establish");
      const established = await a.waitFor(
        frame => frame.t === "session-meta" && frame.chatId === chatId && optionsOf(frame)?.source === "modes",
        "legacy modes",
      );
      assert.equal(optionsOf(established)?.source, "modes");

      const from = a.frames.length;
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "mode", value: "code" });
      const error = await a.waitFor(frame => frame.t === "option-error" && frame.chatId === chatId, "legacy option-error", from);
      assert.equal(error.optionName, "mode", "no advertised entry → the config id is named");
      assert.equal(await server.markerCount("set-mode:"), 1, "the refusal ran through the legacy set_mode path");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });

  it("serializes two rapid refusals on one chat in FIFO order and keeps the socket usable", async function () {
    const server = await sessionServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "refuse");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);

      const from = a.frames.length;
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "model", value: "m2" });
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "model", value: "m2" });
      await a.waitFor(frame => frame.t === "option-error" && frame.chatId === chatId, "first refusal", from);
      await a.waitFor(
        frame => frame.t === "option-error" && frame.chatId === chatId
          && a!.frames.slice(from).filter(other => other.t === "option-error").length >= 2,
        "second refusal",
        from,
      );
      const errors = a.frames.slice(from).filter(frame => frame.t === "option-error");
      assert.equal(errors.length, 2, "one frame per queued RPC, never duplicated");
      assert.deepEqual(errors.map(frame => frame.optionName), ["Model", "Model"], "both refusals name the advertised option");
      assert.equal(new Set(errors.map(frame => frame.reason)).size, 1, "the agent's reason is not dropped");

      // The rejected FIFO did not close the socket or poison the chat.
      const later = a.frames.length;
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "model", value: "m3" });
      const cascade = await a.waitFor(frame => metaFor(frame, chatId) && modelValue(frame) === "m3", "cascade after refusals", later);
      assert.equal(optionsOf(cascade)?.source, "configOptions");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });

  it("pushes live usage from host facts to every tab of the focused chat and to no other", async function () {
    const server = await sessionServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);

      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await b.waitFor(isShowChat, "second same-chat tab", bFrom);

      c = await connectClient(server.origin, server.cookie);
      await launch(c, server, "two");
      const cFrom = c.frames.length;

      d = await connectClient(server.origin, server.cookie);
      await launch(d, server, "two", server.otherProjectId);
      const dFrom = d.frames.length;

      const aFrom = a.frames.length;
      const bUsageFrom = b.frames.length;
      a.send({ command: "chat/send", projectId: server.projectId, chatId, text: "usage turn" });
      await server.waitForMarker(lines => lines.filter(line => line.startsWith("prompt-start:")).length >= 2, "second prompt");

      const usageA = await a.waitFor(frame => metaFor(frame, chatId) && (frame.usage as { used?: unknown } | null)?.used === 12345, "usage meta (acting tab)", aFrom);
      const usageB = await b.waitFor(frame => metaFor(frame, chatId) && (frame.usage as { used?: unknown } | null)?.used === 12345, "usage meta (second tab)", bUsageFrom);
      assert.deepEqual(usageB.usage, usageA.usage, "both tabs receive the identical usage facts");
      const usage = usageA.usage as { used: number; size: number; cost?: { amount: number; currency: string } };
      assert.equal(usage.size, 200000, "the agent's real context size");
      assert.deepEqual(usage.cost, { amount: 0.25, currency: "USD" });
      assert.equal(optionsOf(usageA)?.source, "configOptions", "the meta frame carries the options projection too");
      assert.equal((usageA as { autoApprove?: unknown }).autoApprove, false);
      assert.equal("header" in usageA, true);

      await c.sync();
      await d.sync();
      assert.deepEqual(c.frames.slice(cFrom).filter(frame => frame.t === "session-meta"), [], "another chat's tab receives no usage meta");
      assert.deepEqual(d.frames.slice(dFrom).filter(frame => frame.t === "session-meta"), [], "another project's tab receives none");
      const usageFrames = a.frames.slice(aFrom).filter(frame => metaFor(frame, chatId) && (frame.usage as { used?: unknown } | null)?.used === 12345);
      assert.equal(usageFrames.length, 1, "one authoritative frame per usage fact — no eager second push");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      await server.dispose();
    }
  });

  it("pre-fills a fresh chat from the persisted per-agent options and applies a pre-session pick", async function () {
    const server = await sessionServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const first = await launch(a, server, "one");
      await promptOnce(a, server, first, "establish");
      const established = await establishedOptions(a, first);
      assert.equal(modelValue(established), "m1");

      // A second chat of the same agent renders the cached view BEFORE any
      // session/new — both the view frame and the meta tail carry it.
      const sessionNewBefore = await server.markerCount("session-new");
      const from = a.frames.length;
      const second = await launchGranted(a, server, "one", server.projectId, first);
      assert.notEqual(second, first);
      const shown = await a.waitFor(frame => isShowChat(frame) && frame.chatId === second, "fresh chat show-chat", from);
      assert.equal(optionsOf(shown)?.source, "configOptions", "the fresh view pre-fills from the options cache");
      assert.equal(modelValue(shown), "m1");
      const meta = await a.waitFor(
        frame => metaFor(frame, second) && optionsOf(frame)?.source === "configOptions",
        "fresh chat meta tail",
        from,
      );
      assert.equal(modelValue(meta), "m1", "the meta tail pre-fills an in-place install too");
      assert.equal(await server.markerCount("session-new"), sessionNewBefore, "the pre-fill creates no session");

      // A pick before session/new validates against the cached view and is
      // applied between session/new and session/prompt on the first send.
      const optionErrors = a.frames.length;
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId: second, configId: "model", value: "m2" });
      await a.sync();
      assert.deepEqual(
        a.frames.slice(optionErrors).filter(frame => frame.t === "option-error"),
        [],
        "the cached view authorizes the pre-session pick",
      );

      const setBefore = await server.setConfigCount();
      await promptOnce(a, server, second, "apply pick");
      assert.equal(await server.setConfigCount(), setBefore + 1, "the pre-session pick reaches the agent exactly once");
      const marker = await server.markerLines();
      const setIndex = marker.findIndex(line => line.startsWith("set-config-option:") && line.includes('"value":"m2"'));
      const promptIndex = marker.findIndex(line => line.startsWith("prompt-start:apply pick"));
      assert.ok(setIndex >= 0, "the picked value was sent");
      assert.ok(promptIndex >= 0, "the prompt was sent");
      assert.ok(setIndex < promptIndex, "set_config_option precedes session/prompt");
      assert.equal(await server.markerCount("session-new"), sessionNewBefore + 1, "the first send creates exactly one session");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });

  it("pre-fills a fresh chat from the persisted command cache before session/new", async function () {
    const server = await sessionServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const first = await launch(a, server, "commands");
      await promptOnce(a, server, first, "establish commands");
      const live = await a.waitFor(
        frame => metaFor(frame, first) && commandsOf(frame).map(command => command.name).join(",") === "deploy,review",
        "live command list",
      );
      assert.deepEqual(commandsOf(live).map(command => command.name), ["deploy", "review"]);

      // The cache is durable: the project's slice reaches disk.
      await server.flushDocuments();
      const document = JSON.parse(await readFile(join(server.stateDir, "session-commands.json"), "utf8")) as {
        projects: Record<string, { agents: Record<string, Array<{ name: string }>> }>;
      };
      assert.deepEqual(
        document.projects[server.projectId]!.agents.commands!.map(command => command.name),
        ["deploy", "review"],
      );

      // A second fresh chat seeds its slash completion before any session/new.
      const sessionNewBefore = await server.markerCount("session-new");
      const from = a.frames.length;
      const second = await launchGranted(a, server, "commands", server.projectId, first);
      assert.notEqual(second, first);
      const shown = await a.waitFor(frame => isShowChat(frame) && frame.chatId === second, "fresh chat show-chat", from);
      assert.deepEqual(commandsOf(shown).map(command => command.name), ["deploy", "review"], "the fresh view seeds from the command cache");
      const meta = await a.waitFor(frame => metaFor(frame, second), "fresh chat meta tail", from);
      assert.deepEqual(commandsOf(meta).map(command => command.name), ["deploy", "review"], "the meta tail seeds too");
      assert.equal(await server.markerCount("session-new"), sessionNewBefore, "the seed creates no session");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});
