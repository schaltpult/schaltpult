// The list of the user's own messages, the line after a finished turn, and the
// table of keys: the shared rules and the shared transcript.

import assert from "node:assert/strict";
import { join } from "node:path";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import { ownPrompts, positionText, searchOwnPrompts } from "../src/presentation/ownPrompts.js";
import { turnReceipts, turnTime } from "../src/presentation/turnReceipt.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { createTheme } from "../src/tui/theme.js";
import { ChatRow } from "../src/tui/views/chatRow.js";
import { isAuthRequired } from "../src/util/errors.js";
import { keyText, pressed, shortcutGroups, SHORTCUTS, type ShortcutId } from "../src/webview/shortcuts.js";
import { createMockAgent } from "./mocks/agent.js";
import { connectMockAgent } from "./support/agentFixtures.js";
import { Element, loadWebviewModule, minimalContext, textOf } from "./support/fakeDom.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { createRecordingLog } from "./support/recordingLog.js";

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
    const chat = createChatAggregate({
      agentDefinition: { command: "mock", args: [] }, cwd: "/ws", chatId: "c",
      deps: {
        spawnAgent: () => fakeSpawned(), createConnection: connectMockAgent(mock), initialize: (peer: AcpPeer) => peer.initialize(),
        isAuthIntent: isAuthRequired, isAuthRequired, log: createRecordingLog().log, now: () => clock, onStateChange: () => {},
        emit: envelope => {
          sent.push(envelope);
          if (envelope.op.kind === "append" && envelope.op.item.type === "user") clock += 65_000;
        },
      },
    });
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
  };
  function mount() {
    const dom = minimalContext();
    const load = (name: string) => loadWebviewModule(dom.context, join(__dirname, `../src/webview/${name}.js`));
    const { ViewPreferences } = load("viewPreferences") as { ViewPreferences: new () => unknown };
    const { createTimelineView } = load("timelineView") as { createTimelineView(el: Element, env: object): View };
    const el = dom.mountPoint("timeline");
    const view = createTimelineView(el, {
      chatId: () => "c1", scope: () => "root", prefs: new ViewPreferences(), emit: () => undefined, onCrashSeen: () => undefined,
      receipts: true,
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
    const { view, order } = mount();
    view.replaceSnapshot([user("u1"), tool("t1")], { pinned: true });
    assert.deepEqual(order(), ["u1", "t1", "turn-receipt"]);
    view.append(tool("t2"));
    await new Promise(resolve => setTimeout(resolve, 400));
    assert.deepEqual(order(), ["u1", "row tool-run", "turn-receipt"]);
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
