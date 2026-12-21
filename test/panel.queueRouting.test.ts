// 17-02 Task 1 (QUEUE-03 routing hardening + QUEUE-01 teardown half): the
// host-truth queue-vs-send routing through the REAL compiled panel on the
// panelHostHarness — busy-turn enqueue with the accepted-send boundary,
// idle submit, DRAFT_CAP truncation at queue accept, the WR-03 unknown-id
// corner, the creatingSession first-send window, strict chatIds, and the
// teardown clear-with-notice seams (doClose, chat/reconnect intent).

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { loadHostPanel, startChat, flushTwice, waitFor } from "./support/panelHostHarness.js";

type QueuedPost = {
  t: string;
  chatId: string;
  count: number;
  items: { id: string; preview: string; attachments: number }[];
  paused?: true;
  lastDelta?: string;
};

function queuedPosts(h: ReturnType<typeof loadHostPanel>): QueuedPost[] {
  return h.posts.filter((p) => p.t === "queued-prompts") as unknown as QueuedPost[];
}

describe("panel queue routing (17-02 QUEUE-03)", () => {
  it("a send during a busy host turn enqueues: queued-prompts pushed, no prompt-error, boundary applied", async () => {
    let resolveTurn: (() => void) | undefined;
    const h = loadHostPanel(
      (getMock) => ({
        prompt: () =>
          new Promise((_res) => {
            resolveTurn = () => _res({ stopReason: "end_turn" } as never);
          }),
      }),
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "first" }); // idle → submits, turn running
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await h.receive({ command: "chat/send", chatId, text: "queued while busy" });

    const pushes = queuedPosts(h);
    assert.ok(pushes.length > 0, "queued-prompts pushed on queue accept");
    assert.equal(pushes.at(-1)!.count, 1);
    assert.equal(pushes.at(-1)!.items[0]!.preview, "queued while busy");
    assert.equal(h.posts.filter((p) => p.t === "prompt-error").length, 0,
      "a queue accept never fires the prompt-error draft-restore (Pitfall 3)");
    // accepted-send boundary: the draft was consumed and the chips cleared
    const attPosts = h.posts.filter((p) => p.t === "chat-attachments") as { attachments: unknown[] }[];
    assert.equal(attPosts.at(-1)!.attachments.length, 0, "attachments cleared at queue accept (Pitfall 6)");
    // exactly one in-flight prompt — the queue never mints a second one
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 1);
    resolveTurn!();
    await flushTwice();
  });

  it("an uncertain delivery failure does not restore the sent text to the composer", async () => {
    const h = loadHostPanel(() => ({
      prompt: () => { throw new RequestError(-32603, "failed after running tools"); },
    }));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "edit my files" });
    await waitFor(() => h.registry.get(chatId)!.chat.snapshot().items
      .find((item) => item.type === "notice" && item.text.includes("not restored")));
    assert.equal(h.posts.filter((p) => p.t === "prompt-error").length, 0);
    assert.ok(h.registry.get(chatId)!.chat.snapshot().items.some((item) => item.type === "user"));
    await h.registry.close(chatId);
  });

  it("a send while host-idle submits through the unchanged path", async () => {
    const h = loadHostPanel(() => ({}));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "hello" });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    assert.equal(h.toolsFor(chatId).mock.received.prompt.at(-1)!.prompt.length, 1);
    assert.equal(queuedPosts(h).filter((p) => p.count > 0).length, 0, "nothing queued while idle");
  });

  it("text over DRAFT_CAP is truncated to 100_000 at queue accept (stored item text)", async () => {
    let resolveTurn: (() => void) | undefined;
    const h = loadHostPanel(
      () => ({
        prompt: () =>
          new Promise((_res) => {
            resolveTurn = () => _res({ stopReason: "end_turn" } as never);
          }),
      }),
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "turn one" });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    // >100k text cannot cross the validator — the host-side enqueue seam is
    // the choke point: the aggregate API truncates before storing.
    h.registry.get(chatId)!.chat.enqueuePrompt("x".repeat(100_005));
    resolveTurn!(); // settle → the queued head delivers as a plain session/prompt
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt[1]);
    const delivered = h.toolsFor(chatId).mock.received.prompt.at(-1)!;
    const textBlock = delivered.prompt.find((b) => (b as { type: string }).type === "text") as { text: string };
    assert.equal(textBlock.text.length, 100_000, "stored/delivered queued text is exactly the cap");
  });

  it("WR-03: unknown attachment ids during a busy turn enqueue with only the resolved attachments", async () => {
    let resolveTurn: (() => void) | undefined;
    const h = loadHostPanel(
      () => ({
        prompt: () =>
          new Promise((_res) => {
            resolveTurn = () => _res({ stopReason: "end_turn" } as never);
          }),
      }),
      undefined,
      { pickAttachments: async () => [{ fsPath: "/w/a.txt" }] },
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const dto = [...h.posts].reverse().find((p) => p.t === "chat-attachments") as { attachments: { id: string }[] };
    const realId = dto.attachments[0]!.id;
    await h.receive({ command: "chat/send", chatId, text: "with files" }); // busy turn starts
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await h.receive({ command: "chat/send", chatId, text: "queued with files", attachmentIds: [realId, "att-forged"] });

    const last = queuedPosts(h).at(-1)!;
    assert.equal(last.count, 1);
    assert.equal(last.items[0]!.attachments, 1, "only the resolved attachment rides the queued item");
    resolveTurn!();
    await flushTwice();
  });

  it("A4: a send during the creatingSession first-send window enqueues (routing test)", async () => {
    let resolveNew: ((r: unknown) => void) | undefined = undefined;
    const h = loadHostPanel(
      () => ({
        newSession: () => new Promise<never>((res) => { resolveNew = res as (r: unknown) => void; }),
      }),
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "first send" }); // creatingSession window
    await h.receive({ command: "chat/send", chatId, text: "second during first-send" });
    const last = queuedPosts(h).at(-1)!;
    assert.ok(last, "queued-prompts pushed during the creatingSession window");
    assert.equal(last.count, 1);
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 0, "no second session/prompt minted");
    resolveNew!({ sessionId: "s1" });
    await flushTwice();
  });

  it("a send-now intent while a v1 turn is busy is accepted as a queue submission (downgrade)", async () => {
    let resolveTurn: (() => void) | undefined;
    const h = loadHostPanel(
      (getMock) => ({
        prompt: () =>
          new Promise((_res) => {
            resolveTurn = () => _res({ stopReason: "end_turn" } as never);
          }),
      }),
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "first" });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await h.receive({ command: "chat/send", chatId, text: "send now on v1", mode: "send-now" });
    const last = queuedPosts(h).at(-1)!;
    assert.ok(last, "the stale send-now intent queued");
    assert.equal(last.count, 1);
    assert.equal(last.items[0]!.preview, "send now on v1");
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 1, "nothing is sent mid-turn on v1");
    assert.equal(h.posts.filter((p) => p.t === "prompt-error").length, 0);
    resolveTurn!();
    await flushTwice();
  });

  it("refuses a malformed send mode at the webview trust boundary", async () => {
    const h = loadHostPanel(() => ({}));
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "bad mode", mode: "steer" });
    assert.ok(h.log.some((line) => line.includes("rejected webview intent")), "the intent is rejected");
    assert.equal(queuedPosts(h).filter((p) => p.count > 0).length, 0, "nothing queued");
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 0, "nothing prompted");
  });

  it("WR-01 strict chatId: a queue-bound send for a foreign chat never mutates the focused chat's queue", async () => {
    let resolveTurn: (() => void) | undefined;
    const h = loadHostPanel(
      () => ({
        prompt: () =>
          new Promise((_res) => {
            resolveTurn = () => _res({ stopReason: "end_turn" } as never);
          }),
      }),
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/send", chatId, text: "turn one" });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await h.receive({ command: "chat/send", chatId: "chat-does-not-exist", text: "forged" });
    assert.equal(queuedPosts(h).filter((p) => p.count > 0).length, 0,
      "a non-existent/foreign chatId is a validation reject — never a queue mutation");
    resolveTurn!();
    await flushTwice();
  });
});

