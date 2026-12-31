// What stands beside a chat, worked out once for the terminal and the web app.

import assert from "node:assert/strict";
import type { CardSummary, ChildRowSummary } from "../src/agentOverview/contract.js";
import { createChatFeed, type ChatFeed } from "../src/client/chatFeed.js";
import { chatSidebar, sidebarIsBusy, sidebarSections, type ChatSidebar } from "../src/client/chatSidebar.js";
import type { GitStatus } from "../src/wire/gitView.js";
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
    const sidebar = chatSidebar(feedOf(), card([]), "main", undefined)!;
    assert.deepEqual(sidebar, { title: "Card title", facts: ["Agent", "main", "Working"], running: [] });
    assert.equal(sidebarIsBusy(sidebar), false);
    assert.equal(chatSidebar(createChatFeed(), undefined, "main", undefined), undefined, "no chat is shown");
  });

  it("gives the context use, with a warning from 80 percent on", () => {
    const context = (usage: object) => chatSidebar(feedOf([], { usage }), undefined, undefined, undefined)!.context;
    assert.deepEqual(context({ used: 50_000, size: 200_000, cost: { amount: 1.5, currency: "USD" } }), { tokens: "50k/200k", share: 0.25, cost: "$1.5", full: false });
    assert.equal(context({ used: 160_000, size: 200_000 })!.full, true);
    assert.deepEqual(context({ used: 900 }), { tokens: "900 tokens", cost: "", full: false }, "no share without a window size");
    assert.equal(context({}), undefined);
  });

  it("gives the usage limits of the account with their reset time", () => {
    const now = new Date(2027, 0, 5, 12).getTime();
    const feed = feedOf();
    const quota = (pools: object[] | null) => {
      feed.apply({ t: "turn", chatId: "c1", phase: "idle", ready: true, stateWord: null, quota: pools === null ? null : { pools } } as unknown as HostMessage);
      return chatSidebar(feed, undefined, undefined, undefined, now)!.quota;
    };
    const plan = { label: "Plan", meters: [
      { label: "5-hour limit", percent: 85, resetsAt: now + 3_600_000, level: "warning" },
      { label: "Weekly limit", percent: 12, resetsAt: now - 1 },
    ] };
    assert.deepEqual(quota([plan]), [
      { label: "5-hour limit", percent: "85%", share: 0.85, about: "Resets today at 13:00", warn: true },
      { label: "Weekly limit", percent: "", about: "Has reset", warn: false },
    ]);
    const extra = { label: "Extra usage", note: "Not available", meters: [{ label: "Cap", amount: "1.00 USD of 5.00 USD" }] };
    assert.deepEqual(quota([plan, extra])![2], { label: "Extra usage: Cap", percent: "", about: "Not available · 1.00 USD of 5.00 USD", warn: false });
    assert.equal(quota(null), undefined);
  });

  it("shows the last plan and its progress", () => {
    const plan = (...items: object[]) => chatSidebar(feedOf(items), undefined, undefined, undefined)!.plan;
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
    ]), undefined, undefined)!;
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

  it("lists the messages that wait, the held one first, and not those on their way", () => {
    const feed = feedOf([]);
    assert.equal(chatSidebar(feed, undefined, undefined, undefined)!.queue, undefined);
    const row = (id: string, more = {}) => ({ id, preview: `text ${id}`, truncated: false, attachments: 0, ...more });
    const show = (items: unknown[], more = {}) => { feed.apply({ t: "queued-prompts", chatId: "c1", count: 3, items, ...more } as unknown as HostMessage); };
    show([row("sent", { state: "sent" })]);
    assert.equal(chatSidebar(feed, undefined, undefined, undefined)!.queue, undefined);
    show([row("sent", { state: "sent" }), row("a"), row("b", { preview: "", attachments: 1 }), row("c"), row("late", { state: "scheduled", sendAt: 0, held: "late" })], { paused: true });
    const { total, rows, actions } = chatSidebar(feed, undefined, undefined, undefined)!.queue!;
    assert.equal(total, "3 queued, paused, 1 scheduled");
    assert.deepEqual(rows.map(({ text, held }) => [text, held]), [["text late", true], ["text a", false], ["1 file", false], ["text c", false]]);
    assert.match(rows[0]!.state, /^Not sent\./);
    assert.deepEqual(actions.map(({ label }) => label), ["Send queued", "Discard"]);
    assert.deepEqual(rows.slice(0, 2).map(row => row.actions.map(({ label }) => label)), [["Send now", "Edit", "Remove"], ["Remove"]]);
    show([row("a")], { sendNowOffered: true });
    const running = chatSidebar(feed, undefined, undefined, undefined)!.queue!;
    assert.deepEqual(running.actions.map(({ run }) => run), [{ command: "chat/queue-clear" }]);
    assert.deepEqual(running.rows[0]!.actions.map(({ run }) => run), [{ command: "chat/queue-send", id: "a" }, { command: "chat/queue-remove", id: "a" }]);
  });
});

