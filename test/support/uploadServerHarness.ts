// 55-01: the real-server harness for upload evidence tests. Reproduces the
// shipped startStandalone + cookie bootstrap + WebSocket client pattern of
// test/serverFailedWork.test.ts (connect/bindFresh/resumeWith) so a tracer
// carries real bytes across the real channel. It never imports another test
// file, and every failure path disposes the server before rethrowing
// (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startIsolatedClient, type IsolatedClient } from "./isolatedServer.js";
import type { ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import { createWaitForMarker, waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./serverWaits.js";
import { bindFresh as bindFreshTab, launchViaConsent, resumeWith as resumeTab } from "./standaloneApi.js";
import { type Frame, type WsClient } from "./wsClient.js";
import { delay } from "./ticks.js";
import { alive } from "./pids.js";
import { disposable } from "./dispose.js";
import type { ByteOwnership } from "../../src/application/byteOwnership.js";
import { UPLOAD_SMOKE_AGENT, smokeAgentDefinition } from "./smokeAgents.js";

export { UPLOAD_SMOKE_AGENT };

export type UploadFrame = Frame;

export type UploadClient = WsClient;

export type UploadProject = { projectId: string; canonicalDir: string };

export type UploadServer = {
  runtime: IsolatedClient["runtime"];
  origin: string;
  cookie: string;
  project: UploadProject;
  markerPath: string;
  releasePath: string;
  markerLines(): Promise<string[]>;
  waitForMarker(predicate: (lines: string[]) => boolean, label: string, timeoutMs?: number): Promise<void>;
  /** Waits until `chatId`'s aggregate reports lifecycle phase `ready`. */
  waitForChatReady(chatId: string): Promise<void>;
  /**
   * 57 flake hardening: resolves once the selected project's capability cache
   * holds the agent's `initialize` result (default: the harness agent). The
   * agent's `initialize` marker only proves the request ARRIVED; the host
   * records the capabilities when the response is processed, so a test that
   * stops a seed chat right after the marker can stop it before they are
   * recorded and then sees a "capabilities are not known yet" row.
   */
  waitForCapabilities(agentName?: string, timeoutMs?: number): Promise<void>;
  selectProject(existing?: string): Promise<UploadProject>;
  connect(): Promise<UploadClient>;
  /** welcome/click + consent/accept; resolves the live chat id. */
  launch(client: UploadClient, name?: string): Promise<{ chatId: string }>;
  /** A token-less first bind mints a fresh context and returns its token. */
  bindFresh(client: UploadClient, project?: UploadProject): Promise<string>;
  resumeWith(client: UploadClient, token: string, project?: UploadProject): Promise<void>;
  dispose(): Promise<void>;
};

export type UploadServerOptions = {
  /** Extra environment for the launched agent (marker paths are added). */
  env?: Record<string, string>;
  /** Launch name used by `launch`; defaults to "smoke". */
  agentName?: string;
  /** The agent script the agent definition launches; defaults to UPLOAD_SMOKE_AGENT. */
  agentScript?: string;
  /** 55-02: the exact prompt frame budget the send-time preflight enforces. */
  maxPromptFrameBytes?: number;
  /** 55-07: the injected host read between an attach command's pending frame
   * and its acceptance, so a test can duplicate while the upload is reading. */
  uploadYield?: () => Promise<void>;
  /** 55-09: a caller-owned state root, shared by two sequential servers (a
   * real restart). The caller removes it; dispose leaves it in place. */
  root?: string;
  /** 55-09: select this existing project directory instead of minting one, so
   * a restarted server presents the same project. */
  projectDir?: string;
  /** 57-09: a full agent definition map for tests that need two agents with different
   * environments (a live and an auth-parked discovery operation). */
  agentDefinitions?: Record<string, { command: string; args?: string[]; displayName?: string; env?: Record<string, string> }>;
};

export async function startUploadServer(opts: UploadServerOptions = {}): Promise<UploadServer> {
  const defaultAgentName = opts.agentName ?? "smoke";
  const ownedRoot = opts.root === undefined;
  const root = opts.root ?? await mkdtemp(join(tmpdir(), "acp-upload-"));
  const markerPath = join(root, "upload-marker.log");
  const releasePath = join(root, "upload-release");
  let clientHandle: IsolatedClient | undefined;
  try {
    const env: Record<string, string> = { UPLOAD_MARKER: markerPath, UPLOAD_RELEASE: releasePath, ...opts.env };
    clientHandle = await startIsolatedClient({
      root,
      port: 0,
      markerPath,
      agents: () => opts.agentDefinitions ?? {
        [defaultAgentName]: smokeAgentDefinition({ script: opts.agentScript ?? UPLOAD_SMOKE_AGENT, displayName: "Upload Agent", env }),
      },
      ...(opts.maxPromptFrameBytes === undefined ? {} : { maxPromptFrameBytes: opts.maxPromptFrameBytes }),
      ...(opts.uploadYield === undefined ? {} : { uploadYield: opts.uploadYield }),
    });
    const client = clientHandle;
    const { origin, cookie } = client;
    let project: UploadProject | undefined;

    const selectProject = async (existing?: string): Promise<UploadProject> => {
      project = await client.selectProject(existing);
      return project;
    };
    const projectOf = async (): Promise<UploadProject> => (project ??= await selectProject());

    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines);

    const waitForCapabilities = async (agentName = defaultAgentName, timeoutMs = 60_000): Promise<void> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (project !== undefined) {
          const cache = client.runtime.server.historyDocuments.forProject(project.projectId).capabilities;
          if (cache.get(agentName) !== undefined) return;
        }
        await delay(25);
      }
      throw new Error(`timed out waiting for the recorded capabilities of ${agentName}`);
    };

    const clients = new Set<UploadClient>();
    const connect = async (): Promise<UploadClient> => {
      const connected = await client.connect();
      clients.add(connected);
      return connected;
    };
    const chats = (): ChatRegistryEntry[] =>
      project === undefined ? [] : client.runtime.server.projects.get(project.projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);

    const launch = async (connected: UploadClient, name = defaultAgentName): Promise<{ chatId: string }> => {
      const target = await projectOf();
      return launchViaConsent(connected, target.projectId, name, { timeoutMs: 20_000, acceptGranted: true });
    };

    const bindFresh = async (connected: UploadClient, target?: UploadProject): Promise<string> =>
      bindFreshTab(connected, (target ?? await projectOf()).projectId);

    const resumeWith = async (connected: UploadClient, token: string, target?: UploadProject): Promise<void> => {
      await resumeTab(connected, (target ?? await projectOf()).projectId, token);
    };

    const dispose = disposable(async (): Promise<void> => {
      try {
        for (const socket of clients) socket.ws.terminate();
        clients.clear();
        await client.dispose();
      } finally {
        if (ownedRoot) await rm(root, { recursive: true, force: true });
      }
    });
    // 55-09: a restarted server presents the same project from its first call.
    if (opts.projectDir !== undefined) project = await selectProject(opts.projectDir);

    return {
      runtime: client.runtime,
      origin,
      cookie,
      get project() { return project!; },
      markerPath,
      releasePath,
      markerLines,
      waitForMarker,
      waitForChatReady,
      waitForCapabilities,
      selectProject,
      connect,
      launch,
      bindFresh,
      resumeWith,
      dispose,
    };
  } catch (error) {
    if (clientHandle !== undefined) await clientHandle.dispose().catch(() => {});
    if (ownedRoot) await rm(root, { recursive: true, force: true });
    throw error;
  }
}

