// Standalone server host: hiddenOptions filters session options on show-chat
// and session-meta (including the cached prefill), re-pushes on an agent
// definition change without reconnecting, refuses forged selects on a hidden
// id, and advertises the options for the settings editor.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandaloneFixture } from "./support/isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { launchAndAwaitReady, launchViaConsent, markerCount as countMarkers } from "./support/standaloneApi.js";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import { SMOKE_AGENT, smokeAgentDefinition } from "./support/smokeAgents.js";

type SessionOptions = Extract<SessionOptionsView, { source: "configOptions" }>;

const isShowChat = (frame: Frame): boolean => frame.t === "view" && frame.view === "show-chat";
const optionsOf = (frame: Frame): SessionOptionsView | undefined =>
  (frame.sessionOptions as SessionOptionsView | undefined) ?? undefined;
const optionIds = (view: SessionOptionsView | undefined): string[] =>
  view?.source === "configOptions" ? view.options.map(option => option.id) : [];

async function hiddenServer() {
  const smokeDefinition = (markerPath: string, extra: Record<string, unknown>, env: Record<string, string>) =>
    smokeAgentDefinition({ script: SMOKE_AGENT, env: { SMOKE_MARKER: markerPath, ...env }, extra });
  let oneDefinition: ReturnType<typeof smokeDefinition> | undefined;
  const server = await startStandaloneFixture({
    port: 0,
    markerTimeoutMs: 20_000,
    agents: (_paths, markerPath) => {
      oneDefinition = smokeDefinition(markerPath, { hiddenOptions: ["thought"] }, { SMOKE_OPTIONS: "1" });
      return {
        one: oneDefinition,
        legacy: smokeDefinition(markerPath, { hiddenOptions: ["mode"] }, { SMOKE_MODES: "1" }),
      };
    },
  });
  const markerCount = (prefix: string): Promise<number> => countMarkers(server, prefix);
  const markerExact = async (line: string): Promise<number> =>
    (await server.markerLines()).filter(candidate => candidate === line).length;
  return {
    runtime: server.runtime,
    origin: server.origin,
    cookie: server.cookie,
    projectId: server.projectId,
    stateDir: server.runtime.stateDir,
    oneDefinition: oneDefinition!,
    markerLines: server.markerLines,
    markerCount,
    markerExact,
    waitForMarker: server.waitForMarker,
    dispose: server.dispose,
  };
}

type Server = Awaited<ReturnType<typeof hiddenServer>>;

async function launchWithConsent(client: WsClient, server: Server, name: string): Promise<string> {
  return (await launchAndAwaitReady(client, server, name, { waitForChatReady: false })).chatId;
}

async function launchAgain(client: WsClient, server: Server, name: string, previousChatId: string): Promise<string> {
  const initialized = await server.markerExact("initialize");
  const shown = await launchViaConsent(client, server.projectId, name, { acceptGranted: true, fromPresentedChat: true });
  assert.notEqual(shown.chatId, previousChatId, "the second launch presents a new chat");
  await server.waitForMarker(
    lines => lines.filter(line => line === "initialize").length > initialized,
    `${name} second agent initialized`,
  );
  return shown.chatId;
}

async function establish(client: WsClient, server: Server, chatId: string): Promise<Frame> {
  const from = client.frames.length;
  client.send({ command: "chat/send", projectId: server.projectId, chatId, text: "establish" });
  return client.waitFor(
    frame => frame.t === "session-meta" && frame.chatId === chatId && optionsOf(frame)?.source === "configOptions",
    "authoritative session options",
    from,
  );
}

