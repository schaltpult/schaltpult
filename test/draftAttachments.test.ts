// ATT-01 (09-01 Task 2): per-chat attachment draft ownership — UI-11 parity.
// Attachments live in the same chatId-keyed host record as the text draft:
// switching chats never mixes selections, a failed send restores both, and
// only an accepted send clears them. No automatic replay after failure.

import assert from "node:assert/strict";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatDisplayStore } from "../src/wire/panelState.js";
import type { AttachmentDraft } from "../src/attachments/attachmentDraft.js";
import { clearedMessageKeys, lastPostedMessage, loadHostPanel, postedMessages, startChat, activateChat, flushTwice, waitFor } from "./support/panelHostHarness.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";

const draft = (id: string, name: string): AttachmentDraft => ({ id, name, uri: `file:///w/${name}`, fsPath: `/w/${name}` });

describe("panelState: attachments ride the per-chat display record (UI-11 analog)", () => {
  it("stores attachments per chatId; retire drops the whole record", () => {
    const store = createChatDisplayStore();
    store.setAttachments("a", [draft("att-1", "a.txt")]);
    store.setAttachments("b", [draft("att-2", "b.txt")]);
    assert.deepEqual(store.attachmentsOf("a").map((x) => x.id), ["att-1"]);
    assert.deepEqual(store.attachmentsOf("b").map((x) => x.id), ["att-2"]);
    store.retire("a");
    assert.deepEqual(store.attachmentsOf("a"), []);
    assert.equal(store.attachmentsOf("b").length, 1);
  });

  it("setAttachments with [] clears; text draft is independent", () => {
    const store = createChatDisplayStore();
    store.setDraft("a", "text");
    store.setAttachments("a", [draft("att-1", "a.txt")]);
    store.setAttachments("a", []);
    assert.equal(store.attachmentsOf("a").length, 0);
    assert.equal(store.draftOf("a"), "text");
  });
});

type AttachDto = { chatId: string; attachments: { id: string; name: string }[] };

function lastAttachments(
  h: ReturnType<typeof loadHostPanel>,
  chatId: string,
): { id: string; name: string }[] {
  const posts = h.posts.filter(
    (p): p is AttachDto => p.t === "chat-attachments" && p.chatId === chatId,
  );
  return posts[posts.length - 1]?.attachments ?? [];
}

function mutablePicker(): {
  set(files: { fsPath: string }[] | undefined): void;
  pick(): Promise<{ fsPath: string }[] | undefined>;
} {
  let next: { fsPath: string }[] | undefined = undefined;
  return {
    set: (files) => {
      next = files;
    },
    pick: async () => next,
  };
}

