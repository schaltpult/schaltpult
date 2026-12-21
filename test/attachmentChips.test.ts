// 09-02 Task 1 (ATT-01 renderer): the attachment chip strip — host-pushed
// display-only state through the shared fakeDom harness running the compiled
// production renderer. Chips never come from renderer-local lists; no path,
// content or byte ever crosses into the rendered tree (T-9-05/T-9-06).

import assert from "node:assert/strict";
import { renderer, textOf, type Element as FakeElement } from "./support/fakeDom.js";
import {
  PENDING_COPY_SENTENCE,
  RESTART_UNAVAILABLE_SENTENCE,
  SNAPSHOT_UNAVAILABLE_SENTENCE,
} from "../src/webview/attachmentChips.js";

type Dto = { id: string; name: string; size?: number; pending?: boolean; error?: string; image?: boolean; state?: "pending" | "unavailable"; reason?: string };

function chat(r: ReturnType<typeof renderer>, chatId = "c"): void {
  r.receive({ t: "view", view: "show-chat", chatId, cwd: "/ws", bannerTitle: "demo-agent" });
}

function push(r: ReturnType<typeof renderer>, attachments: Dto[], chatId = "c", supported: boolean | null = true): void {
  r.receive({ t: "chat-attachments", chatId, supported, attachments });
}

function byId(r: ReturnType<typeof renderer>, id: string): FakeElement | undefined {
  return r.root.find((e) => (e.id === id || e.dataset.role === id));
}

function chips(r: ReturnType<typeof renderer>): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (el: FakeElement): void => {
    if (el.classList.contains("attachment-chip")) out.push(el);
    el.children.forEach(walk);
  };
  walk(r.root);
  return out;
}

function removes(r: ReturnType<typeof renderer>): FakeElement[] {
  const out: FakeElement[] = [];
  const walk = (el: FakeElement): void => {
    if (el.classList.contains("attachment-remove")) out.push(el);
    el.children.forEach(walk);
  };
  walk(r.root);
  return out;
}

function attachButton(r: ReturnType<typeof renderer>): FakeElement | undefined {
  return byId(r, "composer-attach");
}

/** vm-realm sent records fail reference-equal deep compares — clone across. */
function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function input(r: ReturnType<typeof renderer>): FakeElement {
  const el = byId(r, "composer-input");
  assert.ok(el, "composer input mounted");
  return el!;
}

const FILES: Dto[] = [
  { id: "att-1", name: "notes.txt", size: 12_288 },
  { id: "att-2", name: "screenshot-final.png", size: 2_048 },
];

