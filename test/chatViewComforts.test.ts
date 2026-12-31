// The chat view's own comforts in the compiled renderer: files after an `@`,
// saved prompts, the context notice and the summary at the unread mark.

import assert from "node:assert/strict";
import { join } from "node:path";
import { loadWebviewModule, minimalContext, renderer, textOf, type Element } from "./support/fakeDom.js";
import { createReviewNotes } from "../src/presentation/reviewNotes.js";
import { settle, untilTime } from "./support/ticks.js";

type Dom = ReturnType<typeof renderer>;

function open(extra: Record<string, unknown> = {}): Dom {
  const dom = renderer(false, {}, false, false);
  dom.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/w", ...extra });
  dom.receive({ t: "snapshot", chatId: "c", rev: 0, items: [] });
  return dom;
}
const role = (dom: Dom, name: string): Element | undefined => dom.root.querySelector(`[data-role='${name}']`);
const input = (dom: Dom): Element => role(dom, "composer-input")!;

function openReview(dom: Dom): Element {
  const menu = role(dom, "view-menu");
  assert.ok(menu, "the View menu is mounted");
  if (menu!.hidden) role(dom, "view-menu-toggle")!.click();
  role(dom, "review-changes")!.click();
  const panel = role(dom, "review-panel");
  assert.ok(panel, "the review panel opened");
  return panel!;
}

function type(dom: Dom, text: string): void {
  const box = input(dom);
  box.value = text;
  Object.assign(box, { selectionStart: text.length, selectionEnd: text.length });
  box.dispatch("input");
}
const key = (el: Element, name: string): void => { el.dispatch("keydown", { key: name, preventDefault() {}, stopPropagation() {} }); };
const commands = (dom: Dom, name: string): Record<string, unknown>[] => dom.sent.filter(message => message.command === name);

