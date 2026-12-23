// 06.2-24 Task 1 (U02 + R03/A06 composer/slash portion): the named mounted
// composer — stable accessible name, persistent keyboard help, disabled-send
// reason as text, send/stop semantics, and the slash child lifecycle — through
// the shared fakeDom harness running the compiled production renderer.

import assert from "node:assert/strict";
import { renderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";

const COMMANDS = [
  { name: "build", description: "Build it", inputHint: "target" },
  { name: "run", description: "Run the thing" },
];

function chat(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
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

function help(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return r.root.find((e) => e.id.startsWith("composer-help-"));
}

function reason(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return r.root.find((e) => e.id.startsWith("composer-reason-"));
}

describe("U02: named composer (06.2-24)", () => {
  it("groups Attach and Send/Stop in one action row, with Attach on the left", () => {
    const r = renderer(false);
    chat(r);
    const send = button(r);
    const attach = r.root.find((e) => e.dataset.role === "composer-attach");
    assert.ok(attach);
    assert.equal(attach.getAttribute("aria-label"), "Attach files");
    assert.equal(send.parentElement, attach.parentElement);
    assert.deepEqual(
      send.parentElement!.children.map((e) => e.dataset.role ?? e.id),
      // 17-03 (QUEUE-06): the pending-count chip sits between Attach and Send/Stop.
      ["composer-attach", "", "composer-btn"],
    );
  });

  it("has the stable accessible name 'Message' independent of placeholder, title and chat", () => {
    const r = renderer(false);
    chat(r);
    assert.equal(input(r).getAttribute("aria-label"), "Message");
    // Placeholder churn: banner rename, slash hint, chat switch.
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "Other", usage: null, availableCommands: [] } as never);
    assert.equal(input(r).getAttribute("aria-label"), "Message");
    const el = input(r);
    el.value = "/build ";
    el.dispatch("input"); // slash hint placeholder
    r.receive({ t: "view", view: "show-chat", chatId: "d", cwd: "/ws", bannerTitle: "", availableCommands: null } as never);
    assert.equal(input(r).getAttribute("aria-label"), "Message");
  });

  it("associates persistent keyboard help via aria-describedby with the exact copy", () => {
    const r = renderer(false);
    chat(r);
    const h = help(r);
    assert.ok(h, "help element is mounted");
    assert.equal(
      h.textContent,
      "Enter to send; Shift+Enter for a new line; While the agent works, Alt+Enter does the opposite of Enter: send now or queue. Type / for commands. Esc stops the running agent turn.",
    );
    const describedBy = input(r).getAttribute("aria-describedby");
    assert.ok(describedBy?.split(/\s+/).includes(h.id), `aria-describedby references the mounted help (got ${String(describedBy)})`);
  });

  it("keeps the disabled-send reason available as text while the button is disabled", () => {
    const r = renderer(false);
    chat(r);
    // Becoming-ready (D-07): session not ready, no crash item, no overlay.
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: false }); // becoming-ready, not busy
    assert.equal(button(r).disabled, true);
    const why = reason(r);
    assert.ok(why, "reason element present while disabled");
    assert.equal(why.textContent, "Waiting for the agent to become ready…");
    assert.ok(button(r).getAttribute("aria-describedby")?.split(/\s+/).includes(why.id),
      "button describes its disabled reason");
    // Established again → no stale reason text.
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: true });
    assert.equal(reason(r)?.textContent ?? "", "", "reason text clears when sending is enabled");
  });
});

// 38-01 (UXR-06): the Stop affordance names its Escape shortcut and drops the
// hint when the label is Send/Cancelling…; recovery keeps title precedence.
describe("38-01: Stop control hint and keyshortcut", () => {
  const turn = (phase: string, ready = true) => ({ t: "turn", chatId: "c", phase, ready });
  const RECOVERY = {
    t: "recovery", chatId: "c", kind: "gone", agentName: "demo-agent", agentDisplayName: "demo-agent", cwd: "/ws",
  } as const;

  it("a running turn carries the Stop title and aria-keyshortcuts; idle drops both", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("running"));
    assert.equal(button(r).getAttribute("title"), "Stop agent turn (Esc)");
    assert.equal(button(r).getAttribute("aria-keyshortcuts"), "Escape");
    r.receive(turn("idle"));
    assert.equal(button(r).getAttribute("title"), null);
    assert.equal(button(r).getAttribute("aria-keyshortcuts"), null);
  });

  it("recovery keeps the Context unavailable title and carries no keyshortcut", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("running"));
    r.receive(RECOVERY);
    assert.equal(button(r).getAttribute("title"), "Context unavailable");
    assert.equal(button(r).getAttribute("aria-keyshortcuts"), null);
  });

  it("the cancelling label carries neither attribute", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("cancelRequested"));
    assert.equal(button(r).getAttribute("title"), null);
    assert.equal(button(r).getAttribute("aria-keyshortcuts"), null);
  });
});