describe("ATT-01 renderer: attachment chips (09-02)", () => {
  it("renders one listitem per host-pushed attachment with basename, human size and a Remove control", () => {
    const r = renderer(false);
    chat(r);
    push(r, FILES);
    const row = byId(r, "attachment-row");
    assert.ok(row, "#attachment-row rendered when attachments exist");
    assert.equal(row!.getAttribute("role"), "list");
    const cs = chips(r);
    assert.equal(cs.length, 2, "one chip per attachment");
    assert.equal(cs[0].getAttribute("role"), "listitem");
    assert.equal(cs[0].getAttribute("aria-label"), "notes.txt, 12 kB");
    assert.equal(cs[1].getAttribute("aria-label"), "screenshot-final.png, 2.0 kB");
    // Full names survive the visual ellipsis on the title of the name span.
    const name = cs[1].children.find((c) => c.classList.contains("attach-name"));
    assert.ok(name, "chip carries a name span");
    assert.equal(name!.title, "screenshot-final.png");
    const rm = removes(r);
    assert.equal(rm.length, 2, "each chip has a Remove control");
    assert.equal(rm[0].getAttribute("aria-label"), "Remove notes.txt");
  });

  it("renders no #attachment-row at all with zero attachments", () => {
    const r = renderer(false);
    chat(r);
    push(r, []);
    assert.equal(byId(r, "attachment-row"), undefined, "zero attachments = invisible strip");
    assert.equal(chips(r).length, 0);
  });

  it("re-renders purely from host pushes — a remove intent carries only the opaque id", () => {
    const r = renderer(false);
    chat(r);
    push(r, FILES);
    removes(r)[0].dispatch("click");
    const sent = r.sent.filter((m) => m.command === "chat/attach-remove");
    assert.deepEqual(clone(sent), [{ command: "chat/attach-remove", chatId: "c", attachmentId: "att-1" }]);
    // Display-only renderer: the chip survives until the host pushes the new list.
    assert.equal(chips(r).length, 2);
    push(r, [FILES[1]]);
    assert.equal(chips(r).length, 1);
    assert.equal(chips(r)[0].getAttribute("aria-label"), "screenshot-final.png, 2.0 kB");
  });

  it("moves focus to the next chip's Remove after removal, else the Attach button", () => {
    const r = renderer(false);
    chat(r);
    push(r, FILES);
    removes(r)[0].dispatch("click");
    assert.equal(r.document.activeElement, removes(r)[1], "focus → next chip's Remove");
    removes(r)[1].dispatch("click");
    assert.equal(r.document.activeElement, attachButton(r), "focus → Attach when no chips remain");
  });

  it("never renders an absolute-path-shaped string, a file id or bytes in the tree", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "att-1", name: "notes.txt", size: 12_288 },
      { id: "att-2", name: "budget 2026 final.xlsx", size: 1_048_576 },
    ]);
    const seen: string[] = [];
    const walk = (el: FakeElement): void => {
      seen.push(el.textContent ?? "", el.title ?? "", el.getAttribute("aria-label") ?? "");
      el.children.forEach(walk);
    };
    walk(byId(r, "attachment-row") ?? r.root); // scope: chip rendering only (the banner legitimately shows the cwd)
    const all = seen.join("\n");
    assert.doesNotMatch(all, /(^|[\s"])\/|\/(home|Users|tmp|etc)\//, "no absolute-path-shaped string");
    assert.doesNotMatch(all, /[A-Za-z]:\\/, "no Windows path");
    assert.ok(!all.includes("att-1"), "opaque ids never render");
    assert.ok(!all.includes("12288"), "raw byte counts never render (human size only)");
    assert.match(all, /1\.0 MB/, "human-readable size formats");
  });

  it("Enter sends text plus the current attachment ids together; empty text with attachments still sends", () => {
    const r = renderer(false);
    chat(r);
    push(r, FILES);
    const inp = input(r);
    inp.value = "here you go";
    inp.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(
      clone(r.sent.filter((m) => m.command === "chat/send")),
      [{ command: "chat/send", chatId: "c", text: "here you go", attachmentIds: ["att-1", "att-2"] }],
    );
    // Accepted-send boundary: chips clear alongside input.value="" and draft("").
    assert.equal(byId(r, "attachment-row"), undefined, "chips clear with the draft on accepted send");
    assert.equal(inp.value, "");
    // Empty text + attachments still sends (attachments-only message).
    push(r, [FILES[0]]);
    inp.dispatch("keydown", { key: "Enter" });
    assert.deepEqual(
      clone(r.sent.filter((m) => m.command === "chat/send")),
      [
        { command: "chat/send", chatId: "c", text: "here you go", attachmentIds: ["att-1", "att-2"] },
        { command: "chat/send", chatId: "c", text: "", attachmentIds: ["att-1"] },
      ],
    );
  });

  it("retains nothing across a chat switch — chips restore per chat from host pushes only", () => {
    const r = renderer(false);
    chat(r, "c1");
    push(r, FILES, "c1");
    assert.equal(chips(r).length, 2);
    chat(r, "c2");
    assert.equal(byId(r, "attachment-row"), undefined, "no cross-chat chip bleed");
    push(r, [FILES[1]], "c2");
    assert.equal(chips(r).length, 1);
    // Switching back: the host repushes c1's own list (UI-11 parity).
    chat(r, "c1");
    assert.equal(byId(r, "attachment-row"), undefined, "fresh composer starts chip-free");
    push(r, FILES, "c1");
    assert.equal(chips(r).length, 2);
  });
});

describe("ATT-01 renderer: capability view, busy gating (09-02 T2)", () => {
  it("hides — never merely disables — Attach and shows the sr-only CROSS-06 note when unsupported", () => {
    const r = renderer(false);
    chat(r);
    push(r, [], "c", false);
    const attach = attachButton(r);
    assert.ok(attach, "attach button element exists");
    assert.equal(attach!.hasAttribute("hidden"), true, "hidden, not disabled");
    assert.equal(attach!.disabled, false);
    const note = byId(r, "composer-attach-note");
    assert.ok(note, "sr-only note mounted near the composer");
    assert.equal(note!.textContent, "This agent does not support file attachments.");
    // Supported again → note clears, button appears.
    push(r, FILES, "c", true);
    assert.equal(attachButton(r)!.hasAttribute("hidden"), false);
    assert.equal(byId(r, "composer-attach-note")!.textContent, "");
  });

  it("Attach stays ENABLED while running/waiting (17-02 QUEUE-02); chips stay individually removable", () => {
    const r = renderer(false);
    chat(r);
    push(r, FILES, "c", true);
    r.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    const attach = attachButton(r)!;
    assert.equal(attach.disabled, false, "Attach stays usable during a turn — chips ride the next queued item");
    assert.equal(textOf(byId(r, "composer-btn")!), "Stop", "Send/Stop behavior unchanged");
    const rm = removes(r)[0];
    assert.equal(rm.disabled, false, "chips remain removable");
    rm.dispatch("click");
    assert.deepEqual(clone(r.sent.filter((m) => m.command === "chat/attach-remove")), [
      { command: "chat/attach-remove", chatId: "c", attachmentId: "att-1" },
    ]);
    r.receive({ t: "turn", chatId: "c", phase: "idle", ready: true });
    assert.equal(attachButton(r)!.disabled, false, "Attach enabled when idle");
  });

});

