// 50-01/50-03: shared real-server fixture and frame predicates for the session
// controls and project model-favorites suites.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedStandalone, type IsolatedServer } from "./isolatedServer.js";
import { connectClient, type Frame, type WsClient } from "./wsClient.js";
import {
  launchAndAwaitReady,
  launchViaConsent,
  openHostSession,
  promptOnce as promptOnceShared,
} from "./standaloneApi.js";
import { createMarkerReader, createWaitForMarker } from "./serverWaits.js";
import { SMOKE_AGENT, smokeAgentDefinition } from "./smokeAgents.js";

export type SessionOptions = {
  source: string;
  options?: Array<{ id: string; name: string; currentValue: string; values: Array<{ value: string; label: string }> }>;
  currentId?: string | null;
};

export const isShowChat = (frame: Frame): boolean => frame.t === "view" && frame.view === "show-chat";
/** 4B: a favorite write failure is a field-scoped host message, not a frame. */
export const isFavoriteFailure = (frame: Frame, chatId: string): boolean =>
  frame.t === "message/set"
  && (frame.message as { code?: string }).code === "favorite.not-saved"
  && (frame.message as { scope?: { chatId?: string } }).scope?.chatId === chatId;
export const favoriteFailureText = (frame: Frame): string => String((frame.message as { text?: string }).text ?? "");
export const optionsOf = (frame: Frame): SessionOptions | null => (frame.sessionOptions as SessionOptions | null | undefined) ?? null;
export const commandsOf = (frame: Frame): Array<{ name: string; description: string }> =>
  Array.isArray(frame.availableCommands) ? frame.availableCommands as Array<{ name: string; description: string }> : [];

export function modelValue(frame: Frame, configId = "model"): string | undefined {
  const options = optionsOf(frame);
  if (options?.source !== "configOptions") return undefined;
  return options.options?.find(option => option.id === configId)?.currentValue;
}

/** A real server with four agents: `one`/`two` (advertise options), `refuse`
 * (refuses the m2 value) and `legacy` (legacy modes that refuse set_mode).
 * `prepare` seeds the state root before the composition root loads it. */
export type SessionServerOptions = { prepare?: (paths: { stateDir: string }) => Promise<void> };

export async function sessionServer(options: SessionServerOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), "acp-session-controls-"));
  const stateDir = join(root, "state");
  await mkdir(stateDir);
  const projectDir = await realpath(await mkdtemp(join(root, "project-")));
  const otherDir = await realpath(await mkdtemp(join(root, "other-")));
  const configPath = join(root, "agents.json");
  const markerPath = join(root, "smoke-marker.log");
  type Booted = {
    runtime: IsolatedServer;
    origin: string;
    cookie: string;
    projectId: string;
    otherProjectId: string;
  };
  let booted: Booted | undefined;

  const boot = async (): Promise<Booted> => {
    const runtime = await startIsolatedStandalone({ port: 0, root, config: { kind: "path", path: configPath } });
    try {
      const host = await openHostSession(runtime);
      const projectId = (await host.selectProject(projectDir)).projectId;
      const otherProjectId = (await host.selectProject(otherDir)).projectId;
      return { runtime, origin: host.origin, cookie: host.cookie, projectId, otherProjectId };
    } catch (error) {
      // `booted` is only assigned after this resolves, so a failure here must
      // dispose the server itself (AGENTS.md: no leaked child handles).
      await runtime.dispose().catch(() => {});
      throw error;
    }
  };

  const stop = async (): Promise<void> => {
    const current = booted;
    booted = undefined;
    if (current === undefined) return;
    await current.runtime.dispose().catch(() => {});
  };

  try {
    const agentDefinition = (displayName: string, env: Record<string, string>) =>
      smokeAgentDefinition({ script: SMOKE_AGENT, displayName, env: { SMOKE_MARKER: markerPath, ...env } });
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
  const waitForMarker = createWaitForMarker(markerLines, 20_000);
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

export type Server = Awaited<ReturnType<typeof sessionServer>>;

export async function launch(client: WsClient, server: Server, agentName = "one", projectId = server.projectId): Promise<string> {
  const launched = await launchAndAwaitReady(
    client,
    { projectId, markerLines: server.markerLines, waitForMarker: server.waitForMarker },
    agentName,
    { labelPrefix: "" },
  );
  return launched.chatId;
}

/** Launch an agent whose durable consent already exists (no consent card).
 * `ownerChatId` is the displayed chat when the launch starts from show-chat. */
export async function launchGranted(
  client: WsClient,
  server: Server,
  agentName = "one",
  projectId = server.projectId,
  ownerChatId?: string,
): Promise<string> {
  const before = (await server.markerLines()).filter(line => line === "initialize").length;
  const launched = await launchViaConsent(client, projectId, agentName, {
    acceptGranted: true,
    labelPrefix: "",
    ...(ownerChatId === undefined ? {} : { fromPresentedChat: true }),
  });
  await server.waitForMarker(lines => lines.filter(line => line === "initialize").length > before, "agent initialized");
  return launched.chatId;
}

/** Send one prompt and wait for both the agent-side start and its response. */
export async function promptOnce(client: WsClient, server: Server, chatId: string, text: string, projectId = server.projectId): Promise<void> {
  await promptOnceShared(
    client,
    { projectId, markerLines: server.markerLines, waitForMarker: server.waitForMarker },
    chatId,
    text,
  );
}

/** Wait for the authoritative options push that follows session/new. */
export async function establishedOptions(client: WsClient, chatId: string, from = 0): Promise<Frame> {
  return client.waitFor(
    frame => frame.t === "session-meta" && frame.chatId === chatId && optionsOf(frame)?.source === "configOptions",
    "authoritative session options",
    from,
  );
}

export const metaFor = (frame: Frame, chatId: string): boolean =>
  frame.t === "session-meta" && frame.chatId === chatId;

/** One `model-favorites` patch for a chat whose map is exactly `expected`. */
export const isFavoritePatch = (frame: Frame, chatId: string, expected: Record<string, readonly string[]>): boolean =>
  frame.t === "model-favorites" && frame.chatId === chatId
  && JSON.stringify(frame.favorites) === JSON.stringify(expected);

export const isShowChatTail = (frames: Frame[]): Frame | undefined => frames.filter(isShowChat).at(-1);
