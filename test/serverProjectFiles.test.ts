import assert from "node:assert/strict";
import { panelHostState } from "./support/panelHostState.js";
import * as fsp from "node:fs/promises";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { client, type ClientConnection } from "@agentclientprotocol/sdk/unstable";

import { registerAgentRequestHandlers } from "../src/connection/connection.js";
import { isAuthIntent, isAuthRequired } from "../src/util/errors.js";
import { resolveStoredLocation } from "../src/server/handlers/filesCaptured.js";
import type { ProjectFilesIo } from "../src/files/projectFiles.js";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts } from "../src/server/authority/types.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";
import type { HostAggregateDeps } from "../src/application/chatService.js";
import { registerSessionUpdateListener } from "../src/protocol/sessionUpdateListener.js";
import { testV1Connection } from "./support/testInitialize.js";
import { createMockAgent, type MockAgent } from "./mocks/agent.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { mockSpawnedAgent, catalogEntry } from "./support/agentFixtures.js";
import { noopLog } from "../src/util/log.js";
import { settleTicks } from "./support/ticks.js";
import { connectClient } from "./support/wsClient.js";
import { waitForValue } from "./support/waitFor.js";
import { startInProcessChannel } from "./support/inProcessChannel.js";

const STORED_ENTRY = catalogEntry("files-stored");

/** 53-WR-13: a seam that counts file opens, so "zero reads" is provable. */
function countingFilesIo(): { io: ProjectFilesIo; opens: () => number } {
  let opens = 0;
  const io: ProjectFilesIo = {
    open: async (candidate, flags) => { opens += 1; return fsp.open(candidate, flags); },
    lstat: fsp.lstat,
    realpath: fsp.realpath,
    stat: fsp.stat,
    readdir: fsp.readdir,
  };
  return { io, opens: () => opens };
}

type Frame = Record<string, unknown>;

type FilesFixture = {
  projectId: string;
  projectDir: string;
  frames: Frame[];
  waitFor(predicate: (frame: Frame) => boolean): Promise<Frame>;
  sync(): Promise<void>;
  send(envelope: Record<string, unknown>): void;
  manifest(): Promise<unknown>;
  /** 53-WR-13: number of file opens the contained reader performed. */
  fileOpens(): number;
  close(): Promise<void>;
};

async function startFilesServer(): Promise<FilesFixture> {
  const filesIo = countingFilesIo();
  const channel = await startInProcessChannel({
    runtimeId: "files-runtime",
    entries: [],
    projectCatalogFor: () => [],
    channelCatalogFor: () => [],
    filesIo: filesIo.io,
    createHostDeps: () => { throw new Error("unused"); },
  });
  let connected: Awaited<ReturnType<typeof connectClient>> | undefined;
  try {
    const projectDir = await channel.projectDir("project-");
    await writeFile(join(projectDir, "hello.txt"), "hello\nworld");
    await writeFile(join(projectDir, "Alpha.txt"), "alpha");
    await writeFile(join(projectDir, "beta.txt"), "beta");
    await mkdir(join(projectDir, "sub"));
    await writeFile(join(projectDir, "sub", "inner.txt"), "inner");
    const projects = channel.projects;
    const selected = await projects.select(projectDir);
    assert.equal(selected.ok, true);
    if (!selected.ok) throw new Error("select failed");

    connected = await connectClient(channel.origin, channel.cookie);
    const source = connected;
    const waitFor = (predicate: (frame: Frame) => boolean): Promise<Frame> =>
      source.waitFor(predicate, "frame");

    return {
      projectId: selected.projectId,
      projectDir,
      frames: source.frames,
      waitFor,
      sync: async () => { await source.sync(); },
      send: (envelope) => source.send(envelope),
      manifest: async () => {
        const file = await stat(join(projectDir, "hello.txt"));
        const dir = await stat(projectDir);
        return {
          file: { mtimeMs: file.mtimeMs, size: file.size },
          dir: { mtimeMs: dir.mtimeMs },
        };
      },
      fileOpens: () => filesIo.opens(),
      close: async () => {
        source.terminate();
        await channel.dispose();
      },
    };
  } catch (error) {
    connected?.terminate();
    await channel.dispose();
    throw error;
  }
}

