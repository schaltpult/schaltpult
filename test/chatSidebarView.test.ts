// "This chat" in the web app through the shared fake DOM: headings are fold
// toggles, the body goes while folded, warnings stand beside the heading, and
// the redraw keeps the focused toggle.

import assert from "node:assert/strict";
import type { ChatSidebar } from "../src/client/chatSidebar.js";
import { toggleFold } from "../src/client/folds.js";
import { asHTMLElement, findAll, loadSourceModule, minimalContext, textOf, type Element } from "./support/fakeDom.js";

type View = { update(content: ChatSidebar | undefined): void; note(text: string): void };
type Handlers = {
  onOpen(target: unknown): void;
  onStop(rowId: string): void;
  onQueue(run: unknown): void;
  onShowQueued(id: string): void;
  folded(): ReadonlySet<string>;
  onToggleFold(id: string): void;
};

const content = (more: Partial<ChatSidebar> = {}): ChatSidebar => ({
  title: "Fix it",
  facts: ["Agent", "main", "Working"],
  context: { tokens: "160k/200k", cost: "$1", full: true, share: 0.8 },
  quota: [{ label: "5-hour limit", percent: "85%", share: 0.85, about: "Resets today at 13:00", warn: true }],
  queue: {
    total: "2 queued",
    actions: [{ label: "Clear all", run: { command: "chat/queue-clear" } }],
    rows: [{
      id: "q1", text: "later", truncated: false, state: "Not sent. The time has passed.", held: true,
      actions: [{ label: "Remove", run: { command: "chat/queue-remove", id: "q1" } }],
    }],
  },
  plan: { rowId: "p1", progress: "1 of 2", entries: [{ content: "First", status: "completed", glyph: "✓", statusLabel: "Completed" }] },
  running: [
    { key: "child:one", label: "Researcher", about: "Subagent · Needs input", needsInput: true, depth: 0, target: { kind: "child", childId: "one" }, stopRowId: "r1" },
  ],
  ...more,
});

function setup(initial: ChatSidebar | undefined = content(), folded: Iterable<string> = []) {
  const ctx = minimalContext();
  const root = ctx.document.createElement("div");
  ctx.document.body.appendChild(root);
  const module = loadSourceModule<{ createChatSidebarView(root: HTMLElement, on: Handlers): View }>(ctx, "src/webapp/chatSidebarView.js");
  const calls: string[] = [];
  let current = folded instanceof Set ? new Set(folded) : new Set(folded);
  let showing: ChatSidebar | undefined = initial;
  const handlers: Handlers = {
    onOpen: target => { calls.push(`open:${JSON.stringify(target)}`); },
    onStop: rowId => { calls.push(`stop:${rowId}`); },
    onQueue: run => { calls.push(`queue:${JSON.stringify(run)}`); },
    onShowQueued: id => { calls.push(`show:${id}`); },
    folded: () => current,
    onToggleFold: id => {
      calls.push(`fold:${id}`);
      current = toggleFold(current, id);
      view.update(showing);
    },
  };
  const view = module.createChatSidebarView(asHTMLElement(root), handlers);
  view.update(showing);
  const draw = (next: ChatSidebar | undefined, nextFolded = current): void => { showing = next; current = new Set(nextFolded); view.update(showing); };
  return { ctx, root, view, calls, draw, folded: () => current };
}

const sectionOf = (root: Element, id: string): Element | undefined => root.find(el => el.dataset.section === id);
const foldButton = (root: Element, id: string): Element => {
  const section = sectionOf(root, id);
  assert.ok(section, `section ${id} is there`);
  const button = section.find(el => el.tag === "button" && el.dataset.key === `fold:${id}`);
  assert.ok(button, `fold button of ${id} is there`);
  return button;
};
const bodyOf = (root: Element, id: string): Element => {
  const section = sectionOf(root, id);
  assert.ok(section, `section ${id} is there`);
  const button = foldButton(root, id);
  assert.equal(button.getAttribute("aria-controls"), `chat-sidebar-${id}-body`);
  const body = section.find(el => el.id === `chat-sidebar-${id}-body`);
  assert.ok(body, `body of ${id} is there`);
  return body;
};