// 09-03 (ATT-01): visible per-attachment fallbacks — send errors on chips,
// host-pushed notice lines under the strip. Never paths, never silent.
describe("ATT-01 renderer: attachment fallback notices (09-03)", () => {
  it("renders a host-stamped send error on the failing chip only", () => {
    const r = renderer(false);
    chat(r);
    push(r, [
      { id: "att-1", name: "gone.txt" },
      { id: "att-2", name: "ok.txt", size: 10 },
    ].map((a) => ({ ...a, error: a.id === "att-1" ? "Couldn't attach gone.txt: the file could not be read at send time (ENOENT)." : undefined })));
    const cs = chips(r);
    assert.ok(cs[0].classList.contains("error"), "failed chip carries the error state");
    assert.ok(!cs[1].classList.contains("error"), "healthy chip stays clean");
    const err = cs[0].children.find((c) => c.classList.contains("attach-error"));
    assert.ok(err, "error text span rendered");
    assert.match(textOf(err!), /could not be read/);
    assert.ok(!textOf(err!).includes("file://"), "no paths in the error surface");
  });

  it("renders host-pushed notice lines under the strip; absent when empty", () => {
    const r = renderer(false);
    chat(r);
    r.receive({
      t: "chat-attachments", chatId: "c", supported: true,
      attachments: [{ id: "att-1", name: "pic.png" }],
      notices: [{ id: "att-1", name: "pic.png", text: "Sent as a link — this client does not inline image or audio content." }],
    });
    const box = byId(r, "attachment-notices");
    assert.ok(box, "#attachment-notices rendered");
    const lines = box!.children.filter((c) => c.classList.contains("attachment-notice"));
    assert.equal(lines.length, 1);
    assert.match(textOf(lines[0]!), /Sent as a link/);

    r.receive({ t: "chat-attachments", chatId: "c", supported: true, attachments: [] });
    assert.equal(byId(r, "attachment-notices"), undefined, "notices clear with the strip");
  });

  it("FIX-20 long-text backstop: an audio chip with a 256-char basename keeps exactly one name and one error element", () => {
    const longName = `${"a".repeat(252)}.mp3`;
    assert.equal(longName.length, 256);
    const reason = "the file contents do not match an audio file";
    const r = renderer(false);
    chat(r);
    r.receive({
      t: "chat-attachments", chatId: "c", supported: true,
      attachments: [{ id: "att-a1", name: longName, size: 2_048, error: `Couldn't attach ${longName}: ${reason}.` }],
      notices: [{ id: "att-a1", name: longName, text: "File not attached: The file contents do not match an audio file." }],
    });
    const chip = chips(r)[0];
    assert.ok(chip.classList.contains("error"), "audio failure uses the existing chip error state");
    const text = (cls: string): FakeElement[] => chip.children.filter((c) => c.classList.contains(cls));
    assert.equal(text("attach-name").length, 1, "one name element");
    assert.equal(text("attach-error").length, 1, "one error element — the reason never becomes a second chip or name");
    assert.equal(text("attach-name")[0].textContent, longName, "full basename preserved");
    assert.equal(text("attach-name")[0].title, longName);
    const fullError = `Couldn't attach ${longName}: ${reason}.`;
    assert.equal(text("attach-error")[0].title, fullError, "full reason survives the one-line ellipsis");
    assert.equal(text("attach-error")[0].textContent, fullError);
    assert.match(chip.getAttribute("aria-label") ?? "", new RegExp(`^${longName}, `), "full name in the a11y label");
    assert.ok((chip.getAttribute("aria-label") ?? "").includes(fullError), "reason in the a11y label");
    assert.equal(removes(r)[0].getAttribute("aria-label"), `Remove ${longName}`);
    // Accept-time rejection stays a single notice line, not a chip.
    const notices = byId(r, "attachment-notices")!;
    const lines = notices.children.filter((c) => c.classList.contains("attachment-notice"));
    assert.equal(lines.length, 1);
    assert.equal(lines[0]!.textContent, "File not attached: The file contents do not match an audio file.");
  });
});

