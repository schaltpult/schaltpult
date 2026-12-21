// 17-01 Task 1 (QUEUE-02 send-path slice): the composer's accepted-send
// boundary during a BUSY host turn — Enter still clears the input at the same
// boundary and emits chat/send (the HOST decides queue-vs-send); the
// crashed/not-ready gates still block. fakeDom harness, composer.test analog.

import assert from "node:assert/strict";
import { renderer, serializeTree, textOf, type Element as FakeElement } from "./support/fakeDom.js";

function chat(r: ReturnType<typeof renderer>, extra: Record<string, unknown> = {}): void {
  r.receive({
    t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent",
    sessionOptions: { source: "none" }, ...extra,
  });
}

function input(r: ReturnType<typeof renderer>): FakeElement {
  const el = r.root.find((e) => e.dataset.role === "composer-input");
  assert.ok(el, "composer input mounted");
  return el!;
}

describe("composer queue send gate (17-01)", () => {
  it("Enter during a running turn clears the input at the accepted-send boundary and emits chat/send", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const el = input(r);
    el.value = "queued while running";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    const sends = r.sent.filter((m) => m.command === "chat/send");
    assert.equal(sends.length, 1, "Enter during a busy turn still sends (host routes to the queue)");
    assert.equal(sends[0].text, "queued while running");
    assert.equal(el.value, "", "input cleared at the accepted-send boundary");
    assert.ok(r.sent.some((m) => m.command === "chat/draft" && m.text === ""),
      "draft resets to empty at the same boundary");
  });

  it("Enter during waiting and cancelRequested turns also sends", () => {
    const r = renderer(false);
    chat(r);
    for (const phase of ["waiting", "cancelRequested"] as const) {
      r.receive({ t: "turn", chatId: "c", phase, ready: true });
      const el = input(r);
      el.value = `note-${phase}`;
      el.dispatch("input");
      el.dispatch("keydown", { key: "Enter" });
      assert.ok(r.sent.some((m) => m.command === "chat/send" && m.text === `note-${phase}`),
        `${phase} accepts Enter (flush is still settle-gated host-side)`);
      assert.equal(el.value, "");
    }
  });

  it("crashed/not-ready gates still block: no send, input intact", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: false });
    const el = input(r);
    el.value = "held";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    assert.equal(r.sent.some((m) => m.command === "chat/send"), false,
      "crashed/not-ready (ready:false) never sends — queueing replaces only the busy-turn gate");
    assert.equal(el.value, "held", "draft survives a blocked send");
  });

  it("t:'queued-prompts' pushes are accepted without breaking the composer", () => {
    const r = renderer(false);
    chat(r);
    r.receive({
      t: "queued-prompts", chatId: "c", count: 2,
      items: [
        { id: "q-1", preview: "first queued", truncated: false, attachments: 0 },
        { id: "q-2", preview: "second", truncated: false, attachments: 3 },
      ],
    } as never);
    const el = input(r);
    assert.ok(el, "composer still mounted after a queue push");
    el.value = "still typing";
    el.dispatch("input");
    assert.ok(r.sent.some((m) => m.command === "chat/draft" && m.text === "still typing"));
  });
});

