// `session/rewind` and `session_rewound`: which prompts offer it, what leaves the
// chat, and what may not happen while the agent cuts the history.

import assert from "node:assert/strict";
import { createV1TimelineReducer } from "./support/v1Updates.js";
import { join } from "node:path";
import { flattenSubagentRows } from "../src/agentOverview/treeProjection.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatHooks, OutEnvelope } from "../src/chat/chatTypes.js";
import type { PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { ForkSessionParams, PromptResult, RewindSessionParams } from "../src/protocol/peer.js";
import { normalizeV1Update } from "../src/protocol/v1/normalize.js";
import { normalizeV2Update } from "../src/protocol/v2/normalize.js";
import { noopLog } from "../src/util/log.js";
import { deferred } from "./support/deferred.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { minimalContext, loadWebviewModule, renderer, type Element } from "./support/fakeDom.js";
import { loadHostPanel, startChatted, waitForValue, waitUntil } from "./support/panelHostHarness.js";
import { settle, until } from "./support/ticks.js";
import { chunk, cursor, idle, image, running } from "./support/sessionUpdates.js";
import { PNG_1X1_B64 } from "./support/png.js";

const rewound = (cursorId: string) => ({ sessionUpdate: "session_rewound", cursorId });
const HISTORY = [
  cursor("c1", "user_message", "m1", "before", { capabilities: { fork: {} } }), chunk("user", "m1", "first"),
  chunk("agent", "m2", "reply one"), cursor("e1", "agent_message", "m2", "after", { capabilities: { fork: {} } }),
  chunk("user", "m3", "second"), cursor("c2", "user_message", "m3", "before", { capabilities: { fork: {}, rewind: {} } }),
  { sessionUpdate: "tool_call_update", toolCallId: "t1", title: "Run", status: "completed" },
  chunk("agent", "m4", "reply two"), cursor("e2", "agent_message", "m4", "after", { capabilities: { fork: {} } }),
];

describe("chat aggregate rewind", () => {
  const open: ChatAggregate[] = [];
  afterEach(async () => { while (open.length > 0) await open.pop()!.dispose(); });

  function chatWith(options: {
    rewind?: (params: RewindSessionParams, update: (value: unknown) => void) => Promise<void>;
    /** The live prompt's turn: its end is an idle state, sent here by default. */
    turn?: "held";
    version?: 1 | 2;
    fork?: (params: ForkSessionParams) => Promise<string>;
    capabilities?: Partial<PeerCapabilities>;
    replay?: readonly unknown[];
    replayOnReconnect?: boolean;
    beforeHandOver?: () => Promise<void>;
  } = {}) {
    const rewinds: RewindSessionParams[] = [];
    const prompts: string[] = [];
    const cancels: string[] = [];
    const envelopes: OutEnvelope[] = [];
    const spawned = fakeSpawned();
    let opens = 0;
    let hooks!: ChatHooks;
    const version = options.version ?? 2;
    const update = (value: unknown, sessionId = "s1") => {
      for (const item of version === 2 ? normalizeV2Update(value) : normalizeV1Update(value)) hooks.onUpdate({ sessionId, update: item });
    };
    const peer = fakePeer(version, {
      forkSession: (params) => options.fork?.(params) ?? Promise.resolve("s1-fork"),
      ...(version === 1 ? {} : { rewindSession: (params: RewindSessionParams) => {
        rewinds.push(params);
        if (options.rewind !== undefined) return options.rewind(params, update);
        update(rewound(params.cursorId));
        return Promise.resolve();
      } }),
      openSession: async () => {
        if (opens++ === 0 || options.replayOnReconnect !== false) {
          for (const item of options.replay ?? HISTORY) update(item);
        }
        return {};
      },
      cancel: async (id) => { cancels.push(id); },
      prompt: async (params) => {
        prompts.push((params.prompt[0] as { text: string }).text);
        const messageId = `p${prompts.length}`;
        setImmediate(() => {
          update(running);
          update(cursor(`before-${messageId}`, "user_message", messageId, "before", { capabilities: { fork: {}, rewind: {} } }));
          if (options.turn !== "held") update(idle("end_turn"));
        });
        return { accepted: { messageId }, completion: "state" } satisfies PromptResult;
      },
    }, options.capabilities ?? { sessionFork: true });
    const chat = createChatAggregate({
      agentDefinition: { command: "fake", protocol: version === 2 ? "v2" : "v1" }, cwd: "/ws", chatId: "c1",
      deps: {
        spawnAgent: () => spawned,
        createConnection: (_child, h) => { hooks = h; return { peer, close: () => {} }; },
        initialize: (p) => p.initialize(),
        isAuthIntent: () => false, isAuthRequired: () => false, log: noopLog,
        emit: (env) => envelopes.push(env), onStateChange: () => {},
        ...(options.beforeHandOver !== undefined ? { beforeHandOver: options.beforeHandOver } : {}),
      },
    });
    open.push(chat);
    return { chat, rewinds, prompts, cancels, envelopes, update, spawned, opens: () => opens };
  }
  const texts = (chat: ChatAggregate) => chat.snapshot().items.map((item) =>
    item.type === "tool" ? `tool:${item.toolCallId}` : "text" in item ? item.text : item.type);
  const offers = (chat: ChatAggregate) => chat.snapshot().items.flatMap((item) => item.type === "user" ? [[item.text, item.rewind]] : []);
  const rowOf = (chat: ChatAggregate, text: string) =>
    chat.snapshot().items.find((item) => item.type === "user" && item.text === text)!.id;

  it("offers only prompts whose cursor says rewind, also without fork support", async () => {
    const f = chatWith({ capabilities: { sessionFork: false } });
    await f.chat.loadExisting("s1");
    assert.deepEqual(offers(f.chat), [["first", undefined], ["second", "offered"]]);
    assert.equal((await f.chat.rewindSession(rowOf(f.chat, "first"))).ok, false);
    assert.equal(f.rewinds.length, 0);
  });

  it("offers nothing on v1, which has no session/rewind", async () => {
    const f = chatWith({ version: 1 });
    await f.chat.loadExisting("s1");
    assert.deepEqual(offers(f.chat), [["first", undefined], ["second", undefined]]);
    assert.equal((await f.chat.rewindSession(rowOf(f.chat, "second"))).ok, false);
  });

  it("removes the prompt and everything after it, newest first, and ends their cursors", async () => {
    const f = chatWith();
    await f.chat.loadExisting("s1");
    const rows = f.chat.snapshot().items.map((item) => item.id);
    assert.deepEqual(await f.chat.rewindSession(rowOf(f.chat, "second")), { ok: true, promptText: "second" });
    const { signal, ...params } = f.rewinds[0]!;
    assert.ok(signal);
    assert.deepEqual(params, { sessionId: "s1", cursorId: "c2" });
    assert.deepEqual(texts(f.chat), ["first", "reply one"]);
    assert.deepEqual(f.envelopes.flatMap(({ op }) => op.kind === "remove" ? [op.id] : []), rows.slice(2).reverse());
  });

  it("applies a rewind the agent made on its own, once", async () => {
    const f = chatWith();
    await f.chat.loadExisting("s1");
    f.update(rewound("c2"));
    f.update(rewound("c2"));
    assert.deepEqual(texts(f.chat), ["first", "reply one"]);
    // The same id announced again names a new position.
    f.update(chunk("user", "m5", "third"));
    f.update(cursor("c2", "user_message", "m5", "before", { capabilities: { fork: {}, rewind: {} } }));
    assert.deepEqual(offers(f.chat).at(-1), ["third", "offered"]);
    f.update(rewound("c2"));
    assert.deepEqual(texts(f.chat), ["first", "reply one"]);
  });

  it("loads the transcript again when the removed position is not in the chat", async () => {
    const f = chatWith();
    await f.chat.loadExisting("s1");
    f.update(chunk("user", "m9", "only in this client"));
    f.update(rewound("unknown"));
    await until(() => f.opens() === 2 && f.chat.state().binding.state === "established");
    assert.deepEqual(texts(f.chat), ["first", "reply one", "second", "tool:t1", "reply two"]);
    assert.deepEqual(offers(f.chat).at(-1), ["second", "offered"]);
    await f.chat.prompt("still works");
    assert.deepEqual(f.prompts, ["still works"]);
  });

  it("only says so while the agent works, and keeps the chat", async () => {
    const f = chatWith();
    await f.chat.loadExisting("s1");
    f.update(running);
    f.update(rewound("unknown"));
    await until(() => texts(f.chat).length === 6);
    assert.match(texts(f.chat).at(-1)!, /Reopen the chat/);
    assert.equal(f.opens(), 1);
  });

  describe("subagents", () => {
    const child = (id: string, title: string) => ({ sessionUpdate: "subagent_update", sessionId: id, title });
    const start = async (replay: readonly unknown[]) => {
      const f = chatWith({ replay });
      await f.chat.loadExisting("s1");
      return f;
    };
    const names = (chat: ChatAggregate) => chat.childNodes().map((node) => node.childSessionId);
    const rows = (chat: ChatAggregate) => flattenSubagentRows(chat.subagentTree()).length;
    const [first, second] = [HISTORY.slice(0, 4), HISTORY.slice(4)];

    it("removes a child announced after the cursor with its descendants, and keeps an earlier one", async () => {
      const f = await start([...first, child("early", "Early"), ...second, child("late", "Late")]);
      f.update(child("grandchild", "Grandchild"), "late");
      f.update(child("early-child", "Early child"), "early");
      assert.equal(rows(f.chat), 4);
      f.update(rewound("c2"));
      // Work inside a child that stays is no part of this session's history.
      assert.deepEqual(names(f.chat), ["early", "early-child"]);
      assert.equal(rows(f.chat), 2);
    });

    it("keeps an earlier child that a removed message gave more work", async () => {
      const f = await start([...first, child("early", "Early"), ...second]);
      f.update(child("early", "Early, again"));
      f.update(rewound("c2"));
      assert.deepEqual(names(f.chat), ["early"]);
    });

    it("counts a child right behind the entity as after a cursor that follows it", async () => {
      const f = await start([...first, child("behind", "Behind"), ...second]);
      f.update(rewound("e1"));
      assert.deepEqual(names(f.chat), []);
    });

    it("lets the agent announce a removed child again, as a new one", async () => {
      const f = await start([...HISTORY, child("late", "Late")]);
      const before = f.chat.childNodes()[0]!.childId;
      f.update(chunk("agent", "x1", "old work"), "late");
      f.update(rewound("c2"));
      f.update(child("late", "Late"));
      f.update(chunk("agent", "x2", "new work"), "late");
      const [node, ...others] = f.chat.childNodes();
      assert.deepEqual(others, []);
      assert.notEqual(node!.childId, before);
      assert.deepEqual(node!.snapshot().items.map((item) => "text" in item ? item.text : item.type), ["new work"]);
    });

    it("keeps the place of each child across a reconnect that replays", async () => {
      const f = await start([...first, child("early", "Early"), ...second, child("late", "Late")]);
      await f.chat.reconnect();
      assert.deepEqual(names(f.chat), ["early", "late"]);
      f.update(rewound("c2"));
      assert.deepEqual(names(f.chat), ["early"]);
    });

    const planUpdate = (planId: string) => ({ sessionUpdate: "plan_update", plan: { type: "items", planId, entries: [{ content: "step", priority: "high", status: "pending" }] } });
    const planRemoved = (planId: string) => ({ sessionUpdate: "plan_removed", planId });
    const promptBefore = (cursorId: string, messageId: string, text: string) => [
      cursor(cursorId, "user_message", messageId, "before", { capabilities: { fork: {}, rewind: {} } }),
      chunk("user", messageId, text),
    ];

    it("removes a subagent announced after a plan row that is removed, with its own subagents", async () => {
      const f = await start([...promptBefore("c1", "m1", "first"), planUpdate("p1")]);
      f.update(child("late", "Late"));
      f.update(child("grandchild", "Grandchild"), "late");
      f.update(planRemoved("p1"));
      assert.deepEqual(await f.chat.rewindSession(rowOf(f.chat, "first")), { ok: true, promptText: "first" });
      assert.deepEqual(names(f.chat), []);
      assert.equal(rows(f.chat), 0);
    });

    it("removes a subagent announced after message rows dropped together, with its own subagents", async () => {
      const images = { sessionUpdate: "agent_message", messageId: "m2", content: [
        { type: "text", text: "answer" },
        { type: "image", data: PNG_1X1_B64, mimeType: "image/png" },
        { type: "image", data: PNG_1X1_B64, mimeType: "image/png" },
      ] };
      const f = await start([...promptBefore("c1", "m1", "first"), images]);
      f.update(child("late", "Late"));
      f.update(child("grandchild", "Grandchild"), "late");
      f.update({ sessionUpdate: "agent_message", messageId: "m2", content: [{ type: "text", text: "answer" }] });
      assert.deepEqual(texts(f.chat), ["first", "answer"]);
      assert.deepEqual(await f.chat.rewindSession(rowOf(f.chat, "first")), { ok: true, promptText: "first" });
      assert.deepEqual(names(f.chat), []);
      assert.equal(rows(f.chat), 0);
    });

    it("moves a subagent only to the row before its own when rows apart are dropped together", async () => {
      const picture = { type: "image", data: PNG_1X1_B64, mimeType: "image/png" };
      const message = (...content: unknown[]) => ({ sessionUpdate: "agent_message", messageId: "m2", content });
      const f = await start([...promptBefore("c1", "m1", "first"), message(picture), ...promptBefore("c2", "m3", "second"), message(picture, picture)]);
      assert.equal(f.chat.snapshot().items.at(-1)?.type, "image", "the second picture comes after the second prompt");
      f.update(child("late", "Late"));
      f.update(message());
      assert.deepEqual(await f.chat.rewindSession(rowOf(f.chat, "second")), { ok: true, promptText: "second" });
      assert.deepEqual(names(f.chat), []);
    });

    it("keeps a subagent when a rewind goes back to a point after its announcement", async () => {
      const f = await start([...promptBefore("c1", "m1", "first"), planUpdate("p1")]);
      f.update(child("late", "Late"));
      f.update(planRemoved("p1"));
      f.update(cursor("c2", "user_message", "m3", "before", { capabilities: { fork: {}, rewind: {} } }));
      f.update(chunk("user", "m3", "second"));
      assert.deepEqual(await f.chat.rewindSession(rowOf(f.chat, "second")), { ok: true, promptText: "second" });
      assert.deepEqual(names(f.chat), ["late"]);
    });
  });

  it("removes the history when the agent answers without the update", async () => {
    const f = chatWith({ rewind: async () => {} });
    await f.chat.loadExisting("s1");
    assert.equal((await f.chat.rewindSession(rowOf(f.chat, "second"))).ok, true);
    assert.deepEqual(texts(f.chat), ["first", "reply one"]);
  });

  it("keeps the reply's image row when rewinding to the prompt after it", async () => {
    const f = chatWith({ replay: [
      chunk("agent", "m1", "here is the picture"),
      image("agent", "m1"),
      chunk("user", "m2", "next prompt"),
      cursor("c1", "user_message", "m2", "before", { capabilities: { fork: {}, rewind: {} } }),
    ] });
    await f.chat.loadExisting("s1");
    assert.deepEqual(offers(f.chat), [["next prompt", "offered"]]);
    assert.deepEqual(await f.chat.rewindSession(rowOf(f.chat, "next prompt")), { ok: true, promptText: "next prompt" });
    assert.deepEqual(texts(f.chat), ["here is the picture", "image"]);
  });

  it("removes a live prompt with the rows of the stopped turn", async () => {
    const f = chatWith({
      turn: "held",
      rewind: async (params, update) => {
        update(idle("cancelled"));
        await settle();
        update(rewound(params.cursorId));
      },
      replay: [chunk("user", "m1", "first"), chunk("agent", "m2", "reply one")],
    });
    await f.chat.loadExisting("s1");
    const sent = f.chat.prompt("live");
    await until(() => offers(f.chat).at(-1)?.[1] === "offered" && offers(f.chat).at(-1)?.[0] === "live");
    f.update({ sessionUpdate: "tool_call_update", toolCallId: "t9", title: "Run", status: "in_progress" });
    f.chat.enqueuePrompt({ text: "waiting" });
    assert.deepEqual(offers(f.chat).at(-1), ["live", "offered"]);
    assert.deepEqual(await f.chat.rewindSession(rowOf(f.chat, "live")), { ok: true, promptText: "live" });
    await sent;
    await settle();
    assert.deepEqual(f.cancels, ["s1"]);
    assert.deepEqual(texts(f.chat), ["first", "reply one"], "no cancelled notice is left behind");
    assert.equal(f.chat.state().turn.phase, "idle");
    assert.deepEqual(f.prompts, ["live"], "the queued prompt waits for the user");
  });

  it("holds sends until the agent answers, and refuses a second rewind", async () => {
    const gate = deferred<void>();
    const f = chatWith({ rewind: async (params, update) => { await gate.promise; update(rewound(params.cursorId)); } });
    await f.chat.loadExisting("s1");
    const row = rowOf(f.chat, "second");
    const first = f.chat.rewindSession(row);
    assert.equal(offers(f.chat).at(-1)![1], "running");
    assert.equal((await f.chat.rewindSession(row)).ok, false);
    assert.equal(f.chat.busyForSend(), true);
    await assert.rejects(f.chat.prompt("direct"), /going back/);
    f.chat.enqueuePrompt({ text: "next" });
    await settle();
    assert.deepEqual(f.prompts, []);
    gate.resolve();
    assert.equal((await first).ok, true);
    await settle();
    assert.deepEqual(f.prompts, ["next"]);
    assert.deepEqual(texts(f.chat), ["first", "reply one", "next"]);
    assert.equal(f.rewinds.length, 1);
  });

  it("keeps the chat on a failure, and stops offering only a rejected position", async () => {
    let code = -32603;
    const f = chatWith({ rewind: async () => { throw Object.assign(new Error("not now"), { code }); } });
    await f.chat.loadExisting("s1");
    const row = rowOf(f.chat, "second");
    assert.deepEqual(await f.chat.rewindSession(row), { ok: false, reason: "not now" });
    assert.deepEqual(offers(f.chat).at(-1), ["second", "offered"]);
    code = -32602;
    await f.chat.rewindSession(row);
    assert.equal(texts(f.chat).length, 5);
    const item = f.chat.snapshot().items.find((candidate) => candidate.id === row);
    assert.ok(item?.type === "user" && item.rewind === undefined && item.forkAction === "edit", "it can still be forked");
  });

  const rowStates = (chat: ChatAggregate) => chat.snapshot().items.flatMap((item) =>
    item.type === "user" || item.type === "agent"
      ? [{ fork: item.forkAction, rewind: item.type === "user" ? item.rewind : undefined }]
      : []);
  for (const version of [1, 2] as const) {
    it(`withdraws the offers on a crash and restores them after reconnect (v${version})`, async () => {
      // v2 replays the history on reconnect; the v1 agent here does not.
      const f = chatWith({ version, replayOnReconnect: version === 2 });
      await f.chat.loadExisting("s1");
      const before = rowStates(f.chat);
      assert.ok(before.some(({ fork }) => fork !== undefined));
      assert.equal(before.some(({ rewind }) => rewind === "offered"), version === 2);
      f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
      assert.equal(f.chat.state().lifecycle.phase, "crashed");
      assert.ok(rowStates(f.chat).every(({ fork, rewind }) => fork === undefined && rewind === undefined));
      await f.chat.reconnect();
      assert.equal(f.chat.state().lifecycle.phase, "ready");
      assert.deepEqual(rowStates(f.chat), before);
    });
  }

  it("refuses while a fork is in flight", async () => {
    const gate = deferred<string>();
    const f = chatWith({ fork: () => gate.promise });
    await f.chat.loadExisting("s1");
    const row = rowOf(f.chat, "second");
    const forking = f.chat.forkSession(row);
    assert.deepEqual(await f.chat.rewindSession(row), {
      ok: false,
      reason: "a fork of this chat is already being created",
    });
    assert.equal(f.rewinds.length, 0);
    gate.resolve("s1-fork");
    assert.deepEqual(await forking, { ok: true, sessionId: "s1-fork", promptText: "second" });
  });

  it("refuses while a prompt is still being prepared", async () => {
    const gate = deferred<void>();
    const f = chatWith({ beforeHandOver: () => gate.promise });
    await f.chat.loadExisting("s1");
    const row = rowOf(f.chat, "second");
    const sending = f.chat.prompt("next");
    await settle();
    assert.deepEqual(await f.chat.rewindSession(row), {
      ok: false,
      reason: "another operation is in progress",
    });
    assert.equal(f.rewinds.length, 0);
    gate.resolve();
    await sending;
  });
});

describe("timeline rewind", () => {
  it("frees the image budget and terminals of removed rows and keeps the agent's plan", () => {
    let used = 0;
    const reducer = createV1TimelineReducer("c1", { budget: { current: () => used, add: (delta) => { used += delta; } } });
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    reducer.echoUser("keep");
    reducer.settleEcho();
    reducer.echoUser("drop", [{ name: "a.png", kind: "image", image: { data: png, mimeType: "image/png" } }], { bindByMessageId: true });
    assert.ok(used > 0);
    reducer.apply({ kind: "plan", plan: { planId: "p", entries: { kind: "set", value: [] }, markdown: { kind: "keep" } } });
    const removed = reducer.rewindTo(1);
    assert.equal(removed.length, 1);
    assert.equal(used, 0);
    assert.deepEqual(reducer.snapshot().map((item) => item.type), ["user", "plan"]);
    // The removed echo claims nothing any more.
    reducer.bindEcho("late");
    assert.equal(reducer.rowOfEntity("user_message", "late"), undefined);
    assert.deepEqual(reducer.rewindTo(9), []);
  });

  it("starts at the first row of a prompt streamed as several rows", () => {
    const reducer = createV1TimelineReducer("c1");
    reducer.apply(chunk("user", "m1", "one"));
    reducer.apply({ sessionUpdate: "user_message_chunk", messageId: "m1", content: { type: "resource_link", uri: "file:///a", name: "a" } });
    reducer.apply(chunk("user", "m1", "two"));
    const [first] = reducer.snapshot();
    assert.equal(reducer.snapshot().length, 3);
    assert.equal(reducer.firstRowOfEntity("user_message", "m1"), first!.id);
    assert.notEqual(reducer.rowOfEntity("user_message", "m1"), first!.id);
  });
});

describe("chat/rewind in the VS Code panel", () => {
  it("removes the prompt in place and puts it into the composer", async () => {
    const rewinds: string[] = [];
    let prompts = 0;
    const createConnection = (_child: unknown, hooks: ChatHooks) => {
      const update = (value: unknown) => {
        for (const item of normalizeV2Update(value)) hooks.onUpdate({ sessionId: "s1", update: item });
      };
      const peer = fakePeer(2, {
        prompt: async () => {
          const n = ++prompts;
          setImmediate(() => {
            update(running);
            update(cursor(`c${n}`, "user_message", `p${n}`, "before", { capabilities: { fork: {}, rewind: {} } }));
            update(chunk("agent", `r${n}`, "answer"));
            update(idle("end_turn"));
          });
          return { accepted: { messageId: `p${n}` }, completion: "state" };
        },
        rewindSession: async ({ cursorId }) => { rewinds.push(cursorId); update(rewound(cursorId)); },
      });
      return { peer, close: () => {} };
    };
    const h = loadHostPanel(undefined, undefined, {
      catalog: [{ name: "demo-agent", agentDefinition: { command: "demo-agent", protocol: "v2" } }],
      aggregateDeps: () => ({ createConnection }),
    });
    try {
      const chatId = await startChatted(h);
      const chat = h.registry.get(chatId)!.chat;
      await waitUntil(() => chat.snapshot().items.some((item) => item.type === "agent"));
      await waitUntil(() => chat.state().turn.phase === "idle");
      await h.receive({ command: "chat/send", chatId, text: "second" });
      const row = await waitForValue(() => chat.snapshot().items
        .find((item) => item.type === "user" && item.text === "second" && item.rewind === "offered"));
      await h.receive({ command: "chat/rewind", chatId, rowId: row.id });
      await waitForValue(() => h.posts.find((post) => post.t === "draft-recovered" && post.text === "second" && post.chatId === chatId));
      assert.deepEqual(rewinds, ["c2"]);
      assert.equal(h.registry.all().length, 1);
      assert.equal(chat.snapshot().items.some((item) => item.type === "user" && item.text === "second"), false);
    } finally {
      h.dispose();
    }
  });
});

describe("rewind controls", () => {
  it("asks in the row before it emits, and shows a running rewind", () => {
    const ctx = minimalContext();
    const { appendRowActions } = loadWebviewModule(ctx.context, join(__dirname, "../src/webview/timelineRows/rowActions.js")) as {
      appendRowActions(row: Element, item: unknown, env: unknown): void;
    };
    const emitted: unknown[] = [];
    const env = { chatId: () => "c1", emit: (command: string, extra: unknown) => emitted.push([command, extra]) };
    const row = ctx.mountPoint("row");
    appendRowActions(row, { type: "user", id: "u1", rewind: "offered", attachments: [{ name: "a" }] }, env);
    const button = row.querySelector("[data-role='row-rewind']")!;
    const box = () => row.querySelector("[data-role='row-rewind-confirm']");
    button.click();
    assert.match(box()!.querySelector(".row-rewind-text")!.textContent, /can't be undone.*attachments/);
    box()!.querySelector("[data-role='row-rewind-cancel']")!.click();
    assert.ok(!box());
    assert.deepEqual(emitted, []);
    button.click();
    box()!.querySelector("[data-role='row-rewind-accept']")!.click();
    assert.equal(JSON.stringify(emitted), JSON.stringify([["chat/rewind", { chatId: "c1", rowId: "u1" }]]));
    const busy = ctx.mountPoint("busy");
    appendRowActions(busy, { type: "user", id: "u1", rewind: "running", forkAction: "edit" }, env);
    assert.equal(busy.querySelector("[role='status']")!.textContent, "Going back…");
    assert.ok(!busy.querySelector("[data-role='row-fork']"));
  });
});

describe("rewind refusal restores the row action", () => {
  const rowsOf = (r: ReturnType<typeof renderer>): Element | undefined =>
    r.root.find((e) => e.dataset.id === "u1");
  const setup = (): ReturnType<typeof renderer> => {
    const r = renderer(false);
    r.receive({ t: "view", view: "show-chat", chatId: "c", cwd: "/ws", sessionOptions: { source: "none" } });
    r.receive({
      t: "snapshot", chatId: "c", rev: 1,
      items: [{ type: "user", id: "u1", text: "hello", rewind: "offered" }],
    });
    rowsOf(r)!.querySelector("[data-role='row-rewind']")!.click();
    rowsOf(r)!.querySelector("[data-role='row-rewind-accept']")!.click();
    return r;
  };
  const failureNotice = { t: "notice", code: "session.rewind-failed", text: "Could not go back", chatId: "c", tone: "error" };

  it("shows the Rewind action again when the host refuses the rewind", () => {
    const r = setup();
    const rewinds = r.sent.filter((m) => m.command === "chat/rewind");
    assert.equal(rewinds.length, 1);
    assert.equal(rewinds[0]?.chatId, "c");
    assert.equal(rewinds[0]?.rowId, "u1");
    const actions = (): Element => rowsOf(r)!.find((e) => e.classList.contains("row-actions"))!;
    assert.equal(actions().hidden, true, "the confirmation hides the actions while waiting");
    r.receive(failureNotice);
    assert.equal(actions().hidden, false, "the refusal brings the row actions back");
    assert.ok(rowsOf(r)!.find((e) => e.dataset.role === "row-rewind"), "the Rewind control is offered again");
  });

  it("never brings the action back while the rewind is running", () => {
    const r = setup();
    r.receive({
      t: "op", chatId: "c", rev: 2,
      op: { kind: "patch", id: "u1", patch: { type: "user", id: "u1", text: "hello", rewind: "running" } },
    });
    r.receive(failureNotice);
    const row = rowsOf(r)!;
    assert.ok(row.find((e) => e.getAttribute("role") === "status"), "the running status stays");
    assert.equal(row.find((e) => e.dataset.role === "row-rewind"), undefined, "no Rewind control returns");
  });

  it("never brings the action back after the rewind succeeded", () => {
    const r = setup();
    r.receive({ t: "op", chatId: "c", rev: 2, op: { kind: "remove", id: "u1" } });
    r.receive(failureNotice);
    assert.equal(rowsOf(r), undefined, "the rewound row stays gone");
    assert.equal(r.root.find((e) => e.dataset.role === "row-rewind"), undefined, "no Rewind control returns");
  });
});
