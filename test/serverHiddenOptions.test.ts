// Standalone server host: hiddenOptions filters session options on show-chat
// and session-meta (including the cached prefill), re-pushes on an agent
// definition change without reconnecting, refuses forged selects on a hidden
// id, and advertises the options for the settings editor.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { selectProjectId } from "./support/standaloneApi.js";
import type { SessionOptionsView } from "../src/domain/acpProjection.js";
import { delay } from "./support/ticks.js";
import { createMarkerReader } from "./support/serverWaits.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";


type SessionOptions = Extract<SessionOptionsView, { source: "configOptions" }>;

const isShowChat = (frame: Frame): boolean => frame.t === "view" && frame.view === "show-chat";
const optionsOf = (frame: Frame): SessionOptionsView | undefined =>
  (frame.sessionOptions as SessionOptionsView | undefined) ?? undefined;
const optionIds = (view: SessionOptionsView | undefined): string[] =>
  view?.source === "configOptions" ? view.options.map(option => option.id) : [];

async function hiddenServer() {
  const smokeDefinition = (markerPath: string, extra: Record<string, unknown>, env: Record<string, string>) => ({
    command: process.execPath,
    args: [SMOKE_AGENT],
    env: { SMOKE_MARKER: markerPath, ...env },
    ...extra,
  });
  let projectDir = "";
  let markerPath = "";
  let oneDefinition: ReturnType<typeof smokeDefinition> | undefined;
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      projectDir = await makeProjectDir();
      markerPath = join(root, "smoke-marker.log");
      oneDefinition = smokeDefinition(markerPath, { hiddenOptions: ["thought"] }, { SMOKE_OPTIONS: "1" });
      await writeFile(join(root, "agents.json"), JSON.stringify({
        one: oneDefinition,
        legacy: smokeDefinition(markerPath, { hiddenOptions: ["mode"] }, { SMOKE_MODES: "1" }),
      }), "utf8");
    },
  });
  try {
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];
    const projectId = await selectProjectId(origin, cookie, projectDir);
    const markerLines = createMarkerReader(markerPath);
    const markerCount = async (prefix: string): Promise<number> =>
      (await markerLines()).filter(line => line.startsWith(prefix)).length;
    const markerExact = async (line: string): Promise<number> =>
      (await markerLines()).filter(candidate => candidate === line).length;
    const waitForMarker = async (predicate: (lines: string[]) => boolean, label: string, timeoutMs = 20_000): Promise<void> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (predicate(await markerLines())) return;
        await delay(25);
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    return {
      runtime,
      origin,
      cookie,
      projectId,
      stateDir: runtime.stateDir,
      oneDefinition: oneDefinition!,
      markerLines,
      markerCount,
      markerExact,
      waitForMarker,
      dispose: runtime.dispose,
    };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

type Server = Awaited<ReturnType<typeof hiddenServer>>;

async function launchWithConsent(client: WsClient, server: Server, name: string): Promise<string> {
  const initialized = await server.markerExact("initialize");
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId: server.projectId, name });
  const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", `${name} consent`, from);
  const acceptedFrom = client.frames.length;
  client.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
  const shown = await client.waitFor(isShowChat, `${name} show-chat`, acceptedFrom);
  await server.waitForMarker(
    lines => lines.filter(line => line === "initialize").length > initialized,
    `${name} agent initialized`,
  );
  return String(shown.chatId);
}

async function launchAgain(client: WsClient, server: Server, name: string, previousChatId: string): Promise<string> {
  const initialized = await server.markerExact("initialize");
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId: server.projectId, name, chatId: previousChatId });
  const shown = await client.waitFor(
    frame => isShowChat(frame) && frame.chatId !== previousChatId,
    `${name} second show-chat`,
    from,
  );
  await server.waitForMarker(
    lines => lines.filter(line => line === "initialize").length > initialized,
    `${name} second agent initialized`,
  );
  return String(shown.chatId);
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
      await delay(400);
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
      await delay(400);
      assert.equal(await server.markerCount("set-mode:"), setModeBefore, "hidden mode id never reaches the agent");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});
