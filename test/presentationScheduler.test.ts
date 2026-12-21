// A05 (06.2-28): measured render/payload reduction through the presentation
// scheduler — authoritative text stays synchronous, presentation coalesces
// before Markdown computation. Deterministic counters, no invented latency.

import assert from "node:assert/strict";
import {
  createPresentationScheduler,
  eventLoopPresentationPorts,
  type PresentationPorts,
  type PresentationScheduler,
} from "../src/timeline/presentationScheduler";
import { createTimelineReducer } from "../src/timeline/reducer";
import type { Envelope, TimelineItem } from "../src/timeline/types";
import { renderMarkdown } from "../src/timeline/markdown";
import { TEST_CLIENT_VERSION, testV1Connection } from "./support/testInitialize.js";

const chunk = (text: string, id?: string) =>
  ({ sessionUpdate: "agent_message_chunk", ...(id === undefined ? {} : { messageId: id }), content: { type: "text", text } });

/** Deterministic injected ports: nothing runs until the test ticks. */
function manualPorts() {
  let armed: (() => void) | undefined;
  let scheduleCount = 0;
  let cancelCount = 0;
  const ports: PresentationPorts = {
    schedule: (run) => { scheduleCount++; if (armed === undefined) armed = run; },
    cancel: () => { if (armed !== undefined) { armed = undefined; cancelCount++; } },
  };
  return {
    ports,
    tick: () => { const run = armed; armed = undefined; run?.(); },
    isArmed: () => armed !== undefined,
    get scheduleCount() { return scheduleCount; },
    get cancelCount() { return cancelCount; },
  };
}

describe("A05 presentation scheduler", () => {
  it("presents nothing while only scheduled; one tick presents each dirty key once, latest present wins", () => {
    const m = manualPorts();
    const s = createPresentationScheduler(m.ports);
    const calls: string[] = [];
    s.markDirty("a", () => calls.push("a1"));
    s.markDirty("a", () => calls.push("a2"));
    s.markDirty("b", () => calls.push("b"));
    assert.deepEqual(calls, [], "nothing presents before the scheduled run");
    assert.equal(m.scheduleCount, 1, "one scheduled run for the burst");
    m.tick();
    assert.deepEqual(calls, ["a2", "b"], "each key presents once, first-dirty order, latest present");
    m.tick();
    assert.deepEqual(calls, ["a2", "b"], "no repeat presentation");
  });

  it("flush() presents synchronously and cancels the scheduled run", () => {
    const m = manualPorts();
    const s = createPresentationScheduler(m.ports);
    const calls: string[] = [];
    s.markDirty("a", () => calls.push("a"));
    s.flush();
    assert.deepEqual(calls, ["a"]);
    assert.ok(m.cancelCount >= 1, "scheduled run cancelled");
    m.tick();
    assert.deepEqual(calls, ["a"]);
  });

  it("invalidate() drops queued presentations without running them", () => {
    const m = manualPorts();
    const s = createPresentationScheduler(m.ports);
    const calls: string[] = [];
    s.markDirty("a", () => calls.push("a"));
    s.invalidate();
    assert.ok(!s.hasPending());
    m.tick();
    assert.deepEqual(calls, [], "invalidated presentation never runs");
  });

  it("event-loop default port coalesces a synchronous burst into one flush", async () => {
    const presented: Envelope[] = [];
    const r = createTimelineReducer("c", {
      scheduler: createPresentationScheduler(eventLoopPresentationPorts()),
      onPresent: (env) => presented.push(env),
    });
    for (let i = 0; i < 50; i++) r.apply(chunk("x", "m"));
    assert.equal(presented.length, 0, "no presentation inside the synchronous burst");
    assert.equal(r.snapshot()[0] && (r.snapshot()[0] as { text: string }).text, "x".repeat(50), "authoritative text complete synchronously");
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(presented.length, 1, "one coalesced patch per flush");
    assert.ok(presented[0].op.kind === "patch");
    const item = r.snapshot()[0] as { html: string };
    assert.equal(item.html, renderMarkdown("x".repeat(50)), "final html exact");
  });
});

