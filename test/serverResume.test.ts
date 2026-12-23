// 49-07 (D-01/D-02/D-05/D-18): the resume handshake over real sockets. A
// refresh inside one server runtime keeps the tab context — selection, draft,
// viewport, still-pending partial-form values and read state — while the agent
// process and its pending request are never recreated or cancelled.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import WebSocket from "ws";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { selectProjectId } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";


type ResumeReply = { t: "tab/resume"; status: "resumed" | "fresh"; token: string; reason?: string };
type Interactions = {
  t: "interactions";
  chatId: string;
  interactions: Array<{ interactionId: string; requestId?: string | number; kind: string; mode?: string }>;
  partialForms?: Record<string, Record<string, unknown>>;
  generation: number;
};
type Overview = { t: "overview"; snapshot: { cards: Array<{ chatId: string; unread?: boolean }> } };


async function resumeServer() {
  const agentDefinitionsFor = (markerPath: string) => {
    const agentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Agent One", env: { SMOKE_MARKER: markerPath } };
    const slowAgentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Slow Agent", env: { SMOKE_MARKER: markerPath, SMOKE_DELAY_INITIALIZE_MS: "4000" } };
    const delayedAgentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Delayed Agent", env: { SMOKE_MARKER: markerPath, SMOKE_DELAY_INITIALIZE_MS: "900" } };
    const failAgentDefinition = {
      command: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(1), 700)"],
      displayName: "Fail Agent",
      env: { SMOKE_MARKER: markerPath },
    };
    return { agentDefinition, slowAgentDefinition, delayedAgentDefinition, failAgentDefinition };
  };
  let projectDir = "";
  let otherDir = "";
  let markerPath = "";
  let definitions: ReturnType<typeof agentDefinitionsFor> | undefined;
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir: makeProjectDir }) => {
      projectDir = await makeProjectDir("project-");
      otherDir = await makeProjectDir("other-");
      markerPath = join(root, "smoke-marker.log");
      definitions = agentDefinitionsFor(markerPath);
      await writeFile(join(root, "agents.json"), JSON.stringify({
        one: definitions.agentDefinition,
        slow: definitions.slowAgentDefinition,
        delayed: definitions.delayedAgentDefinition,
        fail: definitions.failAgentDefinition,
      }));
    },
  });
  const { agentDefinition, slowAgentDefinition, delayedAgentDefinition, failAgentDefinition } = definitions!;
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
    const projectId = await select(projectDir);
    const otherProjectId = await select(otherDir);
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = async (predicate: (lines: string[]) => boolean, label: string, timeoutMs = 10_000): Promise<void> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (predicate(await markerLines())) return;
        await delay(25);
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    const chats = () => runtime.server.projects.get(projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    /** 49-08 (D-01): the pagehide keepalive the browser sends before a reload. */
    const beacon = async (body: unknown): Promise<number> => {
      const response = await fetch(`${origin}/api/tab/pagehide`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      return response.status;
    };
    return { runtime, origin, cookie, projectId, otherProjectId, markerLines, waitForMarker, waitForChatReady, beacon, dispose: runtime.dispose, agentDefinition, slowAgentDefinition, delayedAgentDefinition, failAgentDefinition };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

async function launch(client: WsClient, server: Awaited<ReturnType<typeof resumeServer>>, agentName = "one"): Promise<{ chatId: string }> {
  const launched = await launchViaConsent(client, server.projectId, agentName, { labelPrefix: "" });
  await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
  await server.waitForChatReady(launched.chatId);
  return launched;
}

const isResume = (frame: Frame): frame is Frame & ResumeReply => frame.t === "tab/resume";
const asInteractions = (frame: Frame): Interactions => frame as Frame & Interactions;
const isOverview = (frame: Frame): frame is Frame & Overview => frame.t === "overview";

const agentStarted = async (server: Awaited<ReturnType<typeof resumeServer>>): Promise<number> =>
  (await server.markerLines()).filter(line => line === "agent-started").length;

type Server = Awaited<ReturnType<typeof resumeServer>>;

const markerCount = async (server: Server, prefix: string): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith(prefix)).length;

/** Send one prompt and wait for the agent fixture to start AND finish it. */
async function promptOnce(
  client: WsClient,
  server: Server,
  chatId: string,
  text: string,
  actionId?: string,
): Promise<void> {
  const started = await markerCount(server, "prompt-start:");
  const done = await markerCount(server, "prompt-done");
  client.send({
    command: "chat/send",
    projectId: server.projectId,
    chatId,
    text,
    ...(actionId === undefined ? {} : { actionId }),
  });
  await server.waitForMarker(lines => lines.filter(line => line.startsWith("prompt-start:")).length > started, `prompt ${text}`, 20_000);
  await server.waitForMarker(lines => lines.filter(line => line === "prompt-done").length > done, `prompt done ${text}`, 20_000);
}

describe("server tab resume (49-07, D-01/D-02)", () => {
  it("frees the tab's place on tab/release, and shows the chat to open first after the return", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    const ready = async (extra: Record<string, unknown>): Promise<{ client: WsClient; reply: Frame & ResumeReply; from: number }> => {
      const client = await connectClient(server.origin, server.cookie);
      clients.push(client);
      const from = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId, ...extra });
      return { client, from, reply: await client.waitFor(isResume, "tab/resume", from) as Frame & ResumeReply };
    };
    try {
      const first = await ready({});
      const { token } = first.reply;
      const one = await launch(first.client, server);
      const two = await launchViaConsent(first.client, server.projectId, "delayed", { fromPresentedChat: true });
      await server.waitForChatReady(two.chatId);
      first.client.send({ command: "chat/draft", projectId: server.projectId, chatId: two.chatId, text: "written last" });
      const closed = new Promise<number>(resolve => first.client.ws.once("close", resolve));
      first.client.send({ command: "tab/release", projectId: server.projectId });
      assert.equal(await closed, 1000);

      // At once: no beacon was sent and no time passed.
      const back = await ready({ resumeToken: token, openChatId: one.chatId });
      assert.equal(back.reply.status, "resumed");
      const show = await back.client.waitFor(frame => frame.t === "view", "the first view", back.from);
      assert.equal(show.chatId, one.chatId, "the other chat, shown last, does not flash up");
      back.client.send({ command: "overview/activate", projectId: server.projectId, chatId: two.chatId });
      const other = await back.client.waitFor(frame => frame.t === "view" && frame.chatId === two.chatId, "the other chat", back.from);
      assert.equal(other.draft, "written last", "what was sent before the release counts");

      const closedAgain = new Promise(resolve => back.client.ws.once("close", resolve));
      back.client.send({ command: "tab/release", projectId: server.projectId });
      await closedAgain;
      const gone = await ready({ resumeToken: token, openChatId: "chat-zzzzzzzz-9" });
      assert.equal(gone.reply.status, "resumed");
      const recorded = await gone.client.waitFor(frame => frame.t === "view", "the recorded view", gone.from);
      assert.equal(recorded.chatId, two.chatId);
      await gone.client.waitFor(frame => JSON.stringify(frame).includes("no longer open"), "the notice", gone.from);
      assert.equal(await agentStarted(server), 2);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("restores draft, viewport, form values and unread across a refresh on the same token", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    let clientA: WsClient | undefined;
    let clientB: WsClient | undefined;
    try {
      clientA = await connectClient(server.origin, server.cookie);

      // A token-less first bind is fresh and carries no reason.
      const readyFrom = clientA.frames.length;
      clientA.send({ command: "webview/ready", projectId: server.projectId });
      const fresh = await clientA.waitFor(isResume, "fresh tab/resume", readyFrom) as Frame & ResumeReply;
      assert.equal(fresh.status, "fresh");
      assert.match(fresh.token, /^[A-Za-z0-9_-]{22}$/, "a 22-character base64url token");
      assert.equal("reason" in fresh, false, "a token-less bind reports no reason");
      const token = fresh.token;

      const root = await launch(clientA, server);

      // One prompt appends and then blocks on a root form request.
      const promptFrom = clientA.frames.length;
      clientA.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "elicitation:form" });
      const pending = await clientA.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).interactions.some(card => card.kind === "elicitation" && card.mode === "form"),
        "pending form card",
        promptFrom,
        20_000,
      );
      const card = asInteractions(pending).interactions.find(entry => entry.kind === "elicitation" && entry.mode === "form")!;
      clientA.send({ command: "chat/partial-form", projectId: server.projectId, chatId: root.chatId, interactionId: card.interactionId, values: { note: "sentinel-form-49" } });
      clientA.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "sentinel-draft-49" });
      const append = await clientA.waitFor(
        frame => frame.t === "op" && frame.chatId === root.chatId && (frame.op as { kind?: string }).kind === "append",
        "an append",
        promptFrom,
      );
      const anchorItemId = String((append.op as { item: { id: string } }).item.id);
      clientA.send({ command: "chat/anchor", projectId: server.projectId, chatId: root.chatId, anchorItemId, pinned: false });
      await delay(100);

      const spawnsBefore = await agentStarted(server);
      assert.equal(spawnsBefore, 1, "one agent process for the launched chat");

      // A refresh: the old socket closes, the token survives in sessionStorage.
      clientA.ws.terminate();
      clientA = undefined;
      await delay(300);

      clientB = await connectClient(server.origin, server.cookie);
      const resumeFrom = clientB.frames.length;
      clientB.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const resumed = await clientB.waitFor(isResume, "resumed tab/resume", resumeFrom) as Frame & ResumeReply;
      assert.equal(resumed.status, "resumed");
      assert.equal(resumed.token, token, "the same tab context is reused");
      assert.equal("reason" in resumed, false, "a resumed context needs no reason");

      const show = await clientB.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "resumed show-chat",
        resumeFrom,
      );
      assert.equal(show.draft, "sentinel-draft-49", "the retained draft restores");
      assert.equal(show.anchorItemId, anchorItemId, "the saved viewport anchor restores");

      const interactions = asInteractions(await clientB.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).chatId === root.chatId,
        "resumed interactions",
        resumeFrom,
      ));
      assert.deepEqual(
        interactions.partialForms?.[card.interactionId],
        { note: "sentinel-form-49" },
        "still-pending partial values travel with the context",
      );

      const overview = await clientB.waitFor(
        frame => isOverview(frame) && frame.snapshot.cards.some(entry => entry.chatId === root.chatId),
        "resumed roots snapshot",
        resumeFrom,
      ) as Frame & Overview;
      assert.equal(
        overview.snapshot.cards.find(entry => entry.chatId === root.chatId)?.unread,
        true,
        "an unread root stays unread across the refresh",
      );

      assert.equal(await agentStarted(server), spawnsBefore, "the refresh spawned no second agent");

      // The still-pending request is answerable from the resumed connection.
      clientB.send({
        command: "chat/elicitation-answer",
        projectId: server.projectId,
        chatId: root.chatId,
        interactionId: card.interactionId,
        requestId: card.requestId,
        generation: interactions.generation,
        action: "accept",
        content: { note: "answered after resume" },
      });
      await server.waitForMarker(
        lines => lines.some(line => line.startsWith("elicitation-answer:") && line.includes("answered after resume")),
        "the resumed connection answered the pending form",
      );
    } finally {
      clientA?.ws.terminate();
      clientB?.ws.terminate();
      await server.dispose();
    }
  });

  it("mints a distinct fresh context for duplicate, unknown and foreign tokens and refuses a malformed one", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const source = await connectClient(server.origin, server.cookie);
      clients.push(source);
      const sourceFrom = source.frames.length;
      source.send({ command: "webview/ready", projectId: server.projectId });
      const sourceReply = await source.waitFor(isResume, "source token", sourceFrom) as Frame & ResumeReply;
      const sourceToken = sourceReply.token;
      assert.notEqual(sourceToken, source.tabId, "the context token is never the connection tabId");

      const root = await launch(source, server);
      source.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "source-draft-49" });
      await delay(100);

      // A live source with no beacon is a native Duplicate: fresh + a NEW token.
      const duplicate = await connectClient(server.origin, server.cookie);
      clients.push(duplicate);
      const sourceWatch = source.frames.length;
      const duplicateFrom = duplicate.frames.length;
      duplicate.send({ command: "webview/ready", projectId: server.projectId, resumeToken: sourceToken });
      const duplicateReply = await duplicate.waitFor(isResume, "duplicate reply", duplicateFrom) as Frame & ResumeReply;
      assert.equal(duplicateReply.status, "fresh");
      assert.equal(duplicateReply.reason, "duplicate");
      assert.notEqual(duplicateReply.token, sourceToken, "a duplicate never receives the source token");
      assert.doesNotMatch(duplicateReply.token, new RegExp(`^${source.tabId}$`));
      const duplicateShow = await duplicate.waitFor(
        frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId,
        "duplicate presentation",
        duplicateFrom,
      );
      assert.equal("draft" in duplicateShow, false, "the source's draft never crosses to the duplicate");

      await delay(250);
      assert.equal(
        source.frames.slice(sourceWatch).some(frame => frame.t === "tab/resume"),
        false,
        "B's handshake produces no tab/resume frame on A",
      );
      assert.equal(JSON.stringify(source.frames).includes(sourceToken), true, "A only ever saw its own token");
      assert.equal(
        JSON.stringify(duplicate.frames).includes("source-draft-49"),
        false,
        "no source draft text reaches the duplicate",
      );

      // A token minted in this project presented for another project discloses
      // nothing: that project's store has no such context.
      const foreign = await connectClient(server.origin, server.cookie);
      clients.push(foreign);
      const foreignFrom = foreign.frames.length;
      foreign.send({ command: "webview/ready", projectId: server.otherProjectId, resumeToken: sourceToken });
      const foreignReply = await foreign.waitFor(isResume, "foreign-project reply", foreignFrom) as Frame & ResumeReply;
      assert.equal(foreignReply.status, "fresh");
      assert.equal(foreignReply.reason, "unknown");
      assert.notEqual(foreignReply.token, sourceToken);
      await delay(200);
      assert.equal(
        JSON.stringify(foreign.frames).includes("source-draft-49"),
        false,
        "a foreign-project claim discloses no state",
      );

      // A well-formed token this server never minted is unknown, never evicted.
      const never = await connectClient(server.origin, server.cookie);
      clients.push(never);
      const neverFrom = never.frames.length;
      never.send({ command: "webview/ready", projectId: server.projectId, resumeToken: "A".repeat(22) });
      const neverReply = await never.waitFor(isResume, "unknown-token reply", neverFrom) as Frame & ResumeReply;
      assert.equal(neverReply.status, "fresh");
      assert.equal(neverReply.reason, "unknown");

      // A malformed token is refused by authority: no handshake, no bind.
      const malformed = await connectClient(server.origin, server.cookie);
      clients.push(malformed);
      const malformedFrom = malformed.frames.length;
      malformed.send({ command: "webview/ready", projectId: server.projectId, resumeToken: "a".repeat(21) });
      malformed.send({ command: "webview/ready", projectId: server.projectId, resumeToken: `${"a".repeat(11)}/${"b".repeat(10)}` });
      await delay(300);
      const malformedFrames = malformed.frames.slice(malformedFrom);
      assert.deepEqual(malformedFrames.filter(frame => frame.t === "tab/resume"), [], "a malformed token resumes nothing");
      assert.deepEqual(malformedFrames.filter(frame => frame.t === "view"), [], "a malformed token presents nothing");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("reports a fresh context with reason evicted after the detached cap releases it", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const first = await connectClient(server.origin, server.cookie);
      clients.push(first);
      const firstFrom = first.frames.length;
      first.send({ command: "webview/ready", projectId: server.projectId });
      const firstReply = await first.waitFor(isResume, "first token", firstFrom) as Frame & ResumeReply;
      const evictedToken = firstReply.token;
      first.ws.terminate();
      await delay(120);

      // The documented cap is 32 disconnected contexts; the 33rd forces the
      // least-recently-detached one (the first) out.
      for (let index = 0; index < 33; index += 1) {
        const filler = await connectClient(server.origin, server.cookie);
        clients.push(filler);
        const from = filler.frames.length;
        filler.send({ command: "webview/ready", projectId: server.projectId });
        await filler.waitFor(isResume, "filler token", from);
        filler.ws.terminate();
        await delay(30);
      }

      const later = await connectClient(server.origin, server.cookie);
      clients.push(later);
      const laterFrom = later.frames.length;
      later.send({ command: "webview/ready", projectId: server.projectId, resumeToken: evictedToken });
      const reply = await later.waitFor(isResume, "evicted reply", laterFrom) as Frame & ResumeReply;
      assert.equal(reply.status, "fresh");
      assert.equal(reply.reason, "evicted");
      assert.notEqual(reply.token, evictedToken, "the evicted token is replaced");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("detaches the old context when a state-free connection follows another project", async function () {
    this.timeout(60_000);
    const server = await resumeServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const firstFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId });
      const first = await client.waitFor(isResume, "first project token", firstFrom) as Frame & ResumeReply;

      const switchFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.otherProjectId });
      const second = await client.waitFor(isResume, "second project token", switchFrom) as Frame & ResumeReply;
      assert.notEqual(second.token, first.token, "each project owns its own contexts");

      const backFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId, resumeToken: first.token });
      const back = await client.waitFor(isResume, "back to the first project", backFrom) as Frame & ResumeReply;
      assert.equal(back.status, "resumed", "the detached first context is still resumable");
      assert.equal(back.token, first.token);
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("replays an accepted action id from the same context and never from a duplicate", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const source = await connectClient(server.origin, server.cookie);
      clients.push(source);
      const readyFrom = source.frames.length;
      source.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await source.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(source, server);

      const runtime = server.runtime.server.projects.get(server.projectId)!;
      const acceptance = () => runtime.application()!.service.acceptance();

      const actionId = "resume-action-49";
      const promptsBefore = (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;
      await promptOnce(source, server, root.chatId, "replay-resume-49", actionId);
      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length,
        promptsBefore + 1,
        "the first send prompts once",
      );
      assert.equal(acceptance().byOwner(token).map(record => record.actionId).includes(actionId), true, "the record is owned by the context token");
      assert.equal(acceptance().byOwner(source.tabId).length, 0, "the connection tabId owns no acceptance");

      source.ws.terminate();
      await delay(250);

      const resumed = await connectClient(server.origin, server.cookie);
      clients.push(resumed);
      const resumedFrom = resumed.frames.length;
      resumed.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reply = await resumed.waitFor(isResume, "resumed token", resumedFrom) as Frame & ResumeReply;
      assert.equal(reply.status, "resumed");
      await resumed.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "resumed chat", resumedFrom);

      const replayFrom = resumed.frames.length;
      resumed.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "replay-resume-49", actionId });
      await delay(400);
      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length,
        promptsBefore + 1,
        "the same action id replays the record instead of prompting again",
      );
      assert.deepEqual(
        resumed.frames.slice(replayFrom).filter(frame => frame.t === "prompt-error"),
        [],
        "a replay posts no error",
      );

      // A duplicate context owns a different token: the same action id is a
      // distinct submission, never a lookup into the source's record.
      const duplicate = await connectClient(server.origin, server.cookie);
      clients.push(duplicate);
      const duplicateFrom = duplicate.frames.length;
      duplicate.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const duplicateReply = await duplicate.waitFor(isResume, "duplicate token", duplicateFrom) as Frame & ResumeReply;
      assert.equal(duplicateReply.reason, "duplicate");
      assert.equal(acceptance().byOwner(duplicateReply.token).length, 0, "a duplicate inherits no acceptance record");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps retained stopped work addressable across a refresh and only for its own context", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const source = await connectClient(server.origin, server.cookie);
      clients.push(source);
      const readyFrom = source.frames.length;
      source.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await source.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(source, server);

      await promptOnce(source, server, root.chatId, "stop-resume-49");
      source.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "retained-stop-49" });
      await delay(100);

      const stopFrom = source.frames.length;
      source.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      await source.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "stop decision", stopFrom);
      source.send({ command: "chat/close-stop", projectId: server.projectId, chatId: root.chatId });
      const stopped = await source.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", stopFrom);
      const recordId = String(stopped.recordId);
      assert.ok(recordId.length > 0, "the stopping tab owns a retained record");
      assert.equal(server.runtime.server.projects.get(server.projectId)!.stoppedChats.stoppedWork(token).length, 1, "the record is keyed by the context token");

      source.ws.terminate();
      await delay(250);

      const resumed = await connectClient(server.origin, server.cookie);
      clients.push(resumed);
      const resumedFrom = resumed.frames.length;
      resumed.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      assert.equal((await resumed.waitFor(isResume, "resumed token", resumedFrom) as Frame & ResumeReply).status, "resumed");
      resumed.send({ command: "stop/recover", projectId: server.projectId, recordId });
      const recovered = await resumed.waitFor(frame => frame.t === "stop/recovered", "recovered after resume", resumedFrom);
      assert.equal(recovered.text, "retained-stop-49", "the retained draft is recoverable after the refresh");

      // A fresh duplicate token can never address the source's record.
      const duplicate = await connectClient(server.origin, server.cookie);
      clients.push(duplicate);
      const duplicateFrom = duplicate.frames.length;
      duplicate.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const duplicateReply = await duplicate.waitFor(isResume, "duplicate token", duplicateFrom) as Frame & ResumeReply;
      assert.equal(duplicateReply.reason, "duplicate");
      duplicate.send({ command: "stop/recover", projectId: server.projectId, recordId });
      await delay(300);
      assert.deepEqual(
        duplicate.frames.slice(duplicateFrom).filter(frame => typeof frame.t === "string" && frame.t.startsWith("stop/")),
        [],
        "a duplicate lists and recovers nothing",
      );
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("releases an evicted context's acceptance payloads and retained stopped work", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const source = await connectClient(server.origin, server.cookie);
      clients.push(source);
      const readyFrom = source.frames.length;
      source.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await source.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(source, server);
      const runtime = server.runtime.server.projects.get(server.projectId)!;
      const acceptance = () => runtime.application()!.service.acceptance();

      await promptOnce(source, server, root.chatId, "evict-resume-49", "evict-action-49");
      source.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "evict-retained-49" });
      await delay(100);
      const stopFrom = source.frames.length;
      source.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      await source.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "stop decision", stopFrom);
      source.send({ command: "chat/close-stop", projectId: server.projectId, chatId: root.chatId });
      await source.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", stopFrom);

      assert.ok(acceptance().pendingTextChars(token) > 0, "the context owns live acceptance text");
      assert.equal(runtime.stoppedChats.stoppedWork(token).length, 1, "the context owns its retained work");

      source.ws.terminate();
      await delay(150);
      for (let index = 0; index < 33; index += 1) {
        const filler = await connectClient(server.origin, server.cookie);
        clients.push(filler);
        const from = filler.frames.length;
        filler.send({ command: "webview/ready", projectId: server.projectId });
        await filler.waitFor(isResume, "filler token", from);
        filler.ws.terminate();
        await delay(30);
      }

      assert.equal(acceptance().pendingTextChars(token), 0, "eviction releases the acceptance payloads");
      assert.equal(acceptance().byOwner(token).length, 0, "no payload-retaining record survives");
      assert.deepEqual(runtime.stoppedChats.stoppedWork(token), [], "eviction discards the retained stopped work");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("beacon-marks a live context and fences the still-open old socket on resume", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);

      // The beacon records that this context's tab is going away.
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204, "the beacon is accepted");

      // The new socket arrives while A is still open: the beacon wins.
      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reply = await b.waitFor(isResume, "resumed reply", bFrom) as Frame & ResumeReply;
      assert.equal(reply.status, "resumed");
      assert.equal(reply.token, token, "the same tab context");

      const superseded = await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);
      assert.deepEqual(Object.keys(superseded), ["t"], "the frame carries no identity, draft or receipt");

      // From here on the old connection is fenced: no command, no frame.
      const aAfter = a.frames.length;
      a.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "fenced-draft-49" });
      a.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "fenced-send-49" });
      const promptsBefore = (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;

      const bBefore = b.frames.length;
      await promptOnce(b, server, root.chatId, "after-handover-49");
      await b.waitFor(
        frame => frame.t === "op" && frame.chatId === root.chatId && (frame.op as { kind?: string }).kind === "append",
        "the owner receives the agent ops",
        bBefore,
      );

      assert.equal(
        (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length,
        promptsBefore + 1,
        "only the owner's send reached the agent",
      );
      assert.deepEqual(a.frames.slice(aAfter), [], "the superseded connection receives no further frame of any kind");
      assert.equal(
        server.runtime.server.projects.get(server.projectId)!.tabContexts().get(token)!.viewContext.draft().kind,
        "absent",
        "the fenced draft never reached the shared context",
      );

      await delay(200);
      assert.equal(a.ws.readyState, WebSocket.OPEN, "the server never closes the superseded socket");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps an accepted pre-handover outcome in the context and leaves the fenced frames untouched", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);
      const acceptance = () => server.runtime.server.projects.get(server.projectId)!.application()!.service.acceptance();

      const actionId = "handover-action-49";
      await promptOnce(a, server, root.chatId, "pre-handover-49", actionId);

      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);
      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      assert.equal((await b.waitFor(isResume, "resumed", bFrom) as Frame & ResumeReply).status, "resumed");
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);
      const aAfter = a.frames.length;
      await delay(250);

      const record = acceptance().byOwner(token).find(entry => entry.actionId === actionId);
      assert.ok(record !== undefined, "the accepted outcome stays with the context token");
      assert.equal(record.outcome, "sent", "the pre-handover outcome is settled");
      assert.deepEqual(a.frames.slice(aAfter), [], "the displaced connection receives nothing after the superseded frame");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a superseded connection's draft without touching the new owner's draft", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "draft-handover-49");
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await b.waitFor(isResume, "resumed", bFrom);
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);

      const aAfter = a.frames.length;
      a.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "fenced-draft-49" });
      b.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "owner-draft-49" });
      await delay(250);

      assert.equal(
        server.runtime.server.projects.get(server.projectId)!.tabContexts().get(token)!.viewContext.draft().kind,
        "present",
        "the owner's draft is stored",
      );
      assert.equal(
        (server.runtime.server.projects.get(server.projectId)!.tabContexts().get(token)!.viewContext.draft() as { text: string }).text,
        "owner-draft-49",
        "the fenced draft never overwrote the owner's",
      );
      assert.deepEqual(a.frames.slice(aAfter), [], "the fenced connection receives nothing");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("supersedes exactly one displaced connection per beacon-backed resume when resumes flap", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "flap-handover-49");

      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);
      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      assert.equal((await b.waitFor(isResume, "b resumed", bFrom) as Frame & ResumeReply).status, "resumed");
      await a.waitFor(frame => frame.t === "tab/superseded", "a superseded", readyFrom);

      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);
      const c = await connectClient(server.origin, server.cookie);
      clients.push(c);
      const cFrom = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      assert.equal((await c.waitFor(isResume, "c resumed", cFrom) as Frame & ResumeReply).status, "resumed");
      await b.waitFor(frame => frame.t === "tab/superseded", "b superseded", bFrom);
      await delay(200);

      assert.equal(a.frames.filter(frame => frame.t === "tab/superseded").length, 1, "A is superseded exactly once");
      assert.equal(b.frames.filter(frame => frame.t === "tab/superseded").length, 1, "B is superseded exactly once");
      const store = server.runtime.server.projects.get(server.projectId)!.tabContexts();
      assert.equal(store.get(token)!.owner?.tabId, c.tabId, "C owns the context");
      assert.equal(c.frames.filter(frame => frame.t === "tab/superseded").length, 0);
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps the new owner active when the superseded connection later closes", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "late-close-49");
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await b.waitFor(isResume, "resumed", bFrom);
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);

      // The displaced tab closes: it never owned the context any more.
      a.ws.terminate();
      clients.splice(clients.indexOf(a), 1);
      await delay(300);

      const store = server.runtime.server.projects.get(server.projectId)!.tabContexts();
      assert.equal(store.get(token)!.owner?.tabId, b.tabId, "the new owner survives the old socket's close");

      b.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "after-late-close-49" });
      await delay(150);
      assert.equal(store.get(token)!.viewContext.draft().kind, "present", "the new owner's command is still accepted");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("treats a live source without a beacon as a duplicate and never supersedes it", async function () {
    this.timeout(60_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);
      const aAfter = a.frames.length;

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reply = await b.waitFor(isResume, "duplicate reply", bFrom) as Frame & ResumeReply;
      assert.equal(reply.status, "fresh");
      assert.equal(reply.reason, "duplicate");
      await delay(300);

      assert.deepEqual(
        a.frames.slice(aAfter).filter(frame => frame.t === "tab/superseded"),
        [],
        "a native Duplicate never supersedes the source",
      );
      const store = server.runtime.server.projects.get(server.projectId)!.tabContexts();
      assert.equal(store.get(token)!.owner?.tabId, a.tabId, "the source keeps its context");
      assert.notEqual(store.get(reply.token)?.owner?.tabId, undefined, "the duplicate owns its own context");
      void root;
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps a superseded connection silent through a later membership change", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "membership-handover-49");
      assert.equal(await server.beacon({ projectId: server.projectId, token }), 204);

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await b.waitFor(isResume, "resumed", bFrom);
      await a.waitFor(frame => frame.t === "tab/superseded", "superseded frame", readyFrom);
      const aAfter = a.frames.length;

      // The owner stops the idle chat: only the owner may react to the
      // membership change.
      b.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      const application = server.runtime.server.projects.get(server.projectId)!.application()!;
      const started = Date.now();
      while (application.registry.get(root.chatId) !== undefined) {
        if (Date.now() - started > 10_000) throw new Error("timed out waiting for the chat to retire");
        await delay(25);
      }
      await delay(250);

      assert.deepEqual(a.frames.slice(aAfter), [], "a superseded connection emits no stop/ended and keeps its last facts");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });

  it("a token-only reload handshake that resolves fresh restores the launcher, never the latest chat", async function () {
    this.timeout(90_000);
    const server = await resumeServer();
    let live: WsClient | undefined;
    let reload: WsClient | undefined;
    try {
      live = await connectClient(server.origin, server.cookie);
      const readyFrom = live.frames.length;
      live.send({ command: "webview/ready", projectId: server.projectId });
      await live.waitFor(isResume, "live token", readyFrom);
      await launch(live, server);

      // A launcher/stopped tab or an evicted context reloads with its token
      // only: the decision is fresh and no chat hint exists (WR-12).
      reload = await connectClient(server.origin, server.cookie);
      const from = reload.frames.length;
      reload.send({
        command: "webview/ready",
        projectId: server.projectId,
        resumeToken: "A".repeat(22),
        reloadRestore: true,
      });
      const reply = await reload.waitFor(isResume, "fresh reload reply", from) as Frame & ResumeReply;
      assert.equal(reply.status, "fresh");
      await reload.waitFor(frame => frame.t === "view" && frame.view === "welcome", "launcher after a fresh reload", from);
      await delay(300);
      assert.deepEqual(
        reload.frames.slice(from).filter(frame => frame.t === "view" && frame.view === "show-chat"),
        [],
        "the project's latest live chat is not auto-presented",
      );
    } finally {
      live?.ws.terminate();
      reload?.ws.terminate();
      await server.dispose();
    }
  });

});

