// A user rename reaching the agent (`session/set_title`): the aggregate's
// send/wait/refuse rules and the shared rename of both hosts.

import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatHooks } from "../src/chat/chatTypes.js";
import { createChatService, type ChatServiceDeps, type ChatTitles } from "../src/application/chatService.js";
import type { ChatRegistry } from "../src/chat/chatRegistry.js";
import type { HistoryRecorder } from "../src/chat/historyStore.js";
import type { Log } from "../src/util/log.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { deferred } from "./support/deferred.js";
import { settle, until } from "./support/ticks.js";

type LogEntry = { level: "error" | "warn" | "info" | "debug"; line: string };
type Notice = { text: string; tone?: string };
type SetTitleImpl = (title: string, signal: AbortSignal | undefined) => Promise<string>;

type Fixture = {
  chat: ChatAggregate;
  spawned: ReturnType<typeof fakeSpawned>;
  hooks: () => ChatHooks;
  sent: string[];
  signals: AbortSignal[];
  published: string[];
  rename(title: string): void;
  shownTitle(): string | undefined;
  overlay(): string | undefined;
  history: string[];
  notices(): Notice[];
  logs: LogEntry[];
};

const titlesHash = "secret-title-reason";

describe("session title sync", () => {
  const open: ChatAggregate[] = [];
  afterEach(async () => { while (open.length > 0) await open.pop()!.dispose(); });

  function make(options: { supported?: boolean; setTitle?: SetTitleImpl; redact?: (text: string) => string } = {}): Fixture {
    const sent: string[] = [];
    const signals: AbortSignal[] = [];
    const published: string[] = [];
    const history: string[] = [];
    const logs: LogEntry[] = [];
    let overlay: string | undefined;
    let hooks!: ChatHooks;
    const spawned = fakeSpawned();
    const log: Log = {
      error: (line) => logs.push({ level: "error", line }),
      warn: (line) => logs.push({ level: "warn", line }),
      info: (line) => logs.push({ level: "info", line }),
      debug: (line) => logs.push({ level: "debug", line }),
    };
    const peer = fakePeer(1);
    const initialize = peer.initialize;
    peer.initialize = async () => {
      const result = await initialize();
      return { ...result, capabilities: { ...result.capabilities, sessionTitle: options.supported ?? true } };
    };
    peer.setTitle = async (sessionId, title, signal) => {
      assert.equal(sessionId, "s1");
      sent.push(title);
      if (signal !== undefined) signals.push(signal);
      return options.setTitle?.(title, signal) ?? title;
    };
    const chat: ChatAggregate = createChatAggregate({
      agentDefinition: { command: "fake", protocol: "v1" },
      cwd: "/ws",
      chatId: "c1",
      deps: {
        spawnAgent: () => spawned,
        createConnection: (_child, connectionHooks) => { hooks = connectionHooks; return { peer, close: () => {} }; },
        initialize: (connectionPeer) => connectionPeer.initialize(),
        isAuthIntent: () => false,
        isAuthRequired: () => false,
        log,
        emit: () => {},
        onStateChange: () => {},
        onSessionInfo: (info) => {
          if (info.title === undefined) return;
          history.push(info.title);
          const shown = overlay ?? chat.sessionTitle();
          if (shown !== undefined) published.push(shown);
        },
        ...(options.redact !== undefined ? { redact: options.redact } : {}),
      },
    });
    open.push(chat);
    const entry = { chatId: "c1", agentName: "fake", cwd: "/ws", chat };
    const recorder: HistoryRecorder = {
      onSessionNew() {},
      onActivity() {},
      onTitle: (_agent, _cwd, _session, title) => history.push(title),
    };
    const service = createChatService({
      registry: { get: (id: string) => (id === "c1" ? entry : undefined) } as unknown as ChatRegistry,
      history: recorder,
      log,
    } as unknown as ChatServiceDeps);
    const titles: ChatTitles = {
      titleOf: () => overlay,
      setTitle: (_id, title) => { overlay = title; },
    };
    return {
      chat, spawned, hooks: () => hooks, sent, signals, published, history, logs,
      rename: (title) => service.renameChat("c1", title, titles),
      overlay: () => overlay,
      shownTitle: () => overlay ?? chat.sessionTitle(),
      notices: () => chat.snapshot().items.flatMap((item) => (
        item.type === "notice" ? [{ text: item.text, ...(item.tone !== undefined ? { tone: item.tone } : {}) }] : []
      )),
    };
  }

  it("shows the title the agent stored and lets a later agent rename through", async () => {
    const f = make({ setTitle: async () => "Normalized" });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.rename("  Mine ");
    assert.equal(f.shownTitle(), "Mine", "the local title applies at once");
    assert.deepEqual(f.history, ["Mine"]);
    await settle();
    assert.deepEqual(f.sent, ["Mine"]);
    assert.deepEqual(f.published, ["Normalized"]);
    assert.equal(f.overlay(), undefined, "the local user title is dropped after the agent stored it");
    assert.equal(f.shownTitle(), "Normalized");
    deliverV1(f.hooks(), { sessionId: "s1", update: { sessionUpdate: "session_info_update", title: "Agent rename" } });
    await settle();
    assert.equal(f.shownTitle(), "Agent rename");
    assert.deepEqual(f.notices(), []);
  });

  it("keeps the rename local without the capability, with a debug log only", async () => {
    const f = make({ supported: false });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.logs.length = 0;
    f.rename("Mine");
    await settle();
    assert.deepEqual(f.sent, []);
    assert.equal(f.overlay(), "Mine");
    assert.equal(f.shownTitle(), "Mine");
    assert.deepEqual(f.notices(), []);
    assert.ok(f.logs.some((entry) => entry.level === "debug" && entry.line.includes("session/set_title is not advertised")));
    assert.deepEqual(f.logs.filter((entry) => entry.level !== "debug"), [], "no capability is silent apart from the debug line");
  });

  it("B16: rename before the first prompt persists the local name to history without set_title", async () => {
    const f = make({ supported: false });
    await f.chat.start();
    f.rename("Mine");
    await settle();
    assert.deepEqual(f.history, [], "no session yet → nothing persisted");
    await f.chat.prompt("hello");
    await until(() => f.history.length === 1);
    assert.deepEqual(f.history, ["Mine"]);
    assert.deepEqual(f.sent, []);
    assert.equal(f.shownTitle(), "Mine");
  });

  it("B16: rename before the first prompt writes one consistent name to history with set_title", async () => {
    const f = make({ setTitle: async () => "Normalized" });
    await f.chat.start();
    f.rename("Mine");
    await settle();
    await f.chat.prompt("hello");
    await until(() => f.chat.sessionTitle() === "Normalized");
    await settle();
    assert.deepEqual(f.history, ["Normalized"], "history gets the stored name once, not local then stored");
    assert.deepEqual(f.sent, ["Mine"]);
  });

  it("holds only the newest rename until the first prompt creates the session", async () => {
    const f = make();
    f.rename("First");
    await f.chat.start();
    f.rename("Second");
    await settle();
    assert.deepEqual(f.sent, []);
    await f.chat.prompt("hello");
    await until(() => f.chat.sessionTitle() === "Second");
    assert.deepEqual(f.sent, ["Second"]);
    assert.equal(f.chat.sessionTitle(), "Second");
    assert.equal(f.overlay(), undefined);
    assert.deepEqual(f.notices(), []);
  });

  it("never sends more than one request at a time and lets only the newest rename win", async () => {
    const first = deferred<string>();
    const f = make({ setTitle: (title) => (title === "A" ? first.promise : Promise.resolve(`Stored ${title}`)) });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.rename("A");
    f.rename("B");
    f.rename("C");
    await settle();
    assert.deepEqual(f.sent, ["A"], "one request at a time; the newest waits");
    assert.equal(f.shownTitle(), "C", "the newest local title is already visible");
    first.resolve("Stored A");
    await until(() => f.chat.sessionTitle() === "Stored C");
    assert.deepEqual(f.sent, ["A", "C"], "the superseded B is dropped, never sent");
    assert.deepEqual(f.published, ["Stored C"], "the slow older answer never wins");
    assert.equal(f.overlay(), undefined);
    assert.equal(f.shownTitle(), "Stored C");
  });

  it("keeps the local title and reports one redacted warning row on a refusal", async () => {
    const f = make({
      redact: (text) => text.replaceAll(titlesHash, "[redacted]"),
      setTitle: () => Promise.reject(new Error(`session is not saved (${titlesHash})`)),
    });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.rename("Mine");
    await until(() => f.notices().length === 1);
    assert.equal(f.overlay(), "Mine");
    assert.equal(f.shownTitle(), "Mine");
    const [notice] = f.notices();
    assert.equal(notice!.tone, "warning");
    assert.equal(notice!.text, "The agent didn't store the new title: session is not saved ([redacted]). It is only used here.");
    assert.equal(notice!.text.includes(titlesHash), false, "the reason is redacted");
    assert.deepEqual(f.history, ["Mine"]);
  });

  it("keeps superseded refusals silent", async () => {
    const first = deferred<string>();
    const f = make({ setTitle: (title) => (title === "A" ? first.promise : Promise.resolve(title)) });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.rename("A");
    f.rename("B");
    await settle();
    assert.deepEqual(f.sent, ["A"]);
    first.reject(new Error("refused old title"));
    await until(() => f.chat.sessionTitle() === "B");
    assert.deepEqual(f.sent, ["A", "B"]);
    assert.deepEqual(f.notices(), [], "a superseded refusal produces no row");
    assert.equal(f.logs.some((entry) => entry.line.includes("session/set_title refused")), false);
    assert.equal(f.overlay(), undefined);
    assert.equal(f.shownTitle(), "B");
  });

  it("sends a rename again when the connection was replaced under it", async () => {
    const lost = deferred<string>();
    let calls = 0;
    const f = make({ setTitle: (title) => (++calls === 1 ? lost.promise : Promise.resolve(title)) });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.rename("Mine");
    await settle();
    const reconnected = f.chat.reconnect();
    lost.reject(new Error("connection closed"));
    await reconnected;
    await until(() => f.chat.sessionTitle() === "Mine");
    assert.deepEqual(f.sent, ["Mine", "Mine"]);
    assert.equal(f.overlay(), undefined);
    assert.equal(f.shownTitle(), "Mine");
    assert.deepEqual(f.notices(), [], "a retired request is silent");
  });

  it("retries an unanswered rename on the next connection even while the old request never settles", async () => {
    const hung = deferred<string>();
    let calls = 0;
    const f = make({ setTitle: (title) => (++calls === 1 ? hung.promise : Promise.resolve("Normalized")) });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.rename("Mine");
    await settle();
    assert.deepEqual(f.sent, ["Mine"]);
    await f.chat.reconnect();
    await until(() => f.chat.sessionTitle() === "Normalized");
    assert.deepEqual(f.sent, ["Mine", "Mine"]);
    assert.equal(f.overlay(), undefined);
    assert.equal(f.shownTitle(), "Normalized");
    assert.deepEqual(f.notices(), []);
  });

  it("waits while disconnected and sends only the newest rename once the session is established", async () => {
    const f = make();
    await f.chat.start();
    await f.chat.prompt("hello");
    f.spawned.emitCrash({ code: 1, signal: null, stderr: "boom" });
    await settle();
    f.rename("First");
    f.rename("Second");
    await settle();
    assert.deepEqual(f.sent, [], "nothing is sent while disconnected");
    await f.chat.reconnect();
    await until(() => f.chat.sessionTitle() === "Second");
    assert.deepEqual(f.sent, ["Second"]);
    assert.equal(f.shownTitle(), "Second");
    assert.equal(f.overlay(), undefined);
    assert.deepEqual(f.notices(), []);
  });

  it("drops pending title work on close and ignores a late stored answer", async () => {
    const pending = deferred<string>();
    const f = make({ setTitle: () => pending.promise });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.rename("Mine");
    await settle();
    assert.deepEqual(f.sent, ["Mine"]);
    const closing = f.chat.close();
    assert.equal(f.signals[0]?.aborted, true, "closing aborts the in-flight request");
    await closing;
    pending.resolve("Late stored");
    await settle();
    await settle();
    assert.equal(f.overlay(), "Mine", "no late local-title clear");
    assert.equal(f.chat.sessionTitle(), undefined, "no late session title");
    assert.deepEqual(f.published, [], "no late adoption");
    assert.deepEqual(f.notices(), []);
  });

  it("leaves no unhandled rejection or late notice when a disposed chat's request rejects", async () => {
    const pending = deferred<string>();
    const f = make({ setTitle: () => pending.promise });
    await f.chat.start();
    await f.chat.prompt("hello");
    f.rename("Mine");
    await settle();
    await f.chat.dispose();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => { unhandled.push(reason); };
    process.on("unhandledRejection", onUnhandled);
    try {
      pending.reject(new Error("late failure"));
      await settle();
      await settle();
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
    assert.deepEqual(unhandled, []);
    assert.equal(f.overlay(), "Mine");
    assert.equal(f.chat.sessionTitle(), undefined);
    assert.deepEqual(f.published, []);
    assert.deepEqual(f.notices(), [], "a retired request is silent");
  });
});
