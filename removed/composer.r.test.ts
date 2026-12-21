// Extracted from ./composer.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 06.2-24 Task 1 (U02 + R03/A06 composer/slash portion): the named mounted
// composer — stable accessible name, persistent keyboard help, disabled-send
// reason as text, send/stop semantics, and the slash child lifecycle — through
// the shared fakeDom harness running the compiled production renderer.

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";

const COMMANDS = [
  { name: "build", description: "Build it", inputHint: "target" },
  { name: "run", description: "Run the thing" },
];

function chat(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "nobs",
    availableCommands: COMMANDS, sessionOptions: { source: "none" },
    ...extra,
  });
}

function input(r: ReturnType<typeof renderer>): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "composer-input");
  assert.ok(el, "composer input mounted");
  return el!;
}

function button(r: ReturnType<typeof renderer>): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "composer-btn");
  assert.ok(el, "composer button mounted");
  return el!;
}

function reason(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return r.root.find((e) => e.id.startsWith("composer-reason-"));
}

describe("U02: named composer (06.2-24)", () => {

  it("composer-reason shows the recovery reason as text (U06)", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "recovery", chatId: "c", kind: "gone", agentName: "nobs", agentDisplayName: "nobs", cwd: "/ws" });
    assert.equal(button(r).disabled, true);
    assert.equal(reason(r)?.textContent, "Context unavailable; choose recovery above");
  });
});

// 28-08 (FIX-16): every image ingress and every asynchronous clipboard
// continuation re-checks the SAME current-state predicate before any note,
// emission or draft mutation. The cascade and attachment limits stay as they
// are — only the recovery (and stale-callback) admission is added.
describe("28-08: recovery closes every image ingress and continuation (FIX-16)", () => {
  const RECOVERY = {
    t: "recovery",
    chatId: "c",
    kind: "gone",
    agentName: "nobs",
    agentDisplayName: "nobs",
    cwd: "/ws",
  } as const;
  const IMAGE = new Uint8Array([1, 2, 3]);
  const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const HTML_URI = `<meta charset="utf-8"><img src="data:image/png;base64,${PNG_B64}">`;

  const flush = async (): Promise<void> => {
    await new Promise<void>((res) => setTimeout(res, 0));
    await new Promise<void>((res) => setTimeout(res, 0));
  };
  const inputEl = (r: ReturnType<typeof renderer>): FakeElement => input(r);
  const note = (r: ReturnType<typeof renderer>): FakeElement =>
    r.root.find((e) => e.dataset.role === "composer-paste-note")!;
  const chipCount = (r: ReturnType<typeof renderer>): number =>
    r.root.querySelectorAll(".attachment-chip").length;
  const pasteIntents = (r: ReturnType<typeof renderer>) =>
    r.sent.filter((m) => m.command === "chat/attach-paste-image");
  const uriIntents = (r: ReturnType<typeof renderer>) =>
    r.sent.filter((m) => m.command === "chat/attach-paste-uri");

  function chatWithRecovery(r: ReturnType<typeof renderer>, kind: string = "gone"): void {
    chat(r, { draft: "kept draft" });
    r.receive({
      t: "chat-attachments", chatId: "c", supported: true,
      attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
    } as never);
    r.receive({ ...RECOVERY, kind });
  }
  function blocked(): ReturnType<typeof renderer> {
    const r = renderer(false);
    chatWithRecovery(r);
    return r;
  }
  function paste(r: ReturnType<typeof renderer>, clipboardData: Record<string, unknown>): void {
    inputEl(r).dispatch("paste", { clipboardData });
  }
  function assertInert(r: ReturnType<typeof renderer>, draft = "kept draft"): void {
    assert.equal(pasteIntents(r).length, 0, "no image intent");
    assert.equal(uriIntents(r).length, 0, "no URI intent");
    assert.equal(note(r).textContent, "", "no note");
    assert.equal(inputEl(r).value, draft, "draft untouched");
    assert.equal(chipCount(r), 1, "chip untouched");
  }

  it("files-list fallback image is inert while blocked", async () => {
    const r = blocked();
    paste(r, { items: [], files: [{ name: "shot.png", size: 3, type: "image/png", arrayBuffer: async () => IMAGE }] });
    await flush();
    assertInert(r);
  });

  it("HTML data-URI flavor is inert while blocked", async () => {
    const r = blocked();
    paste(r, {
      items: [{
        kind: "string", type: "text/html",
        getAsString: (cb: (s: string) => void) => { setTimeout(() => cb(HTML_URI), 0); },
      }],
    });
    await flush();
    assertInert(r);
  });

  it("HTML fallback to URI flavors is inert and raises no miss note", async () => {
    const r = blocked();
    paste(r, {
      items: [
        { kind: "string", type: "text/html", getAsString: (cb: (s: string) => void) => { setTimeout(() => cb("<p>x</p>"), 0); } },
        { kind: "string", type: "text/plain", getAsString: (cb: (s: string) => void) => { setTimeout(() => cb("file:///home/u/pics/cat.png"), 0); } },
      ],
    });
    await flush();
    assertInert(r);
  });

  it("an oversized clipboard image raises no note while blocked", async () => {
    const r = blocked();
    paste(r, {
      items: [{
        kind: "file", type: "image/png",
        getAsFile: () => ({ name: "huge.png", size: 8 * 1024 * 1024 + 1, arrayBuffer: async () => IMAGE }),
      }],
    });
    await flush();
    assertInert(r);
  });
});
