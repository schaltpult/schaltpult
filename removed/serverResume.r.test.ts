// Extracted from ./serverResume.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 49-07 (D-01/D-02/D-05/D-18): the resume handshake over real sockets. A
// refresh inside one server runtime keeps the tab context — selection, draft,
// viewport, still-pending partial-form values and read state — while the agent
// process and its pending request are never recreated or cancelled.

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
type Interactions = {
  t: "interactions";
  chatId: string;
  interactions: Array<{ interactionId: string; requestId?: string | number; kind: string; mode?: string }>;
  partialForms?: Record<string, Record<string, unknown>>;
  generation: number;
};

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function resumeServer() {
  const root = await mkdtemp(join(tmpdir(), "acp-resume-"));
  let runtime: Awaited<ReturnType<typeof startStandalone>> | undefined;
  try {
    const stateDir = join(root, "state");
    await mkdir(stateDir);
    const projectDir = await realpath(await mkdtemp(join(root, "project-")));
    const otherDir = await realpath(await mkdtemp(join(root, "other-")));
    const configPath = join(root, "agents.json");
    const markerPath = join(root, "smoke-marker.log");
    const agentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Agent One", env: { SMOKE_MARKER: markerPath } };
    const slowAgentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Slow Agent", env: { SMOKE_MARKER: markerPath, SMOKE_DELAY_INITIALIZE_MS: "4000" } };
    const delayedAgentDefinition = { command: process.execPath, args: [SMOKE_AGENT], displayName: "Delayed Agent", env: { SMOKE_MARKER: markerPath, SMOKE_DELAY_INITIALIZE_MS: "900" } };
    const failAgentDefinition = {
      command: process.execPath,
      args: ["-e", "setTimeout(() => process.exit(1), 700)"],
      displayName: "Fail Agent",
      env: { SMOKE_MARKER: markerPath },
    };
    await writeFile(configPath, JSON.stringify({ one: agentDefinition, slow: slowAgentDefinition, delayed: delayedAgentDefinition, fail: failAgentDefinition }));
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
    /** 49-08 (D-01): the pagehide keepalive the browser sends before a reload. */
    const beacon = async (body: unknown): Promise<number> => {
      const response = await fetch(`${origin}/api/tab/pagehide`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: typeof body === "string" ? body : JSON.stringify(body),
      });
      return response.status;
    };
    return { runtime, origin, cookie, projectId, otherProjectId, markerLines, waitForMarker, beacon, dispose, agentDefinition, slowAgentDefinition, delayedAgentDefinition, failAgentDefinition };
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

async function launch(client: WsClient, server: Awaited<ReturnType<typeof resumeServer>>, agentName = "one"): Promise<{ chatId: string }> {
  const launched = await launchViaConsent(client, server.projectId, agentName, { labelPrefix: "" });
  await server.waitForMarker(lines => lines.includes("initialize"), "agent initialized");
  return launched;
}

const isResume = (frame: Frame): frame is Frame & ResumeReply => frame.t === "tab/resume";
const asInteractions = (frame: Frame): Interactions => frame as Frame & Interactions;

const agentStarted = async (server: Awaited<ReturnType<typeof resumeServer>>): Promise<number> =>
  (await server.markerLines()).filter(line => line === "agent-started").length;

type Server = Awaited<ReturnType<typeof resumeServer>>;

const markerCount = async (server: Server, prefix: string): Promise<number> =>
  (await server.markerLines()).filter(line => line.startsWith(prefix)).length;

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

  it("returns a pending permission request to a resumed connection and accepts its answer", async function () {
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
      const promptFrom = a.frames.length;
      a.send({ command: "chat/send", projectId: server.projectId, chatId: root.chatId, text: "permission please" });
      const pending = asInteractions(await a.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).interactions.some(card => card.kind === "permission"),
        "pending permission",
        promptFrom,
        20_000,
      ));
      const card = pending.interactions.find(entry => entry.kind === "permission")!;
      const spawns = await agentStarted(server);
      const cancels = await markerCount(server, "session-cancel");

      a.ws.terminate();
      a = undefined;
      await delay(400);

      b = await connectClient(server.origin, server.cookie);
      const from = b.frames.length;
      b.send({ command: "webview/ready", projectId: server.projectId, resumeToken: token, mountedChatId: root.chatId });
      const resumed = asInteractions(await b.waitFor(
        frame => frame.t === "interactions" && asInteractions(frame).interactions.some(entry => entry.kind === "permission"),
        "resumed permission",
        from,
      ));
      const resumedCard = resumed.interactions.find(entry => entry.kind === "permission")!;
      b.send({
        command: "chat/permission-answer",
        projectId: server.projectId,
        chatId: root.chatId,
        interactionId: resumedCard.interactionId,
        requestId: resumedCard.requestId,
        generation: resumed.generation,
        optionId: "allow",
      });
      await server.waitForMarker(lines => lines.some(line => line.startsWith("permission-answer:")), "the resumed answer reached the agent");
      assert.equal(await agentStarted(server), spawns, "no agent was spawned by the resume");
      assert.equal(await markerCount(server, "session-cancel"), cancels, "no request was cancelled");
    } finally {
      a?.ws.terminate();
      b?.ws.terminate();
      await server.dispose();
    }
  });
});
