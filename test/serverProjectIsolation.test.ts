// 41-04 (PROJ-04, T-41-07): real two-project WebSocket isolation. Two
// authorized tabs each bind one project; a fully valid-looking envelope for
// the other project is refused with zero RPC/spawn/mutation, and the socket
// stays bound to its own project. Chat ids coincide across projects because
// each registry mints its own sequence — the fence, not the raw id, is the
// authority.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startIsolatedStandalone } from "./support/isolatedServer.js";
import { createWaitForMarker, createMarkerReader } from "./support/serverWaits.js";
import { connectClient, type Frame, type WsClient } from "./support/wsClient.js";
import { apiCall, waitForChatReady } from "./support/standaloneApi.js";
import { delay } from "./support/ticks.js";
import { SMOKE_AGENT } from "./support/smokeAgents.js";


type Client = WsClient & {
  seen(predicate: (frame: Frame) => boolean): Frame | undefined;
};


async function connect(origin: string, cookie: string): Promise<Client> {
  const client = await connectClient(origin, cookie, { timeoutMs: 10_000 });
  return { ...client, seen: predicate => client.frames.find(predicate) };
}

async function startChat(client: Client, projectId: string): Promise<{ chatId: string; cwd: string }> {
  client.send({ command: "welcome/click", projectId, name: "smoke" });
  const consent = await client.waitFor(frame => frame.t === "view" && frame.view === "consent", "consent card");
  client.send({ command: "consent/accept", projectId, chatId: consent.chatId });
  const chat = await client.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "show-chat");
  return { chatId: chat.chatId as string, cwd: chat.cwd as string };
}

/**
 * A registered chat is presented before establishment finishes. Poll the
 * project's own diagnostics until the initialize lifecycle entry proves the
 * handshake completed, so the first prompt cannot race "chat is not ready".
 */
async function isolationServer() {
  let dirA = "";
  let dirB = "";
  let markerPath = "";
  const runtime = await startIsolatedStandalone({
    port: 0,
    config: ({ root }) => ({ kind: "path", path: join(root, "agents.json") }),
    prepare: async ({ root, projectDir }) => {
      dirA = await projectDir("a-");
      dirB = await projectDir("b-");
      markerPath = join(root, "smoke-marker.log");
      await writeFile(join(root, "agents.json"), JSON.stringify({
        smoke: {
          command: process.execPath,
          args: [SMOKE_AGENT],
          displayName: "Smoke Agent",
          env: { SMOKE_MARKER: markerPath },
        },
      }));
    },
  });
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
    const call = <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> => apiCall<T>(origin, cookie, path, init);
    const markerLines = createMarkerReader(markerPath);
    const waitForMarker = createWaitForMarker(markerLines, 5_000);
    return { runtime, origin, cookie, dirA, dirB, markerPath, call, markerLines, waitForMarker, dispose: runtime.dispose };
  } catch (error) {
    await runtime.dispose().catch(() => {});
    throw error;
  }
}

type SelectBody = { projectId: string; canonicalDir: string };
type Listing = { projects: Array<{ id: string; liveChats: number }> };
const promptStarts = (lines: string[]): number => lines.filter(line => line.startsWith("prompt-start:")).length;

/** Frames carrying any chat id other than `own` are a cross-project leak. */
function foreignChatIds(frames: Frame[], own: string): string[] {
  return frames
    .map(frame => frame.chatId)
    .filter((chatId): chatId is string => typeof chatId === "string" && chatId.length > 0 && chatId !== own);
}

async function liveChats(server: Awaited<ReturnType<typeof isolationServer>>, projectId: string): Promise<number> {
  const listing = await server.call<Listing>("/api/projects");
  return listing.projects.find(row => row.id === projectId)!.liveChats;
}