/** Runs `body` against a fresh real upload server and always disposes it,
 *  including when `connect()` or any setup step in `body` throws. `dispose`
 *  terminates every connection returned by `server.connect()`. */
export async function withUploadServer<T>(
  options: UploadServerOptions,
  body: (server: UploadServer) => Promise<T>,
): Promise<T> {
  const server = await startUploadServer(options);
  try {
    return await body(server);
  } finally {
    await server.dispose();
  }
}

/** The `chat-attachments` frames of one chat. */
export const attachmentsFrame = (chatId: string) => (frame: UploadFrame): boolean =>
  frame.t === "chat-attachments" && frame.chatId === chatId;

/** The chips a `chat-attachments` frame carries. */
export const attachmentsOf = (frame: UploadFrame | undefined): Array<Record<string, unknown>> =>
  (frame?.attachments as Array<Record<string, unknown>> | undefined) ?? [];

/** The rows of an `agents` (or any rows-carrying) frame. */
export const rowsOf = (frame: UploadFrame | undefined): Array<Record<string, unknown>> => {
  const snapshot = frame?.snapshot as { rows?: unknown } | undefined;
  if (Array.isArray(snapshot?.rows)) return snapshot.rows as Array<Record<string, unknown>>;
  return Array.isArray(frame?.rows) ? frame.rows as Array<Record<string, unknown>> : [];
};

