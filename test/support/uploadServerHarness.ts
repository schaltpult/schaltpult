// 55-01: the real-server harness for upload evidence tests. Reproduces the
// shipped startStandalone + cookie bootstrap + WebSocket client pattern of
// test/serverFailedWork.test.ts (connect/bindFresh/resumeWith) so a tracer
// carries real bytes across the real channel. It never imports another test
// file, and every failure path disposes the server before rethrowing
// (AGENTS.md: never leak a child).
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startStandalone } from "../../src/server/server.js";
import type { ChatRegistryEntry } from "../../src/chat/chatRegistry.js";
import { createWaitForMarker, waitForChatReady as waitForChatReadyIn, createMarkerReader } from "./serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./wsClient.js";
import { delay } from "./ticks.js";

/** The real agent fixture this harness launches by default. */
export const UPLOAD_SMOKE_AGENT = join(process.cwd(), "test/browser/webapp/support/uploadSmokeAgent.ts");

export type UploadFrame = Frame;

export type UploadClient = WsClient;

export type UploadProject = { projectId: string; canonicalDir: string };

export type UploadServer = {
  runtime: Awaited<ReturnType<typeof startStandalone>>;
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
  let runtime: Awaited<ReturnType<typeof startStandalone>> | undefined;
  try {
    const stateDir = join(root, "state");
    await mkdir(stateDir, { recursive: true });
    const configPath = join(root, "agents.json");
    const env: Record<string, string> = { UPLOAD_MARKER: markerPath, UPLOAD_RELEASE: releasePath, ...opts.env };
    await writeFile(configPath, JSON.stringify(opts.agentDefinitions ?? {
      [defaultAgentName]: { command: process.execPath, args: [opts.agentScript ?? UPLOAD_SMOKE_AGENT], displayName: "Upload Agent", env },
    }));
    runtime = await startStandalone({
      port: 0,
      config: { kind: "path", path: configPath },
      stateDir,
      ...(opts.maxPromptFrameBytes === undefined ? {} : { maxPromptFrameBytes: opts.maxPromptFrameBytes }),
      ...(opts.uploadYield === undefined ? {} : { uploadYield: opts.uploadYield }),
    });
    const url = new URL(runtime.url);
    const origin = url.origin;
    const session = await fetch(`${origin}/api/session`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ token: url.hash.slice(1) }),
    });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")!.split(";")[0];

    const selectProject = async (existing?: string): Promise<UploadProject> => {
      const projectDir = existing ?? await realpath(await mkdtemp(join(root, "project-")));
      const response = await fetch(`${origin}/api/projects/select`, {
        method: "POST",
        headers: { origin, cookie, "content-type": "application/json" },
        body: JSON.stringify({ directory: projectDir }),
      });
      assert.equal(response.status, 200);
      project = (await response.json()) as UploadProject;
      return project;
    };

    const markerLines = createMarkerReader(markerPath);

    const waitForMarker = createWaitForMarker(markerLines);

    const waitForCapabilities = async (agentName = defaultAgentName, timeoutMs = 60_000): Promise<void> => {
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (project !== undefined) {
          const cache = runtime!.server.historyDocuments.forProject(project.projectId).capabilities;
          if (cache.get(agentName) !== undefined) return;
        }
        await delay(25);
      }
      throw new Error(`timed out waiting for the recorded capabilities of ${agentName}`);
    };

    const connect = (): Promise<UploadClient> => connectClient(origin, cookie);

    let project: UploadProject | undefined;
    const chats = (): ChatRegistryEntry[] =>
      project === undefined ? [] : runtime!.server.projects.get(project.projectId)?.application()?.registry.all() ?? [];
    const waitForChatReady = (chatId: string): Promise<void> => waitForChatReadyIn(chats, chatId);
    const projectOf = async (): Promise<UploadProject> => (project ??= await selectProject());

    const launch = async (client: UploadClient, name = defaultAgentName): Promise<{ chatId: string }> => {
      const target = await projectOf();
      const from = client.frames.length;
      client.send({ command: "welcome/click", projectId: target.projectId, name });
      const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", `${name} consent`, from, 20_000);
      const acceptedFrom = client.frames.length;
      client.send({ command: "consent/accept", projectId: target.projectId, chatId: consent.chatId });
      const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", `${name} show-chat`, acceptedFrom, 20_000);
      return { chatId: chat.chatId as string };
    };

    const bindFresh = async (client: UploadClient, target = project): Promise<string> => {
      const bound = target ?? await projectOf();
      const from = client.frames.length;
      client.send({ command: "webview/ready", projectId: bound.projectId });
      const reply = await client.waitFor(frame => frame.t === "tab/resume", "fresh tab/resume", from);
      assert.equal(reply.status, "fresh");
      return String(reply.token);
    };

    const resumeWith = async (client: UploadClient, token: string, target = project): Promise<void> => {
      const bound = target ?? await projectOf();
      const from = client.frames.length;
      client.send({ command: "webview/ready", projectId: bound.projectId, resumeToken: token });
      const reply = await client.waitFor(frame => frame.t === "tab/resume", "resumed tab/resume", from);
      assert.equal(reply.status, "resumed");
      assert.equal(reply.token, token);
    };

    const dispose = async (): Promise<void> => {
      await runtime!.server.shutdown();
      await runtime!.dispose();
      if (ownedRoot) await rm(root, { recursive: true, force: true });
    };
    // 55-09: a restarted server presents the same project from its first call.
    if (opts.projectDir !== undefined) project = await selectProject(opts.projectDir);

    return {
      runtime,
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
    if (runtime !== undefined) {
      await runtime.server.shutdown().catch(() => {});
      await runtime.dispose().catch(() => {});
    }
    if (ownedRoot) await rm(root, { recursive: true, force: true });
    throw error;
  }
}

/** The `chat-attachments` frames of one chat. */
export const attachmentsFrame = (chatId: string) => (frame: UploadFrame): boolean =>
  frame.t === "chat-attachments" && frame.chatId === chatId;

/** The chips a `chat-attachments` frame carries. */
export const attachmentsOf = (frame: UploadFrame | undefined): Array<Record<string, unknown>> =>
  (frame?.attachments as Array<Record<string, unknown>> | undefined) ?? [];

export type ByteStore = { size(): number };

/** The project's host-side byte store. */
export const storeOf = (server: UploadServer): ByteStore =>
  (server.runtime.server.projects.get(server.project.projectId) as unknown as { bytes(): ByteStore }).bytes();

/** Attach one `notes.txt` and resolve the host-minted id of its accepted chip. */
export async function attachNotes(client: UploadClient, projectId: string, chatId: string, bytesBase64: string): Promise<string> {
  const from = client.frames.length;
  client.send({
    command: "chat/attach-client-file",
    projectId,
    chatId,
    bytesBase64,
    name: "notes.txt",
    mimeType: "text/plain",
  });
  const frame = await client.waitFor(
    candidate => attachmentsFrame(chatId)(candidate)
      && attachmentsOf(candidate).length === 1
      && attachmentsOf(candidate)[0]!.pending === undefined,
    "one accepted chip",
    from,
    30_000,
  );
  return String(attachmentsOf(frame)[0]!.id);
}