describe("server files/read", () => {
  it("answers an authorized read with a files/content frame over a real WebSocket", async () => {
    const fixture = await startFilesServer();
    try {
      fixture.send({ command: "files/read", projectId: fixture.projectId, path: "hello.txt" });
      const frame = await fixture.waitFor((f) => f.t === "files/content");
      assert.deepEqual(frame, {
        t: "files/content",
        projectId: fixture.projectId,
        path: "hello.txt",
        text: "hello\nworld",
        lineCount: 2,
      });
    } finally {
      await fixture.close();
    }
  });

  it("answers malformed files commands with typed refusals and performs zero filesystem reads", async () => {
    const fixture = await startFilesServer();
    try {
      const before = await fixture.manifest();
      fixture.send({ command: "files/nope", projectId: fixture.projectId, path: "hello.txt" });
      fixture.send({ command: "files/read", projectId: fixture.projectId, path: "hello.txt", evil: true });
      fixture.send({ command: "files/read", projectId: fixture.projectId, path: "hello.txt", tabId: "foreign" });
      fixture.send({ command: "files/read", projectId: "missing-project", path: "hello.txt" });
      await fixture.sync();
      const filesFrames = fixture.frames.filter((frame) => String(frame.t).startsWith("files/"));
      assert.equal(filesFrames.some((frame) => frame.t === "files/content" || frame.t === "files/listing"), false);
      assert.equal(filesFrames.filter((frame) => frame.t === "files/refused").length, 3, "each refused files command is answered");
      assert.equal(fixture.frames.some((frame) => frame.t === "open-location-result"), false);
      assert.equal(fixture.fileOpens(), 0, "no file was opened");
      assert.deepEqual(await fixture.manifest(), before);
    } finally {
      await fixture.close();
    }
  });

  it("refuses a traversal path with a typed frame and zero filesystem reads", async () => {
    const fixture = await startFilesServer();
    try {
      const before = await fixture.manifest();
      fixture.send({ command: "files/read", projectId: fixture.projectId, path: "../secret.txt" });
      const frame = await fixture.waitFor((f) => f.t === "files/refused");
      assert.equal(frame.reason, "outside-project");
      assert.equal(frame.request, "read");
      assert.equal(frame.path, undefined, "a traversal refusal never echoes the client string (IN-02)");
      // This fixture wires no MessageCenter: the 3B boundary falls back to one
      // notice. The center path is covered by messageBoundary/server tests.
      assert.equal(fixture.fileOpens(), 0, "a lexical refusal opens nothing");
      assert.deepEqual(await fixture.manifest(), before);
    } finally {
      await fixture.close();
    }
  });

  it("omits the path from a refused absolute request (IN-02)", async () => {
    const fixture = await startFilesServer();
    try {
      fixture.send({ command: "files/list", projectId: fixture.projectId, path: "/etc" });
      const frame = await fixture.waitFor((f) => f.t === "files/refused");
      assert.equal(frame.reason, "malformed");
      assert.equal(frame.path, undefined, "an outside absolute path never enters the frame");
      assert.equal(fixture.fileOpens(), 0);
    } finally {
      await fixture.close();
    }
  });

  it("answers a malformed line with a typed files/refused instead of dropping it (53-CR-03)", async () => {
    const fixture = await startFilesServer();
    try {
      fixture.send({ command: "files/read", projectId: fixture.projectId, path: "hello.txt", line: 0 });
      const frame = await fixture.waitFor((f) => f.t === "files/refused");
      assert.equal(frame.request, "read");
      assert.equal(frame.reason, "malformed");
      assert.equal(frame.path, "hello.txt");
    } finally {
      await fixture.close();
    }
  });

  it("answers an authorized files/list with directories first and case-insensitive order", async () => {
    const fixture = await startFilesServer();
    try {
      fixture.send({ command: "files/list", projectId: fixture.projectId, path: "" });
      const frame = await fixture.waitFor((f) => f.t === "files/listing");
      assert.equal(frame.projectId, fixture.projectId);
      const entries = frame.entries as Array<{ name: string; kind: string }>;
      assert.deepEqual(entries.map((entry) => entry.name), ["sub", "Alpha.txt", "beta.txt", "hello.txt"]);
      assert.deepEqual(entries.map((entry) => entry.kind), ["dir", "file", "file", "file"]);
    } finally {
      await fixture.close();
    }
  });

  it("lists a nested directory and refuses a missing one without filesystem writes", async () => {
    const fixture = await startFilesServer();
    try {
      fixture.send({ command: "files/list", projectId: fixture.projectId, path: "sub" });
      const nested = await fixture.waitFor((f) => f.t === "files/listing");
      assert.deepEqual((nested.entries as Array<{ name: string }>).map((entry) => entry.name), ["inner.txt"]);

      const before = await fixture.manifest();
      const opensBefore = fixture.fileOpens();
      fixture.send({ command: "files/list", projectId: fixture.projectId, path: "absent" });
      const refused = await fixture.waitFor((f) => f.t === "files/refused");
      assert.equal(refused.reason, "missing");
      assert.equal(refused.request, "list");
      assert.equal(fixture.fileOpens(), opensBefore, "a refused listing opens no file");
      assert.deepEqual(await fixture.manifest(), before);
    } finally {
      await fixture.close();
    }
  });
});

