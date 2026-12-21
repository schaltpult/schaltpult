// 57-09 (HIST-01/HIST-05, T-57-31/T-57-32): a successful projects/forget drops
// that project's namespace from every durable document after the catalog
// write, and only then; a refused or failed forget changes nothing. Shutdown
// retires every project's discovery owners and flushes both projects' latest
// history. Real servers, real HTTP and a real stdio agent; every pid is
// confirmed gone and every root removed in finally.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startUploadServer, type UploadClient, type UploadFrame, type UploadServer, type UploadProject } from "./support/uploadServerHarness.js";
import { pidsOf } from "./support/serverWaits.js";
import { delay } from "./support/ticks.js";
import { alive, waitGone } from "./support/pids.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const AGENT = "smoke";
const PROMPT = "forget history prompt";


type Docs = {
  history: Record<string, unknown>;
  capabilities: Record<string, unknown>;
  options: Record<string, unknown>;
  commands: Record<string, unknown>;
};

type ForgetReply = { status: number; body: Record<string, unknown> };

function killLeftovers(pids: number[]): void {
  for (const pid of pids) {
    try {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
}

function rowsOf(frame: UploadFrame): Array<Record<string, unknown>> {
  const snapshot = frame.snapshot as { rows?: unknown } | undefined;
  return Array.isArray(snapshot?.rows) ? snapshot!.rows as Array<Record<string, unknown>> : [];
}

async function readDocs(root: string): Promise<Docs> {
  const stateDir = join(root, "state");
  const read = async (file: string): Promise<Record<string, unknown>> =>
    JSON.parse(await readFile(join(stateDir, file), "utf8")) as Record<string, unknown>;
  return {
    history: await read("history.json"),
    capabilities: await read("session-capabilities.json"),
    options: await read("session-options.json"),
    commands: await read("session-commands.json"),
  };
}

function projectsOf(doc: Record<string, unknown>): Record<string, unknown> {
  return (doc.projects ?? {}) as Record<string, unknown>;
}

async function forget(server: UploadServer, projectId: string): Promise<ForgetReply> {
  const response = await fetch(`${server.origin}/api/projects/forget`, {
    method: "POST",
    headers: { origin: server.origin, cookie: server.cookie, "content-type": "application/json" },
    body: JSON.stringify({ projectId }),
  });
  return { status: response.status, body: JSON.parse(await response.text()) as Record<string, unknown> };
}

async function sendPrompt(server: UploadServer, client: UploadClient, projectId: string, chatId: string, text: string): Promise<void> {
  for (let attempt = 1; attempt <= 5; attempt++) {
    const actionId = `forget-prompt-${attempt}`;
    const markerFrom = (await server.markerLines()).length;
    client.send({ command: "chat/send", projectId, chatId, text, actionId });
    try {
      await client.waitFor(frame => frame.t === "receipt" && frame.actionId === actionId, "prompt receipt", 0, 5_000);
      await server.waitForMarker(lines => lines.slice(markerFrom).some(line => line.startsWith("prompt-text ")), "prompt", 5_000);
      return;
    } catch (error) {
      if (attempt === 5) throw error;
      await delay(100);
    }
  }
}

/** Launch one real chat in a project directory on an already-running server. */
async function launchProject(
  server: UploadServer,
  directory: string,
  agentDefinition = "smoke",
): Promise<{ project: UploadProject; client: UploadClient; chatId: string }> {
  const project = await server.selectProject(directory);
  const client = await server.connect();
  const { chatId } = await server.launch(client, agentDefinition);
  await sendPrompt(server, client, project.projectId, chatId, PROMPT);
  server.runtime.server.historyDocuments.forProject(project.projectId)
    .commands.update(agentDefinition, [{ name: "deploy", description: "Deploy" }]);
  return { project, client, chatId };
}

type TwoProjectServer = {
  server: UploadServer;
  dirA: string;
  dirB: string;
  a: { project: UploadProject; client: UploadClient; chatId: string };
  b: { project: UploadProject; client: UploadClient; chatId: string };
  pids: number[];
};

/** One server, two projects, one real chat in each, both slices persisted. */
async function twoProjectServer(root: string): Promise<TwoProjectServer> {
  const dirA = await realpath(await mkdtemp(join(root, "project-a-")));
  const dirB = await realpath(await mkdtemp(join(root, "project-b-")));
  const server = await startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    env: {
      HISTORY_MARKER: join(root, "upload-marker.log"),
      HISTORY_CAPS: "list,load,resume",
      HISTORY_SESSIONS: "2",
    },
  });
  const a = await launchProject(server, dirA);
  const b = await launchProject(server, dirB);
  return { server, dirA, dirB, a, b, pids: pidsOf(await server.markerLines()) };
}