// 36-02 (UXR-01): the existing reason element is now a VISIBLE state line —
// same id, same polite live region, wrapped text, hidden when there is no
// reason. Every state is driven through host pushes only.
describe("36-02: composer-reason visible state line (UXR-01)", () => {
  const turn = (phase: string, ready = true) => ({ t: "turn", chatId: "c", phase, ready });
  const RECOVERY = {
    t: "recovery", chatId: "c", kind: "gone", agentName: "demo-agent", agentDisplayName: "demo-agent", cwd: "/ws",
  } as const;

  function shown(r: ReturnType<typeof renderer>): FakeElement {
    const el = reason(r);
    assert.ok(el, "#composer-reason is mounted");
    assert.equal(el.hasAttribute("hidden"), false, "state line is visible (no hidden attribute)");
    assert.equal(el.classList.contains("sr-only"), false, "state line is no longer screen-reader-only");
    return el;
  }

  function hidden(r: ReturnType<typeof renderer>): FakeElement {
    const el = reason(r);
    assert.ok(el, "#composer-reason is mounted");
    assert.equal(el.hasAttribute("hidden"), true, "no reason → hidden, never an empty visible box");
    assert.equal(el.textContent, "", "hidden state line carries no stale text");
    return el;
  }

  it("names needs-answer, cancelling, recovery and waiting-ready from text alone", () => {
    const cases: { phase: string; ready?: boolean; text: string; warn: boolean }[] = [
      { phase: "waiting", text: "Needs your answer above", warn: false },
      { phase: "cancelRequested", text: "Cancelling…", warn: false },
      { phase: "idle", ready: false, text: "Waiting for the agent to become ready…", warn: false },
    ];
    for (const c of cases) {
      const r = renderer(false);
      chat(r);
      r.receive(turn(c.phase, c.ready));
      const el = shown(r);
      assert.equal(textOf(el), c.text, `${c.phase}: locked visible copy`);
      assert.equal(el.classList.contains("warn"), c.warn, `${c.phase}: tone class`);
    }
    // A plain running turn keeps the line hidden: the chat head names it.
    const running = renderer(false);
    chat(running);
    running.receive(turn("running"));
    hidden(running);
    // Recovery renders the warning-toned string and still points at the card.
    const r = renderer(false);
    chat(r);
    r.receive(RECOVERY);
    const rec = shown(r);
    assert.equal(rec.textContent, "Context unavailable; choose recovery above");
    assert.equal(rec.classList.contains("warn"), true, "recovery is the warn tone");
    assert.equal(r.root.querySelectorAll("[data-role=recovery-card]").length, 1, "the card keeps the actions");
  });

  it("does not re-write the polite live region when the projected line is unchanged (36-WR-03)", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("waiting"));
    const el = shown(r);
    const desc = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "textContent")!;
    let writes = 0;
    Object.defineProperty(el, "textContent", {
      configurable: true,
      get: () => desc.get!.call(el) as string,
      set: (v: string) => { writes += 1; desc.set!.call(el, v); },
    });
    // Unrelated pushes recompute the same line.
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null, availableCommands: COMMANDS } as never);
    r.receive(turn("waiting"));
    assert.equal(writes, 0, "unchanged text is not re-assigned");
    assert.equal(textOf(el), "Needs your answer above");
    r.receive(turn("cancelRequested"));
    assert.equal(writes, 1, "a real state change still writes once");
    assert.equal(el.textContent, "Cancelling…");
  });

  it("recovery beats a pending cancel; the single polite live region stays linked to the button", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("cancelRequested"));
    assert.equal(shown(r).textContent, "Cancelling…");
    r.receive(RECOVERY);
    assert.equal(shown(r).textContent, "Context unavailable; choose recovery above", "recovery wins");

    const el = shown(r);
    assert.equal(el.getAttribute("aria-live"), "polite");
    assert.equal(el.getAttribute("role"), null, "no role=status on the state line");
    assert.equal(r.root.querySelectorAll(".composer-reason").length, 1, "one state line only");
    assert.ok(button(r).getAttribute("aria-describedby")?.split(/\s+/).includes(el.id),
      "Send/Stop still describes itself with the same node");
  });

  it("hides and empties when the reason clears, and leaves Send/Stop untouched", () => {
    const r = renderer(false);
    chat(r);
    hidden(r); // idle/ready

    // Running: no line; Stop is enabled and labelled exactly as before.
    r.receive(turn("running"));
    hidden(r);
    assert.equal(button(r).children[1].textContent, "Stop");
    assert.equal(button(r).disabled, false);
    // Cancelling: the line explains the disabled button.
    r.receive(turn("cancelRequested"));
    assert.equal(shown(r).textContent, "Cancelling…");
    assert.equal(button(r).children[1].textContent, "Cancelling…");
    assert.equal(button(r).disabled, true);
    // Back to idle/ready: no stale line, Send returns.
    r.receive(turn("idle"));
    hidden(r);
    assert.equal(button(r).children[1].textContent, "Send");
    assert.equal(button(r).disabled, false);
    assert.equal(reason(r)!.classList.contains("warn"), false, "warn tone clears with the reason");
  });
});