// 49-09 (D-07/D-08, A-1 shell-install-shell-gating): every resume delivers the
// complete root tail. The chat the client reports as mounted is installed in
// place from snapshot + meta frames — never a second `view show-chat`.
describe("server resume snapshot (49-09, D-07/D-08)", () => {
  const TAIL_TAGS = new Set([
    "snapshot",
    "turn",
    "interactions",
    "auth",
    "session-meta",
    "model-favorites",
    "queued-prompts",
    "failed-work",
    "turn-health",
    "tab/restore",
  ]);
  const tailTags = (frames: Frame[]): string[] =>
    frames.map(frame => String(frame.t)).filter(tag => TAIL_TAGS.has(tag));
  const isView = (view: string) => (frame: Frame): boolean => frame.t === "view" && frame.view === view;
  const isAppend = (chatId: string) => (frame: Frame): boolean =>
    frame.t === "op" && frame.chatId === chatId && (frame.op as { kind?: string }).kind === "append";
  const isChatFrame = (type: string, chatId: string) => (frame: Frame): boolean =>
    frame.t === type && frame.chatId === chatId;

  /** Launch one chat, retain a draft and an anchor on the given connection. */
  async function presentWithDraft(
    client: WsClient,
    server: Server,
    label: string,
  ): Promise<{ chatId: string; anchorItemId: string; draft: string }> {
    const root = await launch(client, server);
    const from = client.frames.length;
    await promptOnce(client, server, root.chatId, label);
    const append = await client.waitFor(isAppend(root.chatId), "an append", from);
    const anchorItemId = String((append.op as { item: { id: string } }).item.id);
    const draft = `${label}-draft`;
    client.send({ command: "chat/anchor", projectId: server.projectId, chatId: root.chatId, anchorItemId, pinned: false });
    client.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: draft });
    await delay(120);
    return { chatId: root.chatId, anchorItemId, draft };
  }

  it("installs a complete snapshot in place for the mounted chat without a show-chat", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const { chatId, anchorItemId, draft } = await presentWithDraft(a, server, "mounted-tail-49");
      const spawns = await agentStarted(server);

      a.ws.terminate();
      a = undefined;
      await delay(250);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token, mountedChatId: chatId });
      assert.equal((await b.waitFor(isResume, "resumed token", from) as Frame & ResumeReply).status, "resumed");

      const snapshot = await b.waitFor(isChatFrame("snapshot", chatId), "resumed snapshot", from);
      assert.equal(typeof snapshot.rev, "number", "the snapshot carries its base revision");
      assert.equal(snapshot.anchorItemId, anchorItemId, "the saved anchor rides the snapshot");
      assert.equal(snapshot.pinned, false);

      const restore = await b.waitFor(frame => frame.t === "tab/restore", "tab/restore", from);
      assert.equal(restore.chatId, chatId);
      assert.equal(restore.draft, draft, "only this context's retained draft is restored");
      assert.equal(typeof restore.draftRevision, "number");
      assert.equal(restore.anchorItemId, anchorItemId);
      assert.equal(restore.pinned, false);
      await delay(350);

      const frames = b.frames.slice(from);
      assert.deepEqual(
        tailTags(frames),
        ["snapshot", "turn", "interactions", "auth", "session-meta", "model-favorites", "queued-prompts", "failed-work", "turn-health", "tab/restore"],
        "the complete D-07 root tail, in order",
      );
      assert.deepEqual(frames.filter(isView("show-chat")), [], "the mounted chat is installed in place, never re-shown");

      const meta = frames.find(frame => frame.t === "session-meta")!;
      assert.equal(typeof meta.bannerTitle, "string", "session-meta carries the session title");
      assert.equal("usage" in meta, true);
      assert.equal("availableCommands" in meta, true);
      assert.equal("sessionOptions" in meta, true);
      assert.equal(meta.autoApprove, false);
      assert.equal(typeof (meta.header as { title?: unknown } | null)?.title, "string", "session-meta carries the header");

      assert.equal((frames.find(frame => frame.t === "queued-prompts")!).count, 0, "the queue projection rides the tail");
      assert.equal((frames.find(frame => frame.t === "turn-health")!).health, null, "turn health rides the tail");
      assert.deepEqual((frames.find(frame => frame.t === "model-favorites")!).favorites, {});

      assert.equal(await agentStarted(server), spawns, "the in-place install spawned no second agent");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("re-presents the resumed selection with the full show-chat meta and the same tail when no mount is reported", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const { chatId, anchorItemId, draft } = await presentWithDraft(a, server, "reload-tail-49");

      a.ws.terminate();
      a = undefined;
      await delay(250);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await b.waitFor(isResume, "resumed token", from);
      const show = await b.waitFor(isView("show-chat"), "resumed show-chat", from);
      assert.equal(show.chatId, chatId);
      assert.equal(show.draft, draft);
      assert.equal(show.anchorItemId, anchorItemId);
      await delay(350);

      const frames = b.frames.slice(from);
      assert.deepEqual(
        tailTags(frames),
        ["snapshot", "turn", "interactions", "auth", "session-meta", "model-favorites", "queued-prompts", "failed-work", "turn-health"],
        "the same snapshot prelude and meta tail follows show-chat",
      );

      for (const field of ["usage", "bannerTitle", "availableCommands", "sessionOptions", "modelFavorites", "header", "autoApprove"]) {
        assert.equal(field in show, true, `show-chat carries ${field}`);
      }
      assert.equal(typeof (show.header as { title?: unknown } | null)?.title, "string");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("treats a mounted chat id that is not the context's selection as absent", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "source token", readyFrom) as Frame & ResumeReply).token;
      const { chatId } = await presentWithDraft(a, server, "foreign-mount-49");

      a.ws.terminate();
      a = undefined;
      await delay(250);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token, mountedChatId: "chat-999999" });
      await b.waitFor(isResume, "resumed token", from);
      const show = await b.waitFor(isView("show-chat"), "show-chat fallback", from);
      assert.equal(show.chatId, chatId, "the context's own selection is presented");
      await delay(300);
      assert.deepEqual(b.frames.slice(from).filter(frame => frame.t === "tab/restore"), [], "no in-place install for a foreign mount");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  // 49-09 (D-10): a detected gap asks for a fresh snapshot pair for one root.
  it("re-snapshots a presented root silently with a fresh snapshot pair", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const readyFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId });
      await client.waitFor(isResume, "token", readyFrom);
      const { chatId } = await presentWithDraft(client, server, "resync-49");

      const prompts = (await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length;
      const sessions = (await server.markerLines()).filter(line => line === "session-new").length;
      const spawns = await agentStarted(server);
      const from = client.frames.length;
      client.send({ command: "chat/resync", projectId: server.projectId, chatId });

      const snapshot = await client.waitFor(isChatFrame("snapshot", chatId), "fresh snapshot", from);
      assert.equal(typeof snapshot.rev, "number", "the resync carries a base revision");
      await client.waitFor(frame => frame.t === "tab/restore" && frame.chatId === chatId, "resync tail", from);
      await delay(300);

      const frames = client.frames.slice(from);
      assert.deepEqual(
        tailTags(frames),
        ["snapshot", "turn", "interactions", "auth", "session-meta", "model-favorites", "queued-prompts", "failed-work", "turn-health", "tab/restore"],
        "the resync re-runs the whole in-place tail",
      );
      assert.deepEqual(frames.filter(isView("show-chat")), [], "a resync never re-mounts the root");
      assert.equal((await server.markerLines()).filter(line => line.startsWith("prompt-start:")).length, prompts, "a resync replays no user action");
      assert.equal((await server.markerLines()).filter(line => line === "session-new").length, sessions, "a resync issues no ACP request");
      assert.equal(await agentStarted(server), spawns, "a resync spawns nothing");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("refuses a resync for a chat this view does not present, another project or an unknown key", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let client: WsClient | undefined;
    try {
      client = await connectClient(server.origin, server.cookie);
      const readyFrom = client.frames.length;
      client.send({ command: "webview/ready", projectId: server.projectId });
      await client.waitFor(isResume, "token", readyFrom);
      const first = await presentWithDraft(client, server, "resync-refuse-49");
      // A second live root created outside this connection's view: it is
      // live, but this tab never presented it.
      const runtime = server.runtime.server.projects.get(server.projectId)!;
      const second = await runtime.application()!.service.startConversation(
        { name: "one", agentDefinition: server.agentDefinition },
        { cwdDir: runtime.canonicalDir },
      );
      assert.equal(second.status, "started");
      const secondChatId = (second as { chatId: string }).chatId;
      assert.notEqual(first.chatId, secondChatId);

      const from = client.frames.length;
      client.send({ command: "chat/resync", projectId: server.projectId, chatId: secondChatId });
      client.send({ command: "chat/resync", projectId: server.otherProjectId, chatId: first.chatId });
      client.send({ command: "chat/resync", projectId: server.projectId, chatId: secondChatId, forgedExtraField: true });
      await delay(400);

      const frames = client.frames.slice(from);
      assert.deepEqual(frames.filter(frame => frame.t === "snapshot"), [], "no refusal re-snapshots anything");
      assert.deepEqual(frames.filter(frame => frame.t === "resync-failed"), [], "no refusal claims a failed resync");
      assert.deepEqual(frames.filter(isView("show-chat")), [], "no refusal changes the presentation");
    } finally {
      client?.ws.terminate();
      await server.dispose();
    }
  });

  it("answers resync-failed for a root stopped by another tab", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      await a.waitFor(isResume, "token", readyFrom);
      const root = await launch(a, server);
      await promptOnce(a, server, root.chatId, "resync-stopped-49");

      const z = await connectClient(server.origin, server.cookie);
      clients.push(z);
      const zFrom = z.frames.length;
      z.send({ command: "webview/ready", projectId: server.projectId });
      await z.waitFor(isResume, "z token", zFrom);
      z.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      const stopped = await z.waitFor(
        frame => (frame.t === "stop/stopped" || frame.t === "stop/decision") && frame.chatId === root.chatId,
        "stop outcome",
        zFrom,
      );
      if (stopped.t === "stop/decision") {
        z.send({ command: "chat/close-stop", projectId: server.projectId, chatId: root.chatId });
        await z.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", zFrom);
      }
      const application = server.runtime.server.projects.get(server.projectId)!.application()!;
      const deadline = Date.now() + 10_000;
      while (application.registry.get(root.chatId) !== undefined) {
        if (Date.now() > deadline) throw new Error("timed out waiting for the root to retire");
        await delay(25);
      }
      await delay(150);

      const resyncFrom = a.frames.length;
      a.send({ command: "chat/resync", projectId: server.projectId, chatId: root.chatId });
      const failed = await a.waitFor(frame => frame.t === "resync-failed", "resync-failed", resyncFrom);
      assert.equal(failed.chatId, root.chatId);
      assert.deepEqual(a.frames.slice(resyncFrom).filter(frame => frame.t === "snapshot"), [], "a dead root is never re-snapshotted");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
  // 49-09 (D-09/D-02): the resumed tab returns to its valid surface — a root
  // that ended while away is named, never replaced.
  async function stopFromAnotherTab(server: Server, chatId: string): Promise<void> {
    const z = await connectClient(server.origin, server.cookie);
    try {
      const from = z.frames.length;
      z.send({ command: "webview/ready", projectId: server.projectId });
      await z.waitFor(isResume, "stopping tab token", from);
      z.send({ command: "chat/stop", projectId: server.projectId, chatId });
      const outcome = await z.waitFor(
        frame => (frame.t === "stop/stopped" || frame.t === "stop/decision") && frame.chatId === chatId,
        "stop outcome",
        from,
      );
      if (outcome.t === "stop/decision") {
        z.send({ command: "chat/close-stop", projectId: server.projectId, chatId });
        await z.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === chatId, "stopped", from);
      }
      const application = server.runtime.server.projects.get(server.projectId)!.application()!;
      const deadline = Date.now() + 10_000;
      while (application.registry.get(chatId) !== undefined) {
        if (Date.now() > deadline) throw new Error("timed out waiting for the root to retire");
        await delay(25);
      }
    } finally {
      z.ws.terminate();
    }
  }

  it("names the selected root that ended while the tab was away and presents no other root", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);

      a.ws.terminate();
      a = undefined;
      await delay(250);
      await stopFromAnotherTab(server, root.chatId);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const ended = await b.waitFor(frame => frame.t === "tab/ended", "tab/ended", from);
      assert.equal(ended.chatId, root.chatId);
      assert.equal(typeof ended.title, "string");
      assert.ok(String(ended.title).length > 0, "the ended surface names the conversation");
      const stoppedSurface = await b.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped surface", from);
      assert.equal(stoppedSurface.recordId, null, "no retained work exists for this tab");
      await delay(300);

      const frames = b.frames.slice(from);
      assert.deepEqual(frames.filter(isView("show-chat")), [], "no successor or other root is presented");
      assert.deepEqual(frames.filter(frame => frame.t === "snapshot"), [], "no half-empty view is installed");

      // WR-18: the news was delivered once. A second resume restores the
      // stopped launcher quietly instead of repeating the claim.
      b.ws.terminate();
      b = undefined;
      await delay(250);
      c = await connectClient(server.origin, server.cookie);
      const againFrom = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await c.waitFor(frame => frame.t === "view" && frame.view === "welcome", "launcher after the second resume", againFrom);
      await c.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped surface after the second resume", againFrom);
      await delay(300);
      assert.deepEqual(
        c.frames.slice(againFrom).filter(frame => frame.t === "tab/ended"),
        [],
        "the ended-away claim is never repeated",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("keeps retained stopped work reachable after a self-stopped tab reloads without an ended-away claim", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "token", readyFrom) as Frame & ResumeReply).token;
      const root = await launch(a, server);
      a.send({ command: "chat/draft", projectId: server.projectId, chatId: root.chatId, text: "retained-ended-49" });
      await delay(100);
      const stopFrom = a.frames.length;
      a.send({ command: "chat/stop", projectId: server.projectId, chatId: root.chatId });
      const outcome = await a.waitFor(frame => frame.t === "stop/decision" && frame.chatId === root.chatId, "stop decision", stopFrom);
      a.send({ command: "chat/close-stop", projectId: server.projectId, chatId: root.chatId });
      const stopped = await a.waitFor(frame => frame.t === "stop/stopped" && frame.chatId === root.chatId, "stopped", stopFrom);
      const recordId = String(stopped.recordId);
      assert.ok(recordId.length > 0);
      void outcome;

      a.ws.terminate();
      a = undefined;
      await delay(250);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      // WR-13: this tab was present when it stopped the root itself — the
      // resume restores the launcher with its retained-work controls and must
      // never claim the conversation "ended while this tab was away".
      const stoppedSurface = await b.waitFor(
        frame => frame.t === "stop/stopped" && frame.chatId === root.chatId,
        "stopped surface after resume",
        from,
      );
      assert.equal(stoppedSurface.recordId, recordId);
      await b.waitFor(frame => frame.t === "view" && frame.view === "welcome", "launcher after resume", from);
      await delay(200);
      assert.deepEqual(b.frames.slice(from).filter(frame => frame.t === "tab/ended"), [], "no ended-while-away notice");
      b.send({ command: "stop/recover", projectId: server.projectId, recordId });
      const recovered = await b.waitFor(frame => frame.t === "stop/recovered", "retained work after resume", from);
      assert.equal(recovered.text, "retained-ended-49");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("presents a launch that completed while the tab was away", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "token", readyFrom) as Frame & ResumeReply).token;
      const launchedFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "delayed" });
      const consent = await a.waitFor(isView("consent"), "delayed consent", launchedFrom);
      a.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      await server.waitForMarker(lines => lines.includes("agent-started"), "delayed agent spawn");

      a.ws.terminate();
      a = undefined;
      await delay(1800);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const show = await b.waitFor(isView("show-chat"), "the completed launch is presented", from, 20_000);
      assert.equal(typeof show.chatId, "string");
      await delay(300);
      assert.deepEqual(
        b.frames.slice(from).filter(frame => frame.t === "notice" && String(frame.text).startsWith("Launch failed")),
        [],
        "a completed launch reports no failure",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("surfaces a launch failure once on resume and then clears it", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "token", readyFrom) as Frame & ResumeReply).token;
      const launchedFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "fail" });
      const consent = await a.waitFor(isView("consent"), "fail consent", launchedFrom);
      a.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      // The failing agent definition exits after 700 ms and writes no marker: give the
      // launch a deterministic in-flight window, then disconnect.
      await delay(300);

      a.ws.terminate();
      a = undefined;
      await delay(1600);

      b = await connectClient(server.origin, server.cookie);
      const firstFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const notice = await b.waitFor(
        frame => frame.t === "notice" && String(frame.text).startsWith("Launch failed"),
        "launch failure notice",
        firstFrom,
      );
      assert.equal(typeof notice.text, "string");
      b.ws.terminate();
      b = undefined;
      await delay(250);

      c = await connectClient(server.origin, server.cookie);
      const secondFrom = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await c.waitFor(isResume, "second resume", secondFrom);
      await delay(500);
      assert.deepEqual(
        c.frames.slice(secondFrom).filter(frame => frame.t === "notice" && String(frame.text).startsWith("Launch failed")),
        [],
        "the failure notice is consumed once",
      );
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      await server.dispose();
    }
  });

  it("resets an unfinished launch on resume without cancelling anything", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "token", readyFrom) as Frame & ResumeReply).token;
      const launchedFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "slow" });
      const consent = await a.waitFor(isView("consent"), "slow consent", launchedFrom);
      a.send({ command: "consent/accept", projectId: server.projectId, chatId: consent.chatId });
      await server.waitForMarker(lines => lines.includes("agent-started"), "slow agent spawn");

      a.ws.terminate();
      a = undefined;
      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await b.waitFor(isResume, "resumed while launching", from);
      await delay(1800);

      const frames = b.frames.slice(from);
      assert.deepEqual(frames.filter(isView("show-chat")), [], "the unfinished launch presents nothing");
      assert.deepEqual(frames.filter(frame => frame.t === "notice"), [], "the unfinished launch reports nothing");
      assert.equal(await markerCount(server, "session-cancel"), 0, "the reset cancels nothing");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });

  it("re-posts a still-valid consent surface and drops one resolved elsewhere", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    let a: WsClient | undefined;
    let b: WsClient | undefined;
    let c: WsClient | undefined;
    let d: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      const readyFrom = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const token = (await a.waitFor(isResume, "token", readyFrom) as Frame & ResumeReply).token;
      const consentFrom = a.frames.length;
      a.send({ command: "welcome/click", projectId: server.projectId, name: "one" });
      const consent = await a.waitFor(isView("consent"), "consent surface", consentFrom);
      a.ws.terminate();
      a = undefined;
      await delay(250);

      b = await connectClient(server.origin, server.cookie);
      const resumedFrom = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      const reposted = await b.waitFor(isView("consent"), "re-posted consent", resumedFrom);
      assert.equal(reposted.chatId, consent.chatId, "the same consent card is restored");
      assert.equal(reposted.agentName, "one");
      await delay(200);
      assert.deepEqual(b.frames.slice(resumedFrom).filter(isView("show-chat")), [], "a consent surface presents no chat");

      // Another tab resolves the consent while this one is away.
      c = await connectClient(server.origin, server.cookie);
      const cReady = c.frames.length;
      c.send({ command: "webview/ready", projectId: server.projectId });
      await c.waitFor(isResume, "other tab token", cReady);
      const otherFrom = c.frames.length;
      c.send({ command: "welcome/click", projectId: server.projectId, name: "one" });
      const otherConsent = await c.waitFor(isView("consent"), "other consent", otherFrom);
      c.send({ command: "consent/accept", projectId: server.projectId, chatId: otherConsent.chatId });
      await c.waitFor(isView("show-chat"), "other tab launched", otherFrom, 20_000);

      b.ws.terminate();
      b = undefined;
      await delay(250);
      d = await connectClient(server.origin, server.cookie);
      const resolvedFrom = d.frames.length;
      d.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token });
      await d.waitFor(isView("welcome"), "launcher after a resolved consent", resolvedFrom);
      assert.deepEqual(d.frames.slice(resolvedFrom).filter(isView("consent")), [], "a resolved consent is never re-posted");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      c?.ws.terminate();
      d?.ws.terminate();
      await server.dispose();
    }
  });

  it("returns every tab to the same live chat after all connections disconnect", async function () {
    this.timeout(120_000);
    const server = await resumeServer();
    const clients: WsClient[] = [];
    try {
      // Two independent tab contexts in the same project, both presenting the
      // one live root.
      const a = await connectClient(server.origin, server.cookie);
      clients.push(a);
      const aReady = a.frames.length;
      a.send({ command: "webview/ready", projectId: server.projectId });
      const tokenA = (await a.waitFor(isResume, "tab A token", aReady) as Frame & ResumeReply).token;
      const root = await launch(a, server);

      a.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "permission please" });
      const pending = asInteractions(await a.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).interactions.some(card => card.kind === "permission"),
        "pending permission",
        aReady,
        20_000,
      ));
      assert.ok(pending.interactions.some(card => card.kind === "permission"));

      const b = await connectClient(server.origin, server.cookie);
      clients.push(b);
      const bReady = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId });
      const tokenB = (await b.waitFor(isResume, "tab B token", bReady) as Frame & ResumeReply).token;
      assert.notEqual(tokenB, tokenA, "each tab owns its own context");
      const shownFrom = b.frames.length;
      b.send({ command: "overview/activate", projectId: server.projectId, chatId: root.chatId });
      await b.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === root.chatId, "tab B show-chat", shownFrom);

      const spawns = await agentStarted(server);
      const cancels = await markerCount(server, "session-cancel");

      // Disconnect every tab, then both return to the same live root.
      a.ws.terminate();
      b.ws.terminate();
      clients.length = 0;
      await delay(300);

      const a2 = await connectClient(server.origin, server.cookie);
      clients.push(a2);
      const a2From = a2.frames.length;
      a2.send({ command: "webview/ready", projectId: server.projectId, resumeToken: tokenA, mountedChatId: root.chatId });
      assert.equal((await a2.waitFor(isResume, "tab A resumed", a2From) as Frame & ResumeReply).status, "resumed");

      const b2 = await connectClient(server.origin, server.cookie);
      clients.push(b2);
      const b2From = b2.frames.length;
      b2.send({ command: "webview/ready", projectId: server.projectId, resumeToken: tokenB, mountedChatId: root.chatId });
      assert.equal((await b2.waitFor(isResume, "tab B resumed", b2From) as Frame & ResumeReply).status, "resumed");

      const resumed = asInteractions(await a2.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).interactions.some(card => card.kind === "permission"),
        "resumed permission for tab A",
        a2From,
      ));
      const card = resumed.interactions.find(entry => entry.kind === "permission")!;
      a2.send({
        command: "chat/permission-answer",
        projectId: server.projectId,
        chatId: root.chatId,
        interactionId: card.interactionId,
        requestId: card.requestId,
        generation: resumed.generation,
        optionId: "allow",
      });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("permission-answer:")), "the returned answer reached the agent");

      assert.equal(await agentStarted(server), spawns, "returning every tab spawned no duplicate agent");
      assert.equal(await markerCount(server, "session-cancel"), cancels, "no live request was cancelled by the disconnect");
    } finally {
      for (const client of clients) client.ws.terminate();
      await server.dispose();
    }
  });
});
