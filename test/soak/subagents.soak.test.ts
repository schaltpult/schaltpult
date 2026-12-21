import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { connect } from "node:net";
import { activateChat } from "../support/panelHostHarness.js";
import { assertNoDeferredSwitchRpc, startSoakHarness } from "./support/soakDriver.js";
import { CHILDREN, ITEMS, SUBAGENT_SEED, subagentSchedule } from "./support/subagentSchedule.js";
import { trackRegistryListeners } from "./support/registryListeners.js";

async function assertReplay(s: Awaited<ReturnType<typeof startSoakHarness>>, chatId: string, childId: string | undefined, count: number): Promise<void> {
  const start = s.harness.posts.length;
  await s.harness.receive({ command: "webview/ready" });
  const posts = s.harness.posts.slice(start);
  const view = posts.find((post) => post.t === "view" && post.view === (childId === undefined ? "show-chat" : "show-child"));
  assert.ok(view, "ready must replay the selected view");
  assert.equal(view.chatId, chatId);
  if (childId !== undefined) assert.equal(view.childId, childId);
  const snapshot = posts.find((post) => post.t === "snapshot");
  assert.ok(snapshot, "ready must replay a snapshot");
  assert.equal(snapshot.chatId, chatId);
  assert.ok(Array.isArray(snapshot.items));
  const prefix = childId === undefined ? "root-item-" : "item-";
  const texts = snapshot.items.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null || !("text" in item) || typeof item.text !== "string" || !item.text.startsWith(prefix)) return [];
    return [item.text];
  });
  assert.ok(texts.length >= count, `snapshot has ${texts.length}/${count} streamed items`);
  assert.deepEqual(texts, Array.from({ length: texts.length }, (_, i) => `${prefix}${i}`));
}

function liveChildren(): number {
  const handles = (process as unknown as { _getActiveHandles(): unknown[] })._getActiveHandles();
  return handles.filter((h) => (h as { constructor?: { name?: string }; killed?: boolean }).constructor?.name === "ChildProcess" && (h as { killed?: boolean }).killed === false).length;
}