describe("A05 measured volume reduction", () => {
  const MESSAGES = 100;
  const CHUNKS = 1000;
  // 25-01 (FIX-04): snapshots now carry accept-time identity — inject one clock
  // so the reference and scheduled runs are comparable.
  const CLOCK = 1_760_000_000_000;

  function drive(scheduler?: PresentationScheduler) {
    let renders = 0;
    const envelopes: Envelope[] = [];
    const r = createTimelineReducer("c", {
      now: () => CLOCK,
      render: (text: string) => { renders++; return `<md:${text.length}/>`; },
      ...(scheduler !== undefined
        ? { scheduler, onPresent: (env: Envelope) => envelopes.push(env) }
        : {}),
    });
    for (let m = 0; m < MESSAGES; m++) {
      for (let k = 0; k < CHUNKS; k++) {
        const env = r.apply(chunk("x", `m${m}`));
        if (env) envelopes.push(env);
      }
      r.boundary();
    }
    return { r, renders, envelopes };
  }

  function payloadBytes(envelopes: Envelope[]): number {
    return envelopes.reduce((sum, env) => sum + JSON.stringify(env.op).length, 0);
  }

  it("coalesces a 1000×100 chunk workload: render inputs and emitted patches drop ~500×, output identical", () => {
    const reference = drive();
    const m = manualPorts();
    const scheduled = drive(createPresentationScheduler(m.ports));

    assert.equal(reference.renders, MESSAGES * CHUNKS, "reference renders once per chunk");
    assert.equal(reference.envelopes.length, MESSAGES * CHUNKS, "reference emits per chunk");
    assert.equal(scheduled.renders, MESSAGES * 2, "one render per append + one per flush");
    assert.equal(scheduled.envelopes.length, MESSAGES * 2, "one envelope per append + one coalesced patch per message");
    assert.ok(payloadBytes(scheduled.envelopes) * 100 < payloadBytes(reference.envelopes), "payload volume strictly reduced");

    const refItems = reference.r.snapshot();
    const schedItems = scheduled.r.snapshot();
    assert.equal(schedItems.length, refItems.length);
    assert.deepEqual(schedItems, refItems, "final authoritative output identical");
  });

  const ADVERSARIAL = ["<scr", "ipt>alert(1)</script> ", "```js\n", "const x = ", "<img src=x onerror=alert(1)>;", "\n```\n", "[ok](https://example.com/ok)"];

  for (const [label, deltas] of [
    ["tiny chunks", Array.from({ length: 1000 }, (_, i) => ADVERSARIAL.join("")[i] ?? "x")],
    ["large chunks", ADVERSARIAL],
  ] as const) {
    it(`final Markdown equals the unbatched reference exactly (${label})`, () => {
      const full = deltas.join("");
      const run = (scheduler?: PresentationScheduler): TimelineItem[] => {
        const m = manualPorts();
        const r = createTimelineReducer("c", {
          now: () => CLOCK,
          ...(scheduler !== undefined ? { scheduler, onPresent() {} } : {}),
        });
        deltas.forEach((d, i) => r.apply(chunk(d, i === 0 ? "m" : "m")));
        r.boundary();
        return r.snapshot();
      };
      const reference = run();
      const scheduled = run(createPresentationScheduler(manualPorts().ports));
      const refItem = reference[0] as { text: string; html: string };
      const schedItem = scheduled[0] as { text: string; html: string };
      assert.equal(schedItem.text, refItem.text);
      assert.equal(schedItem.html, renderMarkdown(full), "scheduled final html is the exact existing Markdown output");
      assert.equal(schedItem.html, refItem.html, "identical to the unbatched reference");
      assert.ok(!schedItem.html.includes("<script"));
    });
  }
});

// --- Task 2: flush/invalidate at every authority boundary ---------------------

