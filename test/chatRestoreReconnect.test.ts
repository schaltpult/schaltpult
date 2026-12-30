// Restore/reconnect regressions: crash-time rollback before the crash row,
// v1 restore-plan selection while no transcript is held, session-fact rollback
// on every establishment failure, and request settlement bound to its own turn.
import { createRestoreRollbackWatch } from "../src/presentation/restoreRollback.js";
import assert from "node:assert/strict";
import { deliverV1 } from "./support/v1Updates.js";
import { RequestError } from "@agentclientprotocol/sdk/unstable";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChildProcess } from "node:child_process";
import type { ChatAggregateDepsInput, ChatHooks } from "../src/chat/chatTypes.js";
import type { LifecycleState } from "../src/connection/lifecycle.js";
import type { SessionBinding } from "../src/connection/sessionBinding.js";
import type { InitializeResult, PeerCapabilities } from "../src/connection/initializeTypes.js";
import type { AcpPeer, OpenSessionParams, PromptParams, PromptResult, SessionOptionsResult } from "../src/protocol/peer.js";
import { messageText } from "../src/messages/catalog.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { until } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";


type FixtureOptions = {
  version?: 1 | 2;
  caps?: Partial<PeerCapabilities>;
  open?: (params: OpenSessionParams, hooks: ChatHooks, call: number) => Promise<unknown>;
  prompt?: (params: PromptParams, hooks: ChatHooks, call: number) => Promise<PromptResult>;
  sessionOptions?: () => Promise<SessionOptionsResult>;
  peer?: (hooks: ChatHooks, call: number) => Partial<AcpPeer>;
  deps?: Partial<ChatAggregateDepsInput>;
};

function makeChat(opts: FixtureOptions = {}) {
  const version = opts.version ?? 1;
  const spawned: ReturnType<typeof fakeSpawned>[] = [];
  const opens: OpenSessionParams[] = [];
  const hooks: ChatHooks[] = [];
  const sessionOptionsCalls: unknown[] = [];
  let openCall = 0;
  let connectCall = 0;
  let promptCall = 0;
  const chat = createChatAggregate({
    agentDefinition: { command: "fake", protocol: version === 2 ? "v2" : "v1" },
    cwd: "/ws",
    chatId: "restore-test",
    deps: {
      spawnAgent: () => {
        const spawnedAgent = fakeSpawned();
        spawned.push(spawnedAgent);
        return spawnedAgent;
      },
      createConnection: (_child: ChildProcess, chatHooks: ChatHooks) => {
        hooks.push(chatHooks);
        const call = connectCall++;
        const base = fakePeer(version, {
          ...(opts.peer?.(chatHooks, call) ?? {}),
          ...(opts.prompt !== undefined
            ? { prompt: (params: PromptParams) => opts.prompt!(params, chatHooks, promptCall++) }
            : {}),
          sessionOptions: async (params) => {
            sessionOptionsCalls.push(params);
            return opts.sessionOptions !== undefined ? opts.sessionOptions() : {};
          },
        });
        return {
          peer: {
            ...base,
            openSession: (params: OpenSessionParams) => {
              opens.push(params);
              return opts.open !== undefined ? opts.open(params, chatHooks, openCall++) : Promise.resolve({});
            },
          },
          close() {},
        };
      },
      initialize: async (peer: AcpPeer): Promise<InitializeResult> => {
        const init = await peer.initialize();
        return {
          ...init,
          capabilities: {
            ...init.capabilities,
            loadSession: true,
            sessionResume: true,
            ...(opts.caps ?? {}),
          },
        };
      },
      isAuthIntent: () => false,
      isAuthRequired: () => false,
      log: noopLog,
      emit() {},
      onStateChange() {},
      ...opts.deps,
    },
  });
  return { chat, spawned, opens, hooks, sessionOptionsCalls };
}

const say = (hooks: ChatHooks, sessionId: string, update: Record<string, unknown>): void => {
  deliverV1(hooks, { sessionId, update });
};

const rows = (chat: ReturnType<typeof makeChat>["chat"]) =>
  chat.snapshot().items.map((item) => [item.type, "text" in item ? item.text : ""] as const);