async function restartOver(root: string, projectDir: string): Promise<UploadServer> {
  return startUploadServer({
    agentScript: HISTORY_AGENT,
    root,
    projectDir,
    env: {
      HISTORY_MARKER: join(root, "upload-marker.log"),
      HISTORY_CAPS: "list,load,resume",
      HISTORY_SESSIONS: "2",
    },
  });
}

describe("serverProjectForgetHistory: forget drops the history namespace (57-09 Task 3)", function () {
  this.timeout(300_000);

  it("a successful forget drops only that project's slice from every document", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-forget-history-"));
    let first: TwoProjectServer | undefined;
    let restarted: UploadServer | undefined;
    try {
      first = await twoProjectServer(root);
      await first.server.dispose();
      const before = await readDocs(root);
      const sliceB = {
        history: projectsOf(before.history)[first.b.project.projectId],
        capabilities: projectsOf(before.capabilities)[first.b.project.projectId],
        options: projectsOf(before.options)[first.b.project.projectId],
        commands: projectsOf(before.commands)[first.b.project.projectId],
      };
      assert.ok(sliceB.history !== undefined, "B has a history slice");
      await rm(first.dirA, { recursive: true, force: true });

      restarted = await restartOver(root, first.dirB);
      const reply = await forget(restarted, first.a.project.projectId);
      assert.equal(reply.status, 200);
      assert.equal(reply.body.ok, true);

      const after = await readDocs(root);
      for (const [name, document] of Object.entries(after)) {
        assert.equal(Object.hasOwn(projectsOf(document), first.a.project.projectId), false, `A dropped from ${name}`);
      }
      assert.deepEqual(projectsOf(after.history)[first.b.project.projectId], sliceB.history, "B's history slice is untouched");
      assert.deepEqual(projectsOf(after.capabilities)[first.b.project.projectId], sliceB.capabilities, "B's capability slice is untouched");
      assert.deepEqual(projectsOf(after.options)[first.b.project.projectId], sliceB.options, "B's options slice is untouched");
      assert.deepEqual(projectsOf(after.commands)[first.b.project.projectId], sliceB.commands, "B's command slice is untouched");
    } finally {
      if (first !== undefined) await first.server.dispose().catch(() => {});
      if (restarted !== undefined) await restarted.dispose().catch(() => {});
      if (first !== undefined) killLeftovers(first.pids);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a refused or failed forget leaves every document byte-identical", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-forget-refused-"));
    let first: TwoProjectServer | undefined;
    let restarted: UploadServer | undefined;
    try {
      first = await twoProjectServer(root);
      await first.server.dispose();
      await rm(first.dirA, { recursive: true, force: true });
      restarted = await restartOver(root, first.dirB);
      const stateDir = join(root, "state");
      const bytes = async (): Promise<string> => (
        await Promise.all(["history.json", "session-capabilities.json", "session-options.json", "session-commands.json"]
          .map(file => readFile(join(stateDir, file), "utf8")))
      ).join("\u0000");
      const before = await bytes();

      const unknown = await forget(restarted, "no-such-project");
      assert.equal(unknown.status, 404);
      assert.equal(unknown.body.error, "unknown-project");
      assert.equal(await bytes(), before, "404 changes nothing");

      const inUse = await forget(restarted, first.b.project.projectId);
      assert.equal(inUse.status, 409);
      assert.equal(inUse.body.error, "project-in-use");
      assert.equal(await bytes(), before, "409 changes nothing");

      await chmod(stateDir, 0o555);
      try {
        const failed = await forget(restarted, first.a.project.projectId);
        assert.equal(failed.status, 500);
        assert.equal(failed.body.error, "write-failed");
      } finally {
        await chmod(stateDir, 0o755);
      }
      assert.equal(await bytes(), before, "a failed catalog write drops nothing");
    } finally {
      if (first !== undefined) await first.server.dispose().catch(() => {});
      if (restarted !== undefined) await restarted.dispose().catch(() => {});
      if (first !== undefined) killLeftovers(first.pids);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("a removed and re-added folder starts fresh with a new project id", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-forget-again-"));
    let first: TwoProjectServer | undefined;
    let restarted: UploadServer | undefined;
    try {
      first = await twoProjectServer(root);
      const oldId = first.a.project.projectId;
      await first.server.dispose();
      await rm(first.dirA, { recursive: true, force: true });
      restarted = await restartOver(root, first.dirB);
      assert.equal((await forget(restarted, oldId)).status, 200);

      await mkdir(first.dirA);
      const readded = await restarted.selectProject(first.dirA);
      assert.notEqual(readded.projectId, oldId, "a re-added folder is a new project identity");
      const stores = restarted.runtime.server.historyDocuments.forProject(readded.projectId);
      assert.deepEqual(stores.history.snapshot(), [], "the new project starts with empty history");
      assert.equal(stores.capabilities.get(AGENT), undefined, "the new project starts without capabilities");
      assert.equal(stores.commands.get(AGENT), undefined, "the new project starts without commands");
    } finally {
      if (first !== undefined) await first.server.dispose().catch(() => {});
      if (restarted !== undefined) await restarted.dispose().catch(() => {});
      if (first !== undefined) killLeftovers(first.pids);
      await rm(root, { recursive: true, force: true });
    }
  });

  it("shutdown retires every project's discovery owners and keeps both histories durable", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-forget-shutdown-"));
    const marker = join(root, "upload-marker.log");
    let server: UploadServer | undefined;
    let pids: number[] = [];
    try {
      const dirA = await realpath(await mkdtemp(join(root, "shutdown-a-")));
      const dirB = await realpath(await mkdtemp(join(root, "shutdown-b-")));
      server = await startUploadServer({
        root,
        agentDefinitions: {
          live: {
            command: process.execPath,
            args: [HISTORY_AGENT],
            displayName: "Live Agent",
            env: { HISTORY_MARKER: marker, HISTORY_CAPS: "list,load,resume", HISTORY_SESSIONS: "3", HISTORY_PAGE: "2" },
          },
          parked: {
            command: process.execPath,
            args: [HISTORY_AGENT],
            displayName: "Parked Agent",
            env: { HISTORY_MARKER: marker, HISTORY_CAPS: "list,load,resume", HISTORY_SESSIONS: "3", HISTORY_PAGE: "2", HISTORY_AUTH: "required" },
          },
        },
      });
      const a = await launchProject(server, dirA, "live");
      const b = await launchProject(server, dirB, "parked");

      const tabA = await server.connect();
      await server.bindFresh(tabA, a.project);
      const expandA = tabA.frames.length;
      tabA.send({ command: "agents/toggle-expand", projectId: a.project.projectId, agentName: "live" });
      await tabA.waitFor(
        frame => frame.t === "agents" && rowsOf(frame).some(row => row.type === "session"),
        "live listing",
        expandA,
        30_000,
      );

      const tabB = await server.connect();
      await server.bindFresh(tabB, b.project);
      const expandB = tabB.frames.length;
      tabB.send({ command: "agents/toggle-expand", projectId: b.project.projectId, agentName: "parked" });
      await tabB.waitFor(
        frame => frame.t === "agents" && rowsOf(frame).some(row => typeof row.methodId === "string"),
        "auth-parked listing",
        expandB,
        30_000,
      );

      const runtimeA = server.runtime.server.projects.get(a.project.projectId)!;
      const runtimeB = server.runtime.server.projects.get(b.project.projectId)!;
      assert.equal(runtimeA.discovery.operations().length, 1, "A holds a live operation");
      assert.equal(runtimeB.discovery.operations().length, 1, "B holds an auth-parked operation");

      // The last send is less than the 1 s debounce old: shutdown must flush it.
      await sendPrompt(server, a.client, a.project.projectId, a.chatId, "shutdown flush A");
      await sendPrompt(server, b.client, b.project.projectId, b.chatId, "shutdown flush B");
      pids = pidsOf(await server.markerLines());
      assert.equal(pids.length, 4, "two chat children and two discovery children");

      await server.runtime.server.shutdown();
      for (const pid of pids) await waitGone(pid);
      assert.deepEqual(pids.filter(pid => alive(pid)), [], "no child survives shutdown");
      assert.equal(runtimeA.discovery.operations().length, 0, "A's operations were retired");
      assert.equal(runtimeB.discovery.operations().length, 0, "B's operations were retired");
      assert.equal(runtimeA.application()?.registry.all().length ?? 0, 0, "A's chats were retired");
      assert.equal(runtimeB.application()?.registry.all().length ?? 0, 0, "B's chats were retired");

      const history = JSON.parse(await readFile(join(root, "state", "history.json"), "utf8")) as Record<string, unknown>;
      const projects = projectsOf(history) as Record<string, Record<string, unknown>>;
      for (const projectId of [a.project.projectId, b.project.projectId]) {
        const agents = (projects[projectId]?.agents ?? {}) as Record<string, unknown[]>;
        assert.ok(Object.values(agents).some(entries => entries.length > 0), `history.json holds ${projectId}'s latest entry`);
      }

      // A second shutdown is a no-op.
      await server.runtime.server.shutdown();
      assert.deepEqual(pids.filter(pid => alive(pid)), [], "the second shutdown leaves every child gone");
    } finally {
      if (server !== undefined) await server.dispose().catch(() => {});
      killLeftovers(pids);
      await rm(root, { recursive: true, force: true });
    }
  });
});
