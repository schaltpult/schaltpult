// The list of the user's own messages, the line after a finished turn, and the
// table of keys: the shared rules and the shared transcript.

import assert from "node:assert/strict";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { ownPrompts, positionText, searchOwnPrompts } from "../src/presentation/ownPrompts.js";
import { turnReceipts, turnTime } from "../src/presentation/turnReceipt.js";
import { createTheme } from "../src/tui/theme.js";
import { ChatRow } from "../src/tui/views/chatRow.js";
import { isAuthRequired } from "../src/util/errors.js";
import { keyText, pressed, shortcutGroups, SHORTCUTS, type ShortcutId } from "../src/webview/shortcuts.js";
import { createMockAgent } from "./mocks/agent.js";
import { Element, geometryReadCount, loadSourceModule, minimalContext, resetGeometryReads, textOf } from "./support/fakeDom.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { aggregateFixture } from "./support/aggregateFixture.js";
import { createManualClock } from "./support/manualClock.js";
import { flushMicrotasks, settle } from "./support/ticks.js";

const user = (id: string, text = id, more = {}) => ({ type: "user", id, text, ...more });
const agent = (id: string, more = {}) => ({ type: "agent", id, text: id, html: id, ...more });
const tool = (id: string, path?: string, more = {}) => ({
  type: "tool", id, toolCallId: id, title: id, kind: "edit", status: "done", content: "", html: "",
  ...(path === undefined ? {} : { diffs: [{ path, oldText: "a", newText: "b", oldTruncated: false, newTruncated: false, oldHtml: "a", newHtml: "b", previewHtml: "" }] }), ...more,
});
const key = (over: Partial<KeyboardEvent>) => ({ key: "", code: "", altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...over });

describe("your messages in this chat", () => {
  it("lists them newest first, with the first line, the position, or the names of the files", () => {
    const prompts = ownPrompts([user("u1", "\n  fix it \nplease"), agent("a1"), user("u2", "", { attachments: [{ name: "a.png", kind: "image" }] }), user("u3", "third")]);
    assert.deepEqual(prompts.map(prompt => [prompt.id, prompt.firstLine, positionText(prompt)]), [
      ["u3", "third", "3 of 3"], ["u2", "a.png", "2 of 3"], ["u1", "fix it", "1 of 3"],
    ]);
    assert.deepEqual(searchOwnPrompts(prompts, "PLEASE fix").map(prompt => prompt.id), ["u1"]);
  });
});

describe("the line after a finished turn", () => {
  const texts = (items: object[], running = false) => turnReceipts(items, { running }).map(({ rowId, text }) => [rowId, text]);

  it("says the time and the tools, and leaves out what is zero", () => {
    assert.deepEqual(texts([user("u1"), tool("t1", "/w/a"), tool("t2", "/w/a"), tool("t3", "/w/b"), agent("a1", { turnMs: 252_400 })]),
      [["a1", "4 min 12 s, 3 tool calls"]]);
    assert.deepEqual(texts([user("u1"), tool("t1"), agent("a1", { turnMs: 12_000 })]), [["a1", "12 s, 1 tool call"]]);
    assert.deepEqual([999, 60_000, 3_780_000, 7_200_000].map(turnTime), ["", "1 min", "1 h 3 min", "2 h"]);
  });

  it("invents no time for replayed history", () => {
    assert.deepEqual(texts([user("u1"), tool("t1", "/w/a"), agent("a1"), user("u2"), tool("t2"), agent("a2")]),
      [["a1", "1 tool call"], ["a2", "1 tool call"]]);
  });

  it("is left out for a short answer and while the turn runs", () => {
    assert.deepEqual(texts([user("u1"), agent("a1", { turnMs: 3_000 })]), []);
    assert.deepEqual(texts([user("u1"), agent("a1", { turnMs: 95_000 })]), [["a1", "1 min 35 s"]]);
    assert.deepEqual(texts([user("u1"), tool("t1")], true), []);
  });

  it("counts a message sent into the running turn to that turn", () => {
    assert.deepEqual(texts([user("u1"), tool("t1"), user("u2", "and", { joined: true }), tool("t2"), agent("a1", { turnMs: 5_000 })]), [["a1", "5 s, 2 tool calls"]]);
  });

  it("gets its time from the host's clock, on the last row", async () => {
    let clock = 1_000;
    const mock = createMockAgent();
    const sent: OutEnvelope[] = [];
    const f = aggregateFixture({
      mock,
      chatId: "c",
      agentDefinition: { command: "mock", args: [] },
      isAuthRequired,
      log: createRecordingLog().log,
      now: () => clock,
      onEnvelope: (envelope) => {
        sent.push(envelope);
        if (envelope.op.kind === "append" && envelope.op.item.type === "user") clock += 65_000;
      },
    });
    const chat = f.chat;
    await chat.start();
    await chat.prompt("hello");
    const { items } = chat.snapshot();
    assert.deepEqual(items.map(item => item.turnMs).filter(ms => ms !== undefined), [65_000]);
    assert.equal(items.at(-1)!.turnMs, 65_000);
    const last = sent.at(-1)!.op;
    assert.equal(last.kind === "patch" && last.patch.turnMs, 65_000);
    assert.equal(items.some(item => "joined" in item), false);
    await chat.close();
  });
});

