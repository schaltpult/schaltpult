// Extracted from ./serverReceipts.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 49-11 (D-12/D-13/D-14/D-15/D-16): submission receipts over real sockets.
// One receipt per send (presence only), a resume push of everything still
// unacknowledged, a tab-scoped lookup that an action id cannot widen, an
// acknowledgment that tombstones the record, and host-side atomic restore of
// rejected work into the origin composer only.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../src/server/server.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { launchViaConsent } from "./support/standaloneApi.js";
import { selectProjectId } from "./support/standaloneApi.js";

const SMOKE_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");

type ResumeReply = { t: "tab/resume"; status: "resumed" | "fresh"; token: string; reason?: string };
type Receipt = {
  t: "receipt";
  chatId: string;
  actionId: string;
  outcome: "accepted" | "sent" | "failed" | "uncertain";
  reason?: string;
  restored?: boolean;
  failedWork?: true;
};

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function receiptServer() {
  const root = await mkdtemp(join(tmpdir(), "acp-receipts-"));
  let runtime: Awaited<ReturnType<typeof startStandalone>> | undefined;
  try {
    const stateDir = join(root, "state");
    await mkdir(stateDir);
    const projectDir = await realpath(await mkdtemp(join(root, "project-")));
    const otherDir = await realpath(await mkdtemp(join(root, "other-")));
    const configPath = join(root, "agents.json");
    const markerPath = join(root, "smoke-marker.log");
    const agentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Agent One", env: { SMOKE_MARKER: markerPath } };
    // 49-11: a definite agent answer (the prompt RPC is answered with an error).
    const refuseAgentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Refusing Agent", env: { SMOKE_MARKER: markerPath, SMOKE_REFUSE_PROMPT: "1" } };
    // 49-11: a transport close right after the prompt request arrived.
    const closeAgentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Closing Agent", env: { SMOKE_MARKER: markerPath, SMOKE_EXIT_ON_PROMPT: "1" } };
    await writeFile(configPath, JSON.stringify({ one: agentDefinition, refuse: refuseAgentDefinition, close: closeAgentDefinition }));
    runtime = await startStandalone({ port: 0, config: { kind: "path", path: configPath }, stateDir });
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
    const markerLines = async (): Promise<string[]> => {
      try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
    };
    const waitForMarker = async (predicate: (lines: string[]) => boolean, label: string, timeoutMs = 10_000): Promise<void> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (predicate(await markerLines())) return;
        await delay(25);
      }
      throw new Error(`timed out waiting for ${label}`);
    };
    const dispose = async (): Promise<void> => {
      await runtime!.server.shutdown();
      await runtime!.dispose();
      await rm(root, { recursive: true, force: true });
    };
    const beacon = async (body: unknown): Promise<number> => {
      const response = await fetch(`${origin}/api/tab/pagehide`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      return response.status;
    };
    return { runtime, origin, cookie, projectId, otherProjectId, markerLines, waitForMarker, beacon, dispose, agentDefinition };
  } catch (error) {
    // A failed setup must dispose the running server and its agent children,
    // or mocha waits on the handles after the summary (AGENTS.md).
    if (runtime !== undefined) {
      await runtime.server.shutdown().catch(() => {});
      await runtime.dispose().catch(() => {});
    }
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

type Server = Awaited<ReturnType<typeof receiptServer>>;

const isResume = (frame: Frame): frame is Frame & ResumeReply => frame.t === "tab/resume";
const isReceipt = (frame: Frame): frame is Frame & Receipt => frame.t === "receipt";

async function launch(client: WsClient, server: Server, agentName = "one"): Promise<{ chatId: string }> {
  const launched = await launchViaConsent(client, server.projectId, agentName, { labelPrefix: "" });
  await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
  return launched;
}

/** A token-less first bind mints a fresh context and answers its token. */
async function bindFresh(client: WsClient, server: Server): Promise<string> {
  const from = client.frames.length;
  client.send({ command: "webview/ready", projectId: server.projectId });
  const reply = await client.waitFor(isResume, "fresh tab/resume", from) as Frame & ResumeReply;
  assert.equal(reply.status, "fresh");
  return reply.token;
}
const promptDone = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line === "prompt-done").length;