describe("panel teardown clears the queue with a notice (17-02 QUEUE-01 teardown half)", () => {
  async function queueOne(h: ReturnType<typeof loadHostPanel>, chatId: string): Promise<void> {
    await h.receive({ command: "chat/send", chatId, text: "turn one" });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await h.receive({ command: "chat/send", chatId, text: "will be cleared at teardown" });
    const last = queuedPosts(h).at(-1)!;
    assert.equal(last.count, 1, "one item queued before teardown");
  }

  function noticeOps(h: ReturnType<typeof loadHostPanel>): string[] {
    return h.posts
      .filter((p) => p.t === "op")
      .map((p) => String(((p as { op: { item?: { text?: unknown } } }).op.item?.text ?? "")))
      .filter((t) => t.length > 0);
  }

  it("doClose appends 'Queued messages cleared: this chat was closed.' before clearing", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    await queueOne(h, chatId);
    // running turn → close arms the confirm card; close-stop runs doClose
    h.panel.overviewActions.closeRequest(chatId);
    await flushTwice();
    await h.receive({ command: "chat/close-stop", chatId });
    await flushTwice();
    assert.ok(
      noticeOps(h).includes("Queued messages cleared: this chat was closed."),
      "teardown notice row is posted (visible, replay-surviving — never a silent drop)",
    );
    const after = queuedPosts(h).at(-1)!;
    assert.equal(after.count, 0, "queue cleared at teardown");
  });

  it("the chat/reconnect intent keeps the queue and the same chat (no teardown notice)", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    await queueOne(h, chatId);
    // The reconnect intent is only valid for a crashed chat (validator).
    h.toolsFor(chatId).crash({ code: 1, signal: null, stderr: "crashed with a queue" });
    await h.receive({ command: "chat/reconnect", chatId });
    await flushTwice();
    assert.equal(
      noticeOps(h).includes("Queued messages cleared: this chat was closed."),
      false,
      "chat/reconnect is a same-chat restore, not a teardown",
    );
    assert.equal(h.registry.get(chatId)?.chat.queuedProjection().count, 1, "the queue is kept");
  });
});

