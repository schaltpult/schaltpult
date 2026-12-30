// Task 2B: the message bar component. Mounted on the shared fake DOM with an
// injected clock, timers and task queue, so every timing rule is deterministic.

import assert from "node:assert/strict";
import { COMMAND_COPY } from "../src/presentation/commandCopy.js";
import { TRANSIENT_MS } from "../src/presentation/messagePlacement.js";
import type { BarView, ScopeNames } from "../src/presentation/messagePlacement.js";
import type { FieldRef, MessageAnchor, UserMessage } from "../src/messages/model.js";
import { RECENT_CAP, TINT_MS, createMessageBar } from "../src/webview/messageView.js";
import type { MessageBar } from "../src/webview/messageView.js";
import { Element, findAll, minimalContext, textOf } from "./support/fakeDom.js";
import { createManualClock, type ManualClock } from "./support/manualClock.js";

type Calls = {
  actions: Array<[string, string]>;
  dismissed: string[];
  fields: FieldRef[];
  jumps: MessageAnchor[];
  gos: MessageAnchor[];
};

type Harness = {
  bar: MessageBar;
  clock: ManualClock;
  mount: Element;
  root: Element;
  view: BarView;
  calls: Calls;
  doc: { activeElement: Element | null };
  polite: Element;
  assertive: Element;
  politeWrites: string[];
  assertiveWrites: string[];
  /** Run every queued task (end of the current "task"). */
  flush(): void;
};

const NAMES: ScopeNames = {
  project: (id) => `P-${id}`,
  chat: (id) => `C-${id}`,
  child: (chat, child) => `${chat}/${child}`,
  field: (field) => `Field ${field}`,
};

function harness(extra: { withHandlers?: boolean } = {}): Harness {
  const env = minimalContext();
  const mount = env.mountPoint("host");
  const clock = createManualClock();
  const tasks: (() => void)[] = [];
  const calls: Calls = { actions: [], dismissed: [], fields: [], jumps: [], gos: [] };
  const view: BarView = { projectId: "p1", chatId: "c1" };
  const withHandlers = extra.withHandlers !== false;
  const bar = createMessageBar({
    mount: mount as unknown as HTMLElement,
    view: () => view,
    names: NAMES,
    onAction: (message, actionId) => { calls.actions.push([message.key, actionId]); },
    onDismiss: (message) => { calls.dismissed.push(message.key); },
    focusField: withHandlers ? (field) => { calls.fields.push(field); } : undefined,
    jumpTo: withHandlers ? (anchor) => { calls.jumps.push(anchor); } : undefined,
    goTo: withHandlers ? (anchor) => { calls.gos.push(anchor); } : undefined,
    now: () => clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    queueTask: (run) => { tasks.push(run); },
    doc: env.context.document as unknown as Document,
  });
  const root = mount.children[0]!;
  const regions = findAll(root, "sr-only");
  const polite = regions.find((node) => node.getAttribute("aria-live") === "polite")!;
  const assertive = regions.find((node) => node.getAttribute("aria-live") === "assertive")!;
  const politeWrites: string[] = [];
  const assertiveWrites: string[] = [];
  for (const [node, writes] of [[polite, politeWrites], [assertive, assertiveWrites]] as const) {
    let held = "";
    Object.defineProperty(node, "textContent", {
      configurable: true,
      get: () => held,
      set: (value: string) => { writes.push(value); held = value; },
    });
  }
  return {
    bar,
    clock,
    mount,
    root,
    view,
    calls,
    doc: env.document,
    polite,
    assertive,
    politeWrites,
    assertiveWrites,
    flush() {
      while (tasks.length > 0) tasks.shift()!();
    },
  };
}

let sequence = 0;
function msg(overrides: Partial<UserMessage> & { now?: number } = {}): UserMessage {
  sequence += 1;
  const { now: createdAt, ...rest } = overrides;
  return {
    key: `k${sequence}`,
    code: "internal.unexpected",
    scope: { kind: "app" },
    severity: "warning",
    lifetime: "sticky",
    text: `Message ${sequence}`,
    dismissible: false,
    createdAt: createdAt ?? sequence,
    ...rest,
  };
}

