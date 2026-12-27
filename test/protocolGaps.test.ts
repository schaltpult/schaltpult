// Plans and notices from v1 agents, tool calls that name another session, the
// paused state of a tool call, and the file of a Markdown plan.

import assert from "node:assert/strict";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import type { SessionUpdate } from "@agentclientprotocol/sdk/unstable";
import type { TuiMouseEvent } from "@earendil-works/pi-tui";
import type { ChatAggregate } from "../src/chat/chatTypes.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";
import type { PlanItem, SessionTarget, TimelineItem, ToolItem, ToolSessionBlock } from "../src/timeline/types.js";
import { createTheme } from "../src/tui/theme.js";
import { ChatRow } from "../src/tui/views/chatRow.js";
import { loadHostPanel, startChat, waitFor as waitForValue } from "./support/panelHostHarness.js";

const waitFor = (holds: () => boolean) => waitForValue(() => holds() || undefined, 5000);
const entry = (content: string) => ({ content, status: "pending", priority: "high" });
const markdownPlan = (content: string, path?: string) => ({
  sessionUpdate: "plan_update", plan: { type: "markdown", planId: "p", content, ...(path === undefined ? {} : { path }) },
});
const plansOf = (items: readonly TimelineItem[]) => items.filter((item): item is PlanItem => item.type === "plan");
const toolOf = (items: readonly TimelineItem[]) => items.find((item): item is ToolItem => item.type === "tool")!;
const sessionsOf = (items: readonly TimelineItem[]) =>
  (toolOf(items)?.blocks ?? []).filter((block): block is ToolSessionBlock => block.kind === "session");
const v1Tool = (sessionId: string) => ({
  sessionUpdate: "tool_call", toolCallId: "t", title: "Ask", content: [{ type: "session", sessionId }],
});

describe("plan operations from a v1 agent", () => {
  it("a plan keeps one row across turns, changes its form, and goes when removed", () => {
    const r = createV1TimelineReducer("c");
    r.apply(markdownPlan("# One", "/w/PLAN.md"));
    r.echoUser("next turn");
    r.apply(markdownPlan("# Two"));
    let [plan, ...more] = plansOf(r.snapshot());
    assert.equal(more.length, 0);
    assert.equal(plan!.markdown, "# Two");
    assert.equal("path" in plan!, false, "a plan sent without a file has none");

    r.apply({ sessionUpdate: "plan_update", plan: { type: "items", planId: "p", entries: [entry("a"), { ...entry("b"), status: "odd" }] } });
    [plan] = plansOf(r.snapshot());
    assert.equal(plan!.markdown, undefined);
    assert.deepEqual(plan!.entries.map(({ content }) => content), ["a"], "v1 statuses are a closed list");

    r.apply({ sessionUpdate: "plan_removed", planId: "unknown" });
    assert.equal(plansOf(r.snapshot()).length, 1);
    r.apply({ sessionUpdate: "plan_removed", planId: "p" });
    assert.deepEqual(r.snapshot().map(({ type }) => type), ["user"], "nothing is reported as unsupported");
  });

  it("the file of a plan is kept in both versions", () => {
    for (const updates of [[markdownPlan("# P", "/w/PLAN.md")], normalizeV2Update(markdownPlan("# P", "/w/PLAN.md"))]) {
      const r = createV1TimelineReducer("c");
      for (const update of updates) r.apply(update);
      assert.equal(plansOf(r.snapshot())[0]!.path, "/w/PLAN.md");
    }
  });
});

describe("a paused tool call", () => {
  const reduce = (r: ReturnType<typeof createV1TimelineReducer>, update: object) => normalizeV2Update(update).forEach(one => r.apply(one));
  const call = (over: object) => ({ sessionUpdate: "tool_call_update", toolCallId: "t", ...over });

  it("is its own state, can still be stopped, and runs again", () => {
    const r = createV1TimelineReducer("c");
    reduce(r, call({ title: "Watch", status: "paused", capabilities: { cancel: {} } }));
    const row = toolOf(r.snapshot());
    assert.equal(row.status, "paused");
    assert.deepEqual(r.cancelTargetOf(row.id), { toolCallId: "t" });
    reduce(r, call({ status: "in_progress" }));
    assert.equal(toolOf(r.snapshot()).status, "running");
  });

  it("ends with the turn like a running one, unless the agent lists it as background work", () => {
    const r = createV1TimelineReducer("c");
    reduce(r, call({ status: "paused" }));
    r.closeOpenRuns();
    assert.equal(toolOf(r.snapshot()).status, "done");
    r.setBackgroundTools(["t"]);
    assert.equal(toolOf(r.snapshot()).status, "paused", "it comes back as what the agent said");
    r.closeOpenRuns();
    r.markToolsCancelRequested();
    assert.equal(toolOf(r.snapshot()).status, "paused");
  });
});

describe("a tool call that names a session", () => {
  it("links it once it is known, follows its title, and keeps the link when it is gone", () => {
    const known = new Map<string, SessionTarget>();
    const r = createV1TimelineReducer("c", { sessionTarget: id => known.get(id) });
    r.apply(v1Tool("s2"));
    assert.deepEqual(sessionsOf(r.snapshot()), [{ kind: "session", sessionId: "s2", label: "Session s2" }]);
    assert.deepEqual(r.refreshSessionLinks(), []);

    known.set("s2", { label: "Reader", childId: "c1" });
    assert.equal(r.refreshSessionLinks().length, 1);
    assert.deepEqual(sessionsOf(r.snapshot())[0]!.open, { childId: "c1" });
    assert.deepEqual(r.refreshSessionLinks(), [], "nothing changed, nothing is sent");

    known.set("s2", { label: "Writer", childId: "c1" });
    r.refreshSessionLinks();
    known.clear();
    r.refreshSessionLinks();
    assert.equal(sessionsOf(r.snapshot())[0]!.label, "Writer");
    assert.deepEqual(sessionsOf(r.snapshot())[0]!.open, { childId: "c1" });
  });
});