describe("server tool/open-location resolution", () => {
  it("maps an unusable stored location to the typed refusal", () => {
    assert.deepEqual(resolveStoredLocation(undefined, "/p", "/h", "/p"), { ok: false, reason: "unusable-location" });
    // A resolved path needs a cwd; an empty captured cwd is unusable, never a
    // phantom join. (A stored item's path is non-empty after parseLocations.)
    assert.deepEqual(resolveStoredLocation({ path: "a.ts" }, "", "/h", "/p"), { ok: false, reason: "unusable-location" });
  });

  it("drops an out-of-range stored line instead of emitting a refused files/read (53-CR-03)", () => {
    for (const line of [0, -1, 1.5, 10_000_001]) {
      assert.deepEqual(
        resolveStoredLocation({ path: "a.ts", line }, "/p", "/h", "/p"),
        { ok: true, path: "a.ts" },
        `line ${line}`,
      );
    }
    assert.deepEqual(resolveStoredLocation({ path: "a.ts", line: 7 }, "/p", "/h", "/p"), { ok: true, path: "a.ts", line: 7 });
  });

  it("resolves a stored root location to files/open with a project-relative path and its line", async () => {
    const fixture = await startStoredLocationServer();
    try {
      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "stored-tool", locationIndex: 0 });
      const frame = await fixture.waitFor((f) => f.t === "files/open");
      assert.deepEqual(frame, {
        t: "files/open",
        projectId: fixture.projectId,
        path: "hello.txt",
        line: 2,
      });
      assert.equal(fixture.frames.some((f) => f.t === "open-location-result"), false, "the host never echoes an agent path through open-location-result");
    } finally {
      await fixture.close();
    }
  });

  it("refuses an outside-project location and a foreign-family path with zero reads", async () => {
    const fixture = await startStoredLocationServer();
    try {
      const before = await fixture.manifest();
      const opensBefore = fixture.fileOpens();
      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "stored-tool", locationIndex: 1 });
      const outside = await fixture.waitFor((f) => f.t === "files/refused");
      assert.equal(outside.reason, "outside-project");
      assert.equal(outside.request, "read");
      assert.equal(outside.path, undefined, "an outside refusal carries no path");
      assert.deepEqual(await fixture.manifest(), before);

      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "stored-tool", locationIndex: 2 });
      const foreign = await fixture.waitFor((f) => f.t === "files/refused" && f.reason === "outside-project" && f !== outside);
      assert.equal(foreign.path, undefined);
      assert.equal(fixture.fileOpens(), opensBefore, "an outside stored location opens no file");
      assert.deepEqual(await fixture.manifest(), before);
      assert.equal(fixture.frames.some((f) => f.t === "open-location-result"), false);
    } finally {
      await fixture.close();
    }
  });

  it("resolves a relative stored path against the receipt-time cwd, not the client", async () => {
    const fixture = await startStoredLocationServer();
    try {
      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "stored-tool", locationIndex: 3 });
      const frame = await fixture.waitFor((f) => f.t === "files/open");
      assert.deepEqual(frame, { t: "files/open", projectId: fixture.projectId, path: "hello.txt", line: 3 });
    } finally {
      await fixture.close();
    }
  });

  it("resolves a pending permission-card location through the request branch", async () => {
    const fixture = await startStoredLocationServer();
    try {
      const card = await fixture.pendingPermission();
      assert.equal(card.locationCount, 1);
      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, interactionId: card.interactionId, index: 0 });
      const frame = await fixture.waitFor((f) => f.t === "files/open");
      assert.deepEqual(frame, { t: "files/open", projectId: fixture.projectId, path: "hello.txt", line: 2 });
      assert.equal(fixture.frames.some((f) => f.t === "open-location-result"), false);
    } finally {
      await fixture.close();
    }
  });
});

