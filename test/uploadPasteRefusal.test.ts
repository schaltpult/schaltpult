// 55-04 (UP-04, UI-SPEC §7.4): the host's URI-only refusal. Messages refactor
// 4F: the sentence is a host message/set on the composer field; the composer's
// own paste note keeps its local notes (size, clipboard) and the retire-on-paste
// behaviour. Uses the shared fakeDom harness only.
import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { barLine } from "./support/messageBarDom.js";
import { composeMessage } from "../src/messages/compose.js";

const SENTENCE =
  "Image not attached: file paths copied from a file manager can't be attached here. Choose the file again with Attach files.";

/** What the server raises for `attachment-refused` reason `uri-only` (4F). */
function uriOnly(chatId: string): Record<string, unknown> {
  const message = composeMessage("attachment.uri-only", { kind: "field", chatId, field: "composer" }, undefined, {
    key: `attachment-refused:${chatId}`,
    owner: "host",
  }, Date.now());
  return { t: "message/set", message };
}

function chat(r: ReturnType<typeof renderer>): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
    sessionOptions: { source: "none" },
  });
}

function note(r: ReturnType<typeof renderer>): FakeElement {
  const el = r.root.find(e => e.dataset.role === "composer-paste-note");
  assert.ok(el, "paste note mounted");
  return el!;
}

function chips(r: ReturnType<typeof renderer>): FakeElement[] {
  const row = r.root.find(e => e.dataset.role === "attachment-row");
  return row === undefined ? [] : row.children.filter(e => e.classList.contains("attachment-chip"));
}

const flush = async (): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, 0));
  await new Promise(resolve => setTimeout(resolve, 0));
};

describe("55-04 composer URI refusal note", () => {
  it("raises the locked sentence on the message bar without touching text or chips", () => {
    const r = renderer(false);
    chat(r);
    const input = r.root.find(e => e.dataset.role === "composer-input")!;
    input.value = "keep me";
    input.dispatch("input");
    r.receive({
      t: "chat-attachments", chatId: "c", attachments: [
        { id: "up-1", name: "one.png", size: 10, image: true },
      ], notices: [], supported: true,
    } as never);
    assert.equal(chips(r).length, 1, "one chip before the refusal");
    r.receive(uriOnly("c"));
    assert.equal(barLine(r.root)?.text, SENTENCE);
    assert.equal(barLine(r.root)?.scope, "Composer · ");
    assert.equal(note(r).textContent, "", "the composer's own note no longer carries the sentence");
    assert.equal(input.value, "keep me");
    assert.equal(chips(r).length, 1, "chips untouched");
  });

  it("ignores a refusal for another chat", () => {
    const r = renderer(false);
    chat(r);
    r.receive(uriOnly("other"));
    assert.equal(barLine(r.root), undefined);
    assert.equal(note(r).textContent, "");
  });

  it("a later accepted real-byte paste leaves the refusal entry to expire and the note empty", async () => {
    const r = renderer(false);
    chat(r);
    r.receive(uriOnly("c"));
    assert.equal(barLine(r.root)?.text, SENTENCE);
    const input = r.root.find(e => e.dataset.role === "composer-input")!;
    input.dispatch("paste", {
      clipboardData: {
        items: [{
          kind: "file", type: "image/png",
          getAsFile: () => ({ name: "ok.png", arrayBuffer: async () => new Uint8Array([1, 2, 3]) }),
        }],
      },
    });
    await flush();
    assert.ok(r.sent.some(m => m.command === "chat/attach-paste-image"), "a real image still emits a paste intent");
    assert.equal(note(r).textContent, "", "accepted paste clears the note");
  });

  it("URI-only text/uri-list still emits chat/attach-paste-uri", async () => {
    const r = renderer(false);
    chat(r);
    const input = r.root.find(e => e.dataset.role === "composer-input")!;
    input.dispatch("paste", {
      clipboardData: {
        items: [{
          kind: "string", type: "text/uri-list",
          getAsString: (cb: (text: string) => void) => cb("file:///ws/photo.png\r\n"),
        }],
      },
    });
    await flush();
    const uris = r.sent.filter(m => m.command === "chat/attach-paste-uri");
    assert.equal(uris.length, 1);
    assert.equal(uris[0].uri, "file:///ws/photo.png");
  });

  it("a URI whose name contains a backslash carries the trailing segment as fileName (1E basename)", async () => {
    const r = renderer(false);
    chat(r);
    const input = r.root.find(e => e.dataset.role === "composer-input")!;
    input.dispatch("paste", {
      clipboardData: {
        items: [{
          kind: "string", type: "text/uri-list",
          getAsString: (cb: (text: string) => void) => cb("file:///ws/a\\b.png\r\n"),
        }],
      },
    });
    await flush();
    const uris = r.sent.filter(m => m.command === "chat/attach-paste-uri");
    assert.equal(uris.length, 1);
    assert.equal(uris[0].fileName, "b.png");
  });

  it("ordinary prose mentioning a file:// URL emits no URI intent", async () => {
    const r = renderer(false);
    chat(r);
    const input = r.root.find(e => e.dataset.role === "composer-input")!;
    let prevented = false;
    input.dispatch("paste", {
      clipboardData: {
        items: [{
          kind: "string", type: "text/plain",
          getAsString: (cb: (text: string) => void) => cb("see file:///ws/photo.png for details"),
        }],
      },
      preventDefault: () => { prevented = true; },
    } as Record<string, unknown>);
    await flush();
    assert.equal(r.sent.some(m => m.command === "chat/attach-paste-uri"), false);
    assert.equal(prevented, false);
  });
});
