// 50-01 (COMP-03/COMP-04): the standalone server's session-controls path over
// real sockets and a real stdio agent. One advertised option selection is
// authorized against the focused chat's live options, serialized through
// `ChatAggregate.setOption`, and answered by the aggregate's own
// `onSessionInfo` fact — the authoritative list (cascade or rollback) reaches
// every tab whose focused chat is that chat, and no other tab or project.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { selectProjectId } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { createMarkerReader } from "./support/serverWaits.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";


type SessionOptions = {
  source: string;
  options?: Array<{ id: string; name: string; currentValue: string; values: Array<{ value: string; label: string }> }>;
  currentId?: string | null;
};


const isShowChat = (frame: Frame): boolean => frame.t === "view" && frame.view === "show-chat";
/** 4B: a favorite write failure is a field-scoped host message, not a frame. */
const isFavoriteFailure = (frame: Frame, chatId: string): boolean =>
  frame.t === "message/set"
  && (frame.message as { code?: string }).code === "favorite.not-saved"
  && (frame.message as { scope?: { chatId?: string } }).scope?.chatId === chatId;
const favoriteFailureText = (frame: Frame): string => String((frame.message as { text?: string }).text ?? "");
const optionsOf = (frame: Frame): SessionOptions | null => (frame.sessionOptions as SessionOptions | null | undefined) ?? null;
const commandsOf = (frame: Frame): Array<{ name: string; description: string }> =>
  Array.isArray(frame.availableCommands) ? frame.availableCommands as Array<{ name: string; description: string }> : [];

function modelValue(frame: Frame, configId = "model"): string | undefined {
  const options = optionsOf(frame);
  if (options?.source !== "configOptions") return undefined;
  return options.options?.find(option => option.id === configId)?.currentValue;
}

/** A real server with four agents: `one`/`two` (advertise options), `refuse`
 * (refuses the m2 value) and `legacy` (legacy modes that refuse set_mode).
 * `prepare` seeds the state root before the composition root loads it. */
type SessionServerOptions = { prepare?: (paths: { stateDir: string }) => Promise<void> };

async function sessionServer(options: SessionServerOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), "acp-session-controls-"));
  const stateDir = join(root, "state");
  await mkdir(stateDir);
  const projectDir = await realpath(await mkdtemp(join(root, "project-")));
  const otherDir = await realpath(await mkdtemp(join(root, "other-")));
  const configPath = join(root, "agents.json");
  const markerPath = join(root, "smoke-marker.log");
  type Booted = {
    runtime: Awaited<ReturnType<typeof startStandalone>>;
    origin: string;
    cookie: string;
    projectId: string;
    otherProjectId: string;
  };
  let booted: Booted | undefined;

  const boot = async (): Promise<Booted> => {
    const runtime = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir });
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
      const select = (directory: string): Promise<string> => selectProjectId(origin, cookie, directory);
      return { runtime, origin, cookie, projectId: await select(projectDir), otherProjectId: await select(otherDir) };
    } catch (error) {
      // `booted` is only assigned after this resolves, so a failure here must
      // dispose the server itself (AGENTS.md: no leaked child handles).
      await runtime.server.shutdown().catch(() => {});
      await runtime.dispose().catch(() => {});
      throw error;
    }
  };

  const stop = async (): Promise<void> => {
    const current = booted;
    booted = undefined;
    if (current === undefined) return;
    await current.runtime.server.shutdown().catch(() => {});
    await current.runtime.dispose().catch(() => {});
  };

  try {
    const agentDefinition = (displayName: string, env: Record<string, string>) => ({
      command: process.execPath,
      args: [SMOKE_AGENT],
      displayName,
      env: { SMOKE_MARKER: markerPath, ...env },
    });
    await writeFile(configPath, JSON.stringify({
      one: agentDefinition("Agent One", { SMOKE_OPTIONS: "1" }),
      two: agentDefinition("Agent Two", { SMOKE_OPTIONS: "1" }),
      refuse: agentDefinition("Refusing Agent", { SMOKE_OPTIONS: "1", SMOKE_OPTIONS_REFUSE_VALUES: "m2" }),
      legacy: agentDefinition("Legacy Agent", { SMOKE_MODES: "1", SMOKE_MODES_REFUSE: "1" }),
      commands: agentDefinition("Command Agent", { SMOKE_COMMANDS: "deploy,review" }),
    }));
    await options.prepare?.({ stateDir });
    booted = await boot();
  } catch (error) {
    // A failed setup must dispose the running server and its agent children,
    // or mocha waits on the handles after the summary (AGENTS.md).
    await stop();
    await rm(root, { recursive: true, force: true });
    throw error;
  }

  const markerLines = createMarkerReader(markerPath);
  const waitForMarker = async (predicate: (lines: string[]) => boolean, label: string, timeoutMs = 20_000): Promise<void> => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (predicate(await markerLines())) return;
      await delay(25);
    }
    throw new Error(`timed out waiting for ${label}`);
  };
  const markerCount = async (prefix: string): Promise<number> =>
    (await markerLines()).filter(line => line.startsWith(prefix)).length;
  const setConfigCount = async (): Promise<number> => markerCount("set-config-option:");

  return {
    get origin(): string { return booted!.origin; },
    get cookie(): string { return booted!.cookie; },
    get projectId(): string { return booted!.projectId; },
    get otherProjectId(): string { return booted!.otherProjectId; },
    stateDir,
    projectDir,
    configPath,
    markerLines,
    waitForMarker,
    markerCount,
    setConfigCount,
    async flushDocuments(): Promise<void> {
      await booted!.runtime.server.historyDocuments.flush();
    },
    /** A new composition root over the same state root and agent config. */
    async restart(): Promise<void> {
      await stop();
      booted = await boot();
    },
    /** The raw `model-favorites.json` bytes, or null when no document exists. */
    async document(): Promise<string | null> {
      try { return await readFile(join(stateDir, "model-favorites.json"), "utf8"); } catch { return null; }
    },
    async dispose(): Promise<void> {
      await stop();
      await rm(root, { recursive: true, force: true });
    },
  };
}

