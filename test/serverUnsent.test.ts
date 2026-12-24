// Drafts, queued and scheduled messages over a restart of the real server: they
// come back with the session, nothing is sent by itself, and the file can only
// be read by its owner. Every server is disposed in finally (AGENTS.md).

import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startUploadServer, type UploadClient, type UploadServer } from "./support/uploadServerHarness.js";
import { delay } from "./support/ticks.js";

const AGENT_SCRIPT = join(process.cwd(), "test/support/historyAgent.ts");

describe("serverUnsent: unsent messages survive a restart", function () {
  this.timeout(180_000);
  let root = "";
  let server: UploadServer | undefined;

  beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "acp-unsent-")); });
  afterEach(async () => {
    await server?.dispose().catch(() => {});
    server = undefined;
    await rm(root, { recursive: true, force: true });
  });

  async function start(projectDir?: string): Promise<UploadClient> {
    server = await startUploadServer({
      agentScript: AGENT_SCRIPT, root, ...(projectDir === undefined ? {} : { projectDir }),
      env: { HISTORY_MARKER: join(root, "upload-marker.log"), HISTORY_CAPS: "load", HISTORY_PROMPT_HANG: "1" },
    });
    return server.connect();
  }
  async function stop(): Promise<void> {
    await server?.dispose();
    server = undefined;
  }
  const file = (): string => join(root, "state", "unsent.json");
  const send = (client: UploadClient, message: Record<string, unknown>): void => client.send({ projectId: server!.project.projectId, ...message });
  const queueOf = (client: UploadClient, chatId: string) => client.frames.filter(frame => frame.t === "queued-prompts" && frame.chatId === chatId).at(-1);

  it("the draft goes into the message box and the queue comes back paused", async () => {
    const client = await start();
    const { chatId } = await server!.launch(client);
    const { canonicalDir, projectId } = server!.project;
    await server!.waitForChatReady(chatId);
    send(client, { command: "chat/send", chatId, text: "running" });
    await server!.waitForMarker(lines => lines.some(line => line.startsWith("prompt-text ")), "prompt");
    const { sessionId } = server!.runtime.server.projects.get(projectId)!.application()!.registry.get(chatId)!.chat.state();
    const sendAt = Date.now() + 3_600_000;
    send(client, { command: "chat/send", chatId, text: "queued one" });
    send(client, { command: "chat/send", chatId, text: "tomorrow", sendAt });
    send(client, { command: "chat/draft", chatId, text: "half a thought" });
    await client.waitFor(frame => frame.t === "queued-prompts" && (frame.items as unknown[]).length === 2, "both rows");
    await delay(100);
    await stop();
    assert.equal((await stat(file())).mode & 0o777, 0o600);
    assert.doesNotMatch(await readFile(file(), "utf8"), /running/, "a message the agent has is not unsent");

    const before = (await readFile(join(root, "upload-marker.log"), "utf8")).length;
    const again = await start(canonicalDir);
    await server!.bindFresh(again);
    const from = again.frames.length;
    send(again, { command: "agents/toggle-expand", agentName: "smoke" });
    await again.waitFor(frame => frame.t === "agents" && JSON.stringify(frame).includes(sessionId!), "the saved session", from, 30_000);
    send(again, { command: "agents/open-session", agentName: "smoke", cwd: canonicalDir, sessionId });
    const view = await again.waitFor(frame => frame.t === "view" && frame.view === "show-chat", "show-chat");
    assert.equal(view.draft, "half a thought");
    const reopened = view.chatId as string;
    await until(() => queueOf(again, reopened) !== undefined);
    const queue = queueOf(again, reopened)! as unknown as { paused?: boolean; items: { preview: string; held?: string; sendAt?: number }[] };
    assert.equal(queue.paused, true);
    assert.deepEqual(queue.items.map(({ preview, held, sendAt: time }) => [preview, held, time]), [["queued one", undefined, undefined], ["tomorrow", "restart", sendAt]]);
    await delay(500);
    const marks = (await readFile(join(root, "upload-marker.log"), "utf8")).slice(before);
    assert.doesNotMatch(marks, /prompt-text/, "nothing was sent");
  });

  async function until(condition: () => boolean): Promise<void> {
    const end = Date.now() + 20_000;
    while (!condition()) {
      if (Date.now() > end) throw new Error("timed out");
      await delay(25);
    }
  }
});