describe("server hiddenOptions", () => {
  it("filters show-chat/session-meta/cached prefill, re-pushes on save and refuses hidden selects", async function () {
    this.timeout(120_000);
    const server = await hiddenServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launchWithConsent(a, server, "one");
      const meta = await establish(a, server, chatId);
      assert.deepEqual(optionIds(optionsOf(meta)), ["model"], "captured session-meta hides the configured option");

      // A fresh chat of the same agent seeds from the persisted options cache and hides it too.
      const second = await launchAgain(a, server, "one", chatId);
      const cachedShow = a.frames.filter(frame => isShowChat(frame) && frame.chatId === second).at(-1)!;
      assert.deepEqual(optionIds(optionsOf(cachedShow)), ["model"], "cached prefill is filtered");

      // Another tab activating the established chat sees the filtered show-chat tail.
      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      const showB = await b.waitFor(frame => isShowChat(frame) && frame.chatId === chatId, "second tab show-chat", bFrom);
      assert.deepEqual(optionIds(optionsOf(showB)), ["model"], "show-chat projection is filtered");

      // The management read advertises the unfiltered options for the settings editor.
      const readFrom = a.frames.length;
      a.send({ command: "configuration/read", projectId: server.projectId });
      const management = await a.waitFor(
        frame => frame.t === "configuration/management" && frame.projectId === server.projectId,
        "configuration management",
        readFrom,
      );
      const advertised = (management.advertisedOptions as Record<string, Array<{ id: string; name: string }>> | undefined)?.one;
      assert.deepEqual(advertised?.map(option => option.id), ["model", "thought"]);

      // Focus the established chat again before the definition change.
      const focusFrom = a.frames.length;
      a.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await a.waitFor(frame => isShowChat(frame) && frame.chatId === chatId, "refocus first chat", focusFrom);
      const initializeBefore = await server.markerExact("initialize");
      const sessionNewBefore = await server.markerExact("session-new");

      // A project override changes hiddenOptions: the open chat receives a fresh meta without reconnecting.
      const saveFrom = a.frames.length;
      a.send({
        command: "configuration/agent-definition-save",
        projectId: server.projectId,
        scope: "project",
        name: "one",
        agentDefinition: { ...server.oneDefinition, hiddenOptions: ["model"] },
        expectedRevision: null,
      });
      const saved = await a.waitFor(frame => frame.t === "configuration/saved", "configuration saved", saveFrom);
      assert.equal(saved.name, "one");
      const repushed = await a.waitFor(
        frame => frame.t === "session-meta" && frame.chatId === chatId
          && optionIds(optionsOf(frame)).join(",") === "thought",
        "re-pushed session-meta after definition change",
        saveFrom,
      );
      assert.deepEqual(optionIds(optionsOf(repushed)), ["thought"]);
      const effective = await a.waitFor(
        frame => frame.t === "configuration/effective" && frame.projectId === server.projectId
          && Array.isArray(frame.changed) && frame.changed.includes("one"),
        "configuration effective",
        saveFrom,
      );
      const effectiveAdvertised = (effective.advertisedOptions as Record<string, Array<{ id: string }>> | undefined)?.one;
      assert.deepEqual(effectiveAdvertised?.map(option => option.id), ["model", "thought"]);
      assert.equal(await server.markerExact("initialize"), initializeBefore, "no reconnect on hiddenOptions change");
      assert.equal(await server.markerExact("session-new"), sessionNewBefore, "no session re-creation");

      // A forged select for the now-hidden model id is refused with zero agent RPCs.
      const setBefore = await server.markerCount("set-config-option:");
      const refuseFrom = a.frames.length;
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "model", value: "m2" });
      await a.sync();
      assert.equal(await server.markerCount("set-config-option:"), setBefore, "hidden id never reaches the agent");
      assert.deepEqual(
        a.frames.slice(refuseFrom).filter(frame =>
          (frame.t === "session-meta" && frame.chatId === chatId)
          || (frame.t === "option-error" && frame.chatId === chatId)),
        [],
        "refused hidden select emits no session frame",
      );

      // The remaining visible option still reaches the agent.
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "thought", value: "off" });
      await a.waitFor(
        frame => frame.t === "session-meta" && frame.chatId === chatId
          && optionIds(optionsOf(frame)).join(",") === "thought",
        "visible option select",
        refuseFrom,
      );
      assert.equal(await server.markerCount("set-config-option:"), setBefore + 1);
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("hides the legacy mode selector with the mode id and refuses a forged mode select", async function () {
    this.timeout(120_000);
    const server = await hiddenServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launchWithConsent(a, server, "legacy");
      const from = a.frames.length;
      a.send({ command: "chat/send", projectId: server.projectId, chatId, text: "establish" });
      const meta = await a.waitFor(
        frame => frame.t === "session-meta" && frame.chatId === chatId && optionsOf(frame)?.source === "none",
        "hidden mode selector pushes none",
        from,
      );
      assert.equal(optionsOf(meta)?.source, "none");
      const setModeBefore = await server.markerCount("set-mode:");
      a.send({ command: "chat/option-select", projectId: server.projectId, chatId, configId: "mode", value: "code" });
      await a.sync();
      assert.equal(await server.markerCount("set-mode:"), setModeBefore, "hidden mode id never reaches the agent");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});
