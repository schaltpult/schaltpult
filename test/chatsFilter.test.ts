// The filter of the Chats pane on the shared fake DOM: the real pane with two
// projects, its button and its box.

import assert from "node:assert/strict";
import { resolve } from "node:path";
import { buildAgentGroups } from "../src/agentOverview/agentGroups.js";
import { filterChat } from "../src/agentOverview/search.js";
import type { ChildRowSummary, OverviewSnapshot } from "../src/agentOverview/contract.js";
import type { ProjectGroup } from "../src/agentOverview/projectFeed.js";
import { Element, loadWebviewModule, minimalContext } from "./support/fakeDom.js";
import { loadFeature } from "./support/featureHarness.js";
import { card, snapshotOf } from "./support/overviewFixtures.js";

const child = (childId: string, title: string, hidden = false): ChildRowSummary => ({
  childId, title, workStateTag: "running", errorTag: false, unread: false, needsInput: false,
  cancelPermitted: false, depth: 1, ancestorTitles: [], ancestorIds: [], hidden,
});
const own = [
  card({ chatId: "a", title: "Fix login", directoryLabel: "one" }),
  card({ chatId: "b", title: "Write docs", directoryLabel: "one", children: [child("k1", "Login reviewer", true), child("k2", "Spell checker")] }),
];
const feed = [{
  projectId: "two", name: "two", directory: "/two",
  cards: [{ chatId: "z", title: "Login page", agentDisplayName: "codex", primary: "ready" }],
}] as unknown as ProjectGroup[];

function setup(memory: { chatsQuery?: string } = {}) {
  const env = minimalContext();
  const make = (tag: string): Element => {
    const element = new Element(tag);
    element.ownerDocument = env.document;
    return element;
  };
  const region = make("section");
  const rows = make("div");
  const button = make("button");
  region.append(button, rows);
  env.root.append(region);
  const sent: { command: string; chatId?: string }[] = [];
  const opened: string[] = [];
  const changes: boolean[] = [];
  let emit: (snapshot: OverviewSnapshot) => void = () => {};
  const model = buildAgentGroups({
    open: { projectId: "one", name: "one", directory: "/one", cards: own }, feed, current: true, collapsed: new Set(["two"]), subagents: "waiting",
  });
  const { mountOverviewView } = loadWebviewModule(env.context, resolve(__dirname, "../src/webview/overviewMount.js")) as {
    mountOverviewView(args: unknown): { view: unknown; dispose(): void };
  };
  const { view, dispose } = mountOverviewView({
    root: rows,
    bridge: { post: (intent: { command: string }) => sent.push(intent), subscribe: (listener: typeof emit) => { emit = listener; return () => {}; }, ready: () => {} },
    groups: {
      model: () => model, subscribe: () => () => {}, hrefOf: () => "/", open: (target: { chatId: string }) => opened.push(target.chatId),
      newChat: () => {}, setCollapsed: () => {},
    },
  });
  emit(snapshotOf(1, own));
  const filter = loadFeature<{ apply(): void; isOpen(): boolean; close(): void }>("chatsFilter", env, {
    region, rows, button, view, memory, changed: (open: boolean) => changes.push(open),
  });
  const input = region.querySelector(".pane-filter-input")!;
  const shown = (selector: string): string[] => rows.querySelectorAll(selector).filter((element: Element) => {
    for (let at: Element | undefined = element; at !== undefined && at !== rows; at = at.parent) if (at.hasAttribute("hidden")) return false;
    return true;
  }).map((element: Element) => element.textContent ?? "");
  const key = (target: Element, name: string): void => { target.dispatch("keydown", { key: name, target, preventDefault() {}, stopPropagation() {} }); };
  const type = (text: string): void => { input.value = text; input.dispatch("input"); };
  return { env, region, rows, button, input, filter, memory, sent, opened, changes, shown, key, type, dispose, emit: (snapshot: OverviewSnapshot) => { emit(snapshot); filter.apply(); } };
}

