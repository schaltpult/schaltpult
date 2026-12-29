// Composer recovery gate: blocked drafts, blocked image ingress and continuation, and recovery consequence lines.

import assert from "node:assert/strict";
import { renderer, type Element as FakeElement } from "./support/fakeDom.js";
import { flushTurns } from "./support/ticks.js";
import { PNG_1X1_B64 } from "./support/png.js";
import { composerButton as button, composerChat as chat, composerInput as input } from "./support/composerDom.js";

// 28-08 (FIX-16): the renderer's own recovery gate. The visible Send button
// was already disabled; the keyboard and the slash direct-send path were not.
// These drive the real compiled composer exactly as a user would.
describe("28-08: recovery blocks a ready draft without consuming it (FIX-16)", () => {
  const RECOVERY = {
    t: "recovery",
    chatId: "c",
    kind: "gone",
    agentName: "demo-agent",
    agentDisplayName: "demo-agent",
    cwd: "/ws",
  } as const;

  function applyRecovery(r: ReturnType<typeof renderer>, kind: string = "gone"): void {
    r.receive({ ...RECOVERY, kind });
  }

  function seedChip(r: ReturnType<typeof renderer>): void {
    r.receiveFrame({
      t: "chat-attachments",
      chatId: "c",
      supported: true,
      attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
    });
  }

  function chipCount(r: ReturnType<typeof renderer>): number {
    return r.root.querySelectorAll(".attachment-chip").length;
  }

  it("Enter emits nothing and keeps text and chips; clearing recovery sends the retained draft", () => {
    const r = renderer(false);
    chat(r, { draft: "kept draft" });
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: true });
    seedChip(r);
    const el = input(r);
    assert.equal(el.value, "kept draft");
    assert.equal(chipCount(r), 1);

    applyRecovery(r);
    assert.equal(button(r).disabled, true, "the visible button is disabled (existing behavior)");
    assert.equal(el.disabled, false, "drafting stays enabled while recovery owns the chat");
    const before = r.sent.length;
    el.dispatch("keydown", { key: "Enter" });

    const entered = r.sent.slice(before);
    assert.equal(entered.filter((m) => m.command === "chat/send").length, 0, "blocked Enter never sends");
    assert.equal(entered.filter((m) => m.command === "chat/draft").length, 0, "no draft clear at the send boundary");
    assert.equal(el.value, "kept draft", "the text draft survives");
    assert.equal(chipCount(r), 1, "the attachment chip survives");

    // The host clears recovery — the still-mounted composer must accept the draft.
    r.receive({ ...RECOVERY, kind: "none" });
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1, "unblocked Enter sends exactly once");
    assert.equal(sends[0]!.text, "kept draft");
    assert.deepEqual(sends[0]!.attachmentIds, ["att-1"]);
    assert.equal(el.value, "", "accepted send clears the text");
    assert.equal(chipCount(r), 0, "accepted send clears the chips");
  });

  it("every recovery kind blocks a real Enter; none only clears it", () => {
    for (const kind of ["open-failed", "restore-failed", "unsupported", "gone"] as const) {
      const r = renderer(false);
      chat(r);
      const el = input(r);
      el.value = `draft-${kind}`;
      el.dispatch("input");
      applyRecovery(r, kind);
      el.dispatch("keydown", { key: "Enter" });
      assert.equal(r.sent.filter((m) => m.command === "chat/send").length, 0, `${kind}: no send`);
      assert.equal(el.value, `draft-${kind}`, `${kind}: draft intact`);
    }
  });

  it("a blocked slash direct-send keeps the typed command instead of clearing it", () => {
    const r = renderer(false);
    // Input-less command: Enter completes it by sending, never by inserting args.
    chat(r, { availableCommands: [{ name: "build", description: "Build it" }] });
    const el = input(r);
    el.value = "/b";
    el.dispatch("input");
    assert.ok(r.root.find((e) => e.dataset.role === "slash-popup"), "popup opens for the typed command");

    applyRecovery(r);
    const before = r.sent.length;
    el.dispatch("keydown", { key: "Enter" });
    const entered = r.sent.slice(before);
    assert.equal(entered.filter((m) => m.command === "chat/send").length, 0, "direct send is refused");
    assert.equal(entered.filter((m) => m.command === "chat/draft").length, 0, "direct send never clears the host draft");
    assert.equal(el.value, "/b", "the typed command survives");

    r.receive({ ...RECOVERY, kind: "none" });
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1, "unblocked direct send forwards once");
    assert.equal(sends[0]!.text, "/build");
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
    agentName: "demo-agent",
    agentDisplayName: "demo-agent",
    cwd: "/ws",
  } as const;
  const IMAGE = new Uint8Array([1, 2, 3]);
  const HTML_URI = `<meta charset="utf-8"><img src="data:image/png;base64,${PNG_1X1_B64}">`;

  const NOT_READY = "Files were not attached because the composer is not ready.";

  const inputEl = (r: ReturnType<typeof renderer>): FakeElement => input(r);
  const note = (r: ReturnType<typeof renderer>): FakeElement =>
    r.root.find((e) => e.dataset.role === "composer-paste-note")!;
  const chipCount = (r: ReturnType<typeof renderer>): number =>
    r.root.querySelectorAll(".attachment-chip").length;
  const pasteIntents = (r: ReturnType<typeof renderer>) =>
    r.sent.filter((m) => m.command === "chat/attach-paste-image");
  const uriIntents = (r: ReturnType<typeof renderer>) =>
    r.sent.filter((m) => m.command === "chat/attach-paste-uri");
  const attachIntents = (r: ReturnType<typeof renderer>) =>
    r.sent.filter((m) => m.command === "chat/attach-client-file");

  function chatWithRecovery(r: ReturnType<typeof renderer>, kind: string = "gone"): void {
    chat(r, { draft: "kept draft" });
    r.receiveFrame({
      t: "chat-attachments", chatId: "c", supported: true,
      attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
    });
    r.receive({ ...RECOVERY, kind });
  }
  function blocked(): ReturnType<typeof renderer> {
    const r = renderer(false);
    chatWithRecovery(r);
    return r;
  }
  function ready(): ReturnType<typeof renderer> {
    const r = renderer(false);
    chat(r, { draft: "kept draft" });
    r.receiveFrame({
      t: "chat-attachments", chatId: "c", supported: true,
      attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
    });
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

  it("item-file image is inert while blocked", async () => {
    const r = blocked();
    paste(r, {
      items: [{
        kind: "file", type: "image/png",
        getAsFile: () => ({ name: "shot.png", arrayBuffer: async () => IMAGE }),
      }],
    });
    await flushTurns();
    assertInert(r);
  });

  it("text/uri-list and plain file:// URI flavors are inert and never strip the draft", async () => {
    for (const type of ["text/uri-list", "text/plain"] as const) {
      const r = blocked();
      inputEl(r).value = "file:///home/u/pics/cat.png";
      paste(r, {
        items: [{
          kind: "string", type,
          getAsString: (cb: (s: string) => void) => { setTimeout(() => cb("file:///home/u/pics/cat.png"), 0); },
        }],
      });
      await flushTurns();
      assertInert(r, "file:///home/u/pics/cat.png");
    }
  });

  it("arrayBuffer fulfillment and rejection after recovery emit nothing and say so", async () => {
    for (const mode of ["resolve", "reject"] as const) {
      const r = ready();
      let settleRead: ((v: ArrayBuffer) => void) | undefined;
      let failRead: ((e: Error) => void) | undefined;
      paste(r, {
        items: [{
          kind: "file", type: "image/png",
          getAsFile: () => ({
            name: "slow.png",
            arrayBuffer: () => new Promise<ArrayBuffer>((res, rej) => { settleRead = res; failRead = rej; }),
          }),
        }],
      });
      assert.ok(settleRead && failRead, "read is pending");
      r.receive({ ...RECOVERY });
      if (mode === "resolve") settleRead!(new ArrayBuffer(8));
      else failRead!(new Error("read failed"));
      await flushTurns();
      assert.equal(note(r).textContent, NOT_READY, mode);
      assert.equal(pasteIntents(r).length, 0, "no image intent");
      assert.equal(inputEl(r).value, "kept draft");
    }
  });

  it("a pending getAsString URI callback after recovery neither emits nor strips", async () => {
    const r = ready();
    const el = inputEl(r);
    el.value = "file:///home/u/pics/cat.png";
    let deliver: ((s: string) => void) | undefined;
    paste(r, {
      items: [{
        kind: "string", type: "text/uri-list",
        getAsString: (cb: (s: string) => void) => { deliver = cb; },
      }],
    });
    assert.ok(deliver, "string callback is pending");
    r.receive({ ...RECOVERY });
    deliver!("file:///home/u/pics/cat.png");
    await flushTurns();
    assertInert(r, "file:///home/u/pics/cat.png");
  });

  it("a pending getAsString HTML callback after recovery emits no image or note (success and oversize)", async () => {
    for (const markup of [HTML_URI, `<img src="data:image/png;base64,${"A".repeat(12 * 1024 * 1024)}">`]) {
      const r = ready();
      let deliver: ((s: string) => void) | undefined;
      paste(r, {
        items: [{
          kind: "string", type: "text/html",
          getAsString: (cb: (s: string) => void) => { deliver = cb; },
        }],
      });
      assert.ok(deliver, "html callback is pending");
      r.receive({ ...RECOVERY });
      deliver!(markup);
      await flushTurns();
      assertInert(r);
    }
  });

  it("an attach file read started before recovery emits nothing on resolution and says so", async () => {
    const r = renderer(false);
    chat(r, { draft: "kept draft" });
    const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
    let resolveRead: ((b: ArrayBuffer) => void) | undefined;
    fi.files = [{
      name: "slow.png", size: 1024, type: "image/png",
      arrayBuffer: () => new Promise<ArrayBuffer>((res) => { resolveRead = res; }),
    }];
    fi.dispatch("change");
    assert.ok(resolveRead, "attach read is pending");
    r.receive({ ...RECOVERY });
    resolveRead!(new ArrayBuffer(8));
    await flushTurns();
    assert.equal(attachIntents(r).length, 0, "no attach intent after recovery");
    assert.equal(r.root.find((e) => e.dataset.role === "composer-file-note")!.textContent, NOT_READY);
  });

  it("the draft follows when a pasted file:// line leaves the box again", () => {
    const r = ready();
    const el = inputEl(r);
    // The browser inserts the line before the handler has read it.
    el.value = "look:\nfile:///home/u/pics/cat.png";
    el.dispatch("input");
    paste(r, { items: [{ kind: "string", type: "text/uri-list", getAsString: (cb: (s: string) => void) => cb("file:///home/u/pics/cat.png") }] });
    assert.equal(uriIntents(r).length, 1);
    assert.equal(el.value, "look:");
    assert.equal(r.sent.filter((m) => m.command === "chat/draft").at(-1)?.text, "look:");
  });

  it("a refused attach pick resets the file input and announces the refusal once", async () => {
    for (const mode of ["recovery", "overlay"] as const) {
      const r = renderer(false);
      chatWithRecovery(r);
      if (mode === "overlay") r.receiveFrame({ t: "load/overlay", chatId: "c", up: true, label: "loading history" });
      const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
      fi.value = "C:\\fakepath\\a.txt";
      fi.files = [{ name: "a.txt", size: 3, type: "text/plain", arrayBuffer: async () => new ArrayBuffer(3) }];
      fi.dispatch("change");
      await flushTurns();
      assert.equal(attachIntents(r).length, 0, `${mode}: no attach intent`);
      assert.equal(fi.value, "", `${mode}: the input resets so re-picking the same file re-fires change`);
      const fileNote = r.root.find((e) => e.dataset.role === "composer-file-note")!;
      assert.equal(fileNote.textContent, "Files were not attached because the composer is not ready.");
      assert.equal(fileNote.classList.contains("sr-only"), false, `${mode}: the refusal is visible`);
    }
  });

  it("a stale read after the composer is disposed never mutates that surface", async () => {
    const r = renderer(false);
    chat(r, { draft: "kept draft" });
    const oldNote = note(r);
    let resolveRead: ((b: ArrayBuffer) => void) | undefined;
    paste(r, {
      items: [{
        kind: "file", type: "image/png",
        getAsFile: () => ({ name: "slow.png", arrayBuffer: () => new Promise<ArrayBuffer>((res) => { resolveRead = res; }) }),
      }],
    });
    assert.ok(resolveRead, "read is pending");
    r.receiveFrame({ t: "view", view: "show-chat", chatId: "d", cwd: "/ws", bannerTitle: "demo-agent", availableCommands: null, sessionOptions: { source: "none" } });
    resolveRead!(new ArrayBuffer(8));
    await flushTurns();
    assert.equal(pasteIntents(r).length, 0, "no image intent");
    assert.equal(oldNote.textContent, "", "stale callback wrote no note");
  });

  it("clearing recovery allows a fresh paste and attach pick", async () => {
    const r = blocked();
    paste(r, {
      items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "shot.png", arrayBuffer: async () => IMAGE }) }],
    });
    await flushTurns();
    assertInert(r);

    r.receive({ ...RECOVERY, kind: "none" });
    paste(r, {
      items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "shot.png", arrayBuffer: async () => IMAGE }) }],
    });
    await flushTurns();
    assert.equal(pasteIntents(r).length, 1, "fresh paste emits after recovery clears");

    const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
    fi.files = [{ name: "a.txt", size: 3, type: "text/plain", arrayBuffer: async () => new ArrayBuffer(3) }];
    fi.dispatch("change");
    await flushTurns();
    assert.equal(attachIntents(r).length, 1, "fresh attach pick emits after recovery clears");
  });
});