describe("seeded subagent real-process soak", function () {
  this.timeout(600_000);

  it("detects deferred selection RPCs", async () => {
    const child = { frames: [] as { method: string; requestId: number | string | null }[] };
    setImmediate(() => child.frames.push({ method: "session/load", requestId: 1 }));
    await assert.rejects(() => assertNoDeferredSwitchRpc([child as never], [0]), /selection sent RPC/);
  });

  it("kills registered processes when setup fails after spawn", async function () {
    const baseline = liveChildren();
    let spawned = 0;
    await assert.rejects(() => startSoakHarness([0], {
      subagents: true,
      instrument: (_index, deps) => ({
        ...deps,
        spawnAgent: (...args) => { spawned++; return deps.spawnAgent!(...args); },
        createConnection: () => { throw new Error("subagent soak setup failure"); },
      }),
    }));
    assert.equal(spawned, 1);
    const deadline = Date.now() + 5000;
    while (liveChildren() !== baseline && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(liveChildren(), baseline);
  });

  it("closes a control peer that never handshakes when setup fails", async () => {
    let peerClosed = false;
    await assert.rejects(() => startSoakHarness([0], {
      subagents: true,
      onControlListening: async (port) => {
        const peer = connect(port, "127.0.0.1");
        peer.on("close", () => { peerClosed = true; });
        await new Promise<void>((resolve, reject) => {
          peer.once("connect", resolve);
          peer.once("error", reject);
        });
        await new Promise<void>((resolve) => setImmediate(resolve));
        throw new Error("setup failure with silent peer");
      },
    }), /setup failure with silent peer/);
    for (let i = 0; i < 100 && !peerClosed; i++) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(peerClosed, true);
  });

  it("unsubscribes production registry listeners when setup fails after a real chat is ready", async () => {
    const listeners = trackRegistryListeners();
    const baseline = listeners.count();
    await assert.rejects(() => startSoakHarness([0], {
      subagents: true,
      wrapRegistry: listeners.wrap,
      onChatReady: () => {
        assert.equal(listeners.count() - baseline, 2);
        throw new Error("failure after ready");
      },
    }), /failure after ready/);
    assert.equal(listeners.added(), 2);
    assert.equal(listeners.count(), baseline);
  });

  it("preserves queued child updates across atomic switches and view recreation without RPCs", async function () {
    assert.deepEqual(subagentSchedule(), subagentSchedule(SUBAGENT_SEED));
    const baseline = liveChildren();
    const listeners = trackRegistryListeners();
    const listenerBaseline = listeners.count();
    let connections = 0;
    let requests = 0;
    let requested = 0;
    const s = await startSoakHarness([0, 0, 0, 0, 0], {
      subagents: true,
      wrapRegistry: listeners.wrap,
      requestEvents: {
        permissionRequested: () => { requests++; requested++; },
        permissionResponded: () => { requests--; },
      },
      instrument: (_index, deps) => ({
        ...deps,
        createConnection: (...args) => {
          const connection = deps.createConnection!(...args);
          connections++;
          let closed = false;
          return { ...connection, close: (error) => {
            if (!closed) { closed = true; connections--; }
            connection.close(error);
          } };
        },
      }),
    });
    const latency: number[] = [];
    try {
      assert.equal(listeners.count() - listenerBaseline, 2, "coordinator and welcome subscribe to registry");
      const prompts = s.chatIds.map((id) => s.sendSoakPrompt(id));
      const deadline = Date.now() + 120_000;
      while (s.chatIds.some((id) => s.harness.registry.get(id)!.chat.childNodes().length < CHILDREN + 1)) {
        if (Date.now() > deadline) throw new Error("child announcements did not converge");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      while (s.children.some((child) => !child.frames.some((frame) => frame.method === "session/prompt"))) {
        if (Date.now() > deadline) throw new Error("prompts not sent");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      const baselineFrames = s.children.map((child) => child.frames.length);
      for (let cycle = 0; cycle < 5; cycle++) {
        const target = (cycle + 1) * 50;
        while (s.chatIds.some((id) => s.harness.registry.get(id)!.chat.childNodes().some((node) => node.snapshot().items.length < target))) {
          if (Date.now() > deadline) throw new Error(`stream batch ${cycle} did not arrive`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        const replayId = s.chatIds.at(-1)!;
        const replayNodes = s.harness.registry.get(replayId)!.chat.childNodes();
        const replayChild = cycle % 3 === 0 ? undefined : replayNodes[cycle % 3 === 1 ? 0 : CHILDREN]!.childId;
        if (replayChild === undefined) await activateChat(s.harness, replayId);
        else s.harness.panel.overview.activateChild(replayId, replayChild);
        s.harness.disposeView();
        s.holdUpdates();
        for (const child of s.children) s.releaseStream(child.index);
        while (s.children.some((child) => s.queuedUpdates(child.index) < CHILDREN + 2)) {
          if (Date.now() > deadline) throw new Error(`updates not queued before view recreation in cycle ${cycle}`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        s.harness.reResolve({ restored: true });
        assert.equal(listeners.count() - listenerBaseline, 2, "view recreation does not accumulate registry subscriptions");
        await assertReplay(s, replayId, replayChild, target);
        for (const id of s.chatIds) assert.ok(s.harness.registry.get(id)!.chat.childNodes().every((node) => node.snapshot().items.length === target));
        s.flushUpdates();
        for (const id of s.chatIds) assert.ok(s.harness.registry.get(id)!.chat.childNodes().every((node) => node.snapshot().items.length === target + 1));
        s.holdUpdates();
        for (const child of s.children) s.releaseStream(child.index);
        while (s.children.some((child) => s.queuedUpdates(child.index) < CHILDREN + 2)) {
          if (Date.now() > deadline) throw new Error(`updates not queued before selection in cycle ${cycle}`);
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        for (const id of s.chatIds) {
          const nodes = s.harness.registry.get(id)!.chat.childNodes();
          for (const node of [nodes[0]!, nodes[CHILDREN]!]) {
            const before = s.rxSnapshot();
            const start = performance.now();
            s.harness.panel.overview.activateChild(id, node.childId);
            latency.push(performance.now() - start);
            assert.equal(s.rxSnapshot(), before, "child selection sent an RPC");
            await assertReplay(s, id, node.childId, target + 1);
          }
          const before = s.rxSnapshot();
          await activateChat(s.harness, id);
          assert.equal(s.rxSnapshot(), before, "root selection sent an RPC");
          await assertReplay(s, id, undefined, target + 1);
          assert.ok(nodes.every((node) => node.snapshot().items.length === target + 1));
        }
        s.flushUpdates();
        for (const id of s.chatIds) assert.ok(s.harness.registry.get(id)!.chat.childNodes().every((node) => node.snapshot().items.length >= target + 2));
        await assertReplay(s, s.chatIds.at(-1)!, undefined, target + 2);
        const lastId = s.chatIds.at(-1)!;
        const lastNodes = s.harness.registry.get(lastId)!.chat.childNodes();
        for (const node of [lastNodes[0]!, lastNodes[CHILDREN]!]) {
          s.harness.panel.overview.activateChild(lastId, node.childId);
          await assertReplay(s, lastId, node.childId, target + 2);
        }
        await activateChat(s.harness, lastId);
        await assertNoDeferredSwitchRpc(s.children, baselineFrames);
      }
      await Promise.all(prompts);
      await assertNoDeferredSwitchRpc(s.children, baselineFrames);
      while (requested < s.chatIds.length) {
        if (Date.now() > deadline) throw new Error("child permission requests did not arrive");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.equal(requests, s.chatIds.length, "child permission resolvers remain pending until teardown");
      for (const id of s.chatIds) {
        const chat = s.harness.registry.get(id)!.chat;
        const nodes = chat.childNodes();
        assert.equal(nodes.length, CHILDREN + 1);
        const rootItems = chat.snapshot().items.flatMap((item) => "text" in item && item.text.startsWith("root-item-") ? [item.text] : []);
        assert.deepEqual(rootItems, Array.from({ length: ITEMS }, (_, n) => `root-item-${n}`));
        for (const node of nodes) {
          const actual = node.snapshot().items.map((item) => "text" in item ? item.text : undefined);
          assert.deepEqual(actual, Array.from({ length: ITEMS }, (_, n) => `item-${n}`), `${id}/${node.childId}`);
        }
        assert.equal(chat.pendingInteractions().length, 1);
      }
      latency.sort((a, b) => a - b);
      console.log(`[subagent-soak] seed=${SUBAGENT_SEED} roots=5 children=11 items=${ITEMS} samples=${latency.length} host-select-ms min=${latency[0]!.toFixed(3)} median=${latency[Math.floor(latency.length / 2)]!.toFixed(3)} p95=${latency[Math.ceil(latency.length * .95) - 1]!.toFixed(3)} max=${latency.at(-1)!.toFixed(3)}`);
    } finally {
      await s.dispose();
    }
    await Promise.all(s.children.map((child) => child.spawned.exited));
    const deadline = Date.now() + 5000;
    while (liveChildren() !== baseline && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(liveChildren(), baseline, "child processes returned to baseline");
    assert.equal(connections, 0, "connections returned to baseline");
    assert.equal(requests, 0, "permission resolvers returned to baseline");
    assert.equal(listeners.added(), 2, "both production registry subscriptions were exercised");
    assert.equal(listeners.count(), listenerBaseline, "registry listeners returned to pre-setup baseline");
    assert.equal(s.harness.registry.all().length, 0, "registry returned to baseline");
  });
});