// ---------------------------------------------------------------------------
// 53-02: stored transcript locations resolved host-side.
// ---------------------------------------------------------------------------

type StoredFixture = {
  projectId: string;
  chatId: string;
  projectDir: string;
  frames: Frame[];
  waitFor(predicate: (frame: Frame) => boolean): Promise<Frame>;
  sync(): Promise<void>;
  send(envelope: Record<string, unknown>): void;
  manifest(): Promise<unknown>;
  fileOpens(): number;
  pendingPermission(): Promise<{ interactionId: string; locationCount: number }>;
  close(): Promise<void>;
};

/**
 * A real channel + real WebSocket with a started chat whose stored tool item
 * carries three agent-reported locations: an absolute path inside the project,
 * an absolute path outside it, and a Windows-family path on this host.
 */
async function startStoredLocationServer(): Promise<StoredFixture> {
  const filesIo = countingFilesIo();
  const channel = await startInProcessChannel({
    runtimeId: "files-stored-runtime",
    entries: [STORED_ENTRY],
    projectCatalogFor: () => [],
    channelCatalogFor: () => [STORED_ENTRY],
    filesIo: filesIo.io,
    createHostDeps: ({ browserClientProfile }): HostAggregateDeps => ({
      spawnAgent: () => mockSpawnedAgent(),
      createConnection: (_child: unknown, hooks: Parameters<typeof registerAgentRequestHandlers>[1]) => {
        const agent = createMockAgent({
          prompt: async (params) => {
            agent.emitSessionUpdate(params.sessionId, {
              sessionUpdate: "tool_call",
              toolCallId: "stored-tool",
              title: "Read hello",
              kind: "read",
              status: "completed",
              content: [],
              locations: [
                { path: join(projectDir, "hello.txt"), line: 2 },
                { path: join(outsideDir, "secret.txt"), line: 1 },
                { path: "C:\\Windows\\system32\\secret.txt", line: 1 },
                // Receipt-time context: a relative agent path resolves against
                // the chat's captured cwd, never a client value.
                { path: "hello.txt", line: 3 },
              ],
            });
            // Leave one permission card pending so the request-location branch
            // (interactionId + index) has a live card to resolve. The request is
            // not awaited: the turn must settle for submission to be accepted,
            // while the card stays registered until it is answered or dismissed.
            void agent.requestPermission({
              sessionId: params.sessionId,
              toolCall: {
                toolCallId: "permission-tool",
                title: "Read hello",
                kind: "read",
                status: "pending",
                locations: [{ path: join(projectDir, "hello.txt"), line: 2 }],
              },
              options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }],
            }).catch(() => undefined);
            return { stopReason: "end_turn" as const };
          },
        });
        const app = registerAgentRequestHandlers(registerSessionUpdateListener(client({ name: "files-stored-test" }), hooks), hooks);
        const conn: ClientConnection = app.connect(agent.app);
        return testV1Connection(conn, { ...browserClientProfile, clientInfo: { name: "files-stored-test", version: "0.0.0-test" }, clientCapabilities: {} });
      },
      initialize: (peer: AcpPeer) => peer.initialize(),
      isAuthIntent,
      isAuthRequired,
      log: noopLog,
    }),
  });
  let projectDir = "";
  let outsideDir = "";
  let connected: Awaited<ReturnType<typeof connectClient>> | undefined;
  try {
    projectDir = await channel.projectDir("project-");
    outsideDir = await channel.projectDir("outside-");
    await writeFile(join(projectDir, "hello.txt"), "one\ntwo\nthree");
    await writeFile(join(outsideDir, "secret.txt"), "secret");

    const projects = channel.projects;
    const selected = await projects.select(projectDir);
    assert.equal(selected.ok, true);
    if (!selected.ok) throw new Error("select failed");
    const runtime = projects.get(selected.projectId)!;
    runtime.consent.grant(STORED_ENTRY.name, STORED_ENTRY.agentDefinition);
    runtime.activate(channel.ports);
    const started = await runtime.application()!.service.startConversation(STORED_ENTRY, { cwdDir: runtime.canonicalDir });
    if (started.status !== "started") throw new Error(`conversation failed: ${started.status}`);
    const accepted = await runtime.application()!.service.acceptSubmission({
      chatId: started.chatId,
      text: "read it",
      actionId: "stored-1",
      draftRevision: 1,
      identity: { runtimeId: selected.projectId, projectId: selected.projectId, tabId: "t-stored" },
    });
    if (accepted.status === "refused") throw new Error(`submission refused: ${accepted.reason}`);
    await settleTicks(25);

    const source = await connectClient(channel.origin, channel.cookie);
    connected = source;
    const waitFor = (predicate: (frame: Frame) => boolean): Promise<Frame> =>
      source.waitFor(predicate, "frame");
    source.send({ command: "webview/ready", projectId: selected.projectId });
    await settleTicks(15);

    return {
      projectId: selected.projectId,
      chatId: started.chatId,
      projectDir,
      frames: source.frames,
      waitFor,
      sync: async () => { await source.sync(); },
      send: (envelope) => source.send(envelope),
      manifest: async () => {
        const file = await stat(join(projectDir, "hello.txt"));
        const dir = await stat(projectDir);
        return {
          file: { mtimeMs: file.mtimeMs, size: file.size },
          dir: { mtimeMs: dir.mtimeMs },
        };
      },
      fileOpens: () => filesIo.opens(),
      pendingPermission: () => waitForValue(() => {
        const card = runtime.application()?.registry.get(started.chatId)?.chat
          .pendingInteractions()
          .find((candidate) => candidate.kind === "permission");
        return card !== undefined && card.kind === "permission"
          ? { interactionId: card.interactionId, locationCount: card.locations.length }
          : undefined;
      }, "the pending permission card", { timeoutMs: 2_000, intervalMs: 20 }),
      close: async () => {
        source.terminate();
        await channel.dispose();
      },
    };
  } catch (error) {
    connected?.terminate();
    await channel.dispose();
    throw error;
  }
}