// 09.1-02 (ATT-01-PI): pasted images ride the SAME per-chat draft record —
// lifecycle parity pinned: restore on failure, clear on accepted send,
// per-chat ownership, and no replay across restart/reconnect boundaries.
describe("pasted-image draft lifecycle parity (09.1-02)", () => {
  const PNG = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64",
  );
  const b64 = (buf: Uint8Array): string => Buffer.from(buf).toString("base64");
  const imageHost = () => ({
    initialize: {
      ...DEFAULT_INITIALIZE_RESPONSE,
      agentCapabilities: { promptCapabilities: { image: true } },
    },
  });

  it("failed send restores the text draft AND the pasted-image chip; never replays (UI-11)", async () => {
    const h = loadHostPanel(
      () => ({ initialize: imageHost().initialize, prompt: async () => { throw new RequestError(-32602, "agent down"); } }),
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(PNG), mime: "image/png" });
    const ids = lastAttachments(h, chatId).map((x) => x.id);
    assert.equal(ids.length, 1, "pasted chip recorded");

    await h.receive({ command: "chat/send", chatId, text: "keep me", attachmentIds: ids });
    // Sends settle after real-fs round-trips beyond h.receive()'s flush
    // budget — observe the terminal post, don't assume settlement.
    const err = await waitFor(
      () => h.posts.find((p) => p.t === "prompt-error") as { draft?: string } | undefined,
    );
    assert.ok(err, "prompt-error surfaced");
    assert.equal(err!.draft, "keep me", "text draft restored");
    assert.equal(lastAttachments(h, chatId).length, 1, "pasted-image chip restored");

    await flushTwice();
    await flushTwice();
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 1, "no automatic replay");
  });

  it("accepted send clears the pasted-image chip at the same boundary as the text draft", async () => {
    const h = loadHostPanel(imageHost);
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(PNG), mime: "image/png" });
    const ids = lastAttachments(h, chatId).map((x) => x.id);
    await h.receive({ command: "chat/send", chatId, text: "go", attachmentIds: ids });
    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await flushTwice();
    assert.deepEqual(lastAttachments(h, chatId), [], "cleared on accepted send");
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 1, "exactly one frame");
  });

  it("switching chats A→B→A restores the pasted chip to its owning chat only (CHAT-07)", async () => {
    const h = loadHostPanel(imageHost);
    const a = await startChat(h);
    await h.receive({ command: "chat/attach-paste-image", chatId: a, bytesBase64: b64(PNG), mime: "image/png" });
    const b = await startChat(h);
    assert.equal(lastAttachments(h, b).length, 0, "B starts chip-free — no cross-chat bleed");
    await activateChat(h, a);
    const restored = lastAttachments(h, a);
    assert.equal(restored.length, 1, "A's pasted chip restores on switch-back");
    assert.match(restored[0]!.name, /^pasted-image-\d+\.png$/);
  });

  // WR-02: paste rejections replace, never accumulate — one "paste" message
  // key is current, and an accepted paste retires it.
  it("repeated rejected pastes keep a single paste message; an accepted paste clears it (WR-02)", async () => {
    const h = loadHostPanel(imageHost);
    const chatId = await startChat(h);
    const NOT_AN_IMAGE = Buffer.from("definitely not bitmap bytes", "utf8");

    await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(NOT_AN_IMAGE), mime: "image/png" });
    await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(NOT_AN_IMAGE), mime: "image/png" });
    const rejections = postedMessages(h).filter((m) => m.code === "attachment.not-added");
    assert.equal(new Set(rejections.map((m) => m.key)).size, 1, "one paste message key, not a stack");
    assert.match(lastPostedMessage(h, chatId)?.text ?? "", /not a supported image/i);

    await h.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(PNG), mime: "image/png" });
    assert.ok(clearedMessageKeys(h).includes(rejections[0]!.key), "accepted paste retires the stale rejection");
    assert.equal(lastAttachments(h, chatId).length, 1, "image attached");
  });

  it("a restarted host restores no pasted-image drafts and issues zero replay RPCs (UI-11)", async () => {
    const h1 = loadHostPanel(imageHost);
    const chatId = await startChat(h1);
    await h1.receive({ command: "chat/attach-paste-image", chatId, bytesBase64: b64(PNG), mime: "image/png" });
    assert.equal(lastAttachments(h1, chatId).length, 1);
    const rpcBefore = h1.rpcCount();
    h1.disposeView();
    await flushTwice();
    assert.equal(h1.rpcCount(), rpcBefore, "no RPC on view teardown");

    const h2 = loadHostPanel(imageHost);
    assert.equal(h2.posts.filter((p) => p.t === "chat-attachments").length, 0, "no drafts restored");
    assert.equal(h2.posts.filter((p) => p.command === "chat/send").length, 0, "no image frame replayed");
    assert.equal(h2.rpcCount(), 0, "zero RPCs from the restarted host");
  });
});