// 38-02 (UXR-08): the recovery card states each action's continuity
// consequence between the message and the detail line, per kind.
describe("38-02: recovery consequence lines", () => {
  const RETRY = "Retry keeps the original session target.";
  const START_NEW = "Start new uses a fresh agent context; it does not restore this conversation.";
  const push = (kind: string, extra: Record<string, unknown> = {}) => ({
    t: "recovery", chatId: "c", kind, agentName: "demo-agent", agentDisplayName: "Demo Agent", cwd: "/ws", ...extra,
  });

  function card(r: ReturnType<typeof renderer>): FakeElement {
    const cards = r.root.querySelectorAll("[data-role=recovery-card]");
    assert.equal(cards.length, 1, "one recovery card");
    return cards[0]!;
  }
  function consequences(r: ReturnType<typeof renderer>): string[] {
    return r.root.querySelectorAll(".recovery-consequence").map((e) => e.textContent);
  }
  function order(r: ReturnType<typeof renderer>): string[] {
    return card(r).children.map((e) => e.className);
  }

  it("open-failed states both consequences, between the message and the detail", () => {
    const r = renderer(false);
    chat(r);
    r.receive(push("open-failed"));
    assert.deepEqual(consequences(r), [RETRY, START_NEW]);
    const classes = order(r);
    const msg = classes.indexOf("msg");
    const block = classes.indexOf("recovery-consequences");
    const detail = classes.indexOf("detail");
    assert.ok(msg < block && block < detail, "msg → consequences → detail");
    assert.deepEqual(
      card(r).querySelectorAll("button").map((e) => e.textContent),
      ["Retry opening this session", "Start a new session"],
    );
  });

  it("unsupported and gone state only the start-new consequence", () => {
    for (const kind of ["unsupported", "gone"] as const) {
      const r = renderer(false);
      chat(r);
      r.receive(push(kind));
      assert.deepEqual(consequences(r), [START_NEW], `${kind}: start-new only`);
      assert.equal(card(r).querySelectorAll("button").length, 1, `${kind}: actions unchanged`);
    }
  });

  it("the confirm-new-session card states no consequence block", () => {
    const r = renderer(false);
    chat(r);
    r.receive(push("open-failed", { confirmNewSession: true }));
    assert.equal(r.root.querySelectorAll(".recovery-consequences").length, 0);
    assert.deepEqual(
      card(r).querySelectorAll("button").map((e) => e.textContent),
      ["Start a new session", "Keep this chat"],
    );
  });
});
