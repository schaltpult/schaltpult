// The usage limits of the agent's account: what is taken from the agent, what is
// shown, and the one warning for each limit and window.

import assert from "node:assert/strict";
import { createChatAggregate } from "../src/chat/chatAggregate.js";
import type { ChatAggregate, ChatHooks } from "../src/chat/chatTypes.js";
import { mapPeerCapabilities } from "../src/connection/connection.js";
import { parseQuotaStatus, quotaView } from "../src/connection/quotaStatus.js";
import type { AcpPeer } from "../src/protocol/peer.js";
import { mapV2Capabilities } from "../src/protocol/v2/initialize.js";
import { quotaExceededOf } from "../src/util/errors.js";
import { noopLog } from "../src/util/log.js";
import { fakePeer } from "./support/fakePeer.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { settle } from "./support/ticks.js";

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const settleAll = async (): Promise<void> => { for (let i = 0; i < 6; i++) await settle(); };
const meter = (usedPercent: number, resetsAt = NOW + HOUR, more: object = {}) =>
  ({ pools: [{ poolId: "plan", label: "Plan usage", meters: [{ meterId: "five_hour", label: "5-hour limit", usedPercent, resetsAt: new Date(resetsAt).toISOString(), ...more }] }] });

describe("usage limits: reading the report", () => {
  it("shows only what the agent named", () => {
    const view = quotaView(parseQuotaStatus({ pools: [
      { poolId: "plan", state: "exhausted", meters: [{ meterId: "a", label: "A", usedPercent: 99.6 }, { meterId: "empty" }] },
      { poolId: "extra", label: "Extra", state: "_new", meters: [
        { meterId: "cap", used: 12.4, limit: 50, unit: "USD", usedPercent: Number.NaN, resetsAt: "soon" },
        { meterId: "left", remaining: 3, unit: "requests" },
      ] },
      { poolId: "off", state: "unavailable", meters: [] },
      { label: "no id" }, null,
    ] }));
    assert.deepEqual(view, { pools: [
      { label: "plan", note: "Used up", meters: [{ label: "A", percent: 100, level: "warning" }] },
      { label: "Extra", note: "Not available", meters: [{ label: "cap", amount: "12.40 USD of 50.00 USD" }, { label: "left", amount: "3 requests left" }] },
    ] });
    for (const raw of [null, {}, { pools: "x" }]) assert.equal(parseQuotaStatus(raw), undefined);
    assert.equal(quotaView(parseQuotaStatus({ pools: [] })), undefined);
  });

  it("takes the agent's word on how close a limit is, and 80 percent without one", () => {
    const level = (usedPercent: number, status?: string | null) => parseQuotaStatus(meter(usedPercent, NOW, { status }))!.pools[0]!.meters[0]!.level;
    assert.equal(level(79), undefined);
    assert.equal(level(80), "warning");
    assert.equal(level(100, null), "exceeded");
    assert.equal(level(95, "ok"), undefined);
    assert.equal(level(95, "_mine"), undefined);
    assert.equal(level(10, "warning"), "warning");
  });

  it("reads the capability on both protocol versions, and the limit an error names", () => {
    assert.equal(mapPeerCapabilities({ quota: {} }).quota, true);
    assert.equal(mapPeerCapabilities({ quota: null }).quota, false);
    assert.equal(mapV2Capabilities({ quota: {} }, []).quota, true);
    assert.deepEqual(quotaExceededOf({ code: -32003, data: { poolId: "plan", meterId: 5 } }), { poolId: "plan" });
  });
});

describe("usage limits on a chat", () => {
  const open: ChatAggregate[] = [];
  afterEach(async () => { while (open.length > 0) await open.pop()!.dispose(); });

  async function chatWith(quota: boolean, quotaStatus: AcpPeer["quotaStatus"]) {
    let hooks!: ChatHooks;
    let now = NOW;
    const peer = fakePeer(1, { quotaStatus }, { quota });
    const chat = createChatAggregate({
      agentDefinition: { command: "fake", protocol: "v1" }, cwd: "/ws", chatId: "c1",
      deps: {
        spawnAgent: () => fakeSpawned(),
        createConnection: (_child, h) => { hooks = h; return { peer, close: () => {} }; },
        initialize: (p) => p.initialize(),
        isAuthIntent: () => false, isAuthRequired: () => false, log: noopLog,
        emit: () => {}, onStateChange: () => {}, now: () => now,
      },
    });
    open.push(chat);
    await chat.start();
    await settleAll();
    return {
      chat, update: (status: unknown) => hooks.quotaStatusUpdated?.(status), at: (time: number) => { now = time; },
      warnings: () => chat.snapshot().items.flatMap(item => item.type === "notice" && item.text.includes("usage limit") ? [item.text] : []),
    };
  }

  it("asks only an agent that advertises it", async () => {
    let asked = 0;
    const status = async () => { asked++; return meter(10); };
    const without = await chatWith(false, status);
    without.update(meter(90));
    assert.equal(asked, 0);
    assert.equal("quota" in without.chat.state(), false);
    const { chat, update } = await chatWith(true, status);
    assert.equal(asked, 1);
    assert.equal(chat.state().quota?.pools[0]!.meters[0]!.percent, 10);
    await chat.prompt("work");
    assert.equal(asked, 2, "again when the session is open: before, the agent may know nothing");
    update({ pools: [] });
    assert.equal(chat.state().quota, null);
  });

  it("warns once for each window, not before the conversation begins", async () => {
    const { chat, update, warnings, at } = await chatWith(true, async () => meter(85));
    assert.deepEqual(warnings(), [], "an empty chat stays empty");
    await chat.prompt("work");
    assert.equal(warnings().length, 1);
    assert.match(warnings()[0]!, /is close to a usage limit: 5-hour limit, 85% used\.$/);
    update(meter(90, NOW + HOUR + 2_000));
    assert.equal(warnings().length, 1, "the same window");
    at(NOW + 2 * HOUR);
    update(meter(81, NOW + 6 * HOUR));
    assert.equal(warnings().length, 2);
    update(meter(20, NOW + 6 * HOUR));
    assert.equal(warnings().length, 2);
  });
});
