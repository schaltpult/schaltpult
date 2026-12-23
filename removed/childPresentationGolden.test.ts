// Q-9 characterisation: the exact frames the panel and the server post when
// they present a child (show-child view frame, snapshot, interactions, the
// recovery banner), plus the unavailable and unreachable variants, frozen as
// JSON. The shared show-child frame builder must leave every fixture
// byte-identical.
//
// Regenerate only on purpose: ACP_UPDATE_CHILD_PRESENTATION_GOLDEN=1.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { flushTwice, loadHostPanel, startChat, waitFor, type HostHarness } from "./support/panelHostHarness.js";
import { startChildServer, type ChildClient, type ChildServer } from "./support/childServerHarness.js";
import { delay } from "./support/ticks.js";

const DIR = path.resolve(process.cwd(), "test", "fixtures", "childPresentationGolden");

/** Replace each run-specific id with a stable label, then freeze as JSON text. */
function freezeFrames(frames: readonly unknown[], ids: Record<string, string>): string {
  let text = JSON.stringify(frames, null, 2);
  // Per-run values: the temp project directory and the connection-keyed card hash.
  text = text.replace(/\/tmp\/acp-upload-[A-Za-z0-9]+\/project-[A-Za-z0-9]+/g, "<project>").replace(/(card:child-recovery:)[0-9a-f]{16}:/g, "$1<conn>:");
  for (const [id, label] of Object.entries(ids)) text = text.split(id).join(label);
  text = text.replace(/("createdAt": )\d+/g, "$10").replace(/("createdAtLabel": )"[^"]*"/g, '$1"<time>"');
  return `${text}\n`;
}

async function check(name: string, text: string): Promise<void> {
  const file = path.join(DIR, `${name}.json`);
  if (process.env.ACP_UPDATE_CHILD_PRESENTATION_GOLDEN === "1") {
    await mkdir(DIR, { recursive: true });
    await writeFile(file, text, "utf8");
    return;
  }
  assert.equal(text, await readFile(file, "utf8"), `${name}: the posted frame sequence changed`);
}

const LOAD_CAPS = { ...DEFAULT_INITIALIZE_RESPONSE, agentCapabilities: { loadSession: true } };

function deferredLoad(): { release(): void; loadSession(): Promise<never> } {
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  return { release, loadSession: () => gate.then(() => ({}) as never) };
}

async function chatWithChild(h: HostHarness): Promise<{ chatId: string; childId: string; tools: ReturnType<HostHarness["toolsFor"]> }> {
  const chatId = await startChat(h);
  const tools = h.toolsFor(chatId);
  await h.receive({ command: "chat/send", chatId, text: "root turn" });
  await waitFor(() => (tools.mock.received.prompt.length === 1 ? true : undefined));
  tools.mock.announceSubagent("s1", "child-1", { title: "Researcher", state: { state: "running" }, capabilities: { cancel: {} } });
  const childId = await waitFor(() => h.panel.overview.childIdsByChat()[chatId]?.[0]);
  return { chatId, childId, tools };
}