describe("chats filter", () => {
  it("keeps a chat for its own words, or above the subagents that have them", () => {
    const find = (query: string) => filterChat(own[1]!, own[1]!.children!, ["one"], query.split(" "));
    assert.equal(find("docs one"), "whole");
    assert.deepEqual(find("docs reviewer"), new Set(["k1"]));
    assert.equal(find("docs nothing"), undefined);
  });

  it("hides chats, subagents and projects in place, also in a folded project", () => {
    const t = setup();
    assert.deepEqual(t.shown(".card-title"), ["Fix login", "Write docs"], "the other project is folded");
    t.button.click();
    t.type("LOGIN");
    assert.deepEqual(t.shown(".card-title"), ["Fix login", "Write docs", "Login page"]);
    assert.deepEqual(t.shown(".child-title"), ["Login reviewer"], "found although its branch is folded");
    t.type("two");
    assert.deepEqual(t.shown(".card-title"), ["Login page"]);
    assert.deepEqual(t.shown(".agent-group-name"), ["two"]);
    t.type("nothing");
    assert.deepEqual(t.shown(".card-title"), []);
    assert.equal(t.region.querySelector(".pane-filter-none")!.hasAttribute("hidden"), false);
    t.emit(snapshotOf(2, [...own, card({ chatId: "c", title: "Do nothing" })]));
    assert.deepEqual(t.shown(".card-title"), ["Do nothing"], "a new chat is filtered as well");
    assert.equal(t.region.querySelector(".pane-filter-none")!.hasAttribute("hidden"), true);
    t.filter.close();
    assert.deepEqual(t.shown(".card-title"), ["Fix login", "Write docs", "Do nothing"]);
    assert.deepEqual(t.shown(".child-title"), ["Spell checker"], "the fold is as it was");
    t.dispose();
  });

  it("opens the first match with Enter, a subagent rather than the chat above it", () => {
    const t = setup();
    t.button.click();
    t.type("reviewer");
    t.key(t.input, "Enter");
    assert.deepEqual(JSON.parse(JSON.stringify(t.sent.at(-1))), { command: "overview/select-child", chatId: "b", childId: "k1" });
    t.type("codex");
    t.key(t.input, "Enter");
    assert.deepEqual(t.opened, ["z"]);
    t.dispose();
  });

  it("the button and a typed letter show the box; Escape clears it, then takes it away", () => {
    const t = setup();
    const box = t.region.querySelector(".pane-filter")!;
    assert.equal(box.hasAttribute("hidden"), true);
    assert.equal(t.button.getAttribute("aria-expanded"), "false");
    const row = t.rows.querySelector(".card-main")!;
    row.focus();
    t.rows.dispatch("keydown", { key: "x" }, t.rows.querySelector(".card-menu")!);
    assert.equal(t.filter.isOpen(), false, "a button in a row keeps its keys");
    t.rows.dispatch("keydown", { key: "d" }, row);
    assert.equal(t.input.value, "d");
    assert.equal(t.env.document.activeElement, t.input);
    assert.equal(t.button.getAttribute("aria-expanded"), "true");
    t.key(t.input, "Escape");
    assert.equal(t.input.value, "");
    assert.equal(t.filter.isOpen(), true);
    t.key(t.input, "Escape");
    assert.equal(box.hasAttribute("hidden"), true);
    assert.equal(t.env.document.activeElement, t.button);
    assert.deepEqual(t.changes, [true, false]);
    t.dispose();
  });

  it("starts with the words from before a switch of project, in an open box", () => {
    const t = setup({ chatsQuery: "docs" });
    assert.equal(t.filter.isOpen(), true);
    assert.deepEqual(t.shown(".card-title"), ["Write docs"]);
    t.button.click();
    assert.equal(t.memory.chatsQuery, "");
    t.dispose();
  });
});