/** Authority facts for the gate-level rows (no filesystem seam exists here). */
function storedFacts(): AuthorityFacts {
  const tabId = "tab-stored";
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => "p1",
    projectExists: (projectId) => projectId === "p1",
    chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1",
    generationOf: () => 1,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
  };
}

function storedState(): PanelHostState {
  return panelHostState({
    toolItems: [
      { toolCallId: "tool-1", locations: [{ path: "a.ts", line: 1 }], diffs: [], hasRawInput: false, hasRawOutput: false },
    ],
    pendingInteractions: [
      { kind: "permission", interactionId: "card-1", options: [], locationCount: 2 },
    ],
  });
}

function storedEnvelope(extra: Record<string, unknown>): Record<string, unknown> {
  return { command: "tool/open-location", projectId: "p1", tabId: "tab-stored", chatId: "c1", ...extra };
}

describe("server tool/open-location gate", () => {
  it("accepts a bounded root tool item and a permission-card index through the shared gate", () => {
    const item = validateCommandAuthority(storedEnvelope({ toolCallId: "tool-1", locationIndex: 0 }), storedFacts(), storedState());
    assert.equal(item.ok, true);
    if (item.ok) assert.deepEqual(item.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });

    const card = validateCommandAuthority(storedEnvelope({ interactionId: "card-1", index: 1 }), storedFacts(), storedState());
    assert.equal(card.ok, true);
    if (card.ok) assert.deepEqual(card.command.target, { kind: "chat", projectId: "p1", chatId: "c1" });
  });

  it("refuses an unknown or child item id, a non-integer index and an out-of-range index", () => {
    for (const extra of [
      { toolCallId: "child-tool", locationIndex: 0 },
      { interactionId: "card-1", index: 2 },
    ]) {
      const verdict = validateCommandAuthority(storedEnvelope(extra), storedFacts(), storedState());
      assert.equal(verdict.ok, false, JSON.stringify(extra));
    }
    const unknown = validateCommandAuthority(storedEnvelope({ toolCallId: "nope", locationIndex: 0 }), storedFacts(), storedState());
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.match(unknown.reason, /no stored tool item/);

    const fractional = validateCommandAuthority(storedEnvelope({ toolCallId: "tool-1", locationIndex: 0.5 }), storedFacts(), storedState());
    assert.equal(fractional.ok, false);
    if (!fractional.ok) assert.match(fractional.reason, /invalid location index/);

    const outOfRange = validateCommandAuthority(storedEnvelope({ toolCallId: "tool-1", locationIndex: 4 }), storedFacts(), storedState());
    assert.equal(outOfRange.ok, false);
    if (!outOfRange.ok) assert.match(outOfRange.reason, /out of range/);
  });

  it("refuses a client-supplied path on a stored-location intent", () => {
    const forged = validateCommandAuthority(
      storedEnvelope({ toolCallId: "tool-1", locationIndex: 0, path: "/etc/passwd" }),
      storedFacts(),
      storedState(),
    );
    assert.equal(forged.ok, false, "the host never accepts an authority path from the client");
    if (!forged.ok) assert.match(forged.reason, /unexpected field: path/);
  });

  it("performs zero filesystem reads for unknown, malformed and child stored-location requests", async () => {
    const fixture = await startStoredLocationServer();
    try {
      const before = await fixture.manifest();
      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "nope", locationIndex: 0 });
      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "stored-tool", locationIndex: 0.5 });
      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "stored-tool", locationIndex: 9 });
      fixture.send({ command: "tool/open-location", projectId: fixture.projectId, chatId: fixture.chatId, toolCallId: "child-tool", locationIndex: 0 });
      await fixture.sync();
      assert.equal(fixture.frames.some((frame) => frame.t === "files/open" || frame.t === "files/refused" || frame.t === "open-location-result"), false);
      assert.equal(fixture.fileOpens(), 0, "a refused stored location opens no file");
      assert.deepEqual(await fixture.manifest(), before);
    } finally {
      await fixture.close();
    }
  });
});