describe("U02: send semantics through the mounted composer", () => {
  it("Enter sends exactly once; Shift+Enter never sends", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "hello";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1, "one send per Enter");
    assert.equal(sends[0].text, "hello");
    assert.equal(sends[0].chatId, "c");
    el.value = "two";
    el.dispatch("input");
    const prevented = el.dispatch("keydown", { key: "Enter", shiftKey: true });
    assert.equal(prevented, false, "Shift+Enter keeps the default newline behavior");
    assert.equal(r.sent.filter((m) => m.command === "chat/send").length, 1, "Shift+Enter sends nothing");
  });

  it("an IME-composing Enter neither sends nor prevents default; a plain Enter still sends", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "にほんご";
    el.dispatch("input");
    const before = r.sent.length;
    const prevented = el.dispatch("keydown", { key: "Enter", isComposing: true });
    assert.equal(prevented, false, "composing Enter keeps the IME default");
    assert.equal(r.sent.slice(before).filter((m) => m.command === "chat/send").length, 0, "no send while composing");
    assert.equal(el.value, "にほんご", "draft stays in the input");
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1, "plain Enter sends once");
    assert.equal(sends[0]!.text, "にほんご");
  });

  it("an active turn keeps the input editable; Enter sends (host queues); the button becomes Stop", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    assert.equal(input(r).disabled, false, "input stays editable mid-turn");
    assert.equal(button(r).children[1].textContent, "Stop");
    const el = input(r);
    el.value = "meanwhile";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    // 17-01: Enter during a busy turn emits chat/send unchanged — the panel
    // routes it into the host queue; the input cleared at the same boundary.
    assert.ok(r.sent.some((m) => m.command === "chat/send" && m.text === "meanwhile"),
      "Enter during a busy turn still sends (host-side queueing)");
    assert.ok(r.sent.some((m) => m.command === "chat/draft" && m.text === ""));
    assert.equal(el.value, "", "input cleared at the accepted-send boundary");
    button(r).dispatch("click");
    assert.ok(r.sent.some((m) => m.command === "chat/cancel-turn" && m.chatId === "c"));
  });

  it("Send click clears the input only on an accepted send (draft survives a blocked one)", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "blocked";
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    button(r).dispatch("click"); // Stop while running — text untouched
    assert.equal(el.value, "blocked");
  });
});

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
    r.receive({
      t: "chat-attachments",
      chatId: "c",
      supported: true,
      attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
    } as never);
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
  const attachIntents = (r: ReturnType<typeof renderer>) =>
    r.sent.filter((m) => m.command === "chat/attach-client-file");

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
  function ready(): ReturnType<typeof renderer> {
    const r = renderer(false);
    chat(r, { draft: "kept draft" });
    r.receive({
      t: "chat-attachments", chatId: "c", supported: true,
      attachments: [{ id: "att-1", name: "keep.txt", size: 4 }],
    } as never);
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
    await flush();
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
      await flush();
      assertInert(r, "file:///home/u/pics/cat.png");
    }
  });

  it("arrayBuffer fulfillment and rejection after recovery cause no emission or note", async () => {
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
      await flush();
      assertInert(r);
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
    await flush();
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
      await flush();
      assertInert(r);
    }
  });

  it("an attach file read started before recovery emits nothing on resolution", async () => {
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
    await flush();
    assert.equal(attachIntents(r).length, 0, "no attach intent after recovery");
    assert.equal(r.root.find((e) => e.dataset.role === "composer-file-note")!.textContent, "");
  });

  it("a blocked attach pick emits no intent and no oversize note", async () => {
    const r = blocked();
    const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
    fi.files = [{ name: "big.bin", size: 2 * 1024 * 1024 + 1, type: "application/octet-stream", arrayBuffer: async () => new ArrayBuffer(4) }];
    fi.dispatch("change");
    await flush();
    assert.equal(attachIntents(r).length, 0);
    assert.equal(
      r.root.find((e) => e.dataset.role === "composer-file-note")!.textContent,
      "Files were not attached because the composer is not ready.",
    );
  });

  it("a refused attach pick resets the file input and announces the refusal once", async () => {
    for (const mode of ["recovery", "overlay"] as const) {
      const r = renderer(false);
      chatWithRecovery(r);
      if (mode === "overlay") r.receive({ t: "load/overlay", chatId: "c", up: true, label: "loading history" } as never);
      const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
      fi.value = "C:\\fakepath\\a.txt";
      fi.files = [{ name: "a.txt", size: 3, type: "text/plain", arrayBuffer: async () => new ArrayBuffer(3) }];
      fi.dispatch("change");
      await flush();
      assert.equal(attachIntents(r).length, 0, `${mode}: no attach intent`);
      assert.equal(fi.value, "", `${mode}: the input resets so re-picking the same file re-fires change`);
      const fileNote = r.root.find((e) => e.dataset.role === "composer-file-note")!;
      assert.equal(fileNote.textContent, "Files were not attached because the composer is not ready.");
      assert.equal(fileNote.classList.contains("sr-only"), false, `${mode}: the refusal is visible`);
    }
  });

  it("a stale read after the composer is disposed or replaced never mutates that surface", async () => {
    for (const transition of ["dispose", "owner"] as const) {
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
      if (transition === "dispose") {
        r.receive({ t: "view", view: "show-chat", chatId: "d", cwd: "/ws", bannerTitle: "demo-agent", availableCommands: null, sessionOptions: { source: "none" } } as never);
      } else {
        r.receive({ t: "replacement/catalog", liveChatId: "c", catalog: [] } as never);
      }
      resolveRead!(new ArrayBuffer(8));
      await flush();
      assert.equal(pasteIntents(r).length, 0, `${transition}: no image intent`);
      assert.equal(oldNote.textContent, "", `${transition}: stale callback wrote no note`);
    }
  });

  it("clearing recovery allows a fresh paste and attach pick", async () => {
    const r = blocked();
    paste(r, {
      items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "shot.png", arrayBuffer: async () => IMAGE }) }],
    });
    await flush();
    assertInert(r);

    r.receive({ ...RECOVERY, kind: "none" });
    paste(r, {
      items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "shot.png", arrayBuffer: async () => IMAGE }) }],
    });
    await flush();
    assert.equal(pasteIntents(r).length, 1, "fresh paste emits after recovery clears");

    const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
    fi.files = [{ name: "a.txt", size: 3, type: "text/plain", arrayBuffer: async () => new ArrayBuffer(3) }];
    fi.dispatch("change");
    await flush();
    assert.equal(attachIntents(r).length, 1, "fresh attach pick emits after recovery clears");
  });
});

