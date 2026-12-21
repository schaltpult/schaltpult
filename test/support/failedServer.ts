// The real standalone server behind the failed-work suites. Every spawned
// server/agent is disposed in finally; a failed setup disposes before
// rethrowing (AGENTS.md: never leak a child).

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone, type IsolatedServer } from "./isolatedServer.js";
import type { ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import { createWaitForMarker, waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./serverWaits.js";
import { selectFreshProject } from "./standaloneApi.js";

const SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");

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
  agentDefinitionFor(name: string): { command: string; args: string[]; displayName: string; env: Record<string, string> };
  chats(): ChatRegistryEntry[];
  waitForChatReady(chatId: string): Promise<void>;
  dispose(): Promise<void>;
};

export async function failedServer(options: { tmpPrefix: string; gateInitialize?: boolean }): Promise<FailedServer> {
  let markerPath = "";
  let releasePath = "";
  let initializeGatePath: string | undefined;
  let agentDefinition: ((displayName: string) => { command: string; args: string[]; displayName: string; env: Record<string, string> }) | undefined;
  const runtime = await startIsolatedStandalone({
    port: 0,
    tmpPrefix: options.tmpPrefix,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root }) => {
      const configPath = join(root, "agents.json");
      markerPath = join(root, "smoke-marker.log");
      releasePath = join(root, "smoke-release");
      const env: Record<string, string> = { SMOKE_MARKER: markerPath, SMOKE_RELEASE: releasePath };
      if (options.gateInitialize === true) {
        initializeGatePath = join(root, "smoke-initialize-gate");
        env.SMOKE_INITIALIZE_GATE = initializeGatePath;
      }
      agentDefinition = (displayName: string) => ({ command: process.execPath, args: [SMOKE_AGENT], displayName, env });
      await writeFile(configPath, JSON.stringify({ one: agentDefinition("Agent One"), two: agentDefinition("Agent Two") }));
    },
  });
  const definitionFor = agentDefinition!;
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
    const selectProject = (): Promise<Project> => selectFreshProject<Project>(origin, cookie, runtime.root);
    const project = await selectProject();
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines);
    const chats = () => runtime.server.projects.get(project.projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    return { runtime, origin, cookie, project, releasePath, initializeGatePath, markerLines, waitForMarker, selectProject, agentDefinitionFor: definitionFor, chats, waitForChatReady, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}