// 17-03 Task 1 (QUEUE-06): the composer queue surfaces — pending-count chip,
// \[data-role='queue-preview'\] strip, and the sr-only live region — all render purely from
// the pushed t:"queued-prompts" state (UI-SPEC §1-3 + Copywriting Contract).
describe("composer queue surfaces (17-03 QUEUE-06)", () => {
  type QueuedItem = {
    id: string;
    preview: string;
    truncated: boolean;
    attachments: number;
    state?: "delivering" | "sent";
    cancelable?: true;
  };

  function push(
    r: ReturnType<typeof renderer>,
    items: QueuedItem[],
    lastDelta?: "enqueued" | "delivered" | "removed" | "cleared",
  ): void {
    r.receive({ t: "queued-prompts", chatId: "c", count: items.filter((item) => item.state === undefined).length, items, ...(lastDelta !== undefined ? { lastDelta } : {}) } as never);
  }

  function chip(r: ReturnType<typeof renderer>): FakeElement | undefined {
    return r.root.find((e) => e.classList.contains("composer-pending-chip"));
  }

  function strip(r: ReturnType<typeof renderer>): FakeElement | undefined {
    return r.root.find((e) => e.dataset.role === "queue-preview");
  }

  function liveRegion(r: ReturnType<typeof renderer>): FakeElement | undefined {
    return r.root.find((e) => e.dataset.role === "queue-live");
  }

  it("count 0 hides the chip and strip — never '0 queued', no empty-state copy", () => {
    const r = renderer(false);
    chat(r);
    push(r, []);
    assert.ok(chip(r), "chip element mounted (identity stable)");
    assert.equal(chip(r)!.hasAttribute("hidden"), true, "chip hidden at 0");
    assert.ok(strip(r), "strip element mounted (identity stable)");
    assert.equal(strip(r)!.hasAttribute("hidden"), true, "strip hidden at 0");
    const composer = r.root.find((e) => e.classList.contains("composer"))!;
    assert.ok(!serializeTree(composer).includes("0 queued"), "no '0 queued' copy ever");
  });

  it("1 queued: singular '1 queued' chip with aria-label, strip first child of .composer", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "q-1", preview: "hello queued", truncated: false, attachments: 0 }]);
    const c = chip(r)!;
    assert.equal(c.textContent, "1 queued");
    assert.equal(c.getAttribute("aria-label"), "1 message queued");
    assert.equal(c.hasAttribute("hidden"), false);
    const s = strip(r)!;
    assert.equal(s.hasAttribute("hidden"), false);
    const composer = r.root.find((e) => e.classList.contains("composer"))!;
    assert.equal(composer.children[0]!.dataset.role, "queue-preview", "strip is the FIRST child of .composer (UI-SPEC §2)");
    const row = s.find((e) => e.classList.contains("queue-item"))!;
    assert.ok(row, "one row mounted");
    assert.ok(textOf(row).includes("hello queued"));
    assert.ok(textOf(s).includes("Queued"), "strip heading");
    assert.ok(textOf(s).includes("Clear all"), "Clear all affordance");
  });

  it("3 queued: plural chip, every row listed in order, attachment suffix only when > 0", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "q-1", preview: "first", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: false, attachments: 2 },
      { id: "q-3", preview: "third", truncated: false, attachments: 0 },
    ]);
    assert.equal(chip(r)!.textContent, "3 queued");
    assert.equal(chip(r)!.getAttribute("aria-label"), "3 messages queued");
    const rows = strip(r)!.children.filter((e) => e.classList.contains("queue-item"));
    assert.equal(rows.length, 3, "unbounded strip lists every item");
    assert.ok(textOf(rows[0]!).includes("first"));
    assert.ok(textOf(rows[1]!).includes("+2 file(s)"), "attachment count suffix");
    assert.ok(!textOf(rows[0]!).includes("file(s)"), "no suffix on an attachment-less item");
  });

  it("preview is the host-bounded single-line ellipsis text — full text never rendered", () => {
    const r = renderer(false);
    chat(r);
    const long = "y".repeat(280) + "NEVERTOBERENDERED";
    push(r, [{ id: "q-1", preview: long.slice(0, 80), truncated: false, attachments: 0 }]);
    const text = strip(r)!.find((e) => e.classList.contains("queue-text"))!;
    assert.ok(text, "preview text element carries the ellipsis class");
    assert.equal(text.textContent.length, 80);
    assert.ok(!textOf(strip(r)!).includes("NEVERTOBERENDERED"));
  });

  it("remove × emits chat/queue-remove with the pushed id and indexed aria-label", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "q-1", preview: "first", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: false, attachments: 0 },
    ]);
    const rows = strip(r)!.children.filter((e) => e.classList.contains("queue-item"));
    const remove = rows[1]!.find((e) => e.classList.contains("queue-remove"))!;
    assert.ok(remove, "per-item remove button");
    assert.equal(remove.getAttribute("aria-label"), "Remove queued message 2 of 2");
    remove.click();
    const sent = r.sent.filter((m) => m.command === "chat/queue-remove");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, "q-2");
    assert.equal(sent[0].chatId, "c");
  });

  it("a cancelable sent row offers Cancel and emits chat/queue-remove for its id", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "q-1", preview: "first", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: false, attachments: 0, state: "sent", cancelable: true },
    ]);
    const rows = strip(r)!.children.filter((e) => e.classList.contains("queue-item"));
    const cancel = rows[1]!.find((e) => e.classList.contains("queue-remove"))!;
    assert.ok(cancel, "the sent row carries the advertised cancel control");
    assert.equal(cancel.getAttribute("aria-label"), "Cancel sent message 2");
    cancel.click();
    const sent = r.sent.filter((m) => m.command === "chat/queue-remove");
    assert.equal(sent.length, 1);
    assert.equal(sent[0].id, "q-2");
    assert.equal(sent[0].chatId, "c");
  });

  it("a sent-only push keeps the handoff row visible but hides the chip and Clear all", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "q-1", preview: "steering", truncated: false, attachments: 1, state: "sent" }], "delivered");

    const s = strip(r)!;
    assert.equal(s.hasAttribute("hidden"), false, "the sent row stays visible");
    assert.ok(textOf(s).includes("Sent, waiting for the agent"));
    assert.equal(chip(r)!.hasAttribute("hidden"), true, "a sent row is not a waiting item");
    assert.equal(s.find((e) => e.classList.contains("queue-clear")), undefined,
      "nothing waiting, so no inert Clear all");
  });

  it("Clear all emits chat/queue-clear", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "q-1", preview: "only", truncated: false, attachments: 0 }]);
    const clear = strip(r)!.find((e) => e.classList.contains("queue-clear"))!;
    assert.ok(clear, "clear affordance mounted");
    clear.click();
    assert.ok(r.sent.some((m) => m.command === "chat/queue-clear" && m.chatId === "c"));
  });

  it("live region announces the three Copywriting strings from snapshot deltas", () => {
    const r = renderer(false);
    chat(r);
    const live = liveRegion(r)!;
    assert.ok(live, "queue live region mounted");
    assert.equal(live.getAttribute("aria-live"), "polite");
    push(r, [
      { id: "q-1", preview: "first", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: false, attachments: 0 },
    ]);
    assert.equal(live.textContent, "Queued message 2.");
    // head delivered (item 2 is now the head): delivery announcement
    push(r, [{ id: "q-2", preview: "second", truncated: false, attachments: 0 }]);
    assert.equal(live.textContent, "Sent queued message.");
    // an explicit removal (non-head item gone): removal announcement
    push(r, [
      { id: "q-1", preview: "first", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: false, attachments: 0 },
    ]);
    push(r, [{ id: "q-1", preview: "first", truncated: false, attachments: 0 }]);
    assert.equal(live.textContent, "Removed queued message. 1 queued.");
  });

  it("live region: 1→0 DELIVERY announces 'Sent queued message.' — the host lastDelta, not a delta heuristic (17-REVIEW HI-01)", () => {
    const r = renderer(false);
    chat(r);
    const live = liveRegion(r)!;
    // the most common single-item case: queue one, it delivers (1→0)
    push(r, [{ id: "q-1", preview: "only", truncated: false, attachments: 0 }]);
    push(r, [], "delivered");
    assert.equal(live.textContent, "Sent queued message.",
      "delivery of the LAST item is a send announcement, never 'Removed queued message. 0 queued.'");
    // a true removal of the last item still reads as a removal
    push(r, [{ id: "q-2", preview: "again", truncated: false, attachments: 0 }]);
    push(r, [], "removed");
    assert.equal(live.textContent, "Removed queued message. 0 queued.");
    // clear uses the shared cleared-count copy
    push(r, [{ id: "q-3", preview: "third", truncated: false, attachments: 0 }]);
    push(r, [], "cleared");
    assert.equal(live.textContent, "Cleared 1 queued message.");
  });

  it("every row renders a quiet .queue-show disclosure with position, aria-expanded and a unique region id", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "q-1", preview: "first", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: true, attachments: 0, state: "sent", cancelable: true },
    ]);
    const rows = strip(r)!.children.filter((e) => e.classList.contains("queue-item"));
    assert.equal(rows.length, 2);
    const controls = rows.map((row) => row.find((e) => e.classList.contains("queue-show"))!);
    for (const [i, control] of controls.entries()) {
      assert.ok(control, `row ${i + 1} has a show control`);
      assert.equal((control as unknown as { type?: string }).type, "button");
      assert.equal(control.textContent, "Show full message");
      assert.equal(control.getAttribute("aria-expanded"), "false");
      assert.equal(control.getAttribute("aria-label"), `Show full message ${i + 1} of 2`);
      assert.ok(control.getAttribute("aria-controls"), "points at its expanded region");
    }
    assert.notEqual(controls[0]!.getAttribute("aria-controls"), controls[1]!.getAttribute("aria-controls"),
      "unique region id per row");
    assert.equal(strip(r)!.dataset.expanded, undefined, "collapsed strip carries no expanded marker");
  });

  it("an untruncated row expands locally from preview without emitting an intent", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "q-1", preview: "line one\nline two", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: false, attachments: 0 },
    ]);
    const stripEl = strip(r)!;
    const show = stripEl.children.filter((e) => e.classList.contains("queue-item"))[0]!
      .find((e) => e.classList.contains("queue-show"))!;
    show.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/queue-show").length, 0, "no host fetch for exact text");
    // Re-query the rebuilt strip.
    const strip2 = strip(r)!;
    assert.equal(strip2.dataset.expanded, "true");
    const full = strip2.children.find((e) => e.classList.contains("queue-full-text"))!;
    assert.ok(full, "expanded sibling region rendered");
    const row = strip2.children.find((e) => e.classList.contains("queue-item"))!;
    assert.notEqual(full.parent, row, "expanded region is a sibling, never wraps the row");
    assert.equal(row.find((e) => e.classList.contains("queue-text")), undefined,
      "the preview is omitted while the full text is the only copy");
    assert.equal(full.textContent, "line one\nline two", "exact full text preserved");
    assert.equal(full.getAttribute("role"), "region");
    assert.equal(full.getAttribute("aria-label"), "Full message for queued item 1 of 2");
    const show2 = strip2.children.find((e) => e.classList.contains("queue-item"))!
      .find((e) => e.classList.contains("queue-show"))!;
    assert.equal(show2.textContent, "Hide full message");
    assert.equal(show2.getAttribute("aria-expanded"), "true");
    assert.equal(show2.getAttribute("aria-controls"), full.id);
    assert.equal(r.document.activeElement, show2, "focus stays on the rebuilt disclosure");

    show2.click();
    const strip3 = strip(r)!;
    assert.equal(strip3.children.some((e) => e.classList.contains("queue-full-text")), false);
    assert.equal(strip3.dataset.expanded, undefined);
  });

  it("a truncated row requests chat/queue-show once, marks busy, and ignores repeat clicks", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "q-1", preview: "a".repeat(280), truncated: true, attachments: 0 }]);
    const show = strip(r)!.children.find((e) => e.classList.contains("queue-item"))!
      .find((e) => e.classList.contains("queue-show"))!;
    show.click();
    const intents = r.sent.filter((m) => m.command === "chat/queue-show");
    assert.equal(intents.length, 1);
    assert.deepEqual({ chatId: intents[0]!.chatId, id: intents[0]!.id }, { chatId: "c", id: "q-1" });
    const busy = strip(r)!.children.find((e) => e.classList.contains("queue-item"))!
      .find((e) => e.classList.contains("queue-show"))!;
    assert.equal(busy.getAttribute("aria-busy"), "true");
    assert.equal(busy.getAttribute("aria-disabled"), "true");
    assert.equal(busy.getAttribute("aria-expanded"), "false");
    busy.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/queue-show").length, 1, "repeat click is a no-op");
    assert.equal(strip(r)!.children.some((e) => e.classList.contains("queue-full-text")), false,
      "no local expansion for a truncated row");
  });

  it("a present answer renders the exact host text, and collapse clears the cache", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "q-1", preview: "a".repeat(280), truncated: true, attachments: 0 }]);
    strip(r)!.children.find((e) => e.classList.contains("queue-item"))!
      .find((e) => e.classList.contains("queue-show"))!.click();
    const fullText = `${"a".repeat(280)}${"z".repeat(500)}`;
    r.receive({ t: "queued-prompt-text", chatId: "c", id: "q-1", status: "present", text: fullText } as never);
    const stripEl = strip(r)!;
    const full = stripEl.children.find((e) => e.classList.contains("queue-full-text"))!;
    assert.equal(full.textContent, fullText);
    assert.equal(stripEl.dataset.expanded, "true");
    const show = stripEl.children.find((e) => e.classList.contains("queue-item"))!
      .find((e) => e.classList.contains("queue-show"))!;
    assert.equal(show.textContent, "Hide full message");
    assert.equal(r.document.activeElement, show, "focus follows to the row's disclosure");
    const expandedRow = stripEl.children.find((e) => e.classList.contains("queue-item"))!;
    assert.equal(expandedRow.find((e) => e.classList.contains("queue-text")), undefined,
      "the truncated preview is not shown beside the host full text");
    show.click();
    assert.equal(strip(r)!.children.some((e) => e.classList.contains("queue-full-text")), false);
    // After a collapse the cached text is dropped, so expanding again requests it.
    strip(r)!.children.find((e) => e.classList.contains("queue-item"))!
      .find((e) => e.classList.contains("queue-show"))!.click();
    assert.equal(r.sent.filter((m) => m.command === "chat/queue-show").length, 2);
  });

  it("an absent answer clears pending and leaves the row collapsed", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "q-1", preview: "a".repeat(280), truncated: true, attachments: 0 }]);
    const show = strip(r)!.children.find((e) => e.classList.contains("queue-item"))!
      .find((e) => e.classList.contains("queue-show"))!;
    show.focus();
    show.click();
    r.receive({ t: "queued-prompt-text", chatId: "c", id: "q-1", status: "absent" } as never);
    const show2 = strip(r)!.children.find((e) => e.classList.contains("queue-item"))!
      .find((e) => e.classList.contains("queue-show"))!;
    assert.equal(show2.getAttribute("aria-busy"), null);
    assert.equal(show2.getAttribute("aria-expanded"), "false");
    assert.equal(strip(r)!.children.some((e) => e.classList.contains("queue-full-text")), false);
    assert.equal(r.document.activeElement, input(r), "lost focus falls back to the composer input");
  });

  it("projection updates retain expansion while the id stays and clear it when the id disappears", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "q-1", preview: "first", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: false, attachments: 0 },
    ]);
    strip(r)!.children.filter((e) => e.classList.contains("queue-item"))[0]!
      .find((e) => e.classList.contains("queue-show"))!.click();
    assert.equal(strip(r)!.dataset.expanded, "true");
    // Re-push retaining q-1: expansion survives.
    push(r, [
      { id: "q-1", preview: "first", truncated: false, attachments: 0 },
      { id: "q-2", preview: "second", truncated: false, attachments: 0 },
      { id: "q-3", preview: "third", truncated: false, attachments: 0 },
    ]);
    assert.equal(strip(r)!.dataset.expanded, "true", "expansion retained while the item remains");
    assert.equal(strip(r)!.children.find((e) => e.classList.contains("queue-full-text"))!.textContent, "first");
    // Drop q-1: expansion and cached text clear.
    push(r, [
      { id: "q-2", preview: "second", truncated: false, attachments: 0 },
      { id: "q-3", preview: "third", truncated: false, attachments: 0 },
    ]);
    assert.equal(strip(r)!.dataset.expanded, undefined);
    assert.equal(strip(r)!.children.some((e) => e.classList.contains("queue-full-text")), false);
  });

  it("hidden chip carries no aria-label at count 0 (17-REVIEW ME-01)", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "q-1", preview: "x", truncated: false, attachments: 0 }]);
    assert.equal(chip(r)!.getAttribute("aria-label"), "1 message queued");
    push(r, [], "delivered");
    assert.equal(chip(r)!.hasAttribute("hidden"), true);
    assert.equal(chip(r)!.getAttribute("aria-label"), null,
      "the hidden element never carries a '0 messages queued' name (UI-SPEC §1)");
  });
});

