// `session/fork` and session cursors: where a chat can be forked, what is sent,
// and how the copy opens as a chat of its own.

import assert from "node:assert/strict";
import { deliverV1, createV1TimelineReducer } from "./support/v1Updates.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import { createForkCursors, type CursorTimeline } from "../src/chat/forkCursors.js";
import { forkChat } from "../src/application/chatCommands.js";
import type { ForkConversationOutcome } from "../src/application/chatService.js";
import type { ChatAggregate, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { ForkSessionParams } from "../src/protocol/peer.js";
import type { TimelineItem } from "../src/timeline/types.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred } from "./support/deferred.js";
import { settle } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";
import { loadHostPanel, startChatted, waitFor } from "./support/panelHostHarness.js";
import { minimalContext, loadWebviewModule, type Element } from "./support/fakeDom.js";
import { join } from "node:path";

const cursor = (cursorId: string, type: string, id: string, position: string, extra: Record<string, unknown> = {}) => ({
  sessionUpdate: "cursor_update",
  cursorId,
  capabilities: { fork: {} },
  anchor: { type, position, [type === "tool_call" ? "toolCallId" : "messageId"]: id },
  ...extra,
});
const chunk = (role: "user" | "agent", messageId: string, text: string) => ({
  sessionUpdate: `${role}_message_chunk`, messageId, content: { type: "text", text },
});
const PNG_1X1_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const image = (role: "user" | "agent", messageId: string) => ({
  sessionUpdate: `${role}_message_chunk`, messageId, content: { type: "image", data: PNG_1X1_B64, mimeType: "image/png" },
});

describe("fork cursors", () => {
  const rows = [
    { type: "user", id: "u1", text: "one", messageId: "m1" },
    { type: "agent", id: "a1", text: "", html: "", messageId: "m2" },
    { type: "notice", id: "n1", text: "host row" },
    { type: "user", id: "u2", text: "two" },
    { type: "agent", id: "a2", text: "", html: "", messageId: "m4" },
    { type: "notice", id: "n2", text: "host row" },
  ] as TimelineItem[];
  const timeline: CursorTimeline = {
    rows,
    rowOf: (_type, id) => rows.find((row) => "messageId" in row && row.messageId === id)?.id,
  };
  const place = (cursors: ReturnType<typeof createForkCursors>, promptAfterNeighbour = false) =>
    [...cursors.placements(timeline, { promptAfterNeighbour })].map(([row, point]) => [row, point.action, point.cursorId]);

  it("offers edit before a prompt and branch after a reply", () => {
    const cursors = createForkCursors();
    cursors.apply(cursor("c1", "user_message", "m1", "before"));
    cursors.apply(cursor("c2", "agent_message", "m2", "after"));
    assert.deepEqual(place(cursors), [["u1", "edit", "c1"], ["a1", "branch", "c2"]]);
  });

  it("offers edit on the prompt after its neighbour on v1 only, past host rows", () => {
    const cursors = createForkCursors();
    cursors.apply(cursor("c2", "agent_message", "m2", "after"));
    assert.deepEqual(place(cursors), [["a1", "branch", "c2"]]);
    assert.deepEqual(place(cursors, true), [["a1", "branch", "c2"], ["u2", "edit", "c2"]]);
  });

  it("patches capabilities as a whole and keeps the first anchor", () => {
    const cursors = createForkCursors();
    cursors.apply(cursor("c1", "agent_message", "m2", "after"));
    cursors.apply(cursor("c1", "agent_message", "m4", "after", { capabilities: undefined }));
    assert.deepEqual(place(cursors), [["a1", "branch", "c1"]]);
    cursors.apply({ cursorId: "c1", capabilities: {} });
    assert.deepEqual(place(cursors), []);
    cursors.apply({ cursorId: "c1", capabilities: { fork: {} } });
    assert.deepEqual(place(cursors), [["a1", "branch", "c1"]]);
    cursors.apply({ cursorId: "c1", capabilities: null });
    assert.deepEqual(place(cursors), []);
  });

  it("never places a cursor whose anchor it does not hold or know", () => {
    const cursors = createForkCursors();
    cursors.apply({ cursorId: "none", capabilities: { fork: {} } });
    cursors.apply(cursor("missing", "agent_message", "elsewhere", "after"));
    cursors.apply(cursor("type", "future_entity", "m2", "after"));
    cursors.apply(cursor("position", "agent_message", "m2", "inside"));
    assert.deepEqual(place(cursors, true), []);
  });

  it("finds the end cursor behind trailing host rows, never an earlier one", () => {
    const cursors = createForkCursors();
    cursors.apply(cursor("c2", "agent_message", "m2", "after"));
    assert.equal(cursors.endCursor(timeline), undefined);
    cursors.apply(cursor("c4", "agent_message", "m4", "after"));
    assert.equal(cursors.endCursor(timeline), "c4");
  });

  it("restores the previous cursors when a replay fails", () => {
    const cursors = createForkCursors();
    cursors.apply(cursor("c1", "agent_message", "m2", "after"));
    cursors.beginReplay();
    assert.deepEqual(place(cursors), []);
    cursors.rollbackReplay();
    assert.deepEqual(place(cursors), [["a1", "branch", "c1"]]);
  });

  it("places v1 cursors again after restore rebuilds the timeline", () => {
    const reducer = createV1TimelineReducer("c1");
    reducer.apply(chunk("user", "m1", "one"));
    reducer.apply({ sessionUpdate: "user_message_chunk", messageId: "m1", content: { type: "resource_link", uri: "file:///a", name: "a" } });
    reducer.apply(chunk("user", "m1", "two"));
    reducer.apply(chunk("agent", "m2", "reply"));
    const pre = reducer.snapshot();
    reducer.restore(pre);
    assert.equal(reducer.firstRowOfEntity("user_message", "m1"), pre[0]!.id);
    assert.equal(reducer.rowOfEntity("user_message", "m1"), pre[2]!.id);
    assert.equal(reducer.rowOfEntity("agent_message", "m2"), pre[3]!.id);
    const cursors = createForkCursors();
    cursors.apply(cursor("c1", "user_message", "m1", "before"));
    cursors.apply(cursor("c2", "agent_message", "m2", "after"));
    const restored: CursorTimeline = {
      rows: reducer.rows(),
      rowOf: reducer.rowOfEntity,
      firstRowOf: reducer.firstRowOfEntity,
    };
    assert.deepEqual(
      [...cursors.placements(restored, { promptAfterNeighbour: false })].map(([row, point]) => [row, point.action]),
      [[pre[2]!.id, "edit"], [pre[3]!.id, "branch"]],
    );
    assert.equal(cursors.rewindIndex(restored, "c1"), 0);
  });
});

describe("chat aggregate fork", () => {
  const open: ChatAggregate[] = [];
  afterEach(async () => { while (open.length > 0) await open.pop()!.dispose(); });

  async function chatWith(
    capabilities: Partial<PeerCapabilities> = { sessionFork: true },
    fork: (params: ForkSessionParams) => Promise<string> = async () => "s1-fork",
    replay: readonly unknown[] = [],
  ) {
    const forks: ForkSessionParams[] = [];
    const closed: string[] = [];
    const envelopes: OutEnvelope[] = [];
    let hooks!: ChatHooks;
    let turns = 0;
    const update = (value: unknown, sessionId = "s1") => deliverV1(hooks, { sessionId, update: value });
    const peer = fakePeer(1, {
      forkSession: (params) => { forks.push(params); return fork(params); },
      closeSession: async (id) => { closed.push(id); },
      openSession: async () => { for (const item of replay) update(item); return {}; },
      prompt: async () => {
        turns += 1;
        update(chunk("agent", `live-${turns}`, "answer"));
        update(cursor(`end-${turns}`, "agent_message", `live-${turns}`, "after"));
        return { accepted: {}, completion: "response", stopReason: "end_turn" };
      },
    }, capabilities);
    const chat = createChatAggregate({
      agentDefinition: { command: "fake", protocol: "v1" }, cwd: "/ws", chatId: "c1",
      deps: {
        spawnAgent: () => fakeSpawned(),
        createConnection: (_child, h) => { hooks = h; return { peer, close: () => {} }; },
        initialize: (p) => p.initialize(),
        isAuthIntent: () => false, isAuthRequired: () => false, log: noopLog,
        emit: (env) => envelopes.push(env), onStateChange: () => {},
      },
    });
    open.push(chat);
    return { chat, forks, closed, envelopes, update };
  }
  const actions = (chat: ChatAggregate) => chat.snapshot().items.flatMap((item) =>
    item.type === "user" || item.type === "agent" ? [[item.type, item.forkAction]] : []);

  it("a cursor shows no diagnostic row and forks at the end of the chat", async () => {
    const f = await chatWith();
    await f.chat.start();
    assert.equal(f.chat.forkOffered(), false, "no session yet");
    await f.chat.prompt("hello");
    await settle();
    assert.equal(f.chat.snapshot().items.some((item) => item.type === "notice"), false);
    assert.equal(f.chat.forkOffered(), true);
    assert.deepEqual(await f.chat.forkSession(), { ok: true, sessionId: "s1-fork" });
    const { signal, ...params } = f.forks[0]!;
    assert.ok(signal);
    assert.deepEqual(params, { sessionId: "s1", cwd: "/ws", cursorId: "end-1" });
    assert.deepEqual(f.closed, ["s1-fork"], "released on the source connection");
  });

  it("places replayed cursors once the session is open and returns the prompt to edit", async () => {
    const f = await chatWith(undefined, undefined, [
      chunk("user", "m1", "first"), cursor("c1", "user_message", "m1", "before"),
      chunk("agent", "m2", "reply"), cursor("c2", "agent_message", "m2", "after"),
    ]);
    await f.chat.loadExisting("s1");
    assert.deepEqual(actions(f.chat), [["user", "edit"], ["agent", "branch"]]);
    const prompt = f.chat.snapshot().items.find((item) => item.type === "user")!;
    assert.deepEqual(await f.chat.forkSession(prompt.id), { ok: true, sessionId: "s1-fork", promptText: "first" });
    assert.equal(f.forks[0]?.cursorId, "c1");
    f.update({ sessionUpdate: "cursor_update", cursorId: "c1", capabilities: null });
    assert.deepEqual(actions(f.chat), [["user", undefined], ["agent", "branch"]]);
    assert.equal((await f.chat.forkSession(prompt.id)).ok, false, "a withdrawn point is refused");
    assert.equal(f.forks.length, 1);
  });

  it("a live v1 prompt is editable through the cursor after the reply before it", async () => {
    const f = await chatWith();
    await f.chat.start();
    await f.chat.prompt("one");
    await settle();
    await f.chat.prompt("two");
    await settle();
    assert.deepEqual(actions(f.chat).filter(([type]) => type === "user"), [["user", undefined], ["user", "edit"]]);
  });

  it("returns all user rows of a prompt streamed as several rows", async () => {
    const f = await chatWith(undefined, undefined, [
      chunk("agent", "a0", "intro"),
      cursor("c0", "agent_message", "a0", "after"),
      chunk("user", "m1", "first part"),
      image("user", "m1"),
      chunk("user", "m1", " second part"),
      chunk("agent", "m2", "reply"),
      chunk("user", "m3", "other"),
      cursor("c3", "user_message", "m3", "before"),
    ]);
    await f.chat.loadExisting("s1");
    const rows = f.chat.snapshot().items;
    const prompt = rows.find((item) => item.type === "user" && item.forkAction === "edit");
    assert.ok(prompt?.type === "user");
    assert.equal(prompt.text, "first part");
    assert.deepEqual(await f.chat.forkSession(prompt.id), { ok: true, sessionId: "s1-fork", promptText: "first part second part" });
    const other = rows.find((item) => item.type === "user" && item.text === "other")!;
    assert.deepEqual(await f.chat.forkSession(other.id), { ok: true, sessionId: "s1-fork", promptText: "other" });
  });

  it("keeps the prompt after a reply that ends with an image editable and forkable", async () => {
    const f = await chatWith(undefined, undefined, [
      chunk("agent", "m1", "here is the picture"),
      image("agent", "m1"),
      cursor("c1", "agent_message", "m1", "after"),
      chunk("user", "m2", "next prompt"),
    ]);
    await f.chat.loadExisting("s1");
    assert.deepEqual(actions(f.chat), [["agent", "branch"], ["user", "edit"]]);
    const prompt = f.chat.snapshot().items.find((item) => item.type === "user")!;
    assert.deepEqual(await f.chat.forkSession(prompt.id), { ok: true, sessionId: "s1-fork", promptText: "next prompt" });
    assert.equal(f.forks[0]?.cursorId, "c1");
  });

  it("forks the whole chat at the end when the last reply ends with an image", async () => {
    const f = await chatWith(undefined, undefined, [
      chunk("agent", "m1", "picture"),
      image("agent", "m1"),
      cursor("c1", "agent_message", "m1", "after"),
    ]);
    await f.chat.loadExisting("s1");
    assert.deepEqual(await f.chat.forkSession(), { ok: true, sessionId: "s1-fork" });
    assert.equal(f.forks[0]?.cursorId, "c1");
  });

  it("forks without a cursor when the agent announced none", async () => {
    const f = await chatWith(undefined, undefined, [chunk("agent", "m2", "reply")]);
    await f.chat.loadExisting("s1");
    assert.equal((await f.chat.forkSession()).ok, true);
    assert.equal("cursorId" in f.forks[0]!, false);
  });

  it("stops offering a cursor the agent rejects as invalid", async () => {
    const f = await chatWith(undefined, async () => { throw Object.assign(new Error("unknown cursor"), { code: -32602 }); }, [
      chunk("agent", "m2", "reply"), cursor("c2", "agent_message", "m2", "after"),
    ]);
    await f.chat.loadExisting("s1");
    const reply = f.chat.snapshot().items.find((item) => item.type === "agent")!;
    assert.deepEqual(await f.chat.forkSession(reply.id), { ok: false, reason: "unknown cursor" });
    assert.deepEqual(actions(f.chat), [["agent", undefined]]);
  });

  it("creates one fork for a double click", async () => {
    const gate = deferred<string>();
    const f = await chatWith(undefined, () => gate.promise, [chunk("agent", "m2", "reply")]);
    await f.chat.loadExisting("s1");
    const first = f.chat.forkSession();
    assert.equal((await f.chat.forkSession()).ok, false);
    gate.resolve("s2");
    assert.equal((await first).ok, true);
    assert.equal(f.forks.length, 1);
  });

  it("offers nothing without fork support or without a replay", async () => {
    for (const capabilities of [{ sessionFork: false }, { sessionFork: true, loadSession: false }]) {
      const f = await chatWith(capabilities);
      await f.chat.start();
      await f.chat.prompt("hello");
      await settle();
      assert.equal(f.chat.forkOffered(), undefined);
      assert.equal("forkOffered" in f.chat.state(), false);
      assert.ok(actions(f.chat).every(([, action]) => action === undefined));
      assert.equal((await f.chat.forkSession()).ok, false);
      assert.equal(f.forks.length, 0);
    }
  });
});

describe("chat/fork command", () => {
  const run = async (outcome: ForkConversationOutcome, existing = "") => {
    const drafts = new Map([["new", existing]]);
    const result = await forkChat(
      { forkConversation: async () => outcome },
      { draftOf: (id) => drafts.get(id) ?? "", setDraft: (id, text) => { drafts.set(id, text); } },
      { chatId: "source", title: "Chat" },
    );
    return { result, draft: drafts.get("new") };
  };

  it("puts the prompt into the new composer and keeps text typed there", async () => {
    const forked: ForkConversationOutcome = { status: "forked", open: { status: "opened", chatId: "new" }, promptText: "edit me" };
    assert.deepEqual(await run(forked), { result: { ok: true, chatId: "new", draft: "edit me" }, draft: "edit me" });
    assert.deepEqual(await run(forked, "typed"), { result: { ok: true, chatId: "new" }, draft: "typed" });
  });

  it("reports a refusal and a failed open on the source chat", async () => {
    for (const outcome of [
      { status: "refused", reason: "no" },
      { status: "forked", open: { status: "failed", error: new Error("boom") } },
    ] as ForkConversationOutcome[]) {
      const { result } = await run(outcome);
      assert.ok(!result.ok && result.notice.chatId === "source" && result.notice.code === "session.fork-failed");
    }
  });

  it("the VS Code panel opens the fork as a second chat with the prompt to edit", async () => {
    const mocks: import("./mocks/agent.js").MockAgent[] = [];
    const h = loadHostPanel((getMock) => ({
      initialize: {
        ...DEFAULT_INITIALIZE_RESPONSE,
        agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {}, close: {} } },
      },
      prompt: (params) => {
        const mock = getMock();
        if (!mocks.includes(mock)) mocks.push(mock);
        const n = mock.received.prompt.length;
        mock.emitSessionUpdate(params.sessionId, chunk("agent", `r${n}`, "answer") as never);
        mock.emitSessionUpdate(params.sessionId, cursor(`c${n}`, "agent_message", `r${n}`, "after") as never);
        return { stopReason: "end_turn" as const };
      },
    }));
    try {
      const chatId = await startChatted(h);
      await waitFor(() => h.registry.get(chatId)?.chat.forkOffered() === true || undefined);
      await h.receive({ command: "chat/send", chatId, text: "second" });
      const row = await waitFor(() => h.registry.get(chatId)!.chat.snapshot().items
        .find((item) => item.type === "user" && item.text === "second" && item.forkAction === "edit"));
      await waitFor(() => h.posts.find((post) => post.t === "turn" && post.forkOffered === true));
      await h.receive({ command: "chat/fork", chatId, rowId: row.id });
      const view = await waitFor(() => h.posts.find((post) => post.view === "show-chat" && post.draft === "second"));
      assert.notEqual(view.chatId, chatId);
      assert.equal(h.registry.all().length, 2);
      assert.equal(mocks[0]!.received.fork[0]?.cursorId, "c1");
      assert.deepEqual(mocks[0]!.received.close.map((entry) => entry.sessionId), ["s1-fork"]);
      assert.equal(h.registry.get(String(view.chatId))?.chat.state().sessionId, "s1-fork");
    } finally {
      h.dispose();
    }
  });
});