describe("R03: slash child of the mounted composer", () => {
  it("advertised: popup parentage and completion stay composer-adjacent", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "/b";
    el.dispatch("input");
    const popup = r.root.find((e) => e.dataset.role === "slash-popup");
    assert.ok(popup, "popup opens");
    assert.equal(popup.parent?.dataset.role, "bottom");
    el.dispatch("keydown", { key: "Enter" });
    assert.equal(el.value, "/build ");
    assert.equal(popup.parent, undefined, "completion closes the popup");
  });

  it("empty: restored '/' draft shows the hint, never a popup on load", () => {
    const r = renderer(false);
    chat(r, { availableCommands: [], draft: "/" });
    assert.equal(r.root.find((e) => e.dataset.role === "slash-popup"), undefined);
    const hintEl = r.root.find((e) => e.dataset.role === "slash-empty-hint");
    assert.ok(hintEl, "empty-state hint visible");
    assert.equal(hintEl.parent?.dataset.role, "bottom");
  });

  it("no-match: popup stays open with the empty row and Escape returns to the message", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "/zzz";
    el.dispatch("input");
    const popup = r.root.find((e) => e.dataset.role === "slash-popup");
    assert.ok(popup, "no-match keeps the popup");
    assert.equal(popup.querySelector(".slash-empty")?.textContent, "No matching commands");
    const consumed = el.dispatch("keydown", { key: "Escape" });
    assert.equal(consumed, true);
    assert.equal(r.root.find((e) => e.dataset.role === "slash-popup"), undefined);
    assert.equal(r.sent.some((m) => m.command === "chat/cancel-turn"), false);
  });

  it("live replacement: a session-meta command list re-evaluates the open popup", () => {
    const r = renderer(false);
    chat(r);
    const el = input(r);
    el.value = "/b";
    el.dispatch("input");
    assert.ok(r.root.find((e) => e.dataset.role === "slash-popup"));
    r.receive({ t: "session-meta", chatId: "c", bannerTitle: "demo-agent", usage: null, availableCommands: [] } as never);
    assert.equal(r.root.find((e) => e.dataset.role === "slash-popup"), undefined, "popup closes when the list empties");
    assert.ok(r.root.find((e) => e.dataset.role === "slash-empty-hint"), "hint takes over for an affirmative empty list");
  });
});