const preOptions = (value = "a") => [{
  id: "model",
  name: "Model",
  type: "select",
  currentValue: value,
  options: [{ value, name: value.toUpperCase() }],
}];

const replayFacts = (hooks: ChatHooks, sessionId: string, prefix: string): void => {
  say(hooks, sessionId, {
    sessionUpdate: "session_info_update",
    title: `${prefix} title`,
    updatedAt: "2040-01-01T00:00:00Z",
  });
  say(hooks, sessionId, { sessionUpdate: "usage_update", used: 9, size: 99 });
  say(hooks, sessionId, {
    sessionUpdate: "available_commands_update",
    availableCommands: [{ name: `${prefix}-cmd`, description: `${prefix} command` }],
  });
  say(hooks, sessionId, {
    sessionUpdate: "config_option_update",
    configOptions: preOptions("b"),
  });
};

describe("reconnect/restore rollback fixes", () => {
  for (const settle of ["before", "after"] as const) {
    it(`H1: a crash during a replaying load keeps the old transcript and facts (request fails ${settle} the crash)`, async () => {
      let fail!: (error: Error) => void;
      const f = makeChat({
        caps: { loadSession: true, sessionResume: false },
        open: (_params, hooks) => {
          replayFacts(hooks, "s1", "Replay");
          say(hooks, "s1", {
            sessionUpdate: "agent_message_chunk",
            messageId: "m1",
            content: { type: "text", text: "replayed answer" },
          });
          return new Promise((_resolve, reject) => {
            fail = reject;
          });
        },
      });
      try {
        await f.chat.start();
        await f.chat.prompt("precious");
        const hooks = f.hooks[0]!;
        say(hooks, "s1", {
          sessionUpdate: "session_info_update",
          title: "Kept title",
          updatedAt: "2030-01-01T00:00:00Z",
        });
        say(hooks, "s1", { sessionUpdate: "usage_update", used: 3, size: 10 });
        say(hooks, "s1", {
          sessionUpdate: "available_commands_update",
          availableCommands: [{ name: "kept-cmd", description: "Kept" }],
        });
        say(hooks, "s1", { sessionUpdate: "config_option_update", configOptions: preOptions("a") });
        say(hooks, "s1", {
          sessionUpdate: "agent_message_chunk",
          messageId: "m1",
          content: { type: "text", text: "old answer" },
        });
        const keptUsage = f.chat.latestUsage();
        const keptCommands = f.chat.availableCommands();
        const keptOptions = f.chat.sessionOptions();
        const keptActivity = f.chat.state().lastActivityAt;

        f.spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "x" });
        await until(() => f.chat.state().lifecycle.phase === "crashed", "first crash");

        const reconnecting = f.chat.reconnect();
        await until(() => fail !== undefined, "the replay request");
        if (settle === "before") {
          fail(new Error("ACP connection closed"));
          f.spawned[1]!.emitCrash({ code: 1, signal: null, stderr: "y" });
        } else {
          f.spawned[1]!.emitCrash({ code: 1, signal: null, stderr: "y" });
          await until(() => f.chat.state().lifecycle.phase === "crashed", "second crash during replay");
          fail(new Error("ACP connection closed"));
        }
        await reconnecting;
        await until(() => {
          const items = rows(f.chat);
          return items.at(-1)?.[0] === "crash" && items.at(-1)?.[1] === "y"
            && !items.some(([, text]) => text === "replayed answer");
        }, "crash rollback settled");

        const items = rows(f.chat);
        assert.deepEqual(items.slice(0, 3), [
          ["user", "precious"],
          ["agent", "old answer"],
          ["crash", "x"],
        ]);
        assert.equal(items.at(-1)![0], "crash");
        assert.equal(items.at(-1)![1], "y");
        assert.equal(items.filter(([type, text]) => type === "crash" && text === "y").length, 1);
        assert.equal(items.some(([, text]) => text === "replayed answer"), false);
        assert.equal(f.chat.sessionTitle(), "Kept title");
        assert.deepEqual(f.chat.latestUsage(), keptUsage);
        assert.deepEqual(f.chat.availableCommands(), keptCommands);
        assert.deepEqual(f.chat.sessionOptions(), keptOptions);
        assert.equal(f.chat.state().lastActivityAt, keptActivity);
      } finally {
        await f.chat.dispose();
      }
    });
  }

  it("H1: a crash during a replaying v2 load restores the transcript and session facts", async () => {
    let fail!: (error: Error) => void;
    const f = makeChat({
      version: 2,
      prompt: async (_params, hooks) => {
        queueMicrotask(() => say(hooks, "s1", { kind: "foregroundState", state: "idle", stopReason: "end_turn" }));
        return { accepted: { messageId: "u1" }, completion: "state" };
      },
      open: (_params, hooks) => {
        say(hooks, "s1", { kind: "sessionInfo", title: { kind: "set", value: "Replay v2" }, updatedAt: { kind: "set", value: "2040-01-01T00:00:00Z" } });
        say(hooks, "s1", { kind: "usage", used: { kind: "set", value: 9 }, size: { kind: "set", value: 99 }, cost: { kind: "clear" } });
        say(hooks, "s1", { kind: "commands", commands: { kind: "set", value: [{ name: "replayed", description: "R" }] } });
        say(hooks, "s1", { kind: "options", configOptions: { kind: "set", value: preOptions("b") }, currentModeId: { kind: "keep" } });
        say(hooks, "s1", {
          kind: "message",
          role: "agent",
          messageId: "a1",
          content: { kind: "set", value: [{ type: "text", text: "replayed v2 answer" }] },
        });
        return new Promise((_resolve, reject) => {
          fail = reject;
        });
      },
    });
    try {
      await f.chat.start();
      await f.chat.prompt("v2 precious");
      await until(() => f.chat.state().turn.phase === "idle", "v2 turn settle");
      const hooks = f.hooks[0]!;
      say(hooks, "s1", { kind: "sessionInfo", title: { kind: "set", value: "Kept v2" }, updatedAt: { kind: "set", value: "2030-01-01T00:00:00Z" } });
      say(hooks, "s1", { kind: "usage", used: { kind: "set", value: 3 }, size: { kind: "set", value: 10 }, cost: { kind: "clear" } });
      say(hooks, "s1", { kind: "commands", commands: { kind: "set", value: [{ name: "kept-v2", description: "K" }] } });
      say(hooks, "s1", { kind: "options", configOptions: { kind: "set", value: preOptions("a") }, currentModeId: { kind: "keep" } });
      say(hooks, "s1", {
        kind: "message",
        role: "agent",
        messageId: "a1",
        content: { kind: "set", value: [{ type: "text", text: "old v2 answer" }] },
      });
      const keptUsage = f.chat.latestUsage();
      const keptCommands = f.chat.availableCommands();
      const keptOptions = f.chat.sessionOptions();
      const keptActivity = f.chat.state().lastActivityAt;

      f.spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "x" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "first crash");
      const reconnecting = f.chat.reconnect();
      await until(() => fail !== undefined, "the v2 replay request");
      f.spawned[1]!.emitCrash({ code: 1, signal: null, stderr: "y" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "second crash during v2 replay");
      fail(new Error("ACP connection closed"));
      await reconnecting;
      await until(() => {
        const current = rows(f.chat);
        return current.at(-1)?.[0] === "crash" && current.at(-1)?.[1] === "y"
          && !current.some(([, text]) => text === "replayed v2 answer");
      }, "v2 crash rollback settled");

      const items = rows(f.chat);
      assert.ok(items.some(([type, text]) => type === "user" && text === "v2 precious"));
      assert.ok(items.some(([type, text]) => type === "agent" && text === "old v2 answer"));
      assert.equal(items.at(-1)![0], "crash");
      assert.equal(items.at(-1)![1], "y");
      assert.equal(items.some(([, text]) => text === "replayed v2 answer"), false);
      assert.equal(f.chat.sessionTitle(), "Kept v2");
      assert.deepEqual(f.chat.latestUsage(), keptUsage);
      assert.deepEqual(f.chat.availableCommands(), keptCommands);
      assert.deepEqual(f.chat.sessionOptions(), keptOptions);
      assert.equal(f.chat.state().lastActivityAt, keptActivity);
    } finally {
      await f.chat.dispose();
    }
  });

  it("H1: a superseding reconnect rolls the old attempt back before the new generation and never touches it after", async () => {
    let failFirst!: (error: Error) => void;
    let resolveSecond!: (value: unknown) => void;
    const f = makeChat({
      caps: { sessionResume: false, loadSession: true },
      open: (_params, hooks, call) => {
        if (call === 0) {
          say(hooks, "s1", { sessionUpdate: "session_info_update", title: "Attempt one" });
          say(hooks, "s1", {
            sessionUpdate: "agent_message_chunk",
            messageId: "m1",
            content: { type: "text", text: "attempt one answer" },
          });
          return new Promise((_resolve, reject) => {
            failFirst = reject;
          });
        }
        say(hooks, "s1", { sessionUpdate: "session_info_update", title: "Attempt two" });
        say(hooks, "s1", {
          sessionUpdate: "agent_message_chunk",
          messageId: "m2",
          content: { type: "text", text: "attempt two answer" },
        });
        return new Promise((resolve) => {
          resolveSecond = resolve;
        });
      },
    });
    try {
      await f.chat.start();
      await f.chat.prompt("seed");
      const hooks = f.hooks[0]!;
      say(hooks, "s1", { sessionUpdate: "session_info_update", title: "Kept" });
      say(hooks, "s1", {
        sessionUpdate: "agent_message_chunk",
        messageId: "m1",
        content: { type: "text", text: "kept answer" },
      });
      f.spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "x" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "first crash");

      const first = f.chat.reconnect();
      await until(() => failFirst !== undefined, "first restore request");
      const second = f.chat.reconnect();
      await until(() => resolveSecond !== undefined, "second restore request");
      resolveSecond({});
      await second;
      assert.equal(f.chat.state().binding.state, "established");
      assert.equal(f.chat.sessionTitle(), "Attempt two");

      failFirst(new Error("ACP connection closed"));
      await first;
      await until(() => {
        const texts = rows(f.chat).map(([, text]) => text);
        return f.chat.state().binding.state === "established"
          && f.chat.sessionTitle() === "Attempt two"
          && texts.includes("attempt two answer")
          && !texts.includes("attempt one answer")
          && !texts.includes("kept answer");
      }, "superseded reconnect stays untouched");
      assert.equal(f.chat.state().binding.state, "established");
      assert.equal(f.chat.sessionTitle(), "Attempt two");
      const texts = rows(f.chat).map(([, text]) => text);
      assert.ok(texts.includes("attempt two answer"));
      assert.equal(texts.includes("attempt one answer"), false);
      assert.equal(texts.includes("kept answer"), false);
    } finally {
      await f.chat.dispose();
    }
  });

  it("H1: a crash during a replaying v2 load restores the child rows", async () => {
    let fail!: (error: Error) => void;
    const f = makeChat({
      version: 2,
      prompt: async (_params, hooks) => {
        queueMicrotask(() => say(hooks, "s1", { kind: "foregroundState", state: "idle", stopReason: "end_turn" }));
        return { accepted: { messageId: "u1" }, completion: "state" };
      },
      open: (_params, hooks, call) => {
        if (call === 0) {
          say(hooks, "s1", { sessionUpdate: "subagent_update", sessionId: "kid", title: "Kid" });
          say(hooks, "kid", {
            kind: "messageChunk",
            role: "agent",
            messageId: "cm1",
            append: { type: "text", text: "replayed child" },
          });
          return new Promise((_resolve, reject) => {
            fail = reject;
          });
        }
        return Promise.resolve({});
      },
    });
    try {
      await f.chat.start();
      await f.chat.prompt("root");
      await until(() => f.chat.state().turn.phase === "idle", "v2 turn settle");
      const hooks = f.hooks[0]!;
      say(hooks, "s1", {
          sessionUpdate: "subagent_update",
          sessionId: "kid",
          title: "Kid",
          state: { state: "running" },
          capabilities: { cancel: {} },
        });
      await until(() => f.chat.childNodes().length === 1, "child announced");
      say(hooks, "kid", {
        kind: "messageChunk",
        role: "agent",
        messageId: "cm1",
        append: { type: "text", text: "child kept" },
      });
      await until(
        () => f.chat.childNodes()[0]!.snapshot().items.some((item) => "text" in item && item.text === "child kept"),
        "child transcript",
      );

      f.spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "x" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "first crash");
      const reconnecting = f.chat.reconnect();
      await until(() => fail !== undefined, "the child replay request");
      f.spawned[1]!.emitCrash({ code: 1, signal: null, stderr: "y" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "second crash during child replay");
      fail(new Error("ACP connection closed"));
      await reconnecting;
      await until(() => {
        const child = f.chat.childNodes()[0];
        const childTexts = child?.snapshot().items.map((item) => "text" in item ? item.text : "") ?? [];
        const current = rows(f.chat);
        return childTexts.includes("child kept")
          && !childTexts.includes("replayed child")
          && current.at(-1)?.[0] === "crash" && current.at(-1)?.[1] === "y";
      }, "child crash rollback settled");

      const child = f.chat.childNodes()[0]!;
      assert.ok(child.snapshot().items.some((item) => "text" in item && item.text === "child kept"));
      assert.equal(child.snapshot().items.some((item) => "text" in item && item.text === "replayed child"), false);
      const childRows = f.chat.subagentTree().groups.flatMap((group) => [...group.rows, ...(group.idleRows ?? [])]);
      assert.equal(childRows.some((row) => row.childId === child.childId), true, "the child row survives");
      assert.equal(rows(f.chat).at(-1)![0], "crash");
      assert.equal(rows(f.chat).at(-1)![1], "y");
    } finally {
      await f.chat.dispose();
    }
  });

  it("H1: a crash during the first load discards the partial replay before the crash row", async () => {
    let fail!: (error: Error) => void;
    let openCalled = false;
    const f = makeChat({
      caps: { loadSession: true },
      open: (_params, hooks) => {
        openCalled = true;
        replayFacts(hooks, "sess", "Replay");
        say(hooks, "sess", {
          sessionUpdate: "agent_message_chunk",
          messageId: "m1",
          content: { type: "text", text: "partial replay" },
        });
        return new Promise((_resolve, reject) => {
          fail = reject;
        });
      },
    });
    try {
      const loading = f.chat.loadExisting("sess").catch((error: unknown) => error);
      await until(() => openCalled, "the first load request");
      f.spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "x" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "the crash");
      fail(new Error("ACP connection closed"));
      await loading;
      await until(() => {
        const current = rows(f.chat);
        return current.length === 1 && current[0]![0] === "crash" && current[0]![1] === "x";
      }, "partial replay discarded");
      assert.deepEqual(rows(f.chat), [["crash", "x"]]);
      assert.equal(f.chat.sessionTitle(), undefined);
      assert.equal(f.chat.latestUsage(), undefined);
      assert.equal(f.chat.availableCommands(), undefined);
      assert.equal(f.chat.sessionOptions(), undefined);
    } finally {
      await f.chat.dispose();
    }
  });

  it("H3: v2 child state between the root's replay_complete and the response commits the node as current", async () => {
    const cancels: string[] = [];
    const f = makeChat({
      version: 2,
      peer: () => ({ cancel: async (sessionId: string) => { cancels.push(sessionId); } }),
      prompt: async (_params, hooks) => {
        queueMicrotask(() => say(hooks, "s1", { kind: "foregroundState", state: "idle", stopReason: "end_turn" }));
        return { accepted: { messageId: "u1" }, completion: "state" };
      },
      open: (_params, hooks) => {
        const child = (sessionId: string, more: Record<string, unknown> = {}) =>
          say(hooks, "s1", { sessionUpdate: "subagent_update", sessionId, title: "Kid", ...more });
        child("kid");
        say(hooks, "kid", { kind: "replayComplete" });
        say(hooks, "s1", { kind: "replayComplete" });
        child("kid", { state: { state: "running" }, capabilities: { cancel: {} } });
        return Promise.resolve({});
      },
    });
    try {
      await f.chat.start();
      await f.chat.prompt("go");
      await until(() => f.chat.state().turn.phase === "idle", "v2 turn settle");
      const hooks = f.hooks[0]!;
      say(hooks, "s1", {
          sessionUpdate: "subagent_update",
          sessionId: "kid",
          title: "Kid",
          state: { state: "running" },
          capabilities: { cancel: {} },
        });
      await until(() => f.chat.childNodes().length === 1, "child announced");
      say(hooks, "kid", { kind: "foregroundState", state: "idle", stopReason: "end_turn" });
      await until(() => f.chat.childNodes()[0]!.lastWorkState()?.kind === "idle", "child idle");
      f.spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "x" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "first crash");

      await f.chat.reconnect();
      const node = f.chat.childNodes()[0]!;
      assert.equal(node.lastWorkState()?.kind, "running");
      assert.equal(node.snapshot().historical, false);
      const row = f.chat.subagentTree().groups.flatMap((group) => [...group.rows, ...(group.idleRows ?? [])])[0]!;
      assert.equal(row.historical, undefined);
      assert.equal(f.chat.cancelChildWork(node.childId).kind, "sent");
      assert.equal(f.chat.cancelChildWork(node.childId).kind, "already-pending");
      assert.deepEqual(cancels, [node.childSessionId]);
    } finally {
      await f.chat.dispose();
    }
  });

  it("H3: a failed restore after that current child state still rolls back", async () => {
    const f = makeChat({
      version: 2,
      prompt: async (_params, hooks) => {
        queueMicrotask(() => say(hooks, "s1", { kind: "foregroundState", state: "idle", stopReason: "end_turn" }));
        return { accepted: { messageId: "u1" }, completion: "state" };
      },
      open: (_params, hooks) => {
        const child = (sessionId: string, more: Record<string, unknown> = {}) =>
          say(hooks, "s1", { sessionUpdate: "subagent_update", sessionId, title: "Kid", ...more });
        child("kid");
        say(hooks, "kid", { kind: "replayComplete" });
        say(hooks, "s1", { kind: "replayComplete" });
        child("kid", { state: { state: "running" }, capabilities: { cancel: {} } });
        return Promise.reject(new Error("restore failed"));
      },
    });
    try {
      await f.chat.start();
      await f.chat.prompt("go");
      await until(() => f.chat.state().turn.phase === "idle", "v2 turn settle");
      const hooks = f.hooks[0]!;
      say(hooks, "s1", { sessionUpdate: "subagent_update", sessionId: "kid", title: "Kid", state: { state: "running" } });
      await until(() => f.chat.childNodes().length === 1, "child announced");
      f.spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "x" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "first crash");

      await f.chat.reconnect();
      assert.equal(f.chat.state().binding.state, "failed-open");
      assert.equal(f.chat.childNodes()[0]!.snapshot().historical, true);
    } finally {
      await f.chat.dispose();
    }
  });

  it("H2: a v1 reconnect with no transcript held resumes only when load is not offered and shows the unavailable notice", async () => {
    const caps: Partial<PeerCapabilities> = { loadSession: true, sessionResume: true };
    const f = makeChat({
      caps,
      open: (_params, _hooks, call) => call === 0 ? Promise.reject(new Error("busy")) : Promise.resolve({}),
    });
    try {
      await assert.rejects(() => f.chat.loadExisting("old"), /busy/);
      caps.loadSession = false;
      caps.sessionResume = true;
      await f.chat.reconnect();
      assert.deepEqual(f.opens.map((params) => params.mode), ["load", "resume"]);
      const items = f.chat.snapshot().items;
      const notice = items.find((item) => item.type === "notice" && "text" in item && item.text === messageText("session.earlier-unavailable"));
      assert.ok(notice, "the earlier-messages-unavailable notice is shown");
      if (notice?.type === "notice") {
        assert.equal(notice.subLine, messageText("session.earlier-unavailable-detail"));
        assert.equal(notice.tone, "warning");
      }
    } finally {
      await f.chat.dispose();
    }
  });

  it("H2: a second failed reconnect still loads instead of resuming", async () => {
    let calls = 0;
    const f = makeChat({
      caps: { loadSession: true, sessionResume: true },
      open: () => {
        calls += 1;
        return calls <= 2 ? Promise.reject(new Error("busy")) : Promise.resolve({});
      },
    });
    try {
      await assert.rejects(() => f.chat.loadExisting("old"), /busy/);
      await f.chat.reconnect();
      assert.equal(f.chat.state().binding.state, "failed-open");
      await f.chat.reconnect();
      assert.deepEqual(f.opens.map((params) => params.mode), ["load", "load", "load"]);
      assert.equal(f.chat.state().binding.state, "established");
    } finally {
      await f.chat.dispose();
    }
  });

  for (const path of ["cancel", "error", "gone", "auth-required"] as const) {
    it(`H4: a ${path} failure rolls the establishment session facts back and notifies the view`, async () => {
      const authError = new Error("auth-required");
      let openCalled = false;
      const sessionInfoEvents: Array<{ usage?: unknown; title?: string; updatedAt?: number; meta?: boolean }> = [];
      const commandEvents: Array<unknown> = [];
      const optionEvents: Array<unknown> = [];
      const f = makeChat({
        caps: { loadSession: true, sessionResume: true, sessionOptions: true },
        sessionOptions: path === "cancel" ? () => new Promise(() => {}) : undefined,
        deps: {
          isAuthIntent: (error) => error === authError,
          isAuthRequired: (error) => error === authError,
          onSessionInfo: (info) => sessionInfoEvents.push(info),
          onCommands: (commands) => commandEvents.push(commands),
          onSessionOptions: (view) => optionEvents.push(view),
        },
        open: (params, hooks) => {
          openCalled = true;
          replayFacts(hooks, "sess", "Replayed");
          if (path === "cancel") {
            return new Promise((_resolve, reject) => {
              params.signal?.addEventListener("abort", () => reject(new Error("aborted")));
            });
          }
          if (path === "error") return Promise.reject(new Error("boom"));
          if (path === "gone") return Promise.reject(new RequestError(-32002, "Resource not found", { sessionId: "sess" }));
          return Promise.reject(authError);
        },
      });
      try {
        const loading = f.chat.loadExisting("sess");
        if (path === "cancel") {
          await until(() => openCalled, "the load request");
          f.chat.cancelLoad();
          await loading.catch(() => undefined);
        } else {
          await assert.rejects(() => loading);
        }
        assert.equal(f.chat.sessionTitle(), undefined);
        assert.equal(f.chat.latestUsage(), undefined);
        assert.equal(f.chat.availableCommands(), undefined);
        assert.equal(f.chat.sessionOptions(), undefined);
        assert.equal(f.chat.state().lastActivityAt, undefined);
        assert.ok(commandEvents.every((commands) => commands !== undefined), "the agent's commands cache is never cleared");
        assert.ok(optionEvents.every((view) => (view as { source: string }).source !== "none"), "nor its options cache");
        assert.deepEqual(sessionInfoEvents.at(-1), { meta: true }, "the view gets one restored meta push");
        if (path === "cancel") {
          assert.equal(f.chat.state().binding.state, "provisional");
          assert.ok(rows(f.chat).some(([type, text]) => type === "notice" && text === messageText("load.cancelled")));
          await until(() => f.sessionOptionsCalls.length === 1, "initial options requested after cancel");
        } else if (path === "gone") {
          assert.equal(f.chat.state().binding.state, "failed-open");
        } else if (path === "auth-required") {
          assert.equal(f.chat.state().binding.state, "auth-required");
        }
      } finally {
        await f.chat.dispose();
      }
    });
  }

  it("H2: a chat that goes on as a new one after a cancelled load resumes later without the notice", async () => {
    let calls = 0;
    const f = makeChat({
      caps: { loadSession: true, sessionResume: true },
      open: (params) => {
        calls += 1;
        if (calls > 1) return Promise.resolve({});
        return new Promise((_resolve, reject) => {
          params.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        });
      },
    });
    try {
      const loading = f.chat.loadExisting("sess");
      await until(() => calls === 1, "the load request");
      f.chat.cancelLoad();
      await loading;
      await f.chat.prompt("hello");
      f.spawned[0]!.emitCrash({ code: 1, signal: null, stderr: "boom" });
      await until(() => f.chat.state().lifecycle.phase === "crashed", "the crash");
      await f.chat.reconnect();
      assert.deepEqual(f.opens.map((params) => params.mode), ["load", "resume"]);
      assert.ok(rows(f.chat).some(([type, text]) => type === "user" && text === "hello"));
      assert.ok(!rows(f.chat).some(([, text]) => text === messageText("session.earlier-unavailable")));
    } finally {
      await f.chat.dispose();
    }
  });

  it("H1: the hosts re-present a rolled-back transcript once per interrupted restore", () => {
    const watch = createRestoreRollbackWatch();
    const restored: SessionBinding = { state: "restoration-required", sessionId: "s", intent: { kind: "first-send" }, transcript: "retain" };
    const failedOpen: SessionBinding = { state: "failed-open", intent: { kind: "first-send" }, reason: "error" };
    const at = (phase: LifecycleState["phase"], binding: SessionBinding) => watch.rolledBack("c", { lifecycle: { phase }, binding });
    assert.equal(at("ready", restored), false);
    assert.equal(at("crashed", failedOpen), true);
    assert.equal(at("crashed", failedOpen), false, "a later change in the same state keeps the view");
    assert.equal(at("connecting", failedOpen), false);
    assert.equal(at("crashed", failedOpen), false, "a failed launch replayed nothing");
    assert.equal(at("ready", restored), false);
    assert.equal(at("crashed", failedOpen), true, "the next interrupted restore");
  });

  it("H5: answering a request that outlived its turn never resolves the later turn's pending count", async () => {
    const promptResolvers: Array<(result: PromptResult) => void> = [];
    const f = makeChat({
      prompt: () => new Promise((resolve) => {
        promptResolvers.push(resolve);
      }),
    });
    try {
      await f.chat.start();
      const first = f.chat.prompt("turn one").catch(() => undefined);
      await until(() => promptResolvers.length === 1 && f.chat.state().turn.phase === "running", "turn one running");
      const hooks = f.hooks[0]!;
      // Only a website to open outlives a v1 turn (D-93).
      hooks.openRequest("early", {
        card: { kind: "elicitation", requestId: "early", wireRequestId: "early", mode: "url", message: "early", url: "https://example.com/" },
        responder: { respond() {}, respondWithError() {} },
        cancelledResult: {},
      });
      const ask = (id: string) => {
        hooks.openRequest(id, {
          card: {
            kind: "permission",
            requestId: id,
            wireRequestId: id,
            title: id,
            toolKind: "other",
            rawInput: "",
            locations: [],
            options: [{ optionId: "a", name: "A", kind: "allow_once" }],
          },
          responder: { respond() {}, respondWithError() {} },
          cancelledResult: {},
        });
      };
      await until(() => f.chat.state().turn.phase === "waiting", "turn one waiting");
      promptResolvers[0]!({ accepted: {}, completion: "response", stopReason: "end_turn" });
      await first;
      await until(() => f.chat.state().turn.phase === "idle", "turn one settled");

      const second = f.chat.prompt("turn two").catch(() => undefined);
      await until(() => promptResolvers.length === 2 && f.chat.state().turn.phase === "running", "turn two running");
      ask("late");
      await until(() => f.chat.state().turn.phase === "waiting", "turn two waiting");
      const titleOf = (card: unknown): string | undefined => (card as { title?: string }).title;
      const earlyCard = f.chat.pendingInteractions().find((card) => card.kind === "elicitation")!;
      assert.equal(
        f.chat.resolveInteraction(earlyCard.interactionId, { action: "accept" }),
        true,
      );
      const state = f.chat.state().turn;
      assert.equal(state.phase, "waiting");
      assert.equal(state.phase === "waiting" ? state.pending : -1, 1, "the later turn keeps its own request");
      assert.deepEqual(f.chat.pendingInteractions().map((card) => titleOf(card)), ["late"]);
      promptResolvers[1]!({ accepted: {}, completion: "response", stopReason: "end_turn" });
      await second;
    } finally {
      await f.chat.dispose();
    }
  });
});
