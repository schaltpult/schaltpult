// Background tasks: the agent's `background` list joined with the timeline, the
// chat state that carries it, the stop decision, and the shared popover.

import assert from "node:assert/strict";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import { captureStop, createStopGuard, type StopCaptureInput } from "../src/application/stopGuard.js";
import { projectBackgroundWork, type BackgroundSource } from "../src/chat/backgroundWork.js";
import { buildRootSnapshot } from "../src/agentOverview/rootsProjection.js";
import { backgroundRunningText, closeWarningText } from "../src/presentation/backgroundText.js";
import { KEEP, set } from "../src/protocol/normalized.js";
import type { ToolItem } from "../src/timeline/types.js";
import { noopLog } from "../src/util/log.js";
import type { BackgroundItemView } from "../src/wire/protocol.js";
import { findAll, renderer } from "./support/fakeDom.js";
import { root as rootFacts } from "./support/rootFacts.js";

const nothing: BackgroundSource = { tool: () => undefined, terminal: () => undefined, subagent: () => undefined };

describe("background work projection", () => {
  it("names every listed entry, known or not, in the agent's order", () => {
    const items = projectBackgroundWork([
      { type: "terminal", terminalId: "t" },
      { type: "tool_call", toolCallId: "c" },
      { type: "subagent", sessionId: "s" },
      { type: "_custom", anything: 1 },
      null,
    ], {
      terminal: () => ({ command: "npm run\n  dev", cwd: "/w", statusLabel: "Running", rowId: "tool-1", canStop: true }),
      tool: () => ({ rowId: "tool-2", title: "Watch", status: "pending", canStop: false }),
      subagent: () => ({ childId: "child-1", title: "Researcher", stateLabel: "Needs input" }),
    });
    assert.deepEqual(items, [
      { key: "terminal:t", kind: "terminal", label: "npm run dev", status: "Running", detail: "/w", rowId: "tool-1", terminalId: "t", canStop: true },
      { key: "tool:c", kind: "tool", label: "Watch", status: "Waiting", rowId: "tool-2" },
      { key: "subagent:s", kind: "subagent", label: "Researcher", status: "Needs input", childId: "child-1" },
      { key: "other:3", kind: "other", label: "Background task", status: "Running" },
      { key: "other:4", kind: "other", label: "Background task", status: "Running" },
    ]);
  });

  it("bounds long agent ids in row keys without changing short printable ones", () => {
    const long = "x".repeat(300);
    const items = projectBackgroundWork([
      { type: "terminal", terminalId: long },
      { type: "tool_call", toolCallId: long },
      { type: "subagent", sessionId: long },
    ], nothing);
    for (const item of items) {
      assert.ok(item.key.length <= 200, item.key);
      assert.equal(/[\u0000-\u001f\u007f]/.test(item.key), false);
    }
    assert.notEqual(items[0]!.key, items[1]!.key);
    assert.deepEqual(
      projectBackgroundWork([{ type: "terminal", terminalId: "t" }, { type: "tool_call", toolCallId: "c" }], nothing).map((item) => item.key),
      ["terminal:t", "tool:c"],
    );
  });

  it("keeps a row for work the chat has not seen", () => {
    const items = projectBackgroundWork([{ type: "terminal", terminalId: "t" }, { type: "tool_call", toolCallId: "c" }, { type: "subagent", sessionId: "s" }], nothing);
    assert.deepEqual(items.map((item) => item.label), ["Terminal", "Tool call", "Subagent"]);
    assert.ok(items.every((item) => item.rowId === undefined && item.childId === undefined && item.canStop === undefined));
  });
});

describe("background tool calls in the timeline", () => {
  const fields = { status: KEEP, title: KEEP, kind: KEEP, content: KEEP, locations: KEEP, rawInput: KEEP, rawOutput: KEEP };
  const tool = (id: string, status: string): unknown => ({
    kind: "tool", toolCallId: id, create: true, upsert: true,
    fields: { ...fields, title: set(id), status: set(status), capabilities: set({ cancel: true }) },
  });
  const statusOf = (reducer: ReturnType<typeof createV1TimelineReducer>, id: string): string | undefined =>
    reducer.rows().find((row): row is ToolItem => row.type === "tool" && row.toolCallId === id)?.status;

  it("stay live and stoppable when unfinished calls are closed or marked for cancel", () => {
    for (const close of ["closeOpenRuns", "markToolsCancelRequested"] as const) {
      const reducer = createV1TimelineReducer("c", { log: noopLog });
      reducer.apply(tool("listed", "in_progress"));
      reducer.apply(tool("stale", "in_progress"));
      reducer.setBackgroundTools(["listed"]);
      reducer[close]();
      assert.equal(statusOf(reducer, "listed"), "running", close);
      assert.notEqual(statusOf(reducer, "stale"), "running", close);
      assert.equal(reducer.backgroundTool("listed")?.canStop, true, close);
    }
  });

  it("are running again when the list arrives after the local close, unless the agent ended them", () => {
    const reducer = createV1TimelineReducer("c", { log: noopLog });
    reducer.apply(tool("open", "in_progress"));
    reducer.apply(tool("ended", "completed"));
    reducer.closeOpenRuns();
    assert.equal(reducer.setBackgroundTools(["open", "ended"]).length, 1);
    assert.equal(statusOf(reducer, "open"), "running");
    assert.equal(statusOf(reducer, "ended"), "done");
  });

  it("offers Stop only for the terminal the row's Stop would reach", () => {
    const reducer = createV1TimelineReducer("c", { log: noopLog });
    reducer.apply({
      kind: "tool", toolCallId: "both", create: true, upsert: true,
      fields: { ...fields, title: set("both"), status: set("completed"), content: set([{ type: "terminal", terminalId: "a" }, { type: "terminal", terminalId: "b" }]) },
    });
    for (const id of ["a", "b"]) {
      reducer.apply({ kind: "terminal", terminalId: id, fields: { command: set(id), cwd: KEEP, output: KEEP, exitStatus: KEEP, capabilities: set({ cancel: true }) } });
    }
    assert.equal(reducer.backgroundTerminal("a")?.canStop, true);
    assert.equal(reducer.backgroundTerminal("b")?.canStop, false);
    assert.equal(reducer.backgroundTerminal("b")?.rowId, reducer.backgroundTerminal("a")?.rowId);
  });
});