describe("the transcript with finished turns", () => {
  type View = {
    append(item: object): void; patch(id: string, item: object): void; apply(run: () => void): void;
    replaceSnapshot(items: object[], target: object): void; setTurnRunning(running: boolean): void; goTo(id: string): boolean; dispose(): void;
    setUnseenMarker(id: string | null): void;
    setQuestionsWaiting(questions: number, permissions?: number): void;
  };
  function mount(timers?: Record<string, unknown>, env: Record<string, unknown> = {}) {
    const dom = minimalContext({ timers });
    const load = <T>(name: string): T => loadSourceModule<T>(dom, `src/webview/${name}.js`);
    const { ViewPreferences } = load<{ ViewPreferences: new () => unknown }>("viewPreferences");
    const { createTimelineView } = load<{ createTimelineView(el: Element, env: object): View }>("timelineView");
    const el = dom.mountPoint("timeline");
    const view = createTimelineView(el, {
      chatId: () => "c1", scope: () => "root", prefs: new ViewPreferences(), emit: () => undefined, onCrashSeen: () => undefined,
      receipts: true,
      ...env,
    });
    const order = (): string[] => el.children.map(child => child.dataset.id ?? child.dataset.role ?? child.className);
    return { dom, el, view, order };
  }

  it("shows the line below its turn, once the turn has ended", () => {
    const { el, view, order } = mount();
    view.setTurnRunning(true);
    for (const item of [user("u1"), tool("t1", "/w/a"), agent("a1")]) view.append(item);
    assert.deepEqual(order(), ["u1", "t1", "a1"]);
    view.setTurnRunning(false);
    view.patch("a1", agent("a1", { turnMs: 61_000 }));
    assert.deepEqual(order(), ["u1", "t1", "a1", "turn-receipt"]);
    const line = el.children[3]!;
    assert.equal(textOf(line), "1 min 1 s, 1 tool call");
    view.setTurnRunning(true);
    view.append(user("u2"));
    view.append(agent("a2"));
    assert.deepEqual(order(), ["u1", "t1", "a1", "turn-receipt", "u2", "a2"]);
    view.dispose();
  });

  it("puts it before the mark of new text, and again after a snapshot", () => {
    const { view, order } = mount();
    view.replaceSnapshot([user("u1"), tool("t1"), agent("a1"), user("u2"), agent("a2")], { pinned: true });
    view.setUnseenMarker("u2");
    view.replaceSnapshot([user("u1"), tool("t1"), agent("a1"), user("u2"), agent("a2")], { pinned: true });
    assert.deepEqual(order(), ["u1", "t1", "a1", "turn-receipt", "unseen-marker", "u2", "a2"]);
    view.dispose();
  });

  it("does not keep tools that arrive later from folding with the ones before", async () => {
    const clock = createManualClock();
    const { view, order } = mount({
      setTimeout: (run: () => void, ms?: number) => clock.setTimer(run, ms ?? 0),
      clearTimeout: (handle: unknown) => clock.clearTimer(handle),
    });
    view.replaceSnapshot([user("u1"), tool("t1")], { pinned: true });
    assert.deepEqual(order(), ["u1", "t1", "turn-receipt"]);
    view.append(tool("t2"));
    clock.advance(1_000);
    await settle();
    assert.deepEqual(order(), ["u1", "row tool-run", "turn-receipt"]);
    view.dispose();
  });

  it("appends without geometry reads when no marker shows or the summary stays the same", async () => {
    const clock = createManualClock();
    const { view } = mount({
      setTimeout: (run: () => void, ms?: number) => clock.setTimer(run, ms ?? 0),
      clearTimeout: (handle: unknown) => clock.clearTimer(handle),
    });
    view.replaceSnapshot([user("u1"), agent("a1")], { pinned: false });
    resetGeometryReads();
    for (let index = 0; index < 20; index++) view.append({ type: "notice", id: `n${index}`, text: `n${index}` });
    assert.equal(geometryReadCount(), 0, "no marker: appending reads no geometry");
    view.setUnseenMarker("a1");
    resetGeometryReads();
    view.setUnseenMarker("a1");
    assert.equal(geometryReadCount(), 0, "repeating the same marker reads no geometry");
    for (let index = 0; index < 20; index++) view.append({ type: "agent", id: `b${index}`, text: "more", html: "more" });
    assert.equal(geometryReadCount(), 0, "a marker whose summary stays the same: appending reads no geometry");
    clock.advance(1_000);
    await flushMicrotasks();
    assert.equal(geometryReadCount(), 0, "the summary timer reads no geometry while the text is unchanged");
    view.dispose();
  });

  it("settles one burst of appends once without geometry reads inside it", async () => {
    const reports: boolean[] = [];
    const { el, view } = mount(undefined, {
      onViewport: (state: { grewBelow: boolean }) => reports.push(state.grewBelow),
    });
    view.replaceSnapshot([user("u1"), { type: "notice", id: "n0", text: "n0" }], { pinned: false });
    el.clientHeight = 60;
    el.scrollTop = 0;
    el.dispatch("scroll");
    reports.length = 0;
    resetGeometryReads();
    view.apply(() => {
      view.append({ type: "notice", id: "n1", text: "n1" });
      view.append({ type: "notice", id: "n2", text: "n2" });
    });
    assert.equal(geometryReadCount(), 2, "only the burst's own start reads the two existing rows");
    await flushMicrotasks();
    assert.equal(reports.length, 1, "one burst settles once");
    view.dispose();
  });

  it("keeps a detached reader's place when the summary gains a line", async () => {
    const { el, view } = mount();
    el.clientHeight = 60;
    const items = [user("u1"), agent("a1"), ...Array.from({ length: 8 }, (_, index) => ({ type: "notice", id: `n${index}`, text: `n${index}` }))];
    view.replaceSnapshot(items, { pinned: false });
    view.setUnseenMarker("a1");
    const marker = el.children.find(child => child.dataset.role === "unseen-marker")!;
    Object.defineProperty(marker, "offsetHeight", {
      configurable: true,
      get: () => textOf(marker).includes("question") ? 40 : 20,
    });
    el.scrollTop = 60;
    view.apply(() => view.setQuestionsWaiting(1, 0));
    await flushMicrotasks();
    assert.equal(el.scrollTop, 80, "the row at the viewport top keeps its place");
    view.dispose();
  });

  it("keeps a reader at the end at the end when the summary gains a line", async () => {
    const { el, view } = mount();
    el.clientHeight = 60;
    const items = [user("u1"), { type: "notice", id: "n1", text: "n1" }, { type: "notice", id: "n2", text: "n2" }, agent("a1"), { type: "notice", id: "n3", text: "n3" }];
    view.replaceSnapshot(items, { pinned: false });
    view.setUnseenMarker("a1");
    const marker = el.children.find(child => child.dataset.role === "unseen-marker")!;
    Object.defineProperty(marker, "offsetHeight", {
      configurable: true,
      get: () => textOf(marker).includes("question") ? 40 : 20,
    });
    el.scrollTop = el.scrollHeight - el.clientHeight;
    view.apply(() => view.setQuestionsWaiting(1, 0));
    await flushMicrotasks();
    assert.equal(el.scrollTop, el.scrollHeight, "the reader follows the new end of the transcript");
    view.dispose();
  });

  it("follows the end after appended rows when the marker above goes in the same tick", async () => {
    const { el, view } = mount();
    el.clientHeight = 60;
    const items = [user("u1"), agent("a1"), ...Array.from({ length: 8 }, (_, index) => ({ type: "notice", id: `n${index}`, text: `n${index}` }))];
    view.replaceSnapshot(items, { pinned: false });
    view.setUnseenMarker("a1");
    const marker = el.children.find(child => child.dataset.role === "unseen-marker")!;
    marker.offsetHeight = 100;
    el.scrollTop = el.scrollHeight - el.clientHeight;
    view.apply(() => {
      for (let index = 0; index < 6; index++) view.append({ type: "notice", id: `x${index}`, text: `x${index}` });
    });
    view.setUnseenMarker(null);
    await flushMicrotasks();
    assert.equal(el.scrollTop, el.scrollHeight, "the reader stays at the end");
    view.dispose();
  });

  it("follows the end after appended rows when the summary shrinks above the view in the same tick", async () => {
    const { el, view } = mount();
    el.clientHeight = 60;
    const items = [user("u1"), agent("a1"), ...Array.from({ length: 8 }, (_, index) => ({ type: "notice", id: `n${index}`, text: `n${index}` }))];
    view.replaceSnapshot(items, { pinned: false });
    view.setUnseenMarker("a1");
    const marker = el.children.find(child => child.dataset.role === "unseen-marker")!;
    Object.defineProperty(marker, "offsetHeight", {
      configurable: true,
      get: () => textOf(marker).includes("question") ? 100 : 20,
    });
    view.setQuestionsWaiting(1, 0);
    el.scrollTop = el.scrollHeight - el.clientHeight;
    view.apply(() => {
      for (let index = 0; index < 6; index++) view.append({ type: "notice", id: `x${index}`, text: `x${index}` });
    });
    view.setQuestionsWaiting(0, 0);
    await flushMicrotasks();
    assert.equal(el.scrollTop, el.scrollHeight, "the reader stays at the end");
    view.dispose();
  });

  it("keeps a detached reader's place after appended rows and a summary change in the same tick", async () => {
    const { el, view } = mount();
    el.clientHeight = 60;
    const items = [user("u1"), agent("a1"), ...Array.from({ length: 8 }, (_, index) => ({ type: "notice", id: `n${index}`, text: `n${index}` }))];
    view.replaceSnapshot(items, { pinned: false });
    view.setUnseenMarker("a1");
    const marker = el.children.find(child => child.dataset.role === "unseen-marker")!;
    Object.defineProperty(marker, "offsetHeight", {
      configurable: true,
      get: () => textOf(marker).includes("question") ? 100 : 20,
    });
    view.setQuestionsWaiting(1, 0);
    el.scrollTop = 160;
    view.apply(() => {
      for (let index = 0; index < 6; index++) view.append({ type: "notice", id: `x${index}`, text: `x${index}` });
    });
    view.setQuestionsWaiting(0, 0);
    await flushMicrotasks();
    assert.equal(el.scrollTop, 80, "the row at the viewport top keeps its place");
    view.dispose();
  });

  it("goes to a row and puts the focus on it", () => {
    const { dom, el, view } = mount();
    view.replaceSnapshot([user("u1"), agent("a1")], { pinned: true });
    assert.equal(view.goTo("gone"), false);
    assert.equal(view.goTo("u1"), true);
    assert.equal((dom.context.document as { activeElement?: Element }).activeElement, el.children[0]);
    view.dispose();
  });
});

