// Extracted from ./serverProjectForgetHistory.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 57-09 (HIST-01/HIST-05, T-57-31/T-57-32): a successful projects/forget drops
// that project's namespace from every durable document after the catalog
// write, and only then; a refused or failed forget changes nothing. Shutdown
// retires every project's discovery owners and flushes both projects' latest
// history. Real servers, real HTTP and a real stdio agent; every pid is
// confirmed gone and every root removed in finally.
import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startUploadServer, type UploadClient, type UploadServer, type UploadProject } from "./support/uploadServerHarness.js";
import { pidsOf } from "./support/serverWaits.js";

const HISTORY_AGENT = join(process.cwd(), "test/support/historyAgent.ts");
const PROMPT = "forget history prompt";

const delay = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

type Docs = {
  history: Record<string, unknown>;
  capabilities: Record<string, unknown>;
  options: Record<string, unknown>;
  commands: Record<string, unknown>;
};

type ForgetReply = { status: number; body: Record<string, unknown> };

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function killLeftovers(pids: number[]): void {
  for (const pid of pids) {
    try {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    } catch {
      // already gone
    }
  }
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

  it("a second forget of the same project is a 404 no-op", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-forget-twice-"));
    let first: TwoProjectServer | undefined;
    let restarted: UploadServer | undefined;
    try {
      first = await twoProjectServer(root);
      await first.server.dispose();
      await rm(first.dirA, { recursive: true, force: true });
      restarted = await restartOver(root, first.dirB);
      assert.equal((await forget(restarted, first.a.project.projectId)).status, 200);
      const before = await readDocs(root);
      const second = await forget(restarted, first.a.project.projectId);
      assert.equal(second.status, 404);
      assert.equal(second.body.error, "unknown-project");
      assert.deepEqual(await readDocs(root), before, "a repeated forget changes nothing");
    } finally {
      if (first !== undefined) await first.server.dispose().catch(() => {});
      if (restarted !== undefined) await restarted.dispose().catch(() => {});
      if (first !== undefined) killLeftovers(first.pids);
      await rm(root, { recursive: true, force: true });
    }
  });
});