describe("background work and closing a chat", () => {
  const quiet: StopCaptureInput = { chatId: "c", generation: 1, lifecycle: "ready", turn: { phase: "idle" }, requests: [], queue: [], draft: { kind: "absent" } };

  it("asks first, and asks again only for work that is new", () => {
    const guard = createStopGuard();
    assert.equal(guard.request(captureStop(quiet)).kind, "safe");
    assert.equal(guard.request(captureStop({ ...quiet, background: ["a", "b"] })).kind, "confirmation");
    assert.equal(guard.confirm(captureStop({ ...quiet, background: ["a", "new"] })).kind, "renewed");
    assert.equal(guard.confirm(captureStop({ ...quiet, background: ["a"] })).kind, "confirmed", "finished work needs no new answer");
  });

  it("still renews when something else changed while work finished", () => {
    const guard = createStopGuard();
    guard.request(captureStop({ ...quiet, background: ["a"] }));
    assert.equal(guard.confirm(captureStop({ ...quiet, queue: ["q"], background: [] })).kind, "renewed");
  });

  it("says what is still running", () => {
    assert.equal(backgroundRunningText(0), undefined);
    assert.equal(closeWarningText(captureStop(quiet)), "Nothing in this chat is running or waiting any more.");
    assert.equal(closeWarningText(captureStop({ ...quiet, background: ["a"] })), "1 background task is still running in this chat.");
    assert.equal(
      closeWarningText(captureStop({ ...quiet, background: ["a", "b"], draft: { kind: "present", text: "x" } })),
      "This chat has a running turn or an unsent draft. 2 background tasks are still running.",
    );
  });

  it("puts the count on the overview card only while there is work", () => {
    const cards = buildRootSnapshot({ roots: [rootFacts("a", { background: 2 }), rootFacts("b")], selection: { t: "none" } }).cards;
    assert.equal(cards[0]!.background, 2);
    assert.equal("background" in cards[1]!, false);
  });
});

describe("background popover", () => {
  const items: BackgroundItemView[] = [
    { key: "terminal:t", kind: "terminal", label: "npm run dev", status: "Running", detail: "/w", rowId: "tool-1", canStop: true },
    { key: "subagent:s", kind: "subagent", label: "Researcher", status: "Running", childId: "child-1" },
    { key: "other:2", kind: "other", label: "Background task", status: "Running" },
  ];
  const mount = (): ReturnType<typeof renderer> => {
    const r = renderer(false);
    r.receive({
      t: "view", view: "show-chat", chatId: "c", cwd: "/ws", bannerTitle: "Fix auth",
      header: { title: "Fix auth", agent: "demo", directoryLabel: "ws", directory: "/ws", stateWord: "Ready", backgroundText: "3 background tasks", backgroundItems: items },
    });
    return r;
  };
  const byRole = (r: ReturnType<typeof renderer>, role: string) => r.root.find((el) => el.dataset.role === role);
  const byClass = (r: ReturnType<typeof renderer>, name: string) => findAll(r.root, name);

  it("opens from either indicator, stops a row and opens a subagent", () => {
    const r = mount();
    for (const role of ["banner-background", "status-background"]) {
      byRole(r, role)!.click();
      assert.ok(byRole(r, "background-list"), role);
      byRole(r, role)!.click();
      assert.equal(byRole(r, "background-list"), undefined, "the second press closes it");
    }
    byRole(r, "status-background")!.click();
    assert.deepEqual(byClass(r, "background-item-label").map((el) => el.textContent), ["npm run dev", "Researcher", "Background task"]);
    assert.equal(byClass(r, "background-item-meta")[0]!.textContent, "Terminal · Running · /w");
    const stops = byClass(r, "background-item-stop");
    assert.equal(stops.length, 1, "Stop only where it is offered");
    stops[0]!.click();
    assert.deepEqual({ ...r.sent.at(-1) }, { command: "tool/cancel-item", chatId: "c", toolRowId: "tool-1" });
    byClass(r, "background-item-main")[1]!.click();
    assert.deepEqual({ ...r.sent.at(-1) }, { command: "child/select", chatId: "c", childId: "child-1" });
    assert.equal(byRole(r, "background-list"), undefined);
  });

  it("follows live updates while open and closes with the last item", () => {
    const r = mount();
    byRole(r, "status-background")!.click();
    r.receive({ t: "background", chatId: "c", text: "1 background task", items: items.slice(1, 2) });
    assert.deepEqual(byClass(r, "background-item-label").map((el) => el.textContent), ["Researcher"]);
    r.receive({ t: "background", chatId: "c", text: "", items: [] });
    assert.equal(byRole(r, "background-list"), undefined);
    assert.equal(byRole(r, "status-background"), undefined);
  });

  it("says so when the row is not shown in the conversation", () => {
    const r = mount();
    byRole(r, "status-background")!.click();
    byClass(r, "background-item-main")[0]!.click();
    assert.match(byClass(r, "background-list-note")[0]!.textContent, /hidden in the conversation/);
  });
});