// 17-02 Task 3 (QUEUE-02 full gate inversion): paste cascade, Attach, file
// chooser, and the slash popup stay fully usable while a turn runs — the
// busy-turn disjunct is gone from every input path; crashed/not-ready/
// overlay/owner gates and the Escape→stop floor / Send-stops-while-running
// behavior stay exactly as they were (UI-SPEC §5).
describe("composer busy-turn gate inversion (17-02 QUEUE-02)", () => {
  const flush = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };

  it("an image paste during a running turn still emits chat/attach-paste-image", async () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const el = input(r);
    const png = new Uint8Array([1, 2, 3]);
    el.dispatch("paste", {
      clipboardData: {
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => ({ name: "shot.png", arrayBuffer: async () => png }),
        }],
      },
    });
    await flush();
    const intents = r.sent.filter((m) => m.command === "chat/attach-paste-image");
    assert.equal(intents.length, 1, "paste cascade runs while the turn is busy (chip rides the next queued item)");
  });

  it("Attach is enabled during a running turn and still drives the file picker", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const attachBtn = r.root.find((e) => e.dataset.role === "composer-attach")!;
    assert.equal(attachBtn.disabled, false, "Attach not disabled while busy");
    const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
    let clicks = 0;
    fi.addEventListener("click", () => { clicks += 1; });
    attachBtn.click();
    assert.equal(clicks, 1, "the file picker path proceeds during a running turn");
  });

  it("a chosen file during a running turn emits chat/attach-client-file", async () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
    fi.files = [{
      name: "notes.txt",
      size: 4,
      type: "text/plain",
      arrayBuffer: async () => new Uint8Array([97, 98, 99, 100]),
    } as never];
    fi.dispatch("change");
    await flush();
    const intents = r.sent.filter((m) => m.command === "chat/attach-client-file");
    assert.equal(intents.length, 1, "file chooser accepted while busy");
  });

  it("the slash popup opens during a running turn", () => {
    const r = renderer(false);
    chat(r, {
      availableCommands: [{ name: "build", description: "Build it", inputHint: "target" }],
    });
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const el = input(r);
    el.value = "/b";
    el.dispatch("input");
    assert.ok(r.root.find((e) => e.dataset.role === "slash-popup"), "slash popup fully available while busy");
  });

  it("Send-button click during a running turn still STOPS (UI-SPEC §5 preserved)", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const btn = r.root.find((e) => e.dataset.role === "composer-btn")!;
    btn.click();
    assert.ok(r.sent.some((m) => m.command === "chat/cancel-turn"),
      "the primary button keeps its Stop meaning while running");
    assert.equal(r.sent.some((m) => m.command === "chat/send"), false);
  });

  it("Escape during a running turn still cancels (ladder floor stays)", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    input(r).dispatch("keydown", { key: "Escape" });
    assert.ok(r.sent.some((m) => m.command === "chat/cancel-turn"));
  });

  it("negative: crashed chat still gates paste and attach", () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: false });
    const el = input(r);
    el.dispatch("paste", {
      clipboardData: {
        items: [{
          kind: "file",
          type: "image/png",
          getAsFile: () => ({ name: "x.png", arrayBuffer: async () => new Uint8Array([1]) }),
        }],
      },
    });
    const attachBtn = r.root.find((e) => e.dataset.role === "composer-attach")!;
    const fi = r.root.find((e) => e.dataset.role === "composer-file-input")!;
    let clicks = 0;
    fi.addEventListener("click", () => { clicks += 1; });
    attachBtn.click();
    assert.equal(clicks, 0, "crashed/not-ready still blocks Attach");
    assert.equal(attachBtn.disabled, true, "crashed/not-ready still disables Attach");
  });
});