// 09.1-02 (ATT-01-PI): pasted-image chips are first-class strip citizens —
// image glyph, image-kind a11y label, and the
// persistent CROSS-06 unsupported-image note. Never bytes, mime or paths.
describe("ATT-01-PI renderer: pasted-image chips (09.1-02)", () => {
  const IMAGE: Dto & { image: boolean } = { id: "att-i1", name: "pasted-image-1.png", size: 2_048, image: true };

  it("renders the image glyph (distinct from the file glyph) with image-kind a11y label and Remove", () => {
    const r = renderer(false);
    chat(r);
    push(r, [FILES[0], IMAGE]);
    const cs = chips(r);
    const glyphOf = (chip: FakeElement): FakeElement | undefined =>
      chip.children.find((c) => c.classList.contains("attach-glyph"));
    const fileGlyph = glyphOf(cs[0]);
    const imageGlyph = glyphOf(cs[1]);
    assert.ok(fileGlyph, "file chip carries a glyph");
    assert.ok(imageGlyph, "image chip carries a glyph");
    assert.notEqual(textOf(fileGlyph!), textOf(imageGlyph!), "image glyph differs from the file glyph");
    // Image-kind a11y label: name, size, image.
    assert.equal(cs[1].getAttribute("aria-label"), "pasted-image-1.png, 2.0 kB, image");
    assert.equal(cs[0].getAttribute("aria-label"), "notes.txt, 12 kB", "file chips keep the 09-02 label");
    const rm = removes(r)[1];
    assert.equal(rm.getAttribute("aria-label"), "Remove pasted-image-1.png");
    // Remove focus ladder: image chip's Remove → Attach when last.
    removes(r)[0].dispatch("click");
    removes(r)[1].dispatch("click");
    assert.equal(r.document.activeElement, attachButton(r), "focus → Attach after the image chip's removal");
  });

  it("shows the persistent sr-only unsupported-image note and chip error while an image draft exists on a promptImage=false chat (CROSS-06)", () => {
    const r = renderer(false);
    chat(r);
    r.receive({
      t: "chat-attachments", chatId: "c", supported: true, imageUnsupported: true,
      attachments: [{ ...IMAGE, error: "Couldn't attach pasted-image-1.png: this agent does not support images." }],
    });
    // Persistent note near the composer — visible while the image draft exists.
    const note = byId(r, "composer-image-note");
    assert.ok(note, "sr-only unsupported-image note mounted near the composer");
    assert.equal(
      note!.textContent,
      "This agent does not support image attachments — remove the image to send your message.",
    );
    const err = chips(r)[0].children.find((c) => c.classList.contains("attach-error"));
    assert.ok(err, "image chip carries its per-attachment send error");
    assert.match(textOf(err!), /does not support images/);
    // Chip removed → the host stops pushing the note; nothing renders.
    push(r, []);
    assert.equal(byId(r, "composer-image-note")!.textContent, "", "note clears when the last image goes");
  });

  it("never renders a path-shaped or base64-shaped string for image chips (T-9.1-06)", () => {
    const r = renderer(false);
    chat(r);
    push(r, [IMAGE]);
    const seen: string[] = [];
    const walk = (el: FakeElement): void => {
      seen.push(el.textContent ?? "", el.title ?? "", el.getAttribute("aria-label") ?? "");
      el.children.forEach(walk);
    };
    walk(byId(r, "attachment-row")!);
    const all = seen.join("\n");
    assert.doesNotMatch(all, /(^|[\s"])\/|\/(home|Users|tmp|etc)\//, "no absolute-path-shaped string");
    assert.doesNotMatch(all, /[A-Za-z0-9+/]{80,}={0,2}/, "no base64-shaped payload");
    assert.doesNotMatch(all, /image\/(png|jpeg|gif|webp)/, "no mime internals");
    assert.ok(!all.includes("att-i1"), "opaque ids never render");
  });
});

// 55-08 (UP-05): additive host byte states. The shipped chip must stay
// byte-identical when the host omits state/reason; a state chip carries only
// a locked constant sentence, never the host code.
type Tree = {
  tag: string;
  className: string;
  attrs: Record<string, string>;
  title: string;
  text: string;
  children: Tree[];
};

function treeOf(el: FakeElement): Tree {
  return {
    tag: el.tag,
    className: el.className,
    attrs: { ...el.attrs },
    title: el.title,
    text: el.textContent,
    children: el.children.map(treeOf),
  };
}

function stateSpan(chip: FakeElement, cls: string): FakeElement | undefined {
  return chip.children.find((c) => c.classList.contains(cls));
}

describe("ATT-01 renderer: host byte states (55-08)", () => {

  it("renders a state-pending copy with the locked sentence in span, title and aria-label", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "att-p", name: "copy.txt", size: 15, state: "pending", reason: "copy" }]);
    const chip = chips(r)[0];
    assert.equal(chip.className, "attachment-chip pending");
    const span = stateSpan(chip, "attach-pending");
    assert.ok(span, "pending span rendered");
    assert.equal(span!.textContent, PENDING_COPY_SENTENCE);
    assert.equal(span!.title, PENDING_COPY_SENTENCE);
    assert.equal(chip.getAttribute("aria-label"), `copy.txt, 15 B, ${PENDING_COPY_SENTENCE}`);
    assert.ok(!textOf(chip).includes("Reading…"), "a copy is not a host read in flight");
    assert.equal(removes(r)[0].getAttribute("aria-label"), "Remove copy.txt");
  });

  it("renders unavailable snapshot, restart and unknown-reason fallback with the §7.6 sentences", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "att-s", name: "gone.txt", size: 10, state: "unavailable", reason: "snapshot" }]);
    let chip = chips(r)[0];
    assert.equal(chip.className, "attachment-chip unavailable");
    let span = stateSpan(chip, "attach-unavailable")!;
    assert.ok(span.classList.contains("attach-error"), "§7.6 error-span treatment");
    assert.equal(span.textContent, SNAPSHOT_UNAVAILABLE_SENTENCE);
    assert.equal(span.title, SNAPSHOT_UNAVAILABLE_SENTENCE);
    assert.equal(chip.getAttribute("aria-label"), `gone.txt, 10 B, ${SNAPSHOT_UNAVAILABLE_SENTENCE}`);

    push(r, [{ id: "att-r", name: "old.txt", size: 10, state: "unavailable", reason: "restart" }]);
    chip = chips(r)[0];
    span = stateSpan(chip, "attach-unavailable")!;
    assert.equal(span.textContent, RESTART_UNAVAILABLE_SENTENCE);
    assert.equal(chip.getAttribute("aria-label"), `old.txt, 10 B, ${RESTART_UNAVAILABLE_SENTENCE}`);

    // An unknown host code selects the snapshot sentence — never the code.
    push(r, [{ id: "att-u", name: "odd.txt", size: 10, state: "unavailable", reason: "<img src=x onerror=alert(1)>" }]);
    chip = chips(r)[0];
    span = stateSpan(chip, "attach-unavailable")!;
    assert.equal(span.textContent, SNAPSHOT_UNAVAILABLE_SENTENCE);
    assert.ok(!textOf(chip).includes("onerror"));
    assert.ok(!(chip.getAttribute("aria-label") ?? "").includes("onerror"));
  });

  it("lets error win over state and never renders a second state span", () => {
    const reason = "Couldn't attach bad.txt: the file could not be read at send time (ENOENT).";
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "att-e", name: "bad.txt", size: 4, state: "pending", reason: "copy", error: reason }]);
    const chip = chips(r)[0];
    assert.equal(chip.className, "attachment-chip error");
    assert.equal(stateSpan(chip, "attach-pending"), undefined);
    assert.equal(stateSpan(chip, "attach-unavailable"), undefined);
    const error = stateSpan(chip, "attach-error")!;
    assert.equal(error.textContent, reason);
    assert.equal(chip.getAttribute("aria-label"), `bad.txt, 4 B, ${reason}`);
  });

  it("keeps the shipped Reading… flag distinct from a copied pending state", () => {
    const r = renderer(false);
    chat(r);
    push(r, [{ id: "att-read", name: "big.log", size: 500, pending: true }]);
    const chip = chips(r)[0];
    assert.equal(chip.className, "attachment-chip pending");
    assert.equal(stateSpan(chip, "attach-pending")!.textContent, "Reading…");
    assert.equal(chip.getAttribute("aria-label"), "big.log, 500 B");
    // State wins over the boolean: only the locked sentence is shown.
    push(r, [{ id: "att-both", name: "both.log", size: 500, pending: true, state: "pending", reason: "copy" }]);
    const both = chips(r)[0];
    assert.equal(stateSpan(both, "attach-pending")!.textContent, PENDING_COPY_SENTENCE);
    assert.ok(!textOf(both).includes("Reading…"));
  });
});