describe("A05 authority boundaries", () => {
  it("restore drops queued presentations — rollback never emits stale patches", () => {
    const m = manualPorts();
    const presented: Envelope[] = [];
    const r = createTimelineReducer("c", {
      scheduler: createPresentationScheduler(m.ports),
      onPresent: (env) => presented.push(env),
    });
    r.apply(chunk("a", "m"));
    const pre = r.snapshot();
    const before = presented.length;
    r.apply(chunk("b", "m")); // dirty, unflushed
    r.restore(pre);
    m.tick();
    assert.equal(presented.length, before, "no patch for discarded content");
    assert.deepEqual(r.snapshot(), pre, "timeline restored");
    const env = r.apply(chunk("fresh", "n"));
    assert.ok(env?.op.kind === "append", "reducer fully usable after rollback");
  });

  it("snapshot while pending presents the final html; no later tick emits", () => {
    const m = manualPorts();
    const presented: Envelope[] = [];
    const r = createTimelineReducer("c", {
      scheduler: createPresentationScheduler(m.ports),
      onPresent: (env) => presented.push(env),
    });
    r.apply(chunk("hel", "m"));
    r.apply(chunk("lo", "m"));
    const items = r.snapshot() as Array<{ text: string; html: string }>;
    assert.equal(items[0].text, "hello");
    assert.equal(items[0].html, renderMarkdown("hello"), "snapshot reads final host-rendered html");
    const atSnapshot = presented.length;
    m.tick();
    assert.equal(presented.length, atSnapshot, "queued tick is inert after the snapshot flush");
    r.apply(chunk("!", "m"));
    m.tick();
    assert.equal(presented.length, atSnapshot + 1);
    assert.ok(presented[presented.length - 1].rev > presented[atSnapshot - 1].rev, "newer patch carries a newer revision");
  });

  it("message boundaries flush before the next append (append-before-patch preserved)", () => {
    const m = manualPorts();
    const presented: Envelope[] = [];
    const ops: string[] = [];
    const r = createTimelineReducer("c", {
      scheduler: createPresentationScheduler(m.ports),
      onPresent: (env) => { presented.push(env); ops.push(env.op.kind); },
    });
    const record = (env: Envelope | null) => { if (env) ops.push(env.op.kind); };
    record(r.apply(chunk("stream", "m")));
    r.apply(chunk(" more", "m"));
    record(r.apply({ sessionUpdate: "tool_call", toolCallId: "t", title: "T", kind: "other", status: "pending" }));
    assert.deepEqual(ops, ["append", "patch", "append"], "flushed patch precedes the boundary append");
    assert.equal(presented.length, 1);
  });
});

// --- Task 2: aggregate/panel boundary coverage --------------------------------

import type { ChildProcess } from "node:child_process";
import { createChatAggregate } from "../src/chat/chatAggregate";
import type { OutEnvelope } from "../src/chat/chatTypes.js";
import type { CrashInfo, SpawnedAgent } from "../src/connection/spawnTypes.js";
import { createMockAgent } from "./mocks/agent";
import { loadHostPanel, startChat, flushTwice, activateChat } from "./support/panelHostHarness";
import type { AcpPeer } from "../src/protocol/peer.js";
import { settle } from "./support/ticks.js";
import { noopLog } from "../src/util/log.js";


function aggregateFixture() {
  const envelopes: OutEnvelope[] = [];
  let deliver: (params: unknown) => void = () => {};
  const stderrCbs: Array<(line: string) => void> = [];
  const crashCbs: Array<(info: CrashInfo) => void> = [];
  const mock = createMockAgent();
  const spawned = {
    child: {} as ChildProcess, mechanism: "posix" as const, exited: new Promise<never>(() => {}),
    onStderrLine(cb: (l: string) => void) { stderrCbs.push(cb); },
    onCrash(cb: (i: CrashInfo) => void) { crashCbs.push(cb); },
    async kill() {},
    // Required force signature ahead of the public contract (28-05).
    forceKill() {},
    emitCrash(info: CrashInfo) { for (const cb of crashCbs) cb(info); },
  } satisfies SpawnedAgent & { forceKill(): void; emitCrash(i: CrashInfo): void };
  const chat = createChatAggregate({ agentDefinition: { command: "mock" }, cwd: "/ws", chatId: "c", deps: {
    spawnAgent: () => spawned,
    createConnection: (_c, hooks) => {
      deliver = (p) => hooks.onUpdate(p);
      const { client, methods } = require("@agentclientprotocol/sdk/unstable") as typeof import("@agentclientprotocol/sdk/unstable");
      const conn = client({ name: "a05" }).onNotification(methods.client.session.update, (ctx) => hooks.onUpdate(ctx.params)).connect(mock.app);
      return testV1Connection(conn);
    },
    initialize: (peer: AcpPeer) => peer.initialize(),
    isAuthIntent: () => false,
    isAuthRequired: () => false, log: noopLog, onStateChange() {},
    emit: (e) => envelopes.push(e),
  } });
  return { chat, mock, envelopes, deliver: (p: unknown) => deliver(p), emitCrash: (i: CrashInfo) => spawned.emitCrash(i) };
}