const one = (root: Element, cls: string): Element => {
  const found = findAll(root, cls);
  assert.equal(found.length, 1, `exactly one .${cls}`);
  return found[0]!;
};
const isButton = (node: Element): boolean => node.tag === "button";
const buttons = (root: Element, cls: string): Element[] => findAll(root, cls).filter(isButton);
const lineOf = (h: Harness): Element => one(h.root, "mbar-line");
const lineText = (h: Harness): string => textOf(one(lineOf(h), "mbar-text"));
const toggleOf = (h: Harness): Element => one(h.root, "mbar-toggle");
const listOf = (h: Harness): Element => one(h.root, "mbar-list");
const entriesOf = (h: Harness): Element[] => findAll(listOf(h), "mbar-entry");
const entryTexts = (h: Harness): string[] =>
  entriesOf(h).map((entry) => textOf(findAll(entry, "mbar-text")[0]!));
const buttonByText = (root: Element, label: string): Element | undefined =>
  root.find((node) => isButton(node) && node.textContent === label);
const countOf = (h: Harness, severity: string): Element =>
  findAll(h.root, "mbar-count").find((node) => node.dataset.severity === severity)!;

describe("message bar (2B)", () => {
  it("keeps the bar visible and says \"No current messages\" when there is nothing to show", () => {
    const h = harness();
    assert.equal(h.root.dataset.role, "message-bar");
    assert.ok(h.root.className.split(/\s+/).includes("mbar"));
    assert.equal(lineText(h), "No current messages", "the quiet line explains the empty bar");
    assert.equal(findAll(lineOf(h), "mbar-quiet").length, 1, "one quiet sentence on the closed line");
    assert.equal(findAll(listOf(h), "mbar-quiet").length, 1, "the open list keeps its empty item");
    assert.equal(one(h.root, "mbar-counts").hidden, true);
    for (const severity of ["error", "warning", "info"]) assert.equal(countOf(h, severity).hidden, true);
    assert.equal(listOf(h).hidden, true, "the list is closed");
    assert.equal(toggleOf(h).getAttribute("aria-expanded"), "false");
    assert.equal(toggleOf(h).getAttribute("aria-label"), COMMAND_COPY["panel.messages"].label);
    assert.equal(h.bar.isOpen(), false);
    assert.equal(h.root.dataset.tint, undefined);
    assert.equal(h.polite.getAttribute("aria-live"), "polite");
    assert.equal(h.assertive.getAttribute("aria-live"), "assertive");
    // The toggle uses the chevron-down glyph (CSS rotates it).
    assert.equal(toggleOf(h).children[0]!.tag, "svg");
  });

  it("counts current entries of every scope and never counts success or transients", () => {
    const h = harness();
    h.bar.set(msg({ severity: "error", scope: { kind: "chat", chatId: "c2" } }));
    h.bar.set(msg({ severity: "warning" }));
    h.bar.set(msg({ severity: "warning", lifetime: "record" }));
    h.bar.set(msg({ severity: "info", scope: { kind: "project", projectId: "p9" } }));
    h.bar.set(msg({ severity: "warning", lifetime: "transient", now: h.clock.now }));
    h.bar.set(msg({ severity: "success", lifetime: "sticky", now: h.clock.now }));
    assert.equal(textOf(countOf(h, "error")), "1");
    assert.equal(textOf(countOf(h, "warning")), "2");
    assert.equal(textOf(countOf(h, "info")), "1");
    assert.equal(countOf(h, "error").hidden, false);
    assert.equal(one(h.root, "mbar-counts").hidden, false);
    assert.equal(one(h.root, "mbar-counts").getAttribute("aria-label"), "Messages: 1 errors, 2 warnings, 1 info");
    h.bar.open();
    assert.equal(entriesOf(h).length, 4, "success and the transient are not current entries");
  });

  it("shows the most severe, newest current entry on the line with its scope label", () => {
    const h = harness();
    h.bar.set(msg({ severity: "warning", text: "Old warning", now: 10 }));
    h.bar.set(msg({ severity: "warning", text: "New warning", now: 20 }));
    assert.equal(lineText(h), "New warning");
    h.bar.set(msg({ severity: "error", text: "Boom", now: 5, scope: { kind: "chat", chatId: "c1" } }));
    assert.equal(lineText(h), "Boom");
    assert.equal(findAll(lineOf(h), "mbar-scope").length, 0, "no label for the chat in view");
    h.bar.set(msg({ severity: "error", text: "Elsewhere", now: 99, scope: { kind: "chat", chatId: "c2" } }));
    assert.equal(lineText(h), "Boom", "another chat's error does not take the line");
    h.bar.set(msg({ severity: "error", text: "Needs you", now: 100, needsAction: true, scope: { kind: "chat", chatId: "c2" } }));
    assert.equal(lineText(h), "Needs you");
    assert.equal(textOf(one(lineOf(h), "mbar-scope")), "Chat C-c2 · ");
  });

  it("lets a transient take the line for 8 s, then returns to the top current entry", () => {
    const h = harness();
    h.bar.set(msg({ key: "sticky", severity: "warning", text: "Sticky", now: h.clock.now }));
    h.bar.set(msg({ key: "t", severity: "warning", lifetime: "transient", text: "Brief", now: h.clock.now }));
    assert.equal(lineText(h), "Brief");
    h.bar.set(msg({ key: "low", severity: "info", lifetime: "transient", text: "Lesser", now: h.clock.now }));
    assert.equal(lineText(h), "Brief", "a less severe transient does not take the line");

    h.clock.advance(TRANSIENT_MS - 1);
    assert.equal(lineText(h), "Brief");
    h.clock.advance(1);
    assert.equal(lineText(h), "Sticky", "the transient expired");
    h.bar.open("recent");
    assert.deepEqual(entryTexts(h).sort(), ["Brief", "Lesser"], "expired transients moved to Recent");
  });

  it("replaces a message with the same key in place and suffixes the repeat count", () => {
    const h = harness();
    h.bar.set(msg({ key: "a", text: "First", now: 1 }));
    h.bar.set(msg({ key: "b", text: "Other", now: 2 }));
    h.bar.set(msg({ key: "a", text: "First again", count: 3, now: 3 }));
    h.bar.open();
    assert.equal(entriesOf(h).length, 2);
    assert.deepEqual(entryTexts(h).sort(), ["First again (×3)", "Other"]);
    h.bar.set(msg({ key: "a", text: "First again", count: 1, now: 4 }));
    assert.ok(entryTexts(h).includes("First again"), "no suffix for a single occurrence");
    h.bar.open("recent");
    assert.deepEqual(entryTexts(h), ["No recent messages"], "a replace is not a clear");
  });

  it("keeps Recent newest first and capped at 50", () => {
    const h = harness();
    for (let i = 0; i < RECENT_CAP + 5; i++) h.bar.set(msg({ key: `r${i}`, text: `R${i}`, now: i }));
    for (let i = 0; i < RECENT_CAP + 5; i++) h.bar.clear(`r${i}`);
    h.bar.open("recent");
    const texts = entryTexts(h);
    assert.equal(texts.length, RECENT_CAP);
    assert.equal(texts[0], `R${RECENT_CAP + 4}`, "the newest cleared entry is first");
    assert.equal(texts[RECENT_CAP - 1], "R5", "the oldest five were dropped");
    assert.equal(buttons(listOf(h), "mbar-dismiss").length, 0, "Recent entries are read-only");
    assert.equal(lineOf(h).children.length, 0, "the open list owns the bar content");
    h.bar.close();
    assert.equal(lineText(h), "No current messages", "closing the empty list restores the quiet sentence");
  });

  it("sends dismissed, cleared and replaced-away entries to Recent but never keeps success current", () => {
    const h = harness();
    h.bar.set(msg({ key: "s", severity: "success", lifetime: "sticky", text: "Saved", now: h.clock.now }));
    assert.equal(lineText(h), "Saved", "success takes the idle line even when sent as sticky");
    h.clock.advance(TRANSIENT_MS);
    assert.equal(lineText(h), "No current messages", "the expired line returns to the quiet sentence");
    h.bar.set(msg({ key: "d", text: "Dismissable", dismissible: true, now: 1 }));
    h.bar.set(msg({ key: "c", text: "Cleared", now: 2 }));
    h.bar.clear("c");
    h.bar.clear("missing");
    h.bar.open();
    buttons(listOf(h), "mbar-dismiss")[0]!.click();
    h.bar.open("recent");
    assert.deepEqual(entryTexts(h), ["Dismissable", "Cleared", "Saved"], "newest first");
    assert.deepEqual(h.calls.dismissed, ["d"]);
  });

  it("replaceAll makes exactly the given set current and moves the rest to Recent", () => {
    const h = harness();
    h.bar.set(msg({ key: "x", text: "X", now: 1 }));
    h.bar.set(msg({ key: "y", text: "Y", now: 2 }));
    h.bar.replaceAll([msg({ key: "y", text: "Y", now: 2 }), msg({ key: "z", text: "Z", now: 3 })]);
    h.bar.open();
    assert.deepEqual(entryTexts(h).sort(), ["Y", "Z"]);
    h.bar.open("recent");
    assert.deepEqual(entryTexts(h), ["X"]);
  });

  it("tints the root for 1500 ms on a new warning or error only", () => {
    const h = harness();
    h.bar.set(msg({ severity: "info" }));
    assert.equal(h.root.dataset.tint, undefined, "info does not tint");
    h.bar.set(msg({ key: "w", severity: "warning", text: "Same" }));
    assert.equal(h.root.dataset.tint, "warning");
    h.clock.advance(TINT_MS - 1);
    assert.equal(h.root.dataset.tint, "warning");
    h.clock.advance(1);
    assert.equal(h.root.dataset.tint, undefined);

    h.bar.set(msg({ key: "e", severity: "error" }));
    assert.equal(h.root.dataset.tint, "error");
    h.bar.set(msg({ key: "w2", severity: "warning" }));
    assert.equal(h.root.dataset.tint, "error", "a milder arrival does not downgrade the tint");
    h.clock.advance(TINT_MS);
    assert.equal(h.root.dataset.tint, undefined);

    h.bar.set(msg({ key: "w", severity: "warning", text: "Same" }));
    assert.equal(h.root.dataset.tint, undefined, "an unchanged repeat is not news");
    assert.equal(h.clock.pending(), 0, "tint timers do not leak");
  });

  it("announces once per task with the newest text, assertively only for error plus needsAction", () => {
    const h = harness();
    h.bar.set(msg({ key: "a", severity: "info", text: "One" }));
    h.bar.set(msg({ key: "b", severity: "warning", text: "Two" }));
    h.bar.set(msg({ key: "c", severity: "error", text: "Three" }));
    assert.deepEqual(h.politeWrites, [], "nothing is written before the task ends");
    h.flush();
    assert.deepEqual(h.politeWrites, ["Error: App: Three"], "one write, newest text wins");
    assert.deepEqual(h.assertiveWrites, []);

    h.bar.set(msg({ key: "d", severity: "error", text: "Act now", needsAction: true }));
    h.bar.set(msg({ key: "e", severity: "warning", needsAction: true, text: "Warn" }));
    h.flush();
    assert.deepEqual(h.assertiveWrites, ["Error: App: Act now"]);
    assert.deepEqual(h.politeWrites, ["Error: App: Three", "Warning: App: Warn"]);

    h.bar.set(msg({ key: "c", severity: "error", text: "Three" }));
    h.flush();
    assert.deepEqual(h.politeWrites, ["Error: App: Three", "Warning: App: Warn"], "an identical set is silent");
    h.bar.set(msg({ key: "f", severity: "warning", text: "Other chat", scope: { kind: "chat", chatId: "c2" } }));
    h.flush();
    assert.equal(h.politeWrites.at(-1), "Warning: Chat C-c2: Other chat");
  });

  it("opens only on a click or open(), Esc closes and returns focus to the toggle", () => {
    const h = harness();
    h.bar.set(msg({ severity: "error" }));
    h.clock.advance(100_000);
    assert.equal(h.bar.isOpen(), false, "never opens by itself");
    assert.equal(listOf(h).hidden, true);

    toggleOf(h).click();
    assert.equal(h.bar.isOpen(), true);
    assert.equal(listOf(h).hidden, false);
    assert.equal(toggleOf(h).getAttribute("aria-expanded"), "true");
    assert.equal(listOf(h).dataset.role, "message-list");
    assert.equal(listOf(h).getAttribute("role"), "dialog");
    const tabs = buttons(h.root, "mbar-tab");
    assert.deepEqual(tabs.map((tab) => [tab.textContent, tab.getAttribute("aria-selected")]), [
      ["Current", "true"],
      ["Recent", "false"],
    ]);
    assert.equal(h.doc.activeElement, tabs[0], "focus moves into the list");

    const prevented = tabs[0]!.dispatchBubbling("keydown", { key: "Escape" });
    assert.equal(prevented, true);
    assert.equal(h.bar.isOpen(), false);
    assert.equal(h.doc.activeElement, toggleOf(h));

    h.root.dispatch("keydown", { key: "Escape" });
    assert.equal(h.doc.activeElement, toggleOf(h), "Esc on a closed bar does nothing");

    one(h.root, "mbar-counts").click();
    assert.equal(h.bar.isOpen(), true, "the counts open the list too");
    buttonByText(h.root, "Recent")!.click();
    assert.equal(buttons(h.root, "mbar-tab")[1]!.getAttribute("aria-selected"), "true");
    h.bar.close();
    assert.equal(h.bar.isOpen(), false);
    h.bar.open("recent");
    assert.equal(buttons(h.root, "mbar-tab")[1]!.getAttribute("aria-selected"), "true");
    h.bar.close();
    h.bar.open();
    assert.equal(buttons(h.root, "mbar-tab")[0]!.getAttribute("aria-selected"), "true", "reopens on Current");
  });

  it("toggles the list from a click anywhere on the row except interactive controls", () => {
    const h = harness();
    h.bar.set(msg({ key: "row", severity: "error", text: "Plain line", actions: [{ id: "retry", label: "Retry" }] }));
    assert.equal(h.bar.isOpen(), false);

    // A click on the line's plain text bubbles to the row and opens the list.
    lineOf(h).dispatchBubbling("click");
    assert.equal(h.bar.isOpen(), true);
    assert.equal(listOf(h).hidden, false);
    assert.equal(toggleOf(h).getAttribute("aria-expanded"), "true");
    assert.equal(h.doc.activeElement, buttons(h.root, "mbar-tab")[0], "focus moves into the list");

    // A second row click closes it and returns focus to the toggle.
    lineOf(h).dispatchBubbling("click");
    assert.equal(h.bar.isOpen(), false);
    assert.equal(listOf(h).hidden, true);
    assert.equal(toggleOf(h).getAttribute("aria-expanded"), "false");
    assert.equal(h.doc.activeElement, toggleOf(h));

    // The chevron and counts each toggle once (no double toggle when bubbled).
    toggleOf(h).dispatchBubbling("click");
    assert.equal(h.bar.isOpen(), true, "the toggle opens once");
    h.bar.close();
    one(h.root, "mbar-counts").dispatchBubbling("click");
    assert.equal(h.bar.isOpen(), true, "the counts open once");
    h.bar.close();

    // An action button keeps its own action and never opens the list.
    buttons(lineOf(h), "mbar-action")[0]!.dispatchBubbling("click");
    assert.deepEqual(h.calls.actions, [["row", "retry"]]);
    assert.equal(h.bar.isOpen(), false);

    // A field link activates its field instead of toggling.
    const field = harness();
    field.bar.set(msg({ key: "field", severity: "warning", text: "Pick a model", scope: { kind: "field", field: "option:model" } }));
    const link = one(lineOf(field), "mbar-text");
    assert.equal(link.getAttribute("role"), "button");
    link.dispatchBubbling("click");
    assert.deepEqual(field.calls.fields, ["option:model"]);
    assert.equal(field.bar.isOpen(), false);

    // Only a primary-button click toggles.
    const primary = harness();
    primary.bar.set(msg({ key: "primary", severity: "warning", text: "Row" }));
    primary.root.dispatchBubbling("click", { button: 2 });
    assert.equal(primary.bar.isOpen(), false);
    primary.root.dispatchBubbling("click", { button: 0 });
    assert.equal(primary.bar.isOpen(), true);

    // A click inside the open list never toggles the row.
    const inside = listOf(primary).find((node) => node.tag === "li")!;
    inside.dispatchBubbling("click");
    assert.equal(primary.bar.isOpen(), true, "a list click keeps the list open");

    // The quiet bar row is clickable too; its toggle still opens the list.
    const empty = harness();
    assert.equal(lineText(empty), "No current messages");
    empty.root.dispatchBubbling("click");
    assert.equal(empty.bar.isOpen(), true, "a quiet row click opens the list");
    empty.bar.close();
    toggleOf(empty).dispatchBubbling("click");
    assert.equal(empty.bar.isOpen(), true, "the quiet bar's toggle still opens");
  });

  it("groups the Current tab by scope label with the unlabelled group first", () => {
    const h = harness();
    h.bar.set(msg({ key: "1", text: "App one", scope: { kind: "app" }, severity: "error", now: 10 }));
    h.bar.set(msg({ key: "2", text: "Chat two", scope: { kind: "chat", chatId: "c2" }, now: 20 }));
    h.bar.set(msg({ key: "3", text: "Here", scope: { kind: "chat", chatId: "c1" }, now: 5 }));
    h.bar.set(msg({ key: "4", text: "App four", scope: { kind: "app" }, severity: "info", now: 30 }));
    h.bar.set(msg({ key: "5", text: "Chat two b", scope: { kind: "chat", chatId: "c2" }, severity: "info", now: 40 }));
    h.bar.open();
    assert.deepEqual(entryTexts(h), ["Here", "App one", "App four", "Chat two", "Chat two b"]);
    const scopes = entriesOf(h).map((entry) => findAll(entry, "mbar-scope")[0]?.textContent ?? "");
    assert.deepEqual(scopes, ["", "App · ", "App · ", "Chat C-c2 · ", "Chat C-c2 · "]);
  });

  it("renders actions, Jump to, Go to and Details as buttons that call back", () => {
    const h = harness();
    const timeline: MessageAnchor = { kind: "timeline", rowId: "row-1" };
    const card: MessageAnchor = { kind: "card", cardId: "card-1" };
    h.bar.set(msg({
      key: "t", text: "T", severity: "error", now: 3, anchor: timeline, diagnosticRef: 7,
      actions: [{ id: "retry", label: "Retry" }],
    }));
    h.bar.set(msg({ key: "g", text: "G", severity: "warning", now: 2, anchor: card }));
    h.bar.set(msg({ key: "p", text: "P", severity: "info", now: 1 }));
    // The line shows the error.
    assert.deepEqual(buttons(lineOf(h), "mbar-action").map((b) => b.textContent), ["Jump to", "Retry", "Details"]);
    buttons(lineOf(h), "mbar-action")[1]!.click();
    buttons(lineOf(h), "mbar-action")[2]!.click();
    buttonByText(lineOf(h), "Jump to")!.click();
    assert.deepEqual(h.calls.actions, [["t", "retry"], ["t", "details"]]);
    assert.deepEqual(h.calls.jumps, [timeline]);

    h.bar.open();
    const rows = entriesOf(h);
    assert.deepEqual(buttons(rows[0]!, "mbar-action").map((b) => b.textContent), ["Jump to", "Retry", "Details"]);
    assert.deepEqual(buttons(rows[1]!, "mbar-action").map((b) => b.textContent), ["Go to"], "Details only with diagnosticRef");
    assert.deepEqual(buttons(rows[2]!, "mbar-action").map((b) => b.textContent), []);
    buttonByText(rows[1]!, "Go to")!.click();
    assert.deepEqual(h.calls.gos, [card]);
    assert.equal(h.bar.isOpen(), false, "navigating closes the overlay");
  });

  it("omits Jump to and Go to when the host gave no handler, and never doubles Details", () => {
    const h = harness({ withHandlers: false });
    h.bar.set(msg({
      severity: "error", anchor: { kind: "timeline", rowId: "r" }, diagnosticRef: 1,
      actions: [{ id: "details", label: "Details" }],
    }));
    assert.deepEqual(buttons(lineOf(h), "mbar-action").map((b) => b.textContent), ["Details"]);
  });

  it("offers dismiss only for dismissible messages", () => {
    const h = harness();
    h.bar.set(msg({ key: "n", text: "Sticky", severity: "error", dismissible: false, now: 2 }));
    h.bar.set(msg({ key: "y", text: "Closable", severity: "warning", dismissible: true, now: 1 }));
    assert.equal(buttons(lineOf(h), "mbar-dismiss").length, 0);
    h.bar.open();
    const rows = entriesOf(h);
    assert.equal(buttons(rows[0]!, "mbar-dismiss").length, 0);
    assert.equal(buttons(rows[1]!, "mbar-dismiss").length, 1);
    buttons(rows[1]!, "mbar-dismiss")[0]!.click();
    assert.deepEqual(h.calls.dismissed, ["y"]);
    assert.deepEqual(entryTexts(h), ["Sticky"]);
    h.bar.close();
    h.bar.clear("n");
    h.bar.set(msg({ key: "line", text: "On the line", dismissible: true }));
    buttons(lineOf(h), "mbar-dismiss")[0]!.click();
    assert.deepEqual(h.calls.dismissed, ["y", "line"]);
    assert.equal(lineText(h), "No current messages");
  });

  it("opening the list empties the line so content and controls are never shown twice", () => {
    const h = harness();
    assert.equal(lineText(h), "No current messages", "the closed empty line carries the quiet sentence");
    h.bar.open();
    assert.equal(lineOf(h).children.length, 0, "the open list owns the content");
    h.bar.close();
    assert.equal(lineText(h), "No current messages", "closing restores the quiet sentence");

    h.bar.set(msg({
      key: "a", text: "First", severity: "error", dismissible: true,
      anchor: { kind: "timeline", rowId: "r" }, now: 1,
    }));
    assert.equal(lineText(h), "First");
    assert.equal(buttons(lineOf(h), "mbar-dismiss").length, 1);
    h.bar.open();
    assert.equal(lineOf(h).children.length, 0, "the open list owns the text and actions");
    assert.equal(buttons(lineOf(h), "mbar-action").length, 0);
    h.bar.close();
    assert.equal(lineText(h), "First");
    assert.equal(buttons(lineOf(h), "mbar-dismiss").length, 1);
  });

  it("renders detail as text only and clamps long detail behind Show more", () => {
    const h = harness();
    const hostile = `<img src=x onerror="alert(1)"><b>bold</b>\nsecond line`;
    h.bar.set(msg({ key: "d", text: "<i>headline</i>", detail: hostile, severity: "error" }));
    h.bar.open();
    const detail = one(listOf(h), "mbar-detail");
    assert.equal(detail.tag, "pre");
    assert.equal(detail.textContent, hostile);
    assert.equal(detail.innerHTML, "", "never parsed as HTML");
    assert.equal(detail.children.length, 0);
    assert.equal(entryTexts(h)[0], "<i>headline</i>");
    assert.equal(buttonByText(listOf(h), "Show more"), undefined, "short detail is not clamped");

    const long = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
    h.bar.set(msg({ key: "long", text: "Long", detail: long, severity: "warning" }));
    const longDetail = (): Element => findAll(listOf(h), "mbar-detail").find((node) => node.textContent === long)!;
    assert.equal(longDetail().dataset.expanded, "false");
    buttonByText(listOf(h), "Show more")!.click();
    assert.equal(longDetail().dataset.expanded, "true");
    assert.ok(buttonByText(listOf(h), "Show less"));
    buttonByText(listOf(h), "Show less")!.click();
    assert.equal(longDetail().dataset.expanded, "false");
  });

  it("keeps two Recent occurrences of one key with separate DOM ids and Show-more state", () => {
    const h = harness();
    const long = Array.from({ length: 12 }, (_, i) => `line ${i}`).join("\n");
    const transient = (text: string): UserMessage => msg({
      key: "notice", text, detail: long, lifetime: "transient", severity: "warning", now: h.clock.now,
    });
    h.bar.set(transient("First"));
    h.clock.advance(TRANSIENT_MS);
    h.bar.refresh();
    h.bar.set(transient("Second"));
    h.clock.advance(TRANSIENT_MS);
    h.bar.refresh();
    h.bar.open("recent");

    const entries = entriesOf(h);
    assert.equal(entries.length, 2, "both occurrences stay in Recent");
    assert.deepEqual(entryTexts(h), ["Second", "First"]);
    assert.equal(new Set(entries.map((entry) => entry.id)).size, 2, "each occurrence has its own DOM id");
    const detailIds = entries.map((entry) => findAll(entry, "mbar-detail")[0]!.id);
    assert.equal(new Set(detailIds).size, 2, "each occurrence has its own detail id");

    buttons(entries[0]!, "mbar-more")[0]!.click();
    const expanded = entriesOf(h).map((entry) => findAll(entry, "mbar-detail")[0]!.dataset.expanded);
    assert.deepEqual(expanded, ["true", "false"], "Show more expands only the clicked occurrence");
  });

  it("links one field marker to the most severe current field message", () => {
    const h = harness();
    const field: FieldRef = "composer";
    assert.equal(h.bar.markerFor(field), null);
    h.bar.set(msg({ key: "w", text: "Careful", severity: "warning", scope: { kind: "field", field }, now: 1 }));
    const marker = h.bar.markerFor(field) as unknown as Element;
    assert.ok(marker);
    assert.equal(marker.tag, "span");
    assert.ok(marker.className.split(/\s+/).includes("mbar-marker"));
    assert.equal(marker.dataset.severity, "warning");

    h.bar.set(msg({ key: "e", text: "Broken", severity: "error", scope: { kind: "field", field }, now: 0 }));
    assert.equal(h.bar.markerFor(field), marker as unknown as HTMLElement, "the marker element is stable");
    assert.equal(marker.dataset.severity, "error");
    h.bar.open();
    const broken = entriesOf(h).find((entry) => entry.dataset.key === "e")!;
    assert.ok(broken.id.startsWith("mbar-"));
    assert.equal(marker.getAttribute("aria-describedby"), broken.id);
    h.bar.close();

    // A message about another field or a transient one gives no marker.
    assert.equal(h.bar.markerFor("option:model"), null);
    h.bar.set(msg({ key: "t", severity: "error", lifetime: "transient", scope: { kind: "field", field: "option:model" }, now: h.clock.now }));
    assert.equal(h.bar.markerFor("option:model"), null);

    marker.click();
    assert.equal(h.bar.isOpen(), true, "clicking the marker opens the list");
    const target = entriesOf(h).find((entry) => entry.dataset.key === "e")!;
    assert.deepEqual(target.scrollCalls, [{ block: "nearest" }], "scrolled to the entry");
    assert.equal(h.doc.activeElement !== null, true);

    h.bar.clear("e");
    h.bar.clear("w");
    assert.equal(h.bar.markerFor(field), null);
    assert.equal(marker.isConnected, false);
  });

  it("calls focusField when a field entry is clicked and closes the list", () => {
    const h = harness();
    h.bar.set(msg({ key: "f", text: "Pick a model", severity: "warning", scope: { kind: "field", field: "option:model" } }));
    h.bar.set(msg({
      key: "chat", text: "Anchored", severity: "info", scope: { kind: "chat", chatId: "c1" },
      anchor: { kind: "field", field: "composer" },
    }));
    h.bar.set(msg({ key: "plain", text: "Plain", severity: "info" }));
    h.bar.open();
    const rows = entriesOf(h);
    const textSpan = (row: Element): Element => findAll(row, "mbar-text")[0]!;
    textSpan(rows.find((r) => r.dataset.key === "plain")!).click();
    assert.deepEqual(h.calls.fields, [], "a non-field entry does nothing");
    textSpan(rows.find((r) => r.dataset.key === "f")!).click();
    assert.deepEqual(h.calls.fields, ["option:model"]);
    assert.equal(h.bar.isOpen(), false);
    h.bar.open();
    textSpan(entriesOf(h).find((r) => r.dataset.key === "chat")!).click();
    assert.deepEqual(h.calls.fields, ["option:model", "composer"], "an anchored field counts as a field entry");
  });

  it("refresh re-evaluates scope labels when the view changes", () => {
    const h = harness();
    h.bar.set(msg({ text: "In c1", scope: { kind: "chat", chatId: "c1" } }));
    assert.equal(findAll(lineOf(h), "mbar-scope").length, 0);
    h.view.chatId = "c2";
    h.bar.refresh();
    assert.equal(textOf(lineOf(h)).includes("Chat C-c1"), false, "another chat's warning left the line");
    assert.equal(lineText(h), "No current messages", "the quiet sentence replaces the hidden message");
    h.bar.open();
    assert.equal(textOf(one(listOf(h), "mbar-scope")), "Chat C-c1 · ");
  });

  it("dispose removes the bar, stops timers and ignores later calls", () => {
    const h = harness();
    h.bar.set(msg({ lifetime: "transient", now: h.clock.now }));
    h.bar.set(msg({ severity: "error" }));
    h.bar.dispose();
    h.bar.dispose();
    assert.equal(h.mount.children.length, 0);
    assert.equal(h.clock.pending(), 0);
    h.flush();
    assert.deepEqual(h.politeWrites.filter((write) => write !== ""), [], "no announcement after dispose");
    h.bar.set(msg());
    h.bar.open();
    assert.equal(h.bar.isOpen(), false);
    assert.equal(h.bar.markerFor("composer"), null);
  });
});
