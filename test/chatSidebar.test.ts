// What stands beside a chat, worked out once for the terminal and the web app.

import assert from "node:assert/strict";
import type { CardSummary, ChildRowSummary } from "../src/agentOverview/contract.js";
import { createChatFeed, type ChatFeed } from "../src/client/chatFeed.js";
import { chatSidebar, sidebarIsBusy } from "../src/client/chatSidebar.js";
import type { BackgroundItemView, HostMessage } from "../src/wire/protocol.js";

const entry = (content: string, status: string) => ({ content, status, priority: "medium", glyph: "○", statusLabel: status, priorityLabel: "Medium" });
const planRow = (id: string, entries: ReturnType<typeof entry>[], more = {}) => ({ type: "plan", id, entries, emptyLabel: "No plan", ...more });
const child = (childId: string, more: Partial<ChildRowSummary> = {}): ChildRowSummary => ({
  childId, title: childId, stateLabel: "Running", workStateTag: "running", errorTag: false, unread: false, needsInput: false, cancelPermitted: false,
  depth: 1, ancestorTitles: [], ancestorIds: [], hidden: false, ...more,
});
const card = (children: ChildRowSummary[]): CardSummary => ({ chatId: "c1", title: "Card title", agentDisplayName: "Agent", children }) as unknown as CardSummary;

function feedOf(items: object[] = [], more: { usage?: object; background?: BackgroundItemView[] } = {}): ChatFeed {
  const feed = createChatFeed();
  const apply = (frame: object): void => { feed.apply(frame as HostMessage); };
  apply({
    t: "view", view: "show-chat", chatId: "c1", cwd: "/p", bannerTitle: "Fix it", usage: more.usage ?? null,
    header: { title: "Fix it", agent: "Agent", directory: "/p", directoryLabel: "p", stateWord: "Working", backgroundItems: more.background ?? [] },
  });
  apply({ t: "snapshot", chatId: "c1", items });
  return feed;
}

describe("chat sidebar content", () => {
  it("names the chat and leaves out what the agent did not report", () => {
    const sidebar = chatSidebar(feedOf(), card([]), "main")!;
    assert.deepEqual(sidebar, { title: "Fix it", facts: ["Agent", "main", "Working"], running: [] });
    assert.equal(sidebarIsBusy(sidebar), false);
    assert.equal(chatSidebar(createChatFeed(), undefined, "main"), undefined, "no chat is shown");
  });

  it("gives the context use, with a warning from 80 percent on", () => {
    const context = (usage: object) => chatSidebar(feedOf([], { usage }), undefined, undefined)!.context;
    assert.deepEqual(context({ used: 50_000, size: 200_000, cost: { amount: 1.5, currency: "USD" } }), { tokens: "50k/200k", share: 0.25, cost: "$1.5", full: false });
    assert.equal(context({ used: 160_000, size: 200_000 })!.full, true);
    assert.deepEqual(context({ used: 900 }), { tokens: "900 tokens", cost: "", full: false }, "no share without a window size");
    assert.equal(context({}), undefined);
  });

  it("shows the last plan and its progress", () => {
    const plan = (...items: object[]) => chatSidebar(feedOf(items), undefined, undefined)!.plan;
    const found = plan(planRow("p1", [entry("old", "completed")]), planRow("p2", [entry("a", "completed"), entry("b", "in_progress"), entry("c", "pending")]), { type: "agent", id: "a1", text: "x" })!;
    assert.equal(found.rowId, "p2");
    assert.equal(found.progress, "1 of 3");
    assert.deepEqual(found.entries.map(({ content }) => content), ["a", "b", "c"]);
    assert.equal(plan(planRow("p1", [entry("old", "completed")]), planRow("p2", [])), undefined, "the agent emptied its plan");
    assert.equal(plan(planRow("p3", [], { markdown: "\n# Notes\n\n- one" }))!.text, "Notes");
  });

  it("lists active subagents and background work, a subagent only once", () => {
    const background: BackgroundItemView[] = [
      { key: "k1", kind: "subagent", label: "same", status: "Running", childId: "one", rowId: "r1", canStop: true },
      { key: "k2", kind: "terminal", label: "npm run dev", status: "Running", detail: "/p", rowId: "r2", terminalId: "t2", canStop: true },
      { key: "k3", kind: "other", label: "something", status: "Unknown" },
    ];
    const sidebar = chatSidebar(feedOf([], { background }), card([
      child("one"), child("two", { depth: 2, ancestorIds: ["one"], needsInput: true, workStateTag: "needs-input" }),
      child("done", { workStateTag: "idle", stateLabel: "Idle · finished" }), child("old", { historical: true }),
    ]), undefined)!;
    assert.deepEqual(sidebar.running.map(({ label, about, depth, needsInput }) => [label, about, depth, needsInput]), [
      ["one", "Subagent · Running", 0, false], ["two", "Subagent · Needs input", 1, true],
      ["npm run dev", "Terminal · Running · /p", 0, false], ["something", "Task · Unknown", 0, false],
    ]);
    assert.deepEqual(sidebar.running.map(({ target }) => target), [
      { kind: "child", childId: "one" }, { kind: "child", childId: "two" }, { kind: "row", rowId: "r2", terminalId: "t2" }, undefined,
    ]);
    assert.deepEqual(sidebar.running.map(({ stopRowId }) => stopRowId), ["r1", undefined, "r2", undefined]);
    assert.equal(sidebarIsBusy(sidebar), true);
  });
});