type Server = Awaited<ReturnType<typeof sessionServer>>;

async function launch(client: WsClient, server: Server, agentName = "one", projectId = server.projectId): Promise<string> {
  const initialized = (await server.markerLines()).filter(line => line === "initialize").length;
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId, name: agentName });
  const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent", from);
  const acceptedFrom = client.frames.length;
  client.send({ command: "consent/accept", projectId, chatId: consent.chatId });
  const chat = await client.waitFor(isShowChat, "show-chat", acceptedFrom);
  await server.waitForMarker(
    lines => lines.filter(line => line === "initialize").length > initialized,
    "agent initialized",
  );
  return String(chat.chatId);
}

/** Launch an agent whose durable consent already exists (no consent card).
 * `ownerChatId` is the displayed chat when the launch starts from show-chat. */
async function launchGranted(
  client: WsClient,
  server: Server,
  agentName = "one",
  projectId = server.projectId,
  ownerChatId?: string,
): Promise<string> {
  const before = (await server.markerLines()).filter(line => line === "initialize").length;
  const from = client.frames.length;
  client.send({ command: "welcome/click", projectId, name: agentName, ...(ownerChatId === undefined ? {} : { chatId: ownerChatId }) });
  const chat = await client.waitFor(isShowChat, "show-chat (granted)", from);
  await server.waitForMarker(lines => lines.filter(line => line === "initialize").length > before, "agent initialized");
  return String(chat.chatId);
}

/** Send one prompt and wait for both the agent-side start and its response. */
async function promptOnce(client: WsClient, server: Server, chatId: string, text: string, projectId = server.projectId): Promise<void> {
  const started = await server.markerCount("prompt-start:");
  const done = await server.markerCount("prompt-done");
  client.send({ command: "chat/send", projectId, chatId, text });
  await server.waitForMarker(lines => lines.filter(line => line.startsWith("prompt-start:")).length > started, `prompt ${text}`);
  await server.waitForMarker(lines => lines.filter(line => line === "prompt-done").length > done, `prompt done ${text}`);
}

/** Wait for the authoritative options push that follows session/new. */
async function establishedOptions(client: WsClient, chatId: string, from = 0): Promise<Frame> {
  return client.waitFor(
    frame => frame.t === "session-meta" && frame.chatId === chatId && optionsOf(frame)?.source === "configOptions",
    "authoritative session options",
    from,
  );
}

const metaFor = (frame: Frame, chatId: string): boolean =>
  frame.t === "session-meta" && frame.chatId === chatId;

/** One `model-favorites` patch for a chat whose map is exactly `expected`. */
const isFavoritePatch = (frame: Frame, chatId: string, expected: Record<string, readonly string[]>): boolean =>
  frame.t === "model-favorites" && frame.chatId === chatId
  && JSON.stringify(frame.favorites) === JSON.stringify(expected);