/** The ids of the `session` rows in a row list. */
export const sessionIds = (rows: ReadonlyArray<Record<string, unknown>>): string[] =>
  rows.filter(row => row.type === "session").map(row => String(row.sessionId));

/** The newest `agents` frame's rows on one connection. */
export function latestAgents(client: UploadClient): Array<Record<string, unknown>> | undefined {
  for (let index = client.frames.length - 1; index >= 0; index -= 1) {
    const frame = client.frames[index]!;
    if (frame.t === "agents") return rowsOf(frame);
  }
  return undefined;
}

/** SIGKILL every still-alive pid of the list (leak guard for dispose/finally). */
export function killLeftovers(pids: readonly number[]): void {
  for (const pid of pids) {
    try {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

export type ByteStore = Pick<ByteOwnership, "size">;

/** The project's host-side byte store. */
export const storeOf = (server: UploadServer, projectId?: string): ByteOwnership => {
  const runtime = server.runtime.server.projects.get(projectId ?? server.project.projectId);
  assert.ok(runtime, "project runtime exists");
  return runtime.bytes();
};

/** Attach one `notes.txt` and resolve the host-minted id of its accepted chip. */
export async function attachNotes(client: UploadClient, projectId: string, chatId: string, bytesBase64: string): Promise<string> {
  const chip = await attachText(client, { projectId, chatId, bytesBase64, name: "notes.txt", mimeType: "text/plain" });
  return String(chip.id);
}

export type AttachTextOptions = {
  projectId: string;
  chatId: string;
  bytesBase64: string;
  name?: string;
  mimeType?: string;
  /** Total chips on the chat to wait for (default 1). */
  expectedChips?: number;
  /** Match this named chip; without it the last accepted chip is returned. */
  findName?: string;
};

/** Attach one client file and resolve its accepted chip (pending cleared). */
export async function attachText(client: UploadClient, options: AttachTextOptions): Promise<Record<string, unknown>> {
  const {
    projectId, chatId, bytesBase64, name = "notes.txt", mimeType = "text/plain", expectedChips = 1, findName,
  } = options;
  const from = client.frames.length;
  client.send({
    command: "chat/attach-client-file",
    projectId,
    chatId,
    bytesBase64,
    name,
    mimeType,
  });
  const frame = await client.waitFor(
    candidate => attachmentsFrame(chatId)(candidate)
      && attachmentsOf(candidate).length === expectedChips
      && (findName === undefined
        ? attachmentsOf(candidate)[expectedChips - 1]?.pending === undefined
        : attachmentsOf(candidate).find(chip => chip.name === findName)?.pending === undefined),
    `${expectedChips} accepted attachment chip(s)`,
    from,
    30_000,
  );
  const chips = attachmentsOf(frame);
  return (findName === undefined ? chips[expectedChips - 1] : chips.find(chip => chip.name === findName))!;
}

/** Wait until the agent's capabilities make attachments supported for `chatId`. */
export function waitForAttachmentSupport(
  client: UploadClient,
  chatId: string,
  from = 0,
): Promise<UploadFrame> {
  return client.waitFor(
    frame => attachmentsFrame(chatId)(frame) && frame.supported === true,
    "attachment support",
    from,
    30_000,
  );
}

/** Every `prompt-blocks` marker line parsed as its block list. */
export function promptBlocks(lines: readonly string[]): Array<Array<Record<string, unknown>>> {
  return lines
    .filter(line => line.startsWith("prompt-blocks "))
    .map(line => JSON.parse(line.slice("prompt-blocks ".length)) as Array<Record<string, unknown>>);
}

/** How many `prompt-blocks` marker lines the agent recorded. */
export function promptBlockCount(lines: readonly string[]): number {
  return lines.filter(line => line.startsWith("prompt-blocks ")).length;
}

/** The channel and every handler module as one source snapshot. */
export function channelSource(): string {
  return [
    "src/server/channel.ts",
    ...readdirSync(join(process.cwd(), "src/server/handlers"))
      .filter(name => name.endsWith(".ts"))
      .sort()
      .map(name => `src/server/handlers/${name}`),
  ].map(file => readFileSync(join(process.cwd(), file), "utf8")).join("\n");
}