describe("two-project WebSocket isolation (41-04)", () => {
  it("refuses a cross-project command on a bound socket with zero effect", async function () {
    // Real agents + two dashboards: comfortably past mocha's 2 s default.
    this.timeout(30_000);
    const server = await isolationServer();
    try {
      const clientA = await connect(server.origin, server.cookie);
      const clientB = await connect(server.origin, server.cookie);
      try {
      const selectedA = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: server.dirA } });
      const selectedB = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: server.dirB } });
      assert.notEqual(selectedA.projectId, selectedB.projectId);

      const chatA = await startChat(clientA, selectedA.projectId);
      const chatB = await startChat(clientB, selectedB.projectId);
      // The smoke fixture returns the same raw `smoke-session` id for every
      // spawn; the host chat ids stay distinct and project-scoped.
      assert.notEqual(chatA.cwd, chatB.cwd);
      await waitForChatReady(clientA, selectedA.projectId);
      await waitForChatReady(clientB, selectedB.projectId);

      const before = await server.call<Listing>("/api/projects");
      const liveBefore = before.projects.find(row => row.id === selectedB.projectId)!.liveChats;
      assert.equal(liveBefore, 1);
      const promptsBefore = promptStarts(await server.markerLines());

      // Fully valid-looking envelope: B's real project and a real B chat id.
      clientA.send({ command: "chat/send", projectId: selectedB.projectId, chatId: chatB.chatId, text: "corpus:cross-project" });
      await delay(400);
      const markerAfter = await server.markerLines();
      assert.deepEqual(
        markerAfter.filter(line => line.includes("cross-project")),
        [],
        "the refused command never reached B's agent",
      );
      assert.equal(
        promptStarts(markerAfter),
        promptsBefore,
        "a refused cross-project command produces zero RPC",
      );
      assert.equal(
        clientA.seen(frame => JSON.stringify(frame).includes("cross-project")),
        undefined,
        "no B effect is reported to the socket",
      );
      const after = await server.call<Listing>("/api/projects");
      assert.equal(after.projects.find(row => row.id === selectedB.projectId)!.liveChats, liveBefore);

      // Still bound to A: the next valid A command works normally.
      clientA.send({ command: "chat/send", projectId: selectedA.projectId, chatId: chatA.chatId, text: "corpus:from-A" });
      await clientA.waitFor(frame => JSON.stringify(frame).includes("from-A"), "A's own prompt");
      } finally {
        clientA.ws.terminate();
        clientB.ws.terminate();
      }
    } finally {
      await server.dispose();
    }
  });

  it("isolates facts, restore, diagnostics, consent and retained work, then drains both owners", async function () {
    this.timeout(45_000);
    const server = await isolationServer();
    try {
      const clientA = await connect(server.origin, server.cookie);
      const clientB = await connect(server.origin, server.cookie);
      try {
        const selectedA = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: server.dirA } });
        const selectedB = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: server.dirB } });

        const chatA = await startChat(clientA, selectedA.projectId);
        // Distinct host chat ids keep the leak assertion meaningful; the raw
        // `smoke-session` id still coincides across both agents.
        await delay(5);
        const chatB = await startChat(clientB, selectedB.projectId);
        assert.notEqual(chatA.chatId, chatB.chatId);
        await waitForChatReady(clientA, selectedA.projectId);
        await waitForChatReady(clientB, selectedB.projectId);

        // Interleaved live events: each socket sees only its own chat ids.
        const eventsA = clientA.frames.length;
        const eventsB = clientB.frames.length;
        clientA.send({ command: "chat/send", projectId: selectedA.projectId, chatId: chatA.chatId, text: "corpus:event-A" });
        clientB.send({ command: "chat/send", projectId: selectedB.projectId, chatId: chatB.chatId, text: "corpus:event-B" });
        await server.waitForMarker(lines => lines.some(line => line.includes("event-A")) && lines.some(line => line.includes("event-B")), "both prompts started");
        await delay(400);
        assert.deepEqual(foreignChatIds(clientA.frames.slice(eventsA), chatA.chatId), [], "socket A received no B chat id");
        assert.deepEqual(foreignChatIds(clientB.frames.slice(eventsB), chatB.chatId), [], "socket B received no A chat id");
        assert.ok(clientA.frames.slice(eventsA).some(frame => frame.t === "op" && frame.chatId === chatA.chatId), "A received its own events");
        assert.ok(clientB.frames.slice(eventsB).some(frame => frame.t === "op" && frame.chatId === chatB.chatId), "B received its own events");

        // A cross-project restore is refused and never rebinds/presents B.
        const restoreA = clientA.frames.length;
        clientA.send({ command: "webview/ready", projectId: selectedB.projectId, restoreChatId: chatB.chatId });
        await delay(250);
        const restored = clientA.frames.slice(restoreA);
        assert.equal(restored.filter(frame => frame.view === "show-chat").length, 0, "no cross-project presentation");
        assert.deepEqual(foreignChatIds(restored, chatA.chatId), [], "no B chat id reached socket A");

        // 45-01: a cross-project diagnostics claim is answered with one explicit
        // refusal frame (never a dropped command) and carries no data; A's own
        // projection stays readable.
        const diagnosticsA = clientA.frames.length;
        clientA.send({ command: "diagnostics/read", projectId: selectedB.projectId });
        await delay(250);
        const crossDiagnostics = clientA.frames.slice(diagnosticsA).filter(frame => frame.t === "diagnostics");
        assert.equal(crossDiagnostics.length, 1, "a cross-project diagnostics read is answered");
        assert.equal(crossDiagnostics[0].refused, true);
        assert.deepEqual(crossDiagnostics[0].entries, [], "the refusal carries no B data");
        clientA.send({ command: "diagnostics/read", projectId: selectedA.projectId });
        const ownDiagnostics = await clientA.waitFor(frame => frame.t === "diagnostics" && frame.projectId === selectedA.projectId, "A diagnostics");
        const entries = ownDiagnostics.entries as Array<{ projectId: string }>;
        assert.ok(entries.length > 0, "A's own diagnostics remain readable");
        assert.ok(entries.every(entry => entry.projectId === selectedA.projectId), "entries are A's only");

        // Cross-project consent and stop confirmation change nothing in B.
        assert.equal(await liveChats(server, selectedB.projectId), 1);
        const stopsB = clientB.frames.length;
        clientA.send({ command: "consent/accept", projectId: selectedB.projectId, chatId: chatB.chatId });
        clientA.send({ command: "chat/close-stop", projectId: selectedB.projectId, chatId: chatB.chatId });
        await delay(300);
        assert.equal(await liveChats(server, selectedB.projectId), 1, "B's chat registry is unchanged");
        assert.equal(clientB.frames.slice(stopsB).filter(frame => frame.t === "stop/stopped" || frame.t === "stop/decision").length, 0);
        // B's own consent grant is intact: a valid B command still works.
        const doneBefore = (await server.markerLines()).filter(line => line === "prompt-done").length;
        clientB.send({ command: "chat/send", projectId: selectedB.projectId, chatId: chatB.chatId, text: "consent-intact" });
        await clientB.waitFor(frame => JSON.stringify(frame).includes("consent-intact"), "B still authorized");
        await server.waitForMarker(lines => lines.filter(line => line === "prompt-done").length > doneBefore, "B's turn settled");

        // Retain B's work, refuse A's cross-project recover/discard, then prove
        // the record is intact by recovering it from its owning socket.
        clientB.send({ command: "chat/draft", projectId: selectedB.projectId, chatId: chatB.chatId, text: "retained-B" });
        await delay(50);
        clientB.send({ command: "chat/stop", projectId: selectedB.projectId, chatId: chatB.chatId });
        const first = await clientB.waitFor(frame => frame.t === "stop/decision" || frame.t === "stop/stopped", "stop response");
        let stoppedFrame: Frame = first;
        if (first.t === "stop/decision") {
          clientB.send({ command: "chat/close-stop", projectId: selectedB.projectId, chatId: chatB.chatId });
          stoppedFrame = await clientB.waitFor(frame => frame.t === "stop/stopped", "stopped record");
        }
        const recordId = stoppedFrame.recordId;
        assert.ok(typeof recordId === "string" && recordId.length > 0, "B retained its own work");

        const retainedA = clientA.frames.length;
        clientA.send({ command: "stop/recover", projectId: selectedB.projectId, recordId });
        clientA.send({ command: "stop/discard", projectId: selectedB.projectId, recordId });
        await delay(300);
        assert.equal(
          clientA.frames.slice(retainedA).filter(frame => typeof frame.t === "string" && frame.t.startsWith("stop/")).length,
          0,
          "no cross-project retained-work effect reached socket A",
        );
        clientB.send({ command: "stop/recover", projectId: selectedB.projectId, recordId });
        const recovered = await clientB.waitFor(frame => frame.t === "stop/recovered", "B recovered its own record");
        assert.equal(recovered.recordId, recordId);

        // Shutdown drains every project's owners and reports the truth.
        const shutdown = await server.runtime.server.shutdown();
        assert.equal(shutdown.confirmed, true);
        assert.equal(shutdown.unconfirmed, 0);
        assert.equal(shutdown.projects, 2);
        assert.deepEqual(shutdown.failures, []);
        assert.ok(shutdown.initiated >= 1, "at least A's live agent was owned");
      } finally {
        clientA.ws.terminate();
        clientB.ws.terminate();
      }
    } finally {
      await server.dispose();
    }
  });

  it("serves the report in two tiers: server facts, bound project facts, explicit refusal", async function () {
    this.timeout(45_000);
    const server = await isolationServer();
    try {
      const bound = await connect(server.origin, server.cookie);
      const other = await connect(server.origin, server.cookie);
      const unbound = await connect(server.origin, server.cookie);
      try {
        const selectedA = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: server.dirA } });
        const selectedB = await server.call<SelectBody>("/api/projects/select", { method: "POST", body: { directory: server.dirB } });

        const assertNoSentinels = (frame: Frame, label: string): void => {
          const serialized = JSON.stringify(frame);
          for (const forbidden of ["\"args\"", "\"env\"", "\"settings\"", "SMOKE_MARKER", server.markerPath, SMOKE_AGENT]) {
            assert.ok(!serialized.includes(forbidden), `${label} leaked ${forbidden}`);
          }
        };
        const assertNoProjectData = (frame: Frame, label: string): void => {
          assert.ok(!("project" in frame), `${label} carried project data`);
          assertNoSentinels(frame, label);
        };

        // 1. No claim: server facts only, even though a project exists.
        unbound.send({ command: "report/read" });
        const serverOnly = await unbound.waitFor(frame => frame.t === "report", "server-only report");
        assert.equal(serverOnly.refused, undefined, "an unbound read is not a refusal");
        assert.equal(typeof (serverOnly.server as Frame).platform, "string");
        assert.equal(typeof (serverOnly.server as Frame).arch, "string");
        assert.ok(Array.isArray((serverOnly.server as Frame).pathDirs), "server facts carry PATH dirs");
        assertNoProjectData(serverOnly, "server-only report");

        // 2. A named project before any initialize: project facts, agentInfo empty.
        bound.send({ command: "report/read", projectId: selectedA.projectId });
        const preInit = await bound.waitFor(frame => frame.t === "report", "pre-initialize report");
        assert.equal(preInit.refused, undefined);
        const preProject = preInit.project as Frame;
        assert.equal(preProject.projectId, selectedA.projectId);
        assert.deepEqual(preProject.agentInfo, [], "agentInfo is absent before a successful initialize");
        assert.deepEqual(preProject.layers, { global: true, project: false });
        assertNoSentinels(preInit, "pre-initialize report");

        // 3. Bound project after initialize: own facts + last agentInfo.
        const chatA = await startChat(bound, selectedA.projectId);
        assert.ok(chatA.chatId.length > 0);
        await waitForChatReady(bound, selectedA.projectId);
        bound.send({ command: "report/read", projectId: selectedA.projectId });
        const own = await bound.waitFor(
          frame => frame.t === "report"
            && (frame.project as Frame | undefined)?.projectId === selectedA.projectId
            && ((frame.project as Frame).agentInfo as unknown[]).length > 0,
          "bound project report",
        );
        assert.equal(own.refused, undefined);
        const project = own.project as Frame;
        assert.deepEqual(project.agentInfo, [
          { agentName: "smoke", name: "installed-smoke", version: "1", protocolVersion: 1 },
        ]);
        const shapes = project.launchShapes as Array<Record<string, unknown>>;
        assert.ok(
          shapes.some(shape => shape.name === "smoke" && shape.argCount === 1 && shape.hasEnv === true && shape.hasDisplayName === true),
          "launch shapes are the allowlisted projection",
        );
        assertNoSentinels(own, "bound project report");

        // 3b. WR-02: a bound connection that omits the claim reads its own project.
        // WR-10: only frames received after the send prove the new response.
        const implicitFrom = bound.frames.length;
        bound.send({ command: "report/read" });
        const implicitOwn = await bound.waitFor(
          frame => bound.frames.indexOf(frame) >= implicitFrom
            && frame.t === "report"
            && (frame.project as Frame | undefined)?.projectId === selectedA.projectId,
          "bound no-claim report",
        );
        assert.equal(implicitOwn.refused, undefined);
        assertNoSentinels(implicitOwn, "bound no-claim report");

        // 3c. WR-09: a bound no-claim chat-scoped read resolves to the binding
        // at the authority layer instead of being dropped as an unknown chat.
        const chatScopedFrom = bound.frames.length;
        bound.send({ command: "diagnostics/read", chatId: chatA.chatId });
        const chatScoped = await bound.waitFor(
          frame => bound.frames.indexOf(frame) >= chatScopedFrom && frame.t === "diagnostics",
          "bound no-claim chat-scoped diagnostics",
        );
        assert.equal(chatScoped.refused, undefined);
        assert.equal(chatScoped.projectId, selectedA.projectId);

        // 4. A foreign claim on a connection bound to another project: one
        // refusal frame with server facts and no project data.
        await startChat(other, selectedB.projectId);
        await waitForChatReady(other, selectedB.projectId);
        const foreignFrom = other.frames.length;
        other.send({ command: "report/read", projectId: selectedA.projectId });
        await delay(250);
        const foreign = other.frames.slice(foreignFrom).filter(frame => frame.t === "report");
        assert.equal(foreign.length, 1, "a foreign report claim is answered exactly once");
        assert.equal(foreign[0].refused, true);
        assert.equal(typeof (foreign[0].server as Frame).platform, "string", "a refusal still carries server facts");
        assertNoProjectData(foreign[0], "foreign report");

        // 5. A forged/unknown project id reaches its handler and is answered,
        // never dropped by the authority.
        const forgedFrom = bound.frames.length;
        bound.send({ command: "report/read", projectId: "ghost-project" });
        await delay(250);
        const forged = bound.frames.slice(forgedFrom).filter(frame => frame.t === "report");
        assert.equal(forged.length, 1, "a forged report claim is answered exactly once");
        assert.equal(forged[0].refused, true);
        assertNoProjectData(forged[0], "forged report");

        // Unknown keys are still refused by the authority (no response frame).
        const badKeysFrom = bound.frames.length;
        bound.send({ command: "report/read", projectId: selectedA.projectId, secret: "value" });
        await delay(150);
        assert.equal(bound.frames.slice(badKeysFrom).filter(frame => frame.t === "report").length, 0);
      } finally {
        bound.ws.terminate();
        other.ws.terminate();
        unbound.ws.terminate();
      }
    } finally {
      await server.dispose();
    }
  });
});