// 28-08 (FIX-16): the recovery gate composes with QUEUE-02 — no busy-turn
// prohibition is added. While recovery owns the chat, Enter and paste are
// inert even mid-turn; once the host clears recovery, ordinary busy queueing
// (Enter emits chat/send, paste emits the image intent) resumes unchanged.
describe("28-08: recovery gate preserves busy-turn queueing (FIX-16)", () => {
  const RECOVERY = {
    t: "recovery",
    chatId: "c",
    kind: "restore-failed",
    agentName: "demo-agent",
    agentDisplayName: "demo-agent",
    cwd: "/ws",
  } as const;
  const flush = async (): Promise<void> => {
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
  };

  it("a running turn ignores Enter and image paste while blocked; clearing restores both", async () => {
    const r = renderer(false);
    chat(r);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    r.receive({ ...RECOVERY });
    const el = input(r);
    el.value = "queued while blocked";
    el.dispatch("input");
    el.dispatch("keydown", { key: "Enter" });
    assert.equal(r.sent.some((m) => m.command === "chat/send"), false, "no send while recovery owns a busy chat");
    assert.equal(el.value, "queued while blocked", "busy draft survives the blocked send");
    assert.equal(el.disabled, false, "drafting stays enabled while blocked");

    // The send predicate is not a stop gate: cancellation keeps working.
    el.dispatch("keydown", { key: "Escape" });
    assert.ok(r.sent.some((m) => m.command === "chat/cancel-turn"),
      "Escape still cancels a running turn under recovery");

    const png = new Uint8Array([1, 2, 3]);
    el.dispatch("paste", {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "shot.png", arrayBuffer: async () => png }) }],
      },
    });
    await flush();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-paste-image").length, 0, "no paste intent while blocked");

    r.receive({ ...RECOVERY, kind: "none" });
    el.dispatch("keydown", { key: "Enter" });
    assert.ok(r.sent.some((m) => m.command === "chat/send" && m.text === "queued while blocked"),
      "busy Enter still emits chat/send after recovery clears (host queues)");
    assert.equal(el.value, "");
    el.dispatch("paste", {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => ({ name: "shot.png", arrayBuffer: async () => png }) }],
      },
    });
    await flush();
    assert.equal(r.sent.filter((m) => m.command === "chat/attach-paste-image").length, 1,
      "busy paste still emits after recovery clears");
  });
});