describe("Q-9 child presentation goldens", function () {
  this.timeout(60_000);

  it("panel presentChild: a live child", async () => {
    const h = loadHostPanel();
    try {
      const { chatId, childId, tools } = await chatWithChild(h);
      tools.mock.sendChildUpdate("child-1", {
        sessionUpdate: "agent_message_chunk",
        messageId: "cm-1",
        content: { type: "text", text: "child output" },
      });
      await waitFor(() =>
        (h.registry.get(chatId)!.chat.childNodes().find(n => n.childId === childId)!.snapshot().items.length > 0 ? true : undefined));
      await flushTwice();
      const from = h.posts.length;
      assert.notEqual(h.panel.overview.activateChild(chatId, childId), false);
      await flushTwice();
      await check("panelPresentChild", freezeFrames(h.posts.slice(from), { [chatId]: "<chat>", [childId]: "<child>" }));
    } finally {
      h.dispose();
    }
  });

  it("panel presentChild: a retained child without content is unavailable", async () => {
    const restore = deferredLoad();
    const h = loadHostPanel(() => ({ initialize: LOAD_CAPS, loadSession: restore.loadSession }));
    try {
      const { chatId, childId, tools } = await chatWithChild(h);
      tools.mock.announceSubagent("s1", "child-1", { state: { state: "idle", stopReason: "end_turn" } });
      await delay(40);
      const reconnecting = h.registry.get(chatId)!.chat.reconnect();
      await waitFor(() => (h.registry.get(chatId)!.chat.state().binding.state === "restoration-required" ? true : undefined));
      restore.release();
      await reconnecting;
      await waitFor(() => (h.registry.get(chatId)!.chat.state().binding.state === "established" ? true : undefined));
      await flushTwice();
      const node = h.registry.get(chatId)!.chat.childNodes().find(n => n.childId === childId)!;
      assert.equal(node.snapshot().historical, true, "the retained child is historical");
      assert.equal(node.snapshot().items.length, 0, "with no retained content");
      const from = h.posts.length;
      assert.notEqual(h.panel.overview.activateChild(chatId, childId), false);
      await flushTwice();
      const posted = h.posts.slice(from);
      assert.ok(posted.some(p => p.t === "view" && p.view === "show-child" && p.unavailable === true), "the unavailable variant was posted");
      await check("panelPresentChildUnavailable", freezeFrames(posted, { [chatId]: "<chat>", [childId]: "<child>" }));
    } finally {
      h.dispose();
    }
  });

  describe("server presentChild (real server, real agent)", () => {
    let server: ChildServer | undefined;
    let client: ChildClient | undefined;
    let chatId = "";

    beforeEach(async function () {
      this.timeout(120_000);
      server = await startChildServer();
      try {
        client = await server.connect();
        const launched = await server.launch(client, "subagent");
        chatId = launched.chatId;
        await client.waitFor(frame => frame.t === "turn" && frame.ready === true, "chat ready");
      } catch (error) {
        client?.ws.close();
        client = undefined;
        const started = server;
        server = undefined;
        await started.dispose();
        throw error;
      }
    });

    afterEach(async () => {
      const activeClient = client;
      const activeServer = server;
      client = undefined;
      server = undefined;
      activeClient?.ws.close();
      await activeServer?.dispose();
    });

    const send = (command: string, extra: Record<string, unknown> = {}): void => {
      assert.ok(server !== undefined && client !== undefined);
      client.send({ command, projectId: server.project.projectId, chatId, ...extra });
    };

    async function childRow(title: string): Promise<string> {
      assert.ok(client !== undefined);
      const started = Date.now();
      while (Date.now() - started < 40_000) {
        for (let index = client.frames.length - 1; index >= 0; index -= 1) {
          const frame = client.frames[index]!;
          if (frame.t !== "overview") continue;
          const snapshot = frame.snapshot as { cards?: { chatId: string; children?: { childId: string; title: string }[] }[] };
          const row = snapshot?.cards?.find(card => card.chatId === chatId)?.children?.find(r => r.title === title);
          if (row !== undefined) return row.childId;
        }
        await delay(25);
      }
      throw new Error(`timed out waiting for the ${title} child row`);
    }

    /** The show-child presentation window: from the select command to the last frame it caused. */
    async function selectAndFreeze(name: string, childId: string, ids: Record<string, string>, expectUnavailable?: true): Promise<void> {
      assert.ok(client !== undefined);
      const from = client.frames.length;
      send("child/select", { childId });
      await client.waitFor(frame => frame.t === "view" && frame.view === "show-child" && frame.childId === childId, "the child view", from, 20_000);
      await delay(600);
      const posted = client.frames.slice(from).filter(f => f.t !== "overview" && f.t !== "roots");
      if (expectUnavailable) {
        assert.ok(posted.some(p => p.t === "view" && p.view === "show-child" && p.unavailable === true), "the unavailable variant was posted");
      }
      await check(name, freezeFrames(posted.map(f => ({ ...f, token: undefined })), ids));
    }

    it("a live child", async function () {
      this.timeout(120_000);
      assert.ok(server !== undefined && client !== undefined);
      send("chat/send", { text: "child:recovery" });
      await server.waitForChildMarker(lines => lines.includes("child-recovery:ready"), "the children announced", 40_000);
      const childId = await childRow("Reader");
      await selectAndFreeze("serverPresentChild", childId, { [chatId]: "<chat>", [childId]: "<child>" });
    });

    it("a vanished child is unreachable", async function () {
      this.timeout(120_000);
      assert.ok(server !== undefined && client !== undefined);
      await selectAndFreeze("serverPresentChildUnreachable", "c-vanished-child", { [chatId]: "<chat>" });
    });

    it("a retained child without content is unavailable", async function () {
      this.timeout(120_000);
      assert.ok(server !== undefined && client !== undefined);
      send("chat/send", { text: "child:recovery" });
      await server.waitForChildMarker(lines => lines.includes("child-recovery:ready"), "the children announced", 40_000);
      const childId = await childRow("Silent");
      send("chat/send", { text: "child:crash" });
      await server.waitForChildMarker(lines => lines.includes("child-crash"), "the crash trigger", 20_000);
      await delay(1_500);
      await selectAndFreeze("serverPresentChildUnavailable", childId, { [chatId]: "<chat>", [childId]: "<child>" }, true);
    });
  });
});