describe("fork controls", () => {
  it("a message row emits chat/fork for itself only while it has an action", () => {
    const ctx = minimalContext();
    const { appendRowActions } = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/timelineRows/rowActions.js")) as {
      appendRowActions(row: Element, item: unknown, env: unknown): void;
    };
    const emitted: unknown[] = [];
    const env = { chatId: () => "c1", emit: (command: string, extra: unknown) => emitted.push([command, extra]) };
    const row = ctx.mountPoint("row");
    appendRowActions(row, { type: "user", id: "u1" }, env);
    assert.equal(row.children.length, 0);
    appendRowActions(row, { type: "user", id: "u1", forkAction: "edit" }, env);
    assert.equal(row.querySelector("[data-role='row-fork']")!.getAttribute("aria-label"), "Edit in new chat (fork)");
    row.querySelector("[data-role='row-fork']")!.click();
    assert.equal(JSON.stringify(emitted), JSON.stringify([["chat/fork", { chatId: "c1", rowId: "u1" }]]));
  });

  it("the view menu shows Fork chat while it is offered and closes on use", () => {
    const ctx = minimalContext();
    const { buildVisibilityControls } = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/bannerControls.js")) as {
      buildVisibilityControls(key: () => unknown, store: unknown, onSelect: unknown, onFork: () => void): {
        span: Element; setForkOffered(offered: boolean): void;
      };
    };
    let forks = 0;
    const controls = buildVisibilityControls(() => ({ chatId: "c1", scope: "root" }), undefined, undefined, () => { forks++; });
    ctx.mountPoint("host").appendChild(controls.span);
    const find = () => controls.span.querySelector("[data-role='fork-chat']");
    assert.ok(!find());
    controls.setForkOffered(true);
    controls.setForkOffered(true);
    const menu = controls.span.querySelector("[data-role='view-menu']")!;
    controls.span.querySelector("[data-role='view-menu-toggle']")!.click();
    assert.equal(menu.hidden, false);
    find()!.dispatchBubbling("click");
    assert.equal(forks, 1);
    assert.equal(menu.hidden, true);
    controls.setForkOffered(false);
    assert.ok(!find());
  });
});