/** Send and wait for the one settled receipt of the action id. */
async function sendAndSettle(
  client: WsClient,
  server: Server,
  chatId: string,
  text: string,
  actionId: string,
): Promise<Receipt> {
  const from = client.frames.length;
  client.send({ command: "chat/send", projectId: server.projectId, chatId, text, actionId });
  return await client.waitFor(
    frame => isReceipt(frame) && frame.actionId === actionId && frame.outcome !== "accepted",
    `settled receipt ${actionId}`,
    from,
  ) as Frame & Receipt;
}

/** A second live root of the same project, created outside this tab's view. */
async function secondChat(server: Server): Promise<string> {
  const runtime = server.runtime.server.projects.get(server.projectId)!;
  // Consent is project-scoped and durable; the helper grants it host-side so a
  // second root can exist without a second launcher round-trip.
  runtime.consent.grant("one", server.agentDefinition);
  const outcome = await runtime.application()!.service.startConversation(
    { name: "one", agentDefinition: server.agentDefinition },
    { cwdDir: runtime.canonicalDir },
  );
  assert.equal(outcome.status, "started");
  return (outcome as { chatId: string }).chatId;
}

/** Present a chat this tab has not shown yet. */
async function present(client: WsClient, server: Server, chatId: string): Promise<void> {
  const from = client.frames.length;
  client.send({ command: "overview/activate", projectId: server.projectId, chatId });
  await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "show-chat", from);
}

/** Stop a chat from a tab that does not present it and wait for retirement.
 *  A non-presenting tab receives no stopped frame, so the retirement is read
 *  from the registry itself. */
async function stopChat(server: Server, chatId: string): Promise<void> {
  const stopper = await connectClient(server.origin, server.cookie);
  try {
    const readyFrom = stopper.frames.length;
    stopper.send({ command: "webview/ready", projectId: server.projectId });
    await stopper.waitFor(isResume, "stopper token", readyFrom);
    // The stopper must present the root first: chat-scoped intents name the
    // host-owned chat, and a fresh tab presents the runtime's latest root.
    const shownFrom = stopper.frames.length;
    stopper.send({ command: "overview/activate", projectId: server.projectId, chatId });
    await stopper.waitFor(frame => frame.t === "view" && frame.view === "show-chat" && frame.chatId === chatId, "stopper show-chat", shownFrom);
    const from = stopper.frames.length;
    stopper.send({ command: "chat/stop", projectId: server.projectId, chatId });
    const application = server.runtime.server.projects.get(server.projectId)!.application()!;
    const deadline = Date.now() + 10_000;
    let confirmed = false;
    while (application.registry.get(chatId) !== undefined) {
      if (Date.now() > deadline) throw new Error("timed out waiting for the root to retire");
      if (!confirmed && stopper.frames.slice(from).some(frame => frame.t === "stop/decision" && frame.chatId === chatId)) {
        confirmed = true;
        stopper.send({ command: "chat/close-stop", projectId: server.projectId, chatId });
      }
      await delay(50);
    }
  } finally {
    stopper.ws.terminate();
  }
}

describe("server submission receipts: failed, busy and uncertain outcomes (51-04, D-02)", () => {

  it("refuses a restore for a chat this connection does not present", async function () {
    this.timeout(120_000);
    const server = await receiptServer();
    let a: WsClient | undefined;
    try {
      a = await connectClient(server.origin, server.cookie);
      await bindFresh(a, server);
      const { chatId } = await launch(a, server, "refuse");
      const otherChatId = await secondChat(server);
      await sendAndSettle(a, server, chatId, "row before leaving alpha 51-04", "act-restore-2");

      await present(a, server, otherChatId);
      const awayFrom = a.frames.length;
      a.send({ command: "receipt/restore", projectId: server.projectId, chatId, actionId: "act-restore-2" });
      const away = await a.waitFor(frame => frame.t === "receipt-restore-refused", "not-presented refusal", awayFrom);
      assert.equal((away as { reason?: string }).reason, "not-presented");

      await stopChat(server, chatId);
      const endedFrom = a.frames.length;
      a.send({ command: "receipt/restore", projectId: server.projectId, chatId, actionId: "act-restore-2" });
      const ended = await a.waitFor(frame => frame.t === "receipt-restore-refused", "origin-ended refusal", endedFrom);
      assert.equal((ended as { reason?: string }).reason, "not-presented", "a non-rejected action is never restorable");
    } finally {
      a?.ws.terminate();
      await server.dispose();
    }
  });
});