describe("the terminal's line after a finished turn", () => {
  it("stands below the last row", () => {
    const row = new ChatRow(agent("a1") as never, { theme: createTheme({}), mode: () => "auto", copy: () => undefined });
    row.setReceipt({ rowId: "a1", nextIndex: undefined, text: "2 tool calls" });
    assert.match(row.render(80).at(-1)!, /2 tool calls/);
    row.setReceipt(undefined);
    assert.doesNotMatch(row.render(80).join("\n"), /tool calls/);
  });
});

describe("the table of keys", () => {
  it("every listed key is the one its handler matches", () => {
    for (const [id, { press }] of Object.entries(SHORTCUTS)) {
      const event = key({
        key: press.key, code: `Key${press.key.toUpperCase()}`,
        altKey: "alt" in press, shiftKey: "shift" in press, ctrlKey: "ctrl" in press,
      });
      assert.equal(pressed(id as ShortcutId, event), true, id);
    }
    const listed = shortcutGroups(false).flatMap(group => group.rows.map(row => row.keys));
    assert.equal(listed.length, Object.keys(SHORTCUTS).length);
    assert.ok(listed.includes("Ctrl+K") && listed.includes("Alt+J") && listed.includes("?"));
    assert.equal(keyText("ownPrompts", true), "Option+J");
  });

  it("other modifiers make another key, and a letter with Alt goes by its position", () => {
    assert.equal(pressed("previousMessage", key({ key: "ArrowUp", altKey: true, shiftKey: true })), false);
    assert.equal(pressed("palette", key({ key: "K", ctrlKey: true, shiftKey: true })), false);
    assert.equal(pressed("palette", key({ key: "k", metaKey: true })), true);
    assert.equal(pressed("ownPrompts", key({ key: "∆", code: "KeyJ", altKey: true })), true);
    assert.equal(pressed("newLine", key({ key: "Enter" })), false);
    assert.equal(pressed("shortcuts", key({ key: "?", shiftKey: true })), true);
    assert.equal(pressed("shortcuts", key({ key: "?", ctrlKey: true })), false);
  });
});