// 17-03 Task 3 (QUEUE-08): determinism — the chip/strip/badge DOM is
// byte-identical across live render, reload-style re-present, and
// session/load replay (all three are the same pushed state; no view-local
// queue facts). fakeDom serializeTree, Phase-16 methodology.
describe("queue surface determinism (17-03 QUEUE-08)", () => {
  const ITEMS = [
    { id: "q-1", preview: "first queued item", truncated: false, attachments: 0 },
    { id: "q-2", preview: "second with files", truncated: false, attachments: 2 },
  ];

  function pushQueue(r: ReturnType<typeof renderer>): void {
    r.receive({ t: "queued-prompts", chatId: "c", count: ITEMS.length, items: ITEMS } as never);
  }

  it("chip and strip serializeTree byte-identical across live, reload re-present, and replay", () => {
    const r = renderer(false);
    chat(r);
    pushQueue(r);
    const liveChip = serializeTree(r.root.find((e) => e.classList.contains("composer-pending-chip"))!);
    const liveStrip = serializeTree(r.root.find((e) => e.dataset.role === "queue-preview")!);

    // Reload-style re-present: the view rebuild + the presentChat-tail push.
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "demo-agent" });
    pushQueue(r);
    assert.equal(serializeTree(r.root.find((e) => e.classList.contains("composer-pending-chip"))!), liveChip);
    assert.equal(serializeTree(r.root.find((e) => e.dataset.role === "queue-preview")!), liveStrip);

    // session/load replay: the same full-state push on the live view.
    pushQueue(r);
    assert.equal(serializeTree(r.root.find((e) => e.dataset.role === "queue-preview")!), liveStrip);
  });
});
