import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { activateChat } from "../support/panelHostHarness.js";
import { assertNoDeferredSwitchRpc, startSoakHarness } from "./support/soakDriver.js";
import { CHILDREN, ITEMS, SUBAGENT_SEED, subagentSchedule } from "./support/subagentSchedule.js";
import { trackRegistryListeners } from "./support/registryListeners.js";
import { liveChildProcessCount } from "../support/pids.js";
import { waitFor as waitForCondition } from "../support/waitFor.js";

type SoakState = Awaited<ReturnType<typeof startSoakHarness>>;

const nodesOf = (s: SoakState, chatId: string) => s.harness.registry.get(chatId)!.chat.childNodes();
const firstAndNestedChild = <T>(nodes: readonly T[]): T[] => [nodes[0]!, nodes[CHILDREN]!];
const assertEveryChildNode = (s: SoakState, check: (itemCount: number) => boolean, message: string): void => {
  for (const id of s.chatIds) {
    assert.ok(nodesOf(s, id).every((node) => check(node.snapshot().items.length)), message);
  }
};

async function assertReplay(s: SoakState, chatId: string, childId: string | undefined, count: number): Promise<void> {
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

/** The agent overview, the start page, and the messages of closed chats. */
const PANEL_LISTENERS = 3;

describe("seeded subagent real-process soak", function () {
  this.timeout(600_000);

  it("kills registered processes when setup fails after spawn", async function () {
    const baseline = liveChildProcessCount();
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
    await waitForCondition(() => liveChildProcessCount() === baseline, "children back to baseline", { intervalMs: 25, timeoutMs: 5000 });
    assert.equal(liveChildProcessCount(), baseline);
  });

  it("unsubscribes production registry listeners when setup fails after a real chat is ready", async () => {
    const listeners = trackRegistryListeners();
    const baseline = listeners.count();
    await assert.rejects(() => startSoakHarness([0], {
      subagents: true,
      wrapRegistry: listeners.wrap,
      onChatReady: () => {
        assert.equal(listeners.count() - baseline, PANEL_LISTENERS);
        throw new Error("failure after ready");
      },
    }), /failure after ready/);
    assert.equal(listeners.added(), PANEL_LISTENERS);
    assert.equal(listeners.count(), baseline);
  });

  it("preserves queued child updates across atomic switches and view recreation without RPCs", async function () {
    assert.equal(subagentSchedule().length, ITEMS * (CHILDREN + 1), "the seeded schedule covers every item round");
    const baseline = liveChildProcessCount();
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
      assert.equal(listeners.count() - listenerBaseline, PANEL_LISTENERS, "the panel's subscriptions to the registry");
      const prompts = s.chatIds.map((id) => s.sendSoakPrompt(id));
      await waitForCondition(
        () => s.chatIds.every((id) => s.harness.registry.get(id)!.chat.childNodes().length >= CHILDREN + 1),
        "child announcements did not converge",
        { intervalMs: 10, timeoutMs: 120_000 },
      );
      await waitForCondition(
        () => s.children.every((child) => child.frames.some((frame) => frame.method === "session/prompt")),
        "prompts not sent",
        { intervalMs: 10, timeoutMs: 120_000 },
      );
      const baselineFrames = s.children.map((child) => child.frames.length);
      for (let cycle = 0; cycle < 5; cycle++) {
        const target = (cycle + 1) * 50;
        await waitForCondition(
          () => s.chatIds.every((id) => s.harness.registry.get(id)!.chat.childNodes().every((node) => node.snapshot().items.length >= target)),
          `stream batch ${cycle} did not arrive`,
          { intervalMs: 10, timeoutMs: 120_000 },
        );
        const replayId = s.chatIds.at(-1)!;
        const replayNodes = s.harness.registry.get(replayId)!.chat.childNodes();
        const replayChild = cycle % 3 === 0 ? undefined : replayNodes[cycle % 3 === 1 ? 0 : CHILDREN]!.childId;
        if (replayChild === undefined) await activateChat(s.harness, replayId);
        else s.harness.panel.overview.activateChild(replayId, replayChild);
        s.harness.disposeView();
        s.holdUpdates();
        for (const child of s.children) s.releaseStream(child.index);
        await waitForCondition(
          () => s.children.every((child) => s.queuedUpdates(child.index) >= CHILDREN + 2),
          `updates not queued before view recreation in cycle ${cycle}`,
          { intervalMs: 10, timeoutMs: 120_000 },
        );
        s.harness.reResolve({ restored: true });
        assert.equal(listeners.count() - listenerBaseline, PANEL_LISTENERS, "view recreation does not accumulate registry subscriptions");
        await assertReplay(s, replayId, replayChild, target);
        assertEveryChildNode(s, (count) => count === target, `all child nodes hold ${target} items`);
        s.flushUpdates();
        assertEveryChildNode(s, (count) => count === target + 1, `all child nodes hold ${target + 1} items`);
        s.holdUpdates();
        for (const child of s.children) s.releaseStream(child.index);
        await waitForCondition(
          () => s.children.every((child) => s.queuedUpdates(child.index) >= CHILDREN + 2),
          `updates not queued before selection in cycle ${cycle}`,
          { intervalMs: 10, timeoutMs: 120_000 },
        );
        for (const id of s.chatIds) {
          const nodes = nodesOf(s, id);
          for (const node of firstAndNestedChild(nodes)) {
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
        assertEveryChildNode(s, (count) => count >= target + 2, `all child nodes hold at least ${target + 2} items`);
        await assertReplay(s, s.chatIds.at(-1)!, undefined, target + 2);
        const lastId = s.chatIds.at(-1)!;
        const lastNodes = nodesOf(s, lastId);
        for (const node of firstAndNestedChild(lastNodes)) {
          s.harness.panel.overview.activateChild(lastId, node.childId);
          await assertReplay(s, lastId, node.childId, target + 2);
        }
        await activateChat(s.harness, lastId);
        await assertNoDeferredSwitchRpc(s.children, baselineFrames);
      }
      await Promise.all(prompts);
      await assertNoDeferredSwitchRpc(s.children, baselineFrames);
      await waitForCondition(
        () => requested >= s.chatIds.length,
        "child permission requests did not arrive",
        { intervalMs: 10, timeoutMs: 120_000 },
      );
      assert.equal(requests, s.chatIds.length, "child permission resolvers remain pending until teardown");
      for (const id of s.chatIds) {
        const chat = s.harness.registry.get(id)!.chat;
        const nodes = nodesOf(s, id);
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
    await waitForCondition(() => liveChildProcessCount() === baseline, "child processes returned to baseline", { intervalMs: 25, timeoutMs: 5000 });
    assert.equal(liveChildProcessCount(), baseline, "child processes returned to baseline");
    assert.equal(connections, 0, "connections returned to baseline");
    assert.equal(requests, 0, "permission resolvers returned to baseline");
    assert.equal(listeners.added(), PANEL_LISTENERS, "every production registry subscription was exercised");
    assert.equal(listeners.count(), listenerBaseline, "registry listeners returned to pre-setup baseline");
    assert.equal(s.harness.registry.all().length, 0, "registry returned to baseline");
  });
});