describe("chat view comforts", () => {
  it("offers the files of the chat after an @ and puts the chosen one into the text", async () => {
    const dom = open();
    type(dom, "see @ma");
    await settle();
    assert.deepEqual(commands(dom, "chat/list-files").map(message => [message.chatId, message.path]), [["c", ""]]);
    dom.receive({ t: "chat-files", chatId: "c", path: "", entries: [{ name: "main.ts", kind: "file" }, { name: "other", kind: "dir" }] });
    await settle();
    const popup = role(dom, "file-popup");
    assert.ok(popup, "the popup opened");
    assert.equal(popup!.querySelectorAll("[role='option']").length, 1);
    key(input(dom), "Enter");
    assert.equal(input(dom).value, "see @main.ts ");
    assert.equal(role(dom, "file-popup"), undefined);
    assert.equal(commands(dom, "chat/send").length, 0, "Enter chose the file and sent nothing");
  });

  it("asks for the files again once the connection is there", async () => {
    const dom = open();
    dom.root.dataset.connection = "reconnecting";
    type(dom, "@m");
    await settle();
    assert.equal(commands(dom, "chat/list-files").length, 0);
    dom.root.dataset.connection = "live";
    type(dom, "@ma");
    await settle();
    assert.equal(commands(dom, "chat/list-files").length, 1, "the refusal was not kept as an empty directory");
  });

  it("warns once about a full context window and runs the agent's command", () => {
    const dom = open({ usage: { used: 90, size: 100 }, availableCommands: [{ name: "compact", description: "Shorten" }] });
    const bar = role(dom, "context-notice")!;
    assert.equal(bar.hidden, false);
    assert.match(textOf(bar), /90% full/);
    type(dom, "a draft");
    role(dom, "context-compact")!.click();
    assert.equal(commands(dom, "chat/send").length, 0, "a message in the box is never replaced");
    assert.equal(input(dom).value, "a draft");
    type(dom, "");
    role(dom, "context-compact")!.click();
    assert.equal(commands(dom, "chat/send")[0]?.text, "/compact");
    assert.equal(bar.hidden, true);
  });

  it("asks the host for a new chat from the context notice", () => {
    const dom = open({ usage: { used: 90, size: 100 } });
    assert.equal(role(dom, "context-compact")!.hidden, true);
    role(dom, "context-new-chat")!.click();
    assert.equal(commands(dom, "chat/new-chat")[0]?.chatId, "c");
  });

  it("clears the box-in-use note when a turn starts, even when the notice stays the same", () => {
    const dom = open({ usage: { used: 90, size: 100 }, availableCommands: [{ name: "compact", description: "Shorten" }] });
    const bar = role(dom, "context-notice")!;
    type(dom, "a draft");
    role(dom, "context-compact")!.click();
    assert.match(textOf(bar), /Send or clear your message first/);
    type(dom, "");
    dom.receive({ t: "turn", chatId: "c", phase: "running", ready: true });
    assert.match(textOf(bar), /90% full/);
    assert.doesNotMatch(textOf(bar), /Send or clear/);
  });

  it("says at the unread mark what came, with no file count and no link", () => {
    const dom = open({ showUnseenMarker: true });
    dom.receive({
      t: "snapshot", chatId: "c", rev: 1, firstUnseenItemId: "a1",
      items: [
        { type: "user", id: "u0", text: "go" },
        { type: "agent", id: "a1", text: "done", html: "done" },
        { type: "tool", id: "t1", toolCallId: "t1", title: "Edit", kind: "edit", status: "done", content: "", html: "", diffs: [{ path: "/w/a.ts", oldText: "x\n", newText: "y\n", oldTruncated: false, newTruncated: false, oldHtml: "", newHtml: "", previewHtml: "" }], blocks: [{ kind: "diff", index: 0 }] },
      ],
    });
    const marker = role(dom, "unseen-marker")!;
    assert.equal(marker.getAttribute("aria-label"), "Since you left: 1 turn finished");
    assert.equal(marker.getAttribute("role"), "separator");
    assert.equal(marker.querySelector(".marker-link"), undefined);
    assert.doesNotMatch(textOf(marker), /file/);
  });

  it("review: a failed insert problem stays until the notes change, not on a streaming render", async () => {
    const dom = open({ showUnseenMarker: true });
    const tool = (id: string, newText = "y\n", path = "/w/a.ts") => ({ type: "tool", id, toolCallId: id, title: "Edit", kind: "edit", status: "done", content: "", html: "", diffs: [{ path, oldText: "x\n", newText, oldTruncated: false, newTruncated: false, oldHtml: "", newHtml: "", previewHtml: "" }], blocks: [{ kind: "diff", index: 0 }] });
    dom.receive({ t: "snapshot", chatId: "c", rev: 1, firstUnseenItemId: "t0", items: [{ type: "user", id: "u0", text: "go" }, tool("t0")] });
    const panel = openReview(dom);
    panel.find((e) => e.classList.contains("diff-line") && e.dataset.op === "+")!.dispatchBubbling("click");
    const form = panel.find((e) => e.dataset.role === "review-comment-form")!;
    form.querySelector("textarea")!.value = "change this";
    form.querySelectorAll("button").find((b) => b.textContent === "Add comment")!.click();
    const insert = panel.find((e) => e.dataset.role === "review-insert")!;
    assert.equal(insert.textContent, "Put 1 comment into the message");
    const problem = panel.find((e) => e.classList.contains("review-problem"))!;
    assert.equal(problem.hidden, true);
    input(dom).value = "x".repeat(100_000);
    insert.click();
    assert.equal(problem.hidden, false, "a failed insert shows the problem");
    dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: tool("t0b", "z\n", "/w/b.ts") } });
    await untilTime(() => dom.root.querySelectorAll(".review-file-toggle").length === 2, 2000, "streaming render");
    assert.equal(problem.hidden, false, "a streaming render does not hide the problem");
    panel.find((e) => e.dataset.role === "review-comment")!
      .querySelectorAll("button").find((b) => b.textContent === "Remove comment")!.click();
    assert.equal(problem.hidden, true, "changing the notes clears the stale problem");
  });

  it("review: retrying the insert hides the old problem before trying again", async () => {
    const ctx = minimalContext();
    const { createReviewPanel } = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/reviewPanel.js")) as unknown as {
      createReviewPanel: (container: unknown, env: Record<string, unknown>) => { open(): void; changed(): void; dispose(): void };
    };
    const notes = createReviewNotes();
    notes.add({ path: "a.ts", lines: [{ op: "+", text: "y", newNo: 1 }], text: "change" });
    const problem = (): Element => ctx.root.find((e) => e.classList.contains("review-problem"))!;
    const seen: boolean[] = [];
    const items: object[] = [];
    const panel = createReviewPanel(ctx.mountPoint("review-host"), {
      toolItems: () => items, directory: undefined, row: {},
      comments: {
        notes,
        insert: () => { seen.push(problem().hidden); return false; },
      },
      transcript: ctx.mountPoint("transcript"),
      restoreFocus: () => {},
    });
    panel.open();
    const insert = (): Element => ctx.root.find((e) => e.dataset.role === "review-insert")!;
    insert().click();
    assert.equal(problem().hidden, false, "failed insert shows the problem");
    items.push({ type: "tool", id: "t1", toolCallId: "t1", title: "Edit", kind: "edit", status: "done", content: "", html: "", diffs: [{ path: "/w/a.ts", oldText: "x\n", newText: "y\n", oldTruncated: false, newTruncated: false, oldHtml: "", newHtml: "", previewHtml: "" }], blocks: [{ kind: "diff", index: 0 }] });
    panel.changed();
    await untilTime(() => ctx.root.querySelectorAll(".review-file-toggle").length === 1, 2000, "render after changed");
    assert.equal(problem().hidden, false, "a render does not hide the problem");
    insert().click();
    assert.deepEqual(seen, [true, true], "the retry hides the old problem before trying again");
    assert.equal(problem().hidden, false, "still failing shows it again");
    panel.dispose();
  });

  it("review: an open file stays open when a sixth file is changed", async () => {
    const dom = open({ showUnseenMarker: true });
    const tool = (n: number, newText = "y\n") => ({ type: "tool", id: `t${n}`, toolCallId: `t${n}`, title: "Edit", kind: "edit", status: "done", content: "", html: "", diffs: [{ path: `/w/${n}.ts`, oldText: "x\n", newText, oldTruncated: false, newTruncated: false, oldHtml: "", newHtml: "", previewHtml: "" }], blocks: [{ kind: "diff", index: 0 }] });
    const items = (count: number) => [{ type: "user", id: "u0", text: "go" }, ...Array.from({ length: count }, (_, n) => tool(n))];
    dom.receive({ t: "snapshot", chatId: "c", rev: 1, firstUnseenItemId: "t0", items: items(5) });
    openReview(dom);
    const expanded = (): (string | null)[] => dom.root.querySelectorAll(".review-file-toggle").map(el => el.getAttribute("aria-expanded"));
    assert.deepEqual(expanded(), Array(5).fill("true"));
    // The first file changes again, and a sixth one comes.
    dom.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "append", item: { ...tool(0, "z\n"), id: "t0b", toolCallId: "t0b" } } });
    dom.receive({ t: "op", chatId: "c", rev: 3, op: { kind: "append", item: tool(5) } });
    await untilTime(() => dom.root.querySelectorAll(".review-file-toggle").length === 6, 2000, "sixth file rendered");
    assert.deepEqual(expanded(), [...Array(5).fill("true"), "false"]);
  });
});