describe("chat sidebar view folds (fake DOM)", () => {
  it("draws the present sections in order from the shared headings", () => {
    const { root } = setup(content());
    const shown = root.find(el => el.className === "chat-sidebar-sections")!;
    const sections = shown.children.filter(child => child.dataset.section !== undefined);
    assert.deepEqual(sections.map(section => section.dataset.section), ["context", "quota", "queue", "plan", "running"]);
    for (const id of ["context", "quota", "queue", "plan", "running"] as const) {
      const button = foldButton(root, id);
      assert.equal(button.tag === "button" && button.type, "button");
      assert.equal(button.getAttribute("aria-expanded"), "true");
      assert.ok(button.find(el => el.tag === "svg")?.getAttribute("aria-hidden") === "true", "decorative chevron");
      const heading = sectionOf(root, id)!.find(el => el.tag === "h3");
      assert.ok(heading?.children.includes(button), "the button is inside the h3");
    }
  });

  it("makes the whole heading row one quiet toggle with the label as its accessible name", () => {
    const { root } = setup(content());
    const labels: Record<string, string> = {
      context: "Context", quota: "Plan usage", queue: "Queued", plan: "Plan", running: "Running",
    };
    for (const [id, label] of Object.entries(labels)) {
      const button = foldButton(root, id);
      assert.equal(button.getAttribute("aria-label"), label, `${id} accessible name`);
      assert.ok(button.className.split(/\s+/).includes("fold-toggle"));
      const heading = sectionOf(root, id)!.find(el => el.tag === "h3")!;
      const fact = button.find(el => el.className === "chat-sidebar-fact");
      assert.ok(fact, `${id} fact is inside the full-row button`);
      assert.ok(heading.children.includes(button), `${id} button stays inside the h3`);
    }
    foldButton(root, "context").click();
    const foldedContext = foldButton(root, "context");
    assert.equal(foldedContext.getAttribute("aria-label"), "Context");
    const warning = foldedContext.find(el => el.className === "chat-sidebar-warning");
    assert.ok(warning, "the warning sits in the heading row");
    assert.equal(textOf(warning!), "Nearly full");
    assert.equal(foldedContext.getAttribute("aria-expanded"), "false");
  });

  it("keeps the fact and shows the heading warning only while folded", () => {
    const { root } = setup(content());
    assert.match(textOf(root), /Nearly full/);
    const heading = sectionOf(root, "context")!.find(el => el.tag === "h3")!;
    assert.doesNotMatch(textOf(heading), /Nearly full/, "the body shows it while expanded");
    assert.match(textOf(root.find(el => el.className === "chat-sidebar-fact")!), /80%/);

    foldButton(root, "context").click();
    assert.equal(foldButton(root, "context").getAttribute("aria-expanded"), "false");
    assert.ok(bodyOf(root, "context").hasAttribute("hidden"));
    assert.equal(textOf(bodyOf(root, "context")), "", "only the body goes");
    assert.match(textOf(sectionOf(root, "context")!.find(el => el.tag === "h3")!), /Nearly full/);
    assert.match(textOf(sectionOf(root, "context")!), /80%/, "the fact stays");

    // Quota warns even without a percentage; queue warns for a held message; running for needs input.
    foldButton(root, "quota").click();
    foldButton(root, "queue").click();
    foldButton(root, "running").click();
    assert.match(textOf(sectionOf(root, "quota")!), /Near limit/);
    assert.match(textOf(sectionOf(root, "queue")!), /Held/);
    assert.match(textOf(sectionOf(root, "running")!), /Needs input/);
    assert.match(textOf(sectionOf(root, "plan")!), /1 of 2/);
  });

  it("leaves every body out when all are folded, and draws absent sections not at all", () => {
    const { root } = setup(content(), ["context", "quota", "queue", "plan", "running"]);
    for (const id of ["context", "quota", "queue", "plan", "running"] as const) {
      assert.ok(bodyOf(root, id).hasAttribute("hidden"), id);
      assert.equal(textOf(bodyOf(root, id)), "", id);
      assert.ok(foldButton(root, id), id);
    }
    const everything = textOf(root);
    for (const bodyText of ["160k/200k", "5-hour limit", "later", "First", "Researcher"]) {
      assert.ok(!everything.includes(bodyText), `${bodyText} belongs to a folded body`);
    }

    const empty = setup(content({ context: undefined, quota: undefined, queue: undefined, plan: undefined, running: [] }), ["context", "unknown"]);
    assert.equal(empty.root.find(el => el.dataset.section !== undefined), undefined);
    assert.match(textOf(empty.root), /The agent has reported no context use/);
    const none = setup(content());
    none.view.update(undefined);
    assert.match(textOf(none.root), /No chat is open/);
  });

  it("toggles from the button, keeps focus on it across the full redraw, and opens the plan from its body only", () => {
    const { ctx, root, calls } = setup(content());
    const button = foldButton(root, "plan");
    button.focus();
    assert.equal(ctx.document.activeElement, button);
    button.click();
    const after = foldButton(root, "plan");
    assert.notEqual(after, button, "the full redraw replaced it");
    assert.equal(after.getAttribute("aria-expanded"), "false");
    assert.equal(ctx.document.activeElement, after, "focus is restored by its stable key");
    assert.deepEqual(calls, ["fold:plan"]);

    // Opening the plan is the body button's job, never the heading's.
    after.click();
    assert.equal(foldButton(root, "plan").getAttribute("aria-expanded"), "true");
    const plan = root.find(el => el.tag === "button" && el.dataset.key === "plan")!;
    plan.click();
    assert.match(calls.at(-1)!, /^open:\{"kind":"row","rowId":"p1"\}/);
  });

  it("keeps queue buttons working while unfolded and hidden while folded", () => {
    const { root, calls } = setup(content());
    const remove = root.find(el => el.tag === "button" && el.dataset.key === "queued:q1:Remove")!;
    remove.click();
    assert.match(calls.at(-1)!, /chat\/queue-remove/);
    foldButton(root, "queue").click();
    assert.equal(root.find(el => el.dataset.key === "queued:q1:Remove"), undefined);
    foldButton(root, "queue").click();
    assert.ok(root.find(el => el.dataset.key === "queued:q1:Remove"), "the buttons come back with the body");
  });

  it("opens a changed file, or all of them, and names the kind for a screen reader", () => {
    const changes = { fact: "3 changed", more: 2, files: [{ path: "src/a.ts", name: "a.ts", about: "src", letter: "M", kind: "Modified" }] };
    const { root, calls } = setup(content({ changes }));
    const buttons = findAll(bodyOf(root, "changes"), "chat-sidebar-file");
    assert.match(textOf(buttons[0]!), /a\.ts.*src.*\(Modified\)/);
    assert.equal(textOf(buttons[1]!), "2 more files");
    assert.match(textOf(bodyOf(root, "changes")), /whole project/);
    for (const button of buttons) button.click();
    assert.deepEqual(calls, ['open:{"kind":"changes","path":"src/a.ts"}', 'open:{"kind":"changes"}']);
  });

  it("says that nothing is uncommitted in one line, without a toggle", () => {
    const { root } = setup(content({ changes: { fact: "none", more: 0, files: [] } }), ["changes"]);
    const section = sectionOf(root, "changes")!;
    assert.match(textOf(section), /Uncommitted changes\s*none/);
    assert.equal(section.find(el => el.tag === "button"), undefined);
  });
});