// 09-05 (D9-10): Attach drives a hidden <input type=file multiple> — the
// webview runs locally even for remote workspaces, so this opens the LOCAL OS
// picker in both local and remote. Bytes are read client-side and handed to
// the host once; the renderer never keeps them.
describe("09-05: Attach → hidden local file input (D9-10)", () => {
  const toBuf = (s: string): ArrayBuffer => {
    const b = Buffer.from(s, "utf8");
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  };
  const fakeFile = (name: string, text: string, type?: string): {
    name: string; size: number; type?: string; arrayBuffer(): Promise<ArrayBuffer>;
  } => ({
    name,
    size: Buffer.from(text, "utf8").length,
    ...(type !== undefined ? { type } : {}),
    arrayBuffer: async () => toBuf(text),
  });
  const settle = () => new Promise<void>((res) => setImmediate(res));

  function fileInput(r: ReturnType<typeof renderer>): FakeElement {
    const el = r.root.find((e) => e.dataset.role === "composer-file-input");
    assert.ok(el, "hidden file input mounted");
    return el!;
  }
  function attach(r: ReturnType<typeof renderer>): FakeElement | undefined {
    return r.root.find((e) => e.dataset.role === "composer-attach");
  }

  it("mounts a hidden multiple file input; Attach clicks it and never emits chat/attach", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "chat-attachments", chatId: "c", supported: true, attachments: [] } as never);
    const fi = fileInput(r);
    assert.equal(fi.tag, "input");
    assert.equal(fi.getAttribute("type"), "file");
    assert.ok(fi.hasAttribute("multiple"));
    assert.equal(fi.style.display, "none", "hidden from layout");
    let clicks = 0;
    fi.addEventListener("click", () => { clicks += 1; });
    attach(r)!.click();
    assert.equal(clicks, 1, "Attach drives the file input's native picker");
    assert.equal(r.sent.filter((m) => m.command === "chat/attach").length, 0, "no host dialog intent (D9-10)");
  });

  it("change with two files emits one chat/attach-client-file per file and clears the value", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    fi.files = [fakeFile("a.txt", "alpha", "text/plain"), fakeFile("b.md", "beta")];
    fi.dispatch("change");
    await settle();
    const intents = r.sent.filter((m) => m.command === "chat/attach-client-file");
    assert.equal(intents.length, 2, "one intent per accepted file");
    assert.equal(intents[0].name, "a.txt");
    assert.equal(intents[0].mimeType, "text/plain");
    assert.equal(intents[0].bytesBase64, Buffer.from("alpha", "utf8").toString("base64"));
    assert.equal(intents[1].name, "b.md");
    assert.ok(!("mimeType" in intents[1]), "no declared mime, no field");
    assert.equal(fi.value, "", "value cleared so re-picking the same file re-fires change");
    fi.files = [fakeFile("a.txt", "alpha")];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 3);
  });

  it("a non-image file over 2 MiB is not sent and sets a VISIBLE per-kind note (never sr-only); a send retires it", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    fi.files = [fakeFile("big.bin", "x", "application/octet-stream")];
    (fi.files[0] as { size: number }).size = 2 * 1024 * 1024 + 1;
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 0);
    const note = r.root.find((e) => e.dataset.role === "composer-file-note");
    assert.ok(note, "file note mounted");
    assert.match(note!.textContent, /big\.bin is larger than 2 MB and was not added\./);
    assert.equal(note!.classList.contains("sr-only"), false, "the note is VISIBLE, never sr-only (UI-SPEC rows 119/137/183)");
    assert.ok(note!.classList.contains("composer-file-note"));
    assert.equal(note!.getAttribute("aria-live"), "polite");
    // An accepted file retires the rejection note.
    fi.files = [fakeFile("ok.txt", "fine")];
    fi.dispatch("change");
    await settle();
    assert.equal(note!.textContent, "");
    // An accepted send retires it too (existing rule, composer.ts send path).
    fi.files = [fakeFile("big.bin", "x", "application/octet-stream")];
    (fi.files[0] as { size: number }).size = 2 * 1024 * 1024 + 1;
    fi.dispatch("change");
    await settle();
    assert.notEqual(note!.textContent, "");
    const inp = input(r);
    inp.value = "hello";
    inp.dispatch("keydown", { key: "Enter" });
    assert.equal(r.sent.filter((m) => m.command === "chat/send").length, 1);
    assert.equal(note!.textContent, "", "accepted send clears the file rejection note");
  });

  it("an image file over 8 MiB rejects with the per-kind 8 MB copy; exactly 8 MiB passes the renderer gate", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    const eightMiB = Buffer.alloc(8 * 1024 * 1024, 0x61);
    fi.files = [{
      name: "huge.png",
      size: 8 * 1024 * 1024 + 1,
      type: "image/png",
      arrayBuffer: async () => eightMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 0, "oversized pick never reaches the host");
    const note = r.root.find((e) => e.dataset.role === "composer-file-note")!;
    assert.ok(note);
    assert.equal(note.textContent, "huge.png is larger than 8 MB and was not added.");
    assert.equal(note.classList.contains("sr-only"), false, "visible, not clipped");
    assert.equal(note.getAttribute("aria-live"), "polite");

    // Exactly 8 MiB image: boundary parity with the host gate — fires once.
    fi.files = [{
      name: "at.png",
      size: 8 * 1024 * 1024,
      type: "image/png",
      arrayBuffer: async () => eightMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1, "8 MiB image passes the renderer gate");
    assert.equal(note.textContent, "");
  });

  it("a non-image file of exactly 2 MiB passes the renderer gate (boundary parity)", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    const twoMiB = Buffer.alloc(2 * 1024 * 1024, 0x61);
    fi.files = [{
      name: "at.bin",
      size: 2 * 1024 * 1024,
      type: "application/octet-stream",
      arrayBuffer: async () => twoMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1);
  });

  it("an unreadable file shows a named refusal note, still attaches the rest of the drop and leaves no unhandled rejection", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      fi.files = [
        {
          name: "locked.txt",
          size: 4,
          type: "text/plain",
          arrayBuffer: () => Promise.reject(new Error("EACCES: permission denied")),
        },
        fakeFile("ok.txt", "fine"),
      ];
      fi.dispatch("change");
      await settle();
      await settle();
      const intents = r.sent.filter((m) => m.command === "chat/attach-client-file");
      assert.equal(intents.length, 1, "the readable file of the drop still attaches");
      assert.equal(intents[0].name, "ok.txt");
      const note = r.root.find((e) => e.dataset.role === "composer-file-note")!;
      assert.ok(note);
      assert.equal(note.textContent, "locked.txt could not be read and was not added.");
      assert.equal(note.classList.contains("sr-only"), false, "the note is VISIBLE");
      assert.deepEqual(unhandled, [], "no unhandled rejection");
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("WR-001: an empty-type .png within the 8 MiB image cap keys on the extension and passes the pre-gate", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    const threeMiB = Buffer.alloc(3 * 1024 * 1024, 0x61);
    // Browsers frequently return File.type === "" for valid image picks —
    // the host resolves the kind from the extension and would accept this.
    fi.files = [{
      name: "photo.png",
      size: 3 * 1024 * 1024,
      type: "",
      arrayBuffer: async () => threeMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1,
      "empty-type image under 8 MiB is not blocked by the 2 MiB non-image cap");
    // But a non-sniffable extension still rides the 2 MiB cap (host parity).
    fi.files = [{
      name: "big.svg",
      size: 3 * 1024 * 1024,
      type: "",
      arrayBuffer: async () => threeMiB.buffer.slice(0) as ArrayBuffer,
    }];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1,
      "svg (host treats as plain file) stays under the 2 MiB cap");
    assert.match(r.root.find((e) => e.dataset.role === "composer-file-note")!.textContent!, /big\.svg is larger than 2 MB/);
  });

  it("crashed gates hold mid-turn; a busy turn no longer blocks file picks (17-02 QUEUE-02)", async () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const fi = fileInput(r);
    fi.files = [fakeFile("a.txt", "alpha")];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1,
      "a chosen file during a running turn is accepted — chips ride the next queued item");
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: false });
    fi.files = [fakeFile("b.txt", "beta")];
    fi.dispatch("change");
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 1,
      "crashed/not-ready still gates the file channel");
  });

  it("WR-003: a load overlay rising while arrayBuffer is pending suppresses the pending attach intent", async () => {
    const r = renderer(false);
    chat(r);
    const fi = fileInput(r);
    let resolveRead: ((b: ArrayBuffer) => void) | undefined;
    fi.files = [{
      name: "slow.png",
      size: 1024,
      type: "image/png",
      arrayBuffer: () => new Promise<ArrayBuffer>((res) => { resolveRead = res; }),
    }];
    fi.dispatch("change");
    assert.ok(resolveRead, "read is pending");
    r.receive({ t: "load/overlay", chatId: "c", up: true, label: "loading history" } as never);
    resolveRead!(new ArrayBuffer(8));
    await settle();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-client-file").length, 0,
      "no divergent input channel while a replacement overlay owns the composer");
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

  it("restore-failed states only the retry consequence", () => {
    const r = renderer(false);
    chat(r);
    r.receive(push("restore-failed"));
    assert.deepEqual(consequences(r), [RETRY]);
    assert.equal(card(r).querySelectorAll("button").length, 2, "actions unchanged");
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

describe("round 3: composer reason link (item 6)", () => {
  const turn = (phase: string, ready = true) => ({ t: "turn", chatId: "c", phase, ready });
  const permission = {
    kind: "permission",
    interactionId: "p1",
    title: "Edit file",
    toolKind: "edit",
    rawInput: "{}",
    locations: [],
    options: [
      { optionId: "allow", name: "Allow once", kind: "allow_once" },
      { optionId: "reject", name: "Reject", kind: "reject" },
    ],
  };

  it("needs-answer is a button that scrolls the open card into view and focuses its first control", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "interactions", chatId: "c", interactions: [permission], settled: [], autoApprove: false });
    r.receive(turn("waiting"));
    const el = reason(r)!;
    assert.equal(el.hasAttribute("hidden"), false);
    const link = el.find((e) => e.tag === "button" && e.className.includes("composer-reason-link"));
    assert.ok(link, "the needs-answer line renders a button");
    assert.equal(textOf(link!), "Needs your answer above");
    const card = r.root.find((e) => e.classList.contains("permission-card"));
    assert.ok(card, "the pending permission card is mounted");
    const first = card!.find((e) => e.tag === "button" && e.textContent === "Allow once");
    assert.ok(first, "the card's first button exists");
    link!.click();
    assert.equal(r.document.activeElement, first, "activating the line focuses the card's first button");
    assert.ok(card!.scrollCalls.length >= 1, "the card is scrolled into view");
  });

  it("other reasons keep the plain text line", () => {
    const r = renderer(false);
    chat(r);
    r.receive(turn("cancelRequested"));
    const el = reason(r)!;
    assert.equal(textOf(el), "Cancelling…");
    assert.equal(el.find((e) => e.tag === "button"), undefined, "only needs-answer is a control");
  });
});
