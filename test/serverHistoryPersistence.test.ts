// 57-01 (HIST-01): a real chat through the real server persists one metadata
// entry, the agent's capability record and its options snapshot in the three
// project-keyed documents under the application state root, and a second real
// server over the same state root reads them back. The fixture is a real stdio
// ACP agent; every server is disposed in finally (AGENTS.md).
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startUploadServer, type UploadServer } from "./support/uploadServerHarness.js";

const AGENT_SCRIPT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";
const PROMPT = "Remember this exact opening sentence.";
const TAIL = "z".repeat(300);
const FULL_PROMPT = `${PROMPT} ${TAIL}`;
const CAP = 120;

describe("serverHistoryPersistence: a real chat survives a server restart (HIST-01)", function () {
  this.timeout(180_000);

  it("persists history, capabilities and options; a second server reads them back", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-"));
    const stateDir = join(root, "state");
    let first: UploadServer | undefined;
    let second: UploadServer | undefined;
    try {
      first = await startUploadServer({
        agentScript: AGENT_SCRIPT,
        root,
        // The harness's own marker file is the fixture's event log too.
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "list,load,resume" },
      });
      const client = await first.connect();
      const { chatId } = await first.launch(client);
      const project = first.project;
      // A presented chat is not ready until initialize completes.
      await first.waitForMarker((lines) => lines.includes("initialize"), "initialize");
      // The marker only proves the request arrived; wait for the recorded capabilities too.
      await first.waitForCapabilities();
      client.send({ command: "chat/send", projectId: project.projectId, chatId, text: FULL_PROMPT });
      await first.waitForMarker((lines) => lines.some((line) => line.startsWith("prompt-text ")), "prompt");
      await first.dispose();
      first = undefined;

      const history = JSON.parse(await readFile(join(stateDir, "history.json"), "utf8")) as Record<string, unknown>;
      assert.equal(history.version, 1);
      const projects = history.projects as Record<string, Record<string, unknown>>;
      const slice = projects[project.projectId]!;
      assert.equal(slice.version, 1);
      const agents = slice.agents as Record<string, Array<Record<string, unknown>>>;
      assert.equal(agents[AGENT]!.length, 1, "exactly one metadata entry");
      const entry = agents[AGENT]![0]!;
      assert.equal(entry.firstPrompt, FULL_PROMPT.slice(0, CAP), "first prompt capped at 120 code units");
      assert.equal(entry.agentName, undefined, "agentName is the key, never stored on the entry");
      assert.equal(entry.cwd, project.canonicalDir);
      assert.equal(typeof entry.sessionId, "string");
      assert.equal(typeof entry.createdAt, "number");
      assert.equal(typeof entry.lastActiveAt, "number");

      const capabilities = JSON.parse(await readFile(join(stateDir, "session-capabilities.json"), "utf8")) as Record<string, unknown>;
      const capSlice = (capabilities.projects as Record<string, Record<string, unknown>>)[project.projectId]!;
      const cap = (capSlice.agents as Record<string, Record<string, unknown>>)[AGENT]!;
      assert.equal(cap.sessionList, true);
      assert.equal(cap.loadSession, true);
      assert.equal(cap.sessionResume, true);

      const options = JSON.parse(await readFile(join(stateDir, "session-options.json"), "utf8")) as Record<string, unknown>;
      assert.equal(options.version, 1);
      const optionsSlice = (options.projects as Record<string, Record<string, unknown>>)[project.projectId]!;
      const optionsEntry = (optionsSlice.agents as Record<string, { fingerprint?: unknown; view: { source?: string } }>)[AGENT]!;
      assert.equal(optionsSlice.version, 2);
      assert.equal(optionsEntry.view.source, "configOptions");
      assert.equal(typeof optionsEntry.fingerprint, "string", "the snapshot is stamped with the agent definition fingerprint");

      second = await startUploadServer({
        agentScript: AGENT_SCRIPT,
        root,
        projectDir: project.canonicalDir,
        env: { HISTORY_MARKER: join(root, "history-marker-2.log"), HISTORY_CAPS: "list,load,resume" },
      });
      const restored = second.runtime.server.historyDocuments.forProject(second.project.projectId);
      const restoredEntries = restored.history.entriesFor(AGENT, second.project.canonicalDir);
      assert.equal(restoredEntries.length, 1, "second server reads the entry back");
      assert.equal(restoredEntries[0]!.firstPrompt, FULL_PROMPT.slice(0, CAP));
      assert.equal(restored.capabilities.get(AGENT)?.sessionList, true, "second server reads the capability record");
    } finally {
      await first?.dispose().catch(() => {});
      await second?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("shutdown flushes the pending debounced history write (HIST-05)", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-shutdown-"));
    const stateDir = join(root, "state");
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: AGENT_SCRIPT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "list,load,resume" },
      });
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const project = server.project;
      await server.waitForMarker((lines) => lines.includes("initialize"), "initialize");
      await server.waitForCapabilities();

      const sentAt = Date.now();
      client.send({ command: "chat/send", projectId: project.projectId, chatId, text: PROMPT });
      // Wait only for the host to record the entry in memory, never for the
      // 1 s debounce: the shutdown below must perform that write.
      const docs = server.runtime.server.historyDocuments;
      for (;;) {
        if (docs.forProject(project.projectId).history.entriesFor(AGENT, project.canonicalDir).length === 1) break;
        if (Date.now() - sentAt > 900) throw new Error("history entry was not recorded within 900 ms");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.ok(Date.now() - sentAt < 1000, "shutdown is called before the debounce fires");

      await server.runtime.server.shutdown();
      const persisted = JSON.parse(await readFile(join(stateDir, "history.json"), "utf8")) as Record<string, unknown>;
      const slice = (persisted.projects as Record<string, Record<string, unknown>>)[project.projectId]!;
      assert.equal((slice.agents as Record<string, unknown[]>)[AGENT]!.length, 1, "shutdown left the entry on disk");

      // A second shutdown resolves and writes nothing new.
      const after = await readFile(join(stateDir, "history.json"), "utf8");
      await server.runtime.server.shutdown();
      assert.equal(await readFile(join(stateDir, "history.json"), "utf8"), after);
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a chat whose first turn is still running is recorded, and shutdown persists it with its last activity", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-history-running-"));
    let server: UploadServer | undefined;
    try {
      server = await startUploadServer({
        agentScript: AGENT_SCRIPT,
        root,
        env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_PROMPT_HANG: "1" },
      });
      const client = await server.connect();
      const { chatId } = await server.launch(client);
      const project = server.project;
      await server.waitForCapabilities();
      client.send({ command: "chat/send", projectId: project.projectId, chatId, text: PROMPT });
      await server.waitForMarker((lines) => lines.some((line) => line.startsWith("prompt-text ")), "prompt");
      const entries = () => server!.runtime.server.historyDocuments
        .forProject(project.projectId).history.entriesFor(AGENT, project.canonicalDir);
      assert.equal(entries()[0]?.firstPrompt, PROMPT, "recorded while the first turn runs");

      await server.runtime.server.shutdown();
      const persisted = JSON.parse(await readFile(join(root, "state", "history.json"), "utf8")) as {
        projects: Record<string, { agents: Record<string, Array<Record<string, unknown>>> }>;
      };
      const saved = persisted.projects[project.projectId]!.agents[AGENT]!;
      assert.equal(saved.length, 1);
      assert.equal(saved[0]!.firstPrompt, PROMPT);
      assert.equal(saved[0]!.lastActiveAt, entries()[0]!.lastActiveAt, "nothing recorded while closing is left unsaved");
    } finally {
      await server?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
