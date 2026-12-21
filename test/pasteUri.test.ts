// 09.1-04 (G-09.1-3): the host reads a URI'd file the webview cannot —
// chat/attach-paste-uri goes through Uri.parse (scheme gate, T-9.1-14), a
// stat-size gate BEFORE readFile (T-9.1-15), and the existing
// appendPastedImage caps/sniff/sanitize path; every failure is visible.

import assert from "node:assert/strict";
import { lastPostedMessage, loadHostPanel, startChat } from "./support/panelHostHarness.js";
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

type AttachDto = {
  chatId: string;
  attachments: { id: string; name: string; size: number; image?: boolean }[];
  notices?: { id: string; text: string }[];
};

function lastPush(h: ReturnType<typeof loadHostPanel>, chatId: string): AttachDto | undefined {
  const posts = h.posts.filter((p): p is AttachDto => p.t === "chat-attachments" && p.chatId === chatId);
  return posts[posts.length - 1];
}

async function pasteUri(
  h: ReturnType<typeof loadHostPanel>,
  chatId: string,
  uri: string,
  fileName?: string,
): Promise<void> {
  await h.receive({ command: "chat/attach-paste-uri", chatId, uri, ...(fileName !== undefined ? { fileName } : {}) });
}

describe("chat/attach-paste-uri host read path (09.1-04)", () => {
  it("reads the URI'd file and appends with the REAL sanitized name", async () => {
    const h = loadHostPanel(imageHost);
    const chatId = await startChat(h);
    h.workspaceFs.setStat({ size: PNG.byteLength });
    h.workspaceFs.setReadFile(new Uint8Array(PNG));
    await pasteUri(h, chatId, "file:///w/cat%20photo.png", "cat photo.png");
    const push = lastPush(h, chatId);
    assert.ok(push, "chat-attachments pushed");
    assert.equal(push!.attachments.length, 1);
    const chip = push!.attachments[0]!;
    assert.equal(chip.name, "cat photo.png"); // the REAL sanitized name, not pasted-image-N
    assert.equal(chip.size, PNG.byteLength);
    assert.equal(chip.image, true);
    assert.deepEqual(h.uriParse.calls, ["file:///w/cat%20photo.png"]);
    assert.deepEqual(h.workspaceFs.readFileCalls, ["file:///w/cat%20photo.png"]);
  });

  it("an unreadable file shows a visible notice and no chip (never silent)", async () => {
    const h = loadHostPanel(imageHost);
    const chatId = await startChat(h);
    h.workspaceFs.setStat({ size: PNG.byteLength });
    h.workspaceFs.setReadFile(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    await pasteUri(h, chatId, "file:///w/gone.png", "gone.png");
    const push = lastPush(h, chatId);
    assert.equal(push!.attachments.length, 0, "no chip");
    assert.ok(lastPostedMessage(h, chatId)?.text.startsWith("Image not attached:"), "visible paste message");
  });

  it("an oversize stat rejects BEFORE readFile (T-9.1-15)", async () => {
    const h = loadHostPanel(imageHost);
    const chatId = await startChat(h);
    h.workspaceFs.setStat({ size: 8 * 1024 * 1024 + 1 });
    await pasteUri(h, chatId, "file:///w/huge.png", "huge.png");
    const push = lastPush(h, chatId);
    assert.equal(push!.attachments.length, 0, "no chip");
    assert.ok(lastPostedMessage(h, chatId)?.text.includes("larger than 8 MB"), "shared 8 MB cap wording");
    assert.equal(h.workspaceFs.readFileCalls.length, 0, "readFile never called");
  });

  it("a parsed non-file scheme is dropped authoritatively (T-9.1-14)", async () => {
    const h = loadHostPanel(imageHost);
    const chatId = await startChat(h);
    // The payload passes the string prefix check but Uri.parse disagrees.
    h.uriParse.setImpl(() => ({ scheme: "untitled", toString: () => "x" }));
    await pasteUri(h, chatId, "file://evil/../../x.png", "x.png");
    const push = lastPush(h, chatId);
    assert.equal(push!.attachments.length, 0, "no chip");
    assert.ok(lastPostedMessage(h, chatId)?.text.startsWith("Image not attached:"), "visible message");
    assert.equal(h.workspaceFs.statCalls.length, 0, "no filesystem touch");
    assert.equal(h.workspaceFs.readFileCalls.length, 0);
  });

  it("an unknown chatId is a clean no-op", async () => {
    const h = loadHostPanel(imageHost);
    await startChat(h);
    await pasteUri(h, "no-such-chat", "file:///w/cat.png", "cat.png");
    assert.equal(h.workspaceFs.statCalls.length, 0, "no read attempted");
    assert.equal(h.uriParse.calls.length, 0, "not even parsed");
  });
});
