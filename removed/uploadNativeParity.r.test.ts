// Extracted from ./uploadNativeParity.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 55-10 (G-PARITY, T-55-29): the native VSIX panel output must stay
// byte-compatible with the browser's additive upload work. Every captured
// chat-attachments frame is asserted against a literal object whose chips
// carry only the shipped keys — no state, reason or ids key.

import assert from "node:assert/strict";
import { lastPostedMessage, loadHostPanel, startChat, flushTwice, waitFor } from "./support/panelHostHarness.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);

const imageHost = () => ({
  initialize: {
    ...DEFAULT_INITIALIZE_RESPONSE,
    agentCapabilities: { promptCapabilities: { image: true } },
  },
});

type AttachmentFrame = {
  t: "chat-attachments";
  chatId: string;
  supported: boolean | null;
  attachments: Record<string, unknown>[];
  notices?: { id: string; name: string; text: string }[];
  imageUnsupported?: boolean;
};

function lastFrame(h: ReturnType<typeof loadHostPanel>, chatId: string): AttachmentFrame | undefined {
  const posts = h.posts.filter((p): p is AttachmentFrame => p.t === "chat-attachments" && p.chatId === chatId);
  return posts[posts.length - 1];
}

/** Host ids are opaque and process-global; normalizing them keeps every other
 * field a literal so an added key cannot slip through. */
function literal(frame: AttachmentFrame): AttachmentFrame {
  return {
    ...frame,
    attachments: frame.attachments.map((a) => ({ ...a, id: "<id>" })),
  };
}

describe("native attachment frame parity (55-10 G-PARITY)", () => {
  it("a native file pick posts only the shipped chip fields", async () => {
    const h = loadHostPanel(() => ({}), undefined, {
      pickAttachments: async () => [{ fsPath: "/w/notes.txt", size: 12 }],
    });
    const chatId = await startChat(h);
    await h.receive({ command: "chat/attach", chatId });
    assert.deepEqual(literal(lastFrame(h, chatId)!), {
      t: "chat-attachments",
      chatId,
      supported: true,
      attachments: [{ id: "<id>", name: "notes.txt", size: 12 }],
    });
  });

  it("a native image paste posts the shipped image chip fields", async () => {
    const h = loadHostPanel(imageHost, undefined, { pickAttachments: async () => undefined });
    const chatId = await startChat(h);
    await h.receive({
      command: "chat/attach-paste-image",
      chatId,
      bytesBase64: PNG.toString("base64"),
      mime: "image/png",
      fileName: "shot.png",
    });
    assert.deepEqual(literal(lastFrame(h, chatId)!), {
      t: "chat-attachments",
      chatId,
      supported: true,
      attachments: [{ id: "<id>", name: "shot.png", size: PNG.byteLength, image: true }],
    });
  });

  it("a native paste rejection raises the shipped message and posts no chip", async () => {
    const h = loadHostPanel(imageHost, undefined, { pickAttachments: async () => undefined });
    const chatId = await startChat(h);
    await h.receive({
      command: "chat/attach-paste-image",
      chatId,
      bytesBase64: Buffer.from("definitely not a bitmap", "utf8").toString("base64"),
      mime: "image/png",
    });
    assert.deepEqual(lastFrame(h, chatId), { t: "chat-attachments", chatId, supported: true, attachments: [] });
    assert.equal(
      lastPostedMessage(h, chatId)?.text,
      "Image not attached: The pasted content is not a supported image (PNG, JPEG, GIF or WebP) and was not added.",
    );
  });

  it("a native client-file rejection raises the shipped message and posts no chip", async () => {
    const h = loadHostPanel(() => ({}), undefined, { pickAttachments: async () => undefined });
    const chatId = await startChat(h);
    await h.receive({
      command: "chat/attach-client-file",
      chatId,
      bytesBase64: Buffer.alloc(2 * 1024 * 1024 + 1).toString("base64"),
      name: "big.txt",
    });
    assert.deepEqual(lastFrame(h, chatId), { t: "chat-attachments", chatId, supported: true, attachments: [] });
    assert.equal(lastPostedMessage(h, chatId)?.text, "File not attached: The file is larger than 2 MB and was not added.");
  });

  it("a native send-time per-chip failure posts the shipped error and retains the chip", async () => {
    const h = loadHostPanel(() => ({}), undefined, { pickAttachments: async () => undefined });
    const chatId = await startChat(h);
    await h.receive({
      command: "chat/attach-client-file",
      chatId,
      bytesBase64: Buffer.from("plain text", "utf8").toString("base64"),
      name: "notes.txt",
    });
    const id = lastFrame(h, chatId)!.attachments[0]!.id as string;
    await h.receive({ command: "chat/send", chatId, text: "look", attachmentIds: [id] });
    await waitFor(() => h.posts.find((p) => p.t === "prompt-error"));
    await flushTwice();
    assert.deepEqual(literal(lastFrame(h, chatId)!), {
      t: "chat-attachments",
      chatId,
      supported: true,
      attachments: [{
        id: "<id>",
        name: "notes.txt",
        size: Buffer.byteLength("plain text"),
        error: "Couldn't attach notes.txt: this agent does not support file attachments.",
      }],
    });
    assert.equal(h.toolsFor(chatId).mock.received.prompt.length, 0, "no prompt frame");
  });

  it("the native URI paste still reads the host file and posts the shipped chip", async () => {
    const h = loadHostPanel(imageHost, undefined, { pickAttachments: async () => undefined });
    const chatId = await startChat(h);
    h.workspaceFs.setStat({ size: PNG.byteLength });
    h.workspaceFs.setReadFile(new Uint8Array(PNG));
    await h.receive({
      command: "chat/attach-paste-uri",
      chatId,
      uri: "file:///w/cat%20photo.png",
      fileName: "cat photo.png",
    });
    assert.deepEqual(h.uriParse.calls, ["file:///w/cat%20photo.png"]);
    assert.deepEqual(h.workspaceFs.statCalls, ["file:///w/cat%20photo.png"]);
    assert.deepEqual(h.workspaceFs.readFileCalls, ["file:///w/cat%20photo.png"]);
    assert.deepEqual(literal(lastFrame(h, chatId)!), {
      t: "chat-attachments",
      chatId,
      supported: true,
      attachments: [{ id: "<id>", name: "cat photo.png", size: PNG.byteLength, image: true }],
    });
  });
});
