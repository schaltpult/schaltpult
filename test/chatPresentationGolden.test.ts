// P-4 characterisation: the exact frame sequences the panel and the server
// post for a chat presentation, a close/reconnect with a queued prompt and an
// uncertain delivery, frozen as JSON. The shared show-chat frame builder and
// the teardown queue rule must leave every fixture byte-identical.
//
// Regenerate only on purpose: ACP_UPDATE_PRESENTATION_GOLDEN=1.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { messageText } from "../src/messages/catalog.js";
import { createFakeProject, createFakeProjects, startFakeChannel } from "./support/fakeRootChannel.js";
import { flushTwice, loadHostPanel, startChat, waitFor, type HostHarness } from "./support/panelHostHarness.js";

const DIR = path.resolve(process.cwd(), "test", "fixtures", "chatPresentationGolden");

/** Replace each run-specific chat id with a stable label, then freeze as JSON text. */
function freezeFrames(frames: readonly unknown[], ids: Record<string, string>): string {
  let text = JSON.stringify(frames, null, 2);
  for (const [id, label] of Object.entries(ids)) text = text.split(id).join(label);
  // Wall-clock fields are the only run-specific values left.
  text = text.replace(/("createdAt": )\d+/g, "$10").replace(/("createdAtLabel": )"[^"]*"/g, '$1"<time>"');
  return `${text}\n`;
}

async function check(name: string, text: string): Promise<void> {
  const file = path.join(DIR, `${name}.json`);
  if (process.env.ACP_UPDATE_PRESENTATION_GOLDEN === "1") {
    await mkdir(DIR, { recursive: true });
    await writeFile(file, text, "utf8");
    return;
  }
  assert.equal(text, await readFile(file, "utf8"), `${name}: the posted frame sequence changed`);
}

const BUSY = () => ({ prompt: () => new Promise<never>(() => {}) });

async function queueOne(h: HostHarness, chatId: string): Promise<void> {
  await h.receive({ command: "chat/send", chatId, text: "turn one" });
  await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
  await h.receive({ command: "chat/send", chatId, text: "will be cleared at teardown" });
}

describe("P-4 chat presentation goldens", function () {
  this.timeout(30_000);

  it("panel presentChat: switching back to a chat", async () => {
    const h = loadHostPanel();
    try {
      const first = await startChat(h);
      const second = await startChat(h);
      await flushTwice();
      const from = h.posts.length;
      h.panel.activateChat(first, "panel");
      await flushTwice();
      await check("panelPresentChat", freezeFrames(h.posts.slice(from), { [first]: "<first>", [second]: "<second>" }));
    } finally {
      h.dispose();
    }
  });

  it("server presentLiveChat: activating a root", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }, { chatId: "b" }]);
    const channel = await startFakeChannel(createFakeProjects(project));
    const client = await channel.connect();
    try {
      const first = client.frames.length;
      client.send({ command: "overview/activate", projectId: "p1", chatId: "a" });
      await client.waitFor(f => f.t === "view" && f.view === "show-chat" && f.chatId === "a", "show-chat a", first);
      const from = client.frames.length;
      client.send({ command: "overview/activate", projectId: "p1", chatId: "b" });
      await client.waitFor(f => f.t === "view" && f.view === "show-chat" && f.chatId === "b", "show-chat b", from);
      await client.settle();
      await check("serverPresentLiveChat", freezeFrames(client.frames.slice(first).map(f => ({ ...f, token: undefined })), {}));
    } finally {
      client.close();
      await channel.close();
    }
  });

  it("panel doClose with a queued prompt", async () => {
    const h = loadHostPanel(BUSY);
    try {
      const chatId = await startChat(h);
      await queueOne(h, chatId);
      h.panel.overviewActions.closeRequest(chatId);
      await flushTwice();
      const from = h.posts.length;
      await h.receive({ command: "chat/close-stop", chatId });
      await flushTwice();
      await check("panelDoClose", freezeFrames(h.posts.slice(from), { [chatId]: "<chat>" }));
    } finally {
      h.dispose();
    }
  });

  it("panel chat/reconnect with a queued prompt", async () => {
    const h = loadHostPanel(BUSY);
    try {
      const chatId = await startChat(h);
      await queueOne(h, chatId);
      h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "crashed with a queue" });
      await flushTwice();
      const from = h.posts.length;
      await h.receive({ command: "chat/reconnect", chatId });
      await flushTwice();
      const next = [...h.posts].reverse().find(p => p.t === "view" && p.view === "show-chat") as { chatId: string } | undefined;
      await check("panelReconnect", freezeFrames(h.posts.slice(from), { [chatId]: "<chat>", ...(next ? { [next.chatId]: "<next>" } : {}) }));
    } finally {
      h.dispose();
    }
  });

  it("panel uncertain delivery", async () => {
    const h = loadHostPanel(() => ({ prompt: () => { throw new RequestError(-32603, "failed after running tools"); } }));
    try {
      const chatId = await startChat(h);
      const from = h.posts.length;
      await h.receive({ command: "chat/send", chatId, text: "edit my files" });
      await waitFor(() => h.registry.get(chatId)!.chat.snapshot().items
        .find(item => item.type === "notice" && item.text.includes("not restored")));
      await flushTwice();
      await check("panelUncertainDelivery", freezeFrames(h.posts.slice(from), { [chatId]: "<chat>" }));
    } finally {
      h.dispose();
    }
  });

  it("the uncertain-delivery catalog codes keep the shipped sentences", () => {
    assert.equal(messageText("delivery.uncertain-not-restored"), "The agent may have received this message. It was not restored to the composer.");
    assert.equal(messageText("delivery.uncertain-ran"), "The agent may have received this message. It was not restored to the composer. It may already have run.");
    assert.equal(messageText("queue.cleared-closed"), "Queued messages cleared: this chat was closed.");
  });
});
