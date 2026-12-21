// Extracted from ./trafficAuthorization.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// Traffic authorization (T-1-17/T-1-22, OBS-01): the effective schaltpult.logTraffic
// setting — not traffic-channel existence — authorizes frame appends. The
// activation-level tests load the freshly compiled extension through a
// controlled `vscode` import (self-contained stub; no mocking dependency).

import assert from "node:assert/strict";
import { createLogChannels, createTrafficConfigHandler, type LogChannel } from "../src/util/logging.js";

// --- in-memory channels ------------------------------------------------------

type MemChannel = LogChannel & { lines: string[]; shown: number };

function memoryChannel(): MemChannel {
  const lines: string[] = [];
  const ch: MemChannel = {
    lines,
    shown: 0,
    appendLine: (l: string) => lines.push(l),
    show: () => {
      ch.shown += 1;
    },
  };
  return ch;
}

function factoryLog(created: string[], byName: Map<string, MemChannel>) {
  return (name: string): LogChannel => {
    created.push(name);
    const ch = memoryChannel();
    byName.set(name, ch);
    return ch;
  };
}

function trafficOf(byName: Map<string, MemChannel>): MemChannel {
  const ch = byName.get("Schaltpult Traffic");
  assert.ok(ch, "Schaltpult Traffic channel must exist");
  return ch;
}

describe("traffic authorization", () => {

  it("repeated false/true cycles reuse one traffic channel, keep a single warning, and never surface off frames after re-enable", () => {
    const created: string[] = [];
    const byName = new Map<string, MemChannel>();
    const channels = createLogChannels(factoryLog(created, byName), false);
    const onConfig = createTrafficConfigHandler(channels);

    onConfig(true);
    const traffic = trafficOf(byName);
    onConfig(false);
    channels.tap("client->agent", "off-1");
    onConfig(true);
    channels.tap("agent->client", "on-1");
    onConfig(false);
    channels.tap("client->agent", "off-2");
    onConfig(false);
    channels.tap("agent->client", "off-3");
    onConfig(true);
    channels.tap("client->agent", "on-2");

    assert.deepStrictEqual(traffic.lines.slice(1), ["RAW on-1", "RAW on-2"]);
    assert.strictEqual(created.filter((n) => n === "Schaltpult Traffic").length, 1, "channel reused");
    assert.strictEqual(traffic.lines.filter((l) => /sensitive/i.test(l)).length, 1, "single warning");
    assert.strictEqual(byName.get("Schaltpult Traffic"), traffic);
    const offLines = byName.get("Schaltpult")!.lines.filter((l) => l === "traffic logging off");
    assert.strictEqual(offLines.length, 3, "one off line per disable");
  });
});