describe("draft attachments ownership (UI-11 parity, ATT-01)", () => {
  // CR-02 (09 review): a fresh chat is presented before the connection's
  // initialize settles (supported:null). When capability later settles, the
  // Attach affordance must appear WITHOUT switching chats away and back.
  it("capability settle (null → record) repushes chat-attachments for the focused chat", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => undefined,
    });
    const chatId = await startChat(h);
    const postsFor = () => h.posts.filter(
      (p): p is { chatId: string; supported: boolean | null } =>
        p.t === "chat-attachments" && p.chatId === chatId,
    );
    const before = postsFor();
    assert.ok(before.length >= 1, "presentChat pushes the initial state");
    await flushTwice();
    const after = postsFor();
    assert.ok(
      after.some((p) => p.supported === true),
      "a settled-capability push arrives without a chat switch",
    );
  });

  it("switching chats A→B→A restores A's attachments exactly; B never sees A's ids", async () => {
    const picker = mutablePicker();
    const h = loadHostPanel(() => ({}), undefined, { pickAttachments: picker.pick });
    const a = await startChat(h);
    picker.set([{ fsPath: "/w/a.txt" }]);
    await h.receive({ command: "chat/attach", chatId: a });
    const b = await startChat(h);
    picker.set([{ fsPath: "/w/b.txt" }]);
    await h.receive({ command: "chat/attach", chatId: b });

    await activateChat(h, a);
    assert.deepEqual(lastAttachments(h, a).map((x) => x.name), ["a.txt"]);
    await activateChat(h, b);
    const forB = lastAttachments(h, b);
    assert.deepEqual(forB.map((x) => x.name), ["b.txt"]);
    assert.ok(!forB.some((x) => x.id === lastAttachments(h, a)[0]?.id), "no id bleed");
  });

  it("failed send restores the draft text AND attachments; exactly one prompt frame (no replay)", async () => {
    const h = loadHostPanel(
      () => ({ prompt: async () => { throw new RequestError(-32602, "agent down"); } }),
      undefined,
      { pickAttachments: async () => [{ fsPath: "/w/f.txt" }] },
    );
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = lastAttachments(h, chatId).map((x) => x.id);
    assert.equal(ids.length, 1);

    await h.receive({
      command: "chat/send",
      chatId,
      text: "keep me",
      attachmentIds: ids,
    });

    const err = await waitFor(
      () => h.posts.find((p) => p.t === "prompt-error") as { draft?: string } | undefined,
    );
    assert.ok(err, "prompt-error surfaced");
    assert.equal(err!.draft, "keep me");
    assert.equal(lastAttachments(h, chatId).length, 1, "attachments restored");

    await flushTwice();
    await flushTwice();
    const tools = h.toolsFor(chatId);
    assert.equal(tools.mock.received.prompt.length, 1, "no automatic replay");
  });

  it("accepted send clears attachments at the same boundary as the text draft", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => [{ fsPath: "/w/ok.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const ids = lastAttachments(h, chatId).map((x) => x.id);

    await h.receive({
      command: "chat/send",
      chatId,
      text: "go",
      attachmentIds: ids,
    });

    await waitFor(() => h.toolsFor(chatId).mock.received.prompt.at(-1));
    await flushTwice();
    assert.equal(lastAttachments(h, chatId).length, 0, "cleared on accepted send");
    const tools = h.toolsFor(chatId);
    assert.equal(tools.mock.received.prompt.length, 1);
  });

  it("chat/attach-remove removes exactly the named id", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => [{ fsPath: "/w/x.txt" }, { fsPath: "/w/y.txt" }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    const [first] = lastAttachments(h, chatId);
    assert.equal(lastAttachments(h, chatId).length, 2);
    await h.receive({ command: "chat/attach-remove", chatId, attachmentId: first!.id });
    assert.deepEqual(lastAttachments(h, chatId).map((x) => x.name), ["y.txt"]);
  });
});

// 09-04 Task 1 (UI-11 host-lifetime boundary): attachment drafts live only
// in the extension host's in-memory per-chat record. An extension-host
// restart (fresh panel + registry + display store) restores no attachment
// drafts and replays no prompts — 09-CONTEXT no-replay.
describe("attachment drafts at the host-restart boundary (UI-11)", () => {
  it("a restarted host carries no attachment drafts and issues zero replay RPCs", async () => {
    const picker = mutablePicker();
    const h1 = loadHostPanel(() => ({}), undefined, { pickAttachments: picker.pick });
    const chatId = await startChat(h1);
    picker.set([{ fsPath: "/w/a.txt" }]);
    await h1.receive({ command: "chat/attach", chatId });
    assert.equal(lastAttachments(h1, chatId).length, 1, "draft recorded on the first host");

    const sendsBefore = h1.posts.filter((p) => p.command === "chat/send").length;
    const rpcBefore = h1.rpcCount();
    h1.disposeView(); // webview death: no replay, no draft loss side effects
    await flushTwice();
    assert.equal(h1.posts.filter((p) => p.command === "chat/send").length, sendsBefore, "no send on view teardown");
    assert.equal(h1.rpcCount(), rpcBefore, "no RPC on view teardown");

    const h2 = loadHostPanel(() => ({}), undefined, { pickAttachments: picker.pick });
    assert.equal(
      h2.posts.filter((p) => p.t === "chat-attachments").length,
      0,
      "restarted host restores no attachment drafts",
    );
    assert.equal(h2.posts.filter((p) => p.command === "chat/send").length, 0, "nothing replays");
    assert.equal(h2.rpcCount(), 0, "zero RPCs from the restarted host");
  });
});