const isShowChatTail = (frames: Frame[]): Frame | undefined => frames.filter(isShowChat).at(-1);

describe("server session controls (50-01, COMP-03/COMP-04)", () => {
  it("accepts one advertised select and cascades the agent's complete list to every tab of that chat only", async function () {
    this.timeout(120_000);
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

      await delay(300);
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
      await delay(400);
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
    this.timeout(120_000);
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
      assert.equal((raised.message as { text?: string }).text, `Couldn't set Model: ${String(error.reason)}. Reverted.`);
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

      await delay(300);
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
    this.timeout(120_000);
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
    this.timeout(120_000);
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
    this.timeout(120_000);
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

      await delay(300);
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
    this.timeout(120_000);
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
      await delay(200);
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
    this.timeout(120_000);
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

describe("server project model favorites (50-03, MODEL-04/MODEL-05)", () => {
  it("persists a star durably, echoes once per project tab and projects it after a restart", async function () {
    this.timeout(180_000);
    const server = await sessionServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);
      assert.deepEqual(isShowChatTail(a.frames)?.modelFavorites, {}, "a fresh state root presents an empty projection");

      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      const tailB = await b.waitFor(isShowChat, "second tab show-chat", bFrom);
      assert.deepEqual(tailB.modelFavorites, {}, "the second tab's tail carries the same empty projection");

      const aFrom = a.frames.length;
      a.send({ command: "chat/option-favorite", projectId: server.projectId, chatId, configId: "model", value: "m2", favorite: true });
      await delay(750);

      const echoesA = a.frames.slice(aFrom).filter(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }));
      assert.equal(echoesA.length, 1, "the acting tab receives exactly one project-scoped favorites patch");
      const written = await server.document();
      assert.notEqual(written, null, "the durable write settled before the echo was observed");
      assert.deepEqual(JSON.parse(written!), {
        version: 1,
        records: [{ projectId: server.projectId, agents: { one: { model: ["m2"] } } }],
      });

      const echoesB = b.frames.filter(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }));
      assert.equal(echoesB.length, 1, "the second tab of the same project is patched too");
      assert.deepEqual(
        [...a.frames, ...b.frames].filter(frame => frame.t === "model-favorites/effective"),
        [],
        "the internal project event never reaches a socket raw",
      );

      // Restart over the same state root through the composition root: a new
      // presentation already carries the persisted set for that agent.
      const persistedProjectId = server.projectId;
      await server.restart();
      assert.equal(server.projectId, persistedProjectId, "the project identity is stable across a restart");
      c = await connectClient(server.origin, server.cookie);
      await launchGranted(c, server, "one");
      assert.deepEqual(isShowChatTail(c.frames)?.modelFavorites, { model: ["m2"] }, "the restarted tail projects the persisted set");
      for (const frame of c.frames) assert.notEqual(frame.t, "model-favorites/effective", "no raw event after a restart either");

      // `favorite: false` removes the value and echoes the emptied map.
      const restartedChatId = String(isShowChatTail(c.frames)!.chatId);
      await promptOnce(c, server, restartedChatId, "establish again");
      await establishedOptions(c, restartedChatId);
      const unstarFrom = c.frames.length;
      c.send({ command: "chat/option-favorite", projectId: server.projectId, chatId: restartedChatId, configId: "model", value: "m2", favorite: false });
      await c.waitFor(frame => isFavoritePatch(frame, restartedChatId, {}), "cleared favorites echo", unstarFrom, 15_000);
      assert.deepEqual(JSON.parse((await server.document())!), { version: 1, records: [] }, "the removal is durable");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("server favorite write failures (50-03, MODEL-05)", () => {
  it("reports a failed durable write to the acting tab only and recovers on the next star", async function () {
    this.timeout(180_000);
    const faultPath = (stateDir: string): string => join(stateDir, "model-favorites.json");
    const server = await sessionServer({
      // A directory at the document path: reads fail, the atomic rename fails.
      prepare: async ({ stateDir }) => { await mkdir(faultPath(stateDir)); },
    });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);
      await delay(250);

      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await b.waitFor(isShowChat, "second tab show-chat", bFrom);
      await delay(250);
      const bSettled = b.frames.length;

      const aFrom = a.frames.length;
      a.send({ command: "chat/option-favorite", projectId: server.projectId, chatId, configId: "model", value: "m2", favorite: true });
      const error = await a.waitFor(frame => isFavoriteFailure(frame, chatId), "favorite failure message", aFrom);
      assert.equal(favoriteFailureText(error), "Favorite not saved: write-failed",
        "a read/rename I/O fault is a write failure");
      assert.deepEqual((error.message as { scope?: unknown }).scope, { kind: "field", chatId, field: "option:model" });
      assert.ok(String((error.message as { key?: string }).key).startsWith(`favorite-not-saved:${chatId}:tab:`), "keyed for the acting tab");
      await delay(500);
      assert.equal(a.frames.slice(aFrom).filter(frame => isFavoriteFailure(frame, chatId)).length, 1, "exactly one failure message");
      assert.deepEqual(b.frames.slice(bSettled).filter(frame => isFavoriteFailure(frame, chatId)), [], "the failure never reaches another tab");
      assert.deepEqual(a.frames.slice(aFrom).filter(frame => frame.t === "model-favorites"), [], "no echo for a failed write");
      assert.deepEqual(b.frames.slice(bSettled).filter(frame => frame.t === "model-favorites"), [], "no patch for a failed write");
      assert.equal((await stat(faultPath(server.stateDir))).isDirectory(), true, "the faulting path is untouched");
      assert.equal(await server.document(), null, "no document was created");

      // The unchanged projection still rides a fresh presentation.
      const c = await connectClient(server.origin, server.cookie);
      const cFrom = c.frames.length;
      c.send({ command: "overview/activate", projectId: server.projectId, chatId });
      const tail = await c.waitFor(isShowChat, "tail after the failure", cFrom);
      assert.deepEqual(tail.modelFavorites, {}, "the failed write leaves the projection empty");

      // Remove the fault: the next star succeeds and persists.
      await rm(faultPath(server.stateDir), { recursive: true, force: true });
      const retryFrom = a.frames.length;
      a.send({ command: "chat/option-favorite", projectId: server.projectId, chatId, configId: "model", value: "m2", favorite: true });
      await a.waitFor(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }), "recovered echo", retryFrom);
      assert.deepEqual(JSON.parse((await server.document())!), {
        version: 1,
        records: [{ projectId: server.projectId, agents: { one: { model: ["m2"] } } }],
      }, "the recovery star is durable");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses every star on a corrupt store with config-error and keeps the bytes identical", async function () {
    this.timeout(180_000);
    const corrupt = '{"version":2,"records":[]}\n';
    const server = await sessionServer({
      prepare: async ({ stateDir }) => { await writeFile(join(stateDir, "model-favorites.json"), corrupt); },
    });
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      assert.equal(await server.document(), corrupt, "the fault is seeded verbatim");
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);
      await delay(250);

      b = await connectClient(server.origin, server.cookie);
      const bFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId });
      await b.waitFor(isShowChat, "second tab show-chat", bFrom);
      await delay(250);
      const bSettled = b.frames.length;

      const aFrom = a.frames.length;
      a.send({ command: "chat/option-favorite", projectId: server.projectId, chatId, configId: "model", value: "m2", favorite: true });
      const error = await a.waitFor(frame => isFavoriteFailure(frame, chatId), "corrupt-store favorite failure", aFrom);
      assert.equal(favoriteFailureText(error), "Favorite not saved: config-error");
      await delay(500);
      assert.equal(a.frames.slice(aFrom).filter(frame => isFavoriteFailure(frame, chatId)).length, 1, "exactly one failure message");
      assert.deepEqual(
        [...a.frames.slice(aFrom), ...b.frames.slice(bSettled)].filter(frame => frame.t === "model-favorites"),
        [],
        "no echo reaches any tab",
      );
      assert.equal(await server.document(), corrupt, "the corrupt document is byte-identical");
      assert.deepEqual(isShowChatTail(b.frames)?.modelFavorites, {}, "the presented projection stays empty");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});