describe("A05 aggregate boundaries", () => {
  it("snapshot while pending flushes through the single revision stream and reads final html", async () => {
    const f = aggregateFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("hi");
      f.deliver({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "hel" } } });
      f.deliver({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "lo" } } });
      const snap = f.chat.snapshot();
      const item = snap.items.find((i) => i.type === "agent") as { text: string; html: string };
      assert.equal(item.text, "hello");
      assert.equal(item.html, renderMarkdown("hello"), "snapshot carries final host-rendered html");
      const opsAtSnapshot = f.envelopes.length;
      assert.ok(f.envelopes.slice(0, opsAtSnapshot).some((e) => e.op.kind === "patch"), "pending patch flushed before the snapshot");
      assert.equal(snap.rev, Math.max(...f.envelopes.map((e) => e.rev)), "snapshot rev covers every flushed op");
      await settle();
      assert.equal(f.envelopes.length, opsAtSnapshot, "no later scheduled emission after the snapshot");
    } finally { await f.chat.dispose(); }
  });

  it("dispose flushes the final presentation; post-disposal delivery is inert", async () => {
    const f = aggregateFixture();
    await f.chat.start();
    await f.chat.prompt("hi");
    f.deliver({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "fi" } } });
    f.deliver({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "nal" } } });
    await f.chat.dispose();
    const last = f.envelopes[f.envelopes.length - 1];
    assert.ok(last.op.kind === "patch", "final patch flushed at disposal");
    const count = f.envelopes.length;
    f.deliver({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "late" } } });
    await settle();
    assert.equal(f.envelopes.length, count, "retired aggregate emits nothing");
  });

  it("crash flushes the final stream presentation before the crash row", async () => {
    const f = aggregateFixture();
    try {
      await f.chat.start();
      await f.chat.prompt("hi");
      f.deliver({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "partial " } } });
      f.deliver({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "m", content: { type: "text", text: "answer" } } });
      f.emitCrash({ code: 1, signal: null, stderr: "boom" });
      const kinds = f.envelopes.map((e) => e.op.kind);
      const crashIdx = kinds.findIndex((k, i) => k === "append" && (f.envelopes[i].op as { item?: { type?: string } }).item?.type === "crash");
      assert.ok(crashIdx > 0, "crash row appended");
      const before = f.envelopes[crashIdx - 1];
      assert.ok(before.op.kind === "patch", "final stream patch flushed before the crash row");
      assert.ok(before.op.kind === "patch" && "text" in before.op.patch && before.op.patch.text === "partial answer");
      await settle();
      assert.equal(f.envelopes.length, crashIdx + 1, "no post-crash emission");
    } finally { await f.chat.dispose(); }
  });
});

describe("A05 panel routing", () => {
  it("background dirty rows flag unread on flush; focus snapshot carries the final html", async () => {
    const h = loadHostPanel();
    const a = await startChat(h);
    await h.receive({ command: "chat/send", chatId: a, text: "hello" });
    const b = await startChat(h); // b focused; a streams in the background
    const tools = h.toolsFor(a);
    tools.deliver({ sessionId: "s1", update: { sessionUpdate: "agent_message_chunk", messageId: "p1", content: { type: "text", text: " bg" } } });
    await flushTwice();
    const cardA = h.panel.overview.snapshot().cards.find((c) => c.chatId === a)!;
    assert.ok(cardA.unread, "unfocused flush flags the overview card unread");
    await activateChat(h, a);
    const snap = [...h.posts].reverse().find((p) => p.t === "snapshot" && p.chatId === a) as { items: Array<{ type: string; text?: string; html?: string }> };
    const item = snap.items.at(-1)!;
    assert.equal(item.type, "agent");
    assert.ok(item.text!.endsWith(" bg"), "snapshot reads current authoritative text");
    assert.equal(item.html, renderMarkdown(item.text!), "final host-rendered html in the focus snapshot");
  });
});