describe("chat sidebar headings", () => {
  const base = (more: Partial<ChatSidebar> = {}): ChatSidebar => ({ title: "Chat", facts: [], running: [], ...more });
  const ids = (sidebar: ChatSidebar) => sidebarSections(sidebar).map(({ id }) => id);

  it("keeps today's order and leaves out absent sections", () => {
    assert.deepEqual(sidebarSections(base()), []);
    assert.deepEqual(ids(base({
      running: [{ key: "k", label: "Work", about: "Terminal · Running", needsInput: false, depth: 0 }],
      plan: { rowId: "p", progress: "1 of 2", entries: [] },
      queue: { total: "2 queued", actions: [], rows: [] },
      quota: [{ label: "5-hour limit", percent: "85%", share: 0.85, about: "", warn: true }],
      context: { tokens: "50k/200k", cost: "", full: false, share: 0.25 },
    })), ["context", "quota", "queue", "plan", "running"]);
  });

  it("gives context its percentage and the warning only when full", () => {
    const context = (context: NonNullable<ChatSidebar["context"]>) => sidebarSections(base({ context }))[0]!;
    assert.deepEqual(context({ tokens: "50k/200k", cost: "", full: false, share: 0.25 }), { id: "context", label: "Context", fact: "25%" });
    assert.deepEqual(context({ tokens: "900", cost: "", full: false }), { id: "context", label: "Context", fact: "" });
    assert.deepEqual(context({ tokens: "160k/200k", cost: "", full: true, share: 0.8 }), { id: "context", label: "Context", fact: "80%", warning: "Nearly full" });
  });

  it("gives plan usage the highest known percentage and warns on any limit", () => {
    const quota = (quota: NonNullable<ChatSidebar["quota"]>) => sidebarSections(base({ quota }))[0]!;
    assert.deepEqual(quota([
      { label: "Weekly", percent: "12%", share: 0.12, about: "", warn: false },
      { label: "5-hour", percent: "85%", share: 0.85, about: "", warn: true },
    ]), { id: "quota", label: "Plan usage", fact: "85%", warning: "Near limit" });
    assert.deepEqual(quota([{ label: "Cap", percent: "", about: "1 USD of 5 USD", warn: true }]),
      { id: "quota", label: "Plan usage", fact: "", warning: "Near limit" }, "the warning stands without a percentage");
    assert.deepEqual(quota([{ label: "Cap", percent: "", about: "1 USD of 5 USD", warn: false }]),
      { id: "quota", label: "Plan usage", fact: "" });
  });

  it("gives queued the total, or the waiting count when it is empty, and warns on a held message", () => {
    const row = (held = false) => ({ id: "q", text: "later", truncated: false, state: held ? "Not sent" : "", held, actions: [] });
    const queue = (total: string, rows: ReturnType<typeof row>[]) => sidebarSections(base({ queue: { total, rows, actions: [] } }))[0]!;
    assert.deepEqual(queue("2 queued, 1 scheduled", [row(), row()]), { id: "queue", label: "Queued", fact: "2 queued, 1 scheduled" });
    assert.deepEqual(queue("", [row()]), { id: "queue", label: "Queued", fact: "1" });
    assert.deepEqual(queue("2 queued", [row(true), row()]), { id: "queue", label: "Queued", fact: "2 queued", warning: "Held" });
  });

  it("gives plan the progress and running its count and a needs-input warning", () => {
    assert.deepEqual(sidebarSections(base({ plan: { rowId: "p", progress: "1 of 3", entries: [] } })),
      [{ id: "plan", label: "Plan", fact: "1 of 3" }]);
    assert.deepEqual(sidebarSections(base({ plan: { rowId: "p", progress: "", entries: [] } })),
      [{ id: "plan", label: "Plan", fact: "" }]);
    const work = (needsInput: boolean) => ({ key: "k", label: "Work", about: "", needsInput, depth: 0 });
    assert.deepEqual(sidebarSections(base({ running: [work(false), work(false)] })),
      [{ id: "running", label: "Running", fact: "2" }]);
    assert.deepEqual(sidebarSections(base({ running: [work(false), work(true)] })),
      [{ id: "running", label: "Running", fact: "2", warning: "Needs input" }]);
  });

  it("lists the uncommitted changes of the project last, without asking for attention", () => {
    const files = Array.from({ length: 11 }, (_none, at) => ({ path: `src/f${at}.ts`, kind: "modified" as const }));
    const git = { state: "ready", changed: 14, files: [{ path: "tools/other/", kind: "untracked" }, { path: "b.ts", oldPath: "a.ts", kind: "moved" }, ...files] } as const;
    const sidebar = chatSidebar(feedOf(), card([]), "main", git)!;
    assert.deepEqual(sidebar.changes!.files.slice(0, 3), [
      { path: "tools/other/", name: "other/", about: "tools", letter: "?", kind: "New, not in git" },
      { path: "b.ts", name: "b.ts", about: "from a.ts", letter: "R", kind: "Moved" },
      { path: "src/f0.ts", name: "f0.ts", about: "src", letter: "M", kind: "Modified" },
    ]);
    assert.deepEqual([sidebar.changes!.files.length, sidebar.changes!.more], [10, 4]);
    assert.deepEqual(sidebarSections(sidebar).at(-1), { id: "changes", label: "Uncommitted changes", fact: "14 changed" });
    assert.equal(sidebarIsBusy(sidebar), false);
    const last = (git: GitStatus | undefined) => sidebarSections(chatSidebar(feedOf(), card([]), "main", git)!).at(-1);
    const bare = (fact: string) => ({ id: "changes", label: "Uncommitted changes", fact, bare: true });
    assert.deepEqual(last({ state: "ready", changed: 0, files: [] }), bare("none"));
    for (const state of ["failed", "refused"] as const) assert.deepEqual(last({ state }), bare("not available"), "never said as none");
    for (const nothing of [undefined, { state: "unavailable" }] as const) assert.equal(last(nothing), undefined);
  });
});