describe("a live v1 chat", () => {
  /** The real connection, with its parser of agent updates. */
  async function start() {
    const raised: { code: string; scope: unknown }[] = [];
    const messages = { raise: (code: string, scope: unknown) => { raised.push({ code, scope }); return undefined; }, clear: () => true, diagnose: () => 1 };
    const h = loadHostPanel(undefined, undefined, { aggregateDeps: () => ({ messages }) });
    const chatId = await startChat(h);
    const { mock } = h.toolsFor(chatId);
    await h.receive({ command: "chat/send", chatId, text: "go" });
    await waitFor(() => mock.received.prompt.length === 1);
    const chat = h.registry.get(chatId)!.chat as ChatAggregate;
    return { h, chatId, mock, chat, raised };
  }

  it("tells the agent that it takes plans and notices, and shows a plan", async () => {
    const { h, mock, chat } = await start();
    try {
      const { clientCapabilities } = mock.received.initialize[0]!;
      assert.deepEqual(clientCapabilities?.plan, {});
      assert.deepEqual(clientCapabilities?.session?.notices, {});
      mock.emitSessionUpdate("s1", markdownPlan("# P", "/w/PLAN.md") as SessionUpdate);
      await waitFor(() => plansOf(chat.snapshot().items)[0]?.path === "/w/PLAN.md");
    } finally { await h.dispose(); }
  });

  it("raises notices of the chat and of a subagent as messages, never as rows", async () => {
    const { h, chatId, mock, chat, raised } = await start();
    try {
      mock.announceSubagent("s1", "kid", { title: "Reader" });
      mock.emitSessionUpdate("s1", { sessionUpdate: "notice", severity: "warning", title: "Server away" } as SessionUpdate);
      mock.sendChildUpdate("kid", { sessionUpdate: "notice", severity: "info", title: "Kid says" } as SessionUpdate);
      await waitFor(() => raised.length === 2);
      const [kid] = chat.childNodes();
      assert.deepEqual(raised, [
        { code: "agent.notice", scope: { kind: "chat", chatId } },
        { code: "agent.notice", scope: { kind: "chat", chatId, childId: kid!.childId } },
      ]);
      assert.equal(chat.snapshot().items.some(item => item.type === "notice"), false);
      assert.deepEqual(kid!.snapshot().items, []);
    } finally { await h.dispose(); }
  });

  it("links a session named before its announcement, and the way back from the subagent", async () => {
    const { h, mock, chat } = await start();
    try {
      mock.emitSessionUpdate("s1", v1Tool("kid") as SessionUpdate);
      await waitFor(() => sessionsOf(chat.snapshot().items)[0]?.label === "Session kid");
      mock.announceSubagent("s1", "kid", { title: "Reader" });
      await waitFor(() => sessionsOf(chat.snapshot().items)[0]?.open !== undefined);
      const [kid] = chat.childNodes();
      assert.deepEqual(sessionsOf(chat.snapshot().items)[0], { kind: "session", sessionId: "kid", label: "Reader", open: { childId: kid!.childId } });
      mock.sendChildUpdate("kid", v1Tool("s1") as SessionUpdate);
      await waitFor(() => kid!.snapshot().items.length === 1);
      assert.deepEqual(sessionsOf(kid!.snapshot().items)[0]!.open, {}, "no childId: the root conversation");
    } finally { await h.dispose(); }
  });
});

describe("in the terminal client", () => {
  const draw = (item: object, opened: (string | undefined)[] = []) => {
    const row = new ChatRow(item as TimelineItem, {
      theme: createTheme({ NO_COLOR: "1" }), mode: () => "show", copy: () => {}, openSession: childId => { opened.push(childId); },
    });
    return { row, lines: row.render(60).map(line => line.replace(/\x1b\[[\d;]*m/g, "")) };
  };

  it("a click on the named session goes there; an unknown one is only text", () => {
    const opened: (string | undefined)[] = [];
    const { row, lines } = draw({
      type: "tool", id: "t", toolCallId: "t", title: "Ask", kind: "other", status: "paused", content: "", html: "",
      blocks: [
        { kind: "session", sessionId: "a", label: "Reader\x1b[31m", open: { childId: "c1" } },
        { kind: "session", sessionId: "r", label: "Root conversation", open: {} },
        { kind: "session", sessionId: "x", label: "Session x" },
      ],
    }, opened);
    assert.ok(lines.some(line => line.includes("paused:")));
    for (const text of ["Open conversation: Reader", "Open conversation: Root conversation", "Session x"]) {
      const y = lines.findIndex(line => line.includes(text));
      assert.notEqual(y, -1, text);
      row.handleMouse({ type: "click", button: "left", x: 4, y } as TuiMouseEvent);
    }
    assert.deepEqual(opened, ["c1", undefined]);
  });

  it("a Markdown plan shows its file", () => {
    const { lines } = draw({ type: "plan", id: "p", entries: [], emptyLabel: "", markdownHtml: "<p>text</p>", path: "/w/PLAN.md" });
    assert.deepEqual(lines, ["", "Plan", "/w/PLAN.md", "text"]);
  });
});
