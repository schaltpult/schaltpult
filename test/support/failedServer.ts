// The real standalone server behind the failed-work suites. Every spawned
// server/agent is disposed in finally; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedClient, type IsolatedServer } from "./isolatedServer.js";
import type { ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import { createWaitForMarker, waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./serverWaits.js";
import { selectFreshProject } from "./standaloneApi.js";
import { RECEIPT_SMOKE_AGENT, smokeAgentDefinition } from "./smokeAgents.js";
import type { AgentDefinition } from "../../src/connection/spawnTypes.js";

export type Project = { projectId: string; canonicalDir: string };

export type FailedServer = {
  runtime: IsolatedServer;
  origin: string;
  cookie: string;
  project: Project;
  releasePath: string;
  /** Set with `gateInitialize`: the agent answers initialize once this file exists. */
  initializeGatePath: string | undefined;
  markerLines(): Promise<string[]>;
  waitForMarker(predicate: (lines: string[]) => boolean, label: string, timeoutMs?: number): Promise<void>;
  selectProject(): Promise<Project>;
  agentDefinitionFor(name: string): AgentDefinition;
  chats(): ChatRegistryEntry[];
  waitForChatReady(chatId: string): Promise<void>;
  dispose(): Promise<void>;
};

export async function failedServer(options: { tmpPrefix: string; gateInitialize?: boolean }): Promise<FailedServer> {
  let releasePath = "";
  let initializeGatePath: string | undefined;
  let agentDefinition: ((displayName: string) => AgentDefinition) | undefined;
  const server = await startIsolatedClient({
    port: 0,
    tmpPrefix: options.tmpPrefix,
    markerPath: paths => join(paths.root, "smoke-marker.log"),
    prepare: async paths => {
      releasePath = join(paths.root, "smoke-release");
      if (options.gateInitialize === true) initializeGatePath = join(paths.root, "smoke-initialize-gate");
    },
    agents: (_paths, markerPath) => {
      const env: Record<string, string> = { SMOKE_MARKER: markerPath, SMOKE_RELEASE: releasePath };
      if (initializeGatePath !== undefined) env.SMOKE_INITIALIZE_GATE = initializeGatePath;
      agentDefinition = (displayName: string) => smokeAgentDefinition({ script: RECEIPT_SMOKE_AGENT, displayName, env });
      return { one: agentDefinition("Agent One"), two: agentDefinition("Agent Two") };
    },
  });
  const definitionFor = agentDefinition!;
  try {
    const project = await server.selectProject();
    const markerPath = join(server.runtime.root, "smoke-marker.log");
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines);
    const chats = () => server.runtime.server.projects.get(project.projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    return {
      runtime: server.runtime,
      origin: server.origin,
      cookie: server.cookie,
      project,
      releasePath,
      initializeGatePath,
      markerLines,
      waitForMarker,
      selectProject: () => server.selectProject(),
      agentDefinitionFor: definitionFor,
      chats,
      waitForChatReady,
      dispose: server.dispose,
    };
  } catch (error) {
    await server.dispose().catch(() => {});
    throw error;
  }
}