describe("queue intents chat/queue-remove, chat/queue-clear and chat/queue-resume (17-02 QUEUE-07)", () => {
  async function queueTwo(h: ReturnType<typeof loadHostPanel>, chatId: string): Promise<string[]> {
    await h.receive({ command: "chat/send", chatId, text: "turn one" });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt[0]);
    await h.receive({ command: "chat/send", chatId, text: "first queued" });
    await h.receive({ command: "chat/send", chatId, text: "second queued" });
    const last = queuedPosts(h).at(-1)!;
    assert.equal(last.count, 2, "two items queued");
    return last.items.map((i) => i.id);
  }

  it("chat/queue-remove removes a member id and pushes count 1", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    const [id] = await queueTwo(h, chatId);
    const promptsBefore = h.toolsFor(chatId).mock.received.prompt.length;
    await h.receive({ command: "chat/queue-remove", chatId, id });
    const last = queuedPosts(h).at(-1)!;
    assert.equal(last.count, 1);
    assert.equal(last.items[0]!.preview, "second queued", "the head item was removed");
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, promptsBefore,
      "a removal never mints a prompt");
  });

  it("chat/queue-remove with a forged non-member id is a no-op (queue unchanged, no push)", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    await queueTwo(h, chatId);
    const pushesBefore = queuedPosts(h).length;
    await h.receive({ command: "chat/queue-remove", chatId, id: "q-forged" });
    assert.equal(queuedPosts(h).length, pushesBefore, "no queued-prompts mutation for a forged id");
    const projection = h.registry.get(chatId)!.chat.queuedProjection();
    assert.equal(projection.count, 2, "queue unchanged");
  });

  it("a foreign chatId (valid id from another chat) is a validation reject — never a mutation", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    const [id] = await queueTwo(h, chatId);
    const pushesBefore = queuedPosts(h).length;
    await h.receive({ command: "chat/queue-remove", chatId: "chat-other", id });
    assert.ok(h.log.some((l) => l.includes("rejected webview intent")),
      "the owning-chatId check rejects the foreign intent");
    assert.equal(queuedPosts(h).length, pushesBefore);
    assert.equal(h.registry.get(chatId)!.chat.queuedProjection().count, 2);
  });

  it("chat/queue-clear empties the queue and pushes count 0", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    await queueTwo(h, chatId);
    await h.receive({ command: "chat/queue-clear", chatId });
    const last = queuedPosts(h).at(-1)!;
    assert.equal(last.count, 0);
    assert.equal(last.items.length, 0);
  });

  it("chat/queue-resume clears a Stop pause and pushes resumed; unpaused is a silent no-op", async () => {
    const h = loadHostPanel(() => ({ prompt: () => new Promise(() => {}) }));
    const chatId = await startChat(h);
    await queueTwo(h, chatId);
    const identity = h.registry.get(chatId)!.chat.turnIdentity();
    assert.equal(identity.status, "active");
    if (identity.status !== "active") return;
    await h.receive({
      command: "chat/cancel-turn",
      chatId,
      generation: identity.generation,
      turnToken: identity.turnToken,
    });
    await flushTwice();
    const paused = queuedPosts(h).at(-1)!;
    assert.equal(paused.paused, true, "Stop pauses the queue");
    assert.equal(paused.lastDelta, "paused");
    assert.equal(paused.count, 2);

    await h.receive({ command: "chat/queue-resume", chatId });
    await flushTwice();
    const resumed = queuedPosts(h).at(-1)!;
    assert.equal(resumed.paused, undefined, "resume clears the pause");
    assert.equal(resumed.lastDelta, "resumed");
    assert.equal(resumed.count, 2);
    const pushes = queuedPosts(h).length;
    await h.receive({ command: "chat/queue-resume", chatId });
    await flushTwice();
    assert.equal(queuedPosts(h).length, pushes, "resuming an unpaused queue is a silent no-op");
  });

  it("queue intents are rejected outside the show-chat view", async () => {
    const h = loadHostPanel(() => ({}));
    await h.receive({ command: "chat/queue-remove", chatId: "c", id: "q-1" });
    await h.receive({ command: "chat/queue-clear", chatId: "c" });
    await h.receive({ command: "chat/queue-resume", chatId: "c" });
    await h.receive({ command: "chat/queue-show", chatId: "c", id: "q-1" });
    assert.ok(
      h.log.filter((l) => l.includes("rejected webview intent")).length >= 4,
      "all queue intents rejected before any effect (welcome view, no host chat)",
    );
  });
});
