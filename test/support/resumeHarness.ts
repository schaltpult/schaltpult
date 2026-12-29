// 49-07/49-09: shared real-server fixture for the tab-resume and resume-snapshot
// suites — the per-test server with its marker-reading agent definitions, the
// pagehide beacon, and the tab-context/launch helpers.
import assert from "node:assert/strict";
import { startStandaloneFixture } from "./isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./wsClient.js";
import { launchAndAwaitReady, promptOnce as promptOnceShared, waitForTabResume, type TabResumeReply } from "./standaloneApi.js";
import { waitFor } from "./waitFor.js";
import { SMOKE_AGENT, smokeAgentDefinition } from "./smokeAgents.js";

export async function resumeServer() {
  const agentDefinitionsFor = (markerPath: string) => {
    const agentDefinition = smokeAgentDefinition({ script: SMOKE_AGENT, displayName: "Agent One", env: { SMOKE_MARKER: markerPath } });
    const slowAgentDefinition = smokeAgentDefinition({ script: SMOKE_AGENT, displayName: "Slow Agent", env: { SMOKE_MARKER: markerPath, SMOKE_DELAY_INITIALIZE_MS: "4000" } });
    const delayedAgentDefinition = smokeAgentDefinition({ script: SMOKE_AGENT, displayName: "Delayed Agent", env: { SMOKE_MARKER: markerPath, SMOKE_DELAY_INITIALIZE_MS: "900" } });
    const failAgentDefinition = smokeAgentDefinition({
      args: ["-e", "const fs=require('fs');const mark=m=>fs.appendFileSync(process.env.SMOKE_MARKER,m+'\\n');mark('fail-agent-started');setTimeout(()=>{mark('fail-agent-exited');process.exit(1)},700)"],
      displayName: "Fail Agent",
      env: { SMOKE_MARKER: markerPath },
    });
    return { agentDefinition, slowAgentDefinition, delayedAgentDefinition, failAgentDefinition };
  };
  let otherDir = "";
  let definitions: ReturnType<typeof agentDefinitionsFor> | undefined;
  const server = await startStandaloneFixture({
    port: 0,
    markerTimeoutMs: 10_000,
    prepare: async paths => { otherDir = await paths.projectDir("other-"); },
    agents: (_paths, markerPath) => {
      definitions = agentDefinitionsFor(markerPath);
      return {
        one: definitions.agentDefinition,
        slow: definitions.slowAgentDefinition,
        delayed: definitions.delayedAgentDefinition,
        fail: definitions.failAgentDefinition,
      };
    },
  });
  const { agentDefinition, slowAgentDefinition, delayedAgentDefinition, failAgentDefinition } = definitions!;
  const { origin, cookie, projectId } = server;
  const otherProjectId = (await server.selectProject(otherDir)).projectId;
  /** 49-08 (D-01): the pagehide keepalive the browser sends before a reload. */
  const beacon = async (body: unknown): Promise<number> => {
    const response = await fetch(`${origin}/api/tab/pagehide`, {
      method: "POST",
      headers: { origin, cookie, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return response.status;
  };
  return {
    runtime: server.runtime,
    origin,
    cookie,
    projectId,
    otherProjectId,
    markerLines: server.markerLines,
    waitForMarker: server.waitForMarker,
    waitForChatReady: server.waitForChatReady,
    beacon,
    dispose: server.dispose,
    agentDefinition,
    slowAgentDefinition,
    delayedAgentDefinition,
    failAgentDefinition,
  };
}

export type Interactions = {
  t: "interactions";
  chatId: string;
  interactions: Array<{ interactionId: string; requestId?: string | number; kind: string; mode?: string }>;
  partialForms?: Record<string, Record<string, unknown>>;
  generation: number;
};
export type Overview = { t: "overview"; snapshot: { cards: Array<{ chatId: string; unread?: boolean }> } };

export type Server = Awaited<ReturnType<typeof resumeServer>>;

export const tabContextsOf = (server: Server) =>
  server.runtime.server.projects.get(server.projectId)!.tabContexts();

export const waitForTabRelease = (server: Server, token: string): Promise<void> =>
  waitFor(() => tabContextsOf(server).get(token)?.owner === undefined, "the tab to disconnect", 5_000);

export async function launch(client: WsClient, server: Server, agentName = "one"): Promise<{ chatId: string }> {
  return launchAndAwaitReady(client, server, agentName, { labelPrefix: "" });
}

export const asInteractions = (frame: Frame): Interactions => frame as Frame & Interactions;
export const isOverview = (frame: Frame): frame is Frame & Overview => frame.t === "overview";

export const agentStarted = async (server: Server): Promise<number> =>
  (await server.markerLines()).filter(line => line === "agent-started").length;

/** Send one prompt and wait for the agent fixture to start AND finish it. */
export const promptOnce = (
  client: WsClient,
  server: Server,
  chatId: string,
  text: string,
  actionId?: string,
): Promise<void> => promptOnceShared(client, server, chatId, text, { actionId });