describe("server favorite authorization matrix (50-03, MODEL-06)", () => {
  it("refuses every forged, stale, non-model, non-boolean, child-scoped and cross-project favorite with zero effects", async function () {
    this.timeout(240_000);
    const server = await sessionServer();
    let a: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    let e: WsClient | undefined;
    let f: WsClient | undefined;
    try {
      // a: the acting tab, focused on a live agent-`one` chat with options.
      a = await connectClient(server.origin, server.cookie);
      const chatId = await launch(a, server, "one");
      await promptOnce(a, server, chatId, "establish");
      await establishedOptions(a, chatId);
      await delay(250);

      // c: another chat of the SAME project running a different agent.
      c = await connectClient(server.origin, server.cookie);
      const otherAgentChatId = await launch(c, server, "two");
      await promptOnce(c, server, otherAgentChatId, "establish");
      await establishedOptions(c, otherAgentChatId);
      await delay(250);

      // d: a tab bound to ANOTHER project.
      d = await connectClient(server.origin, server.cookie);
      const foreignProjectChatId = await launch(d, server, "two", server.otherProjectId);
      await promptOnce(d, server, foreignProjectChatId, "establish", server.otherProjectId);
      await delay(250);

      // e: a legacy `modes` chat — no favorite-able model picker.
      e = await connectClient(server.origin, server.cookie);
      const legacyChatId = await launch(e, server, "legacy");
      await promptOnce(e, server, legacyChatId, "establish");
      await delay(250);

      // f: a connection holding no chat view at all.
      f = await connectClient(server.origin, server.cookie);
      await delay(100);

      const aFrom = a.frames.length;
      const cFrom = c.frames.length;
      const dFrom = d.frames.length;
      const eFrom = e.frames.length;
      const fFrom = f.frames.length;
      assert.equal(await server.document(), null, "nothing is stored before the matrix runs");

      const star = (chatIdValue: string, extra: Record<string, unknown> = {}) => ({
        command: "chat/option-favorite",
        projectId: server.projectId,
        chatId: chatIdValue,
        configId: "model",
        value: "m2",
        favorite: true,
        ...extra,
      });
      // Every forgery originates from a focused `show-chat` tab unless stated.
      a.send(star(otherAgentChatId)); // foreign chat id
      a.send({ ...star(chatId), projectId: "00000000-0000-4000-8000-000000000000" }); // unknown project
      a.send(star(chatId, { value: "m9" })); // stale/unadvertised value
      a.send(star(chatId, { configId: "thought", value: "on" })); // non-Model category
      a.send(star(chatId, { favorite: "yes" })); // non-boolean state
      f.send(star(chatId)); // outside the chat view / foreign owning chat
      e.send(star(legacyChatId, { value: "m1" })); // legacy modes
      await delay(700);

      assert.equal(await server.document(), null, "no refusal wrote the document");
      for (const [client, from, label] of [
        [a, aFrom, "acting tab"], [c, cFrom, "other agent"], [d, dFrom, "other project"],
        [e, eFrom, "legacy chat"], [f, fFrom, "no chat view"],
      ] as const) {
        const frames = client.frames.slice(from).filter(frame =>
          isFavoriteFailure(frame, chatId) || frame.t === "model-favorites");
        assert.deepEqual(frames, [], `${label}: a refusal emits no favorite message`);
      }

      // The same connection still performs a valid intent, which echoes only
      // inside this project and only to tabs of the same agent.
      const validFrom = a.frames.length;
      a.send(star(chatId));
      await a.waitFor(frame => isFavoritePatch(frame, chatId, { model: ["m2"] }), "valid star after refusals", validFrom);
      assert.deepEqual(JSON.parse((await server.document())!), {
        version: 1,
        records: [{ projectId: server.projectId, agents: { one: { model: ["m2"] } } }],
      });
      await delay(500);
      assert.deepEqual(
        c.frames.slice(cFrom).filter(frame => frame.t === "model-favorites"),
        [],
        "a different agent of the same project is never patched",
      );
      assert.deepEqual(
        d.frames.slice(dFrom).filter(frame => frame.t === "model-favorites"),
        [],
        "another project's tab receives no patch",
      );
      assert.deepEqual(isShowChatTail(d.frames)?.modelFavorites, {}, "another project's tail stays empty");
      assert.deepEqual(isShowChatTail(c.frames)?.modelFavorites, {}, "another agent's tail stays empty");

      // Unstar returns to the empty map; the per-agent keying held throughout.
      const clearFrom = a.frames.length;
      a.send({ ...star(chatId), favorite: false });
      await a.waitFor(frame => isFavoritePatch(frame, chatId, {}), "cleared after the matrix", clearFrom);
      assert.deepEqual(JSON.parse((await server.document())!), { version: 1, records: [] });
    } finally {
      a?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      e?.ws.terminate();
      f?.ws.terminate();
      await server.dispose();
    }
  });
});
