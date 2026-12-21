// Reset-all shared core: phrase, copy, sequencer, outcome text, and the
// one-way persistence latch on the shared stores.

import assert from "node:assert/strict";
import {
  RESET_PHRASE,
  buildResetCopy,
  createResetGate,
  formatFailureMessage,
  formatOutcomeLog,
  isResetPhrase,
  runReset,
  type ResetPorts,
} from "../src/application/resetAll.js";
import { createVersionedWriter } from "../src/storage/versionedWriter.js";
import { createHistoryStore, HISTORY_STORAGE_KEY } from "../src/chat/historyStore.js";
import { createConsentStore } from "../src/discovery/consent.js";
import { createModelFavorites } from "../src/chat/modelFavorites.js";
import { createCapabilityCache } from "../src/discovery/capabilityCache.js";
import { createCommandsCache } from "../src/discovery/commandsCache.js";
import { createOptionsCache } from "../src/chat/optionsCache.js";
import { createWorkspaceDismissals } from "../src/messages/workspaceDismissals.js";
import { createDisplayModeState } from "../src/vscode/displayModeState.js";
import { noopLog } from "../src/util/log.js";
import { createRecordingLog } from "./support/recordingLog.js";
import { memoryState } from "./support/memoryState.js";

describe("resetAll phrase", () => {
  it("has two spaces between want and to", () => {
    assert.equal(RESET_PHRASE, "Yes, I want  to reset");
    assert.equal(RESET_PHRASE.split("  ").length, 2);
  });
  it("accepts only the exact phrase", () => {
    assert.equal(isResetPhrase("Yes, I want  to reset"), true);
    for (const bad of [
      "", "Yes, I want to reset", "yes, I want  to reset", "Yes, I want  to reset ", " Yes, I want  to reset",
      "Yes, I want   to reset", "Yes, I want  to", "Yes, I want  to reset", "YES, I WANT  TO RESET",
    ]) assert.equal(isResetPhrase(bad), false, JSON.stringify(bad));
    assert.equal(isResetPhrase(undefined), false);
    assert.equal(isResetPhrase(42), false);
  });
  it("copy shows the phrase and the two-space note, and puts up-front text first", () => {
    const copy = buildResetCopy({ title: "T", removes: ["R."], keeps: ["K."], endsWith: ["E."], upFront: ["U."] });
    assert.ok(copy.prompt.includes(RESET_PHRASE));
    assert.ok(copy.prompt.includes("two spaces"));
    assert.ok(copy.body.indexOf("U.") < copy.body.indexOf(RESET_PHRASE));
    assert.equal(copy.title, "T");
  });
});

function ports(order: string[], overrides: Partial<ResetPorts> = {}): ResetPorts {
  return {
    latch: () => { order.push("latch"); },
    drain: async () => { order.push("drain"); },
    quiesce: () => { order.push("quiesce"); },
    surfaces: [
      { name: "a", clear: () => { order.push("a"); } },
      { name: "b", clear: (c) => { order.push("b"); c.skip("b", "item", "policy"); } },
    ],
    report: () => { order.push("report"); },
    restart: () => { order.push("restart"); },
    ...overrides,
  };
}

describe("resetAll sequencer", () => {
  it("runs the steps in order; a skip is not a failure", async () => {
    const order: string[] = [];
    const outcome = await runReset(ports(order));
    assert.deepEqual(order, ["latch", "drain", "quiesce", "a", "b", "report", "restart"]);
    assert.equal(outcome.ok, true);
    assert.equal(outcome.skips.length, 1);
    assert.equal(formatFailureMessage(outcome, "x"), undefined);
  });
  it("a failing surface is collected, later surfaces still run, restart still happens", async () => {
    const order: string[] = [];
    const outcome = await runReset(ports(order, {
      surfaces: [
        { name: "a", clear: () => { throw new Error("boom"); } },
        { name: "b", clear: () => { order.push("b"); } },
      ],
    }));
    assert.deepEqual(order, ["latch", "drain", "quiesce", "b", "report", "restart"]);
    assert.equal(outcome.ok, false);
    assert.equal(outcome.failures[0].surface, "a");
    const message = formatFailureMessage(outcome, "The window will reload.");
    assert.ok(message?.includes("boom") && message.includes("The window will reload."));
    const head = formatOutcomeLog(outcome)[0];
    assert.ok(head.line.includes("1 failure"));
    assert.equal(head.level, "error", "failed reset summary is error");
  });
  it("failures in latch, drain, quiesce and report never block the restart", async () => {
    const order: string[] = [];
    const bad = () => { throw new Error("x"); };
    const outcome = await runReset(ports(order, { latch: bad, drain: bad, quiesce: bad, report: bad }));
    assert.equal(order.at(-1), "restart");
    assert.equal(outcome.ok, false);
    assert.equal(outcome.failures.length, 4);
  });
  it("formatOutcomeLog assigns per-line levels and runReset dispatches them", async () => {
    const recorded = createRecordingLog();
    const skippedOutcome = {
      ok: true,
      failures: [],
      skips: [{ surface: "b", item: "item", reason: "policy" }],
      notes: ["note line"],
    };
    const okLines = formatOutcomeLog(skippedOutcome);
    assert.deepEqual(okLines.map((line) => line.level), ["info", "warn", "info"]);
    assert.deepEqual(okLines.map((line) => line.line), [
      "reset: completed",
      "reset: skipped b item: policy",
      "reset: note line",
    ]);

    const failedOutcome = {
      ok: false,
      failures: [{ surface: "a", item: "clear", reason: "boom" }],
      skips: [],
      notes: [],
    };
    const failedLines = formatOutcomeLog(failedOutcome);
    assert.deepEqual(failedLines.map((line) => line.level), ["error", "error"]);
    assert.equal(failedLines[0]!.line, "reset: completed with 1 failure(s)");
    assert.equal(failedLines[1]!.line, "reset: failed a clear: boom");

    const order: string[] = [];
    await runReset(ports(order, {
      log: recorded.log,
      surfaces: [
        { name: "a", clear: (c) => { c.skip("a", "item", "policy"); c.note("kept one"); } },
      ],
    }));
    assert.deepEqual(
      recorded.entries.map((entry) => entry.level),
      ["info", "warn", "info"],
      "the summary head, skip and note reach the log at their own levels",
    );
  });
  it("the gate is single-flight", () => {
    const gate = createResetGate();
    assert.equal(gate.tryEnter(), true);
    assert.equal(gate.tryEnter(), false);
    gate.release();
    assert.equal(gate.tryEnter(), true);
  });
});

describe("persistence latch", () => {
  it("versionedWriter drops writes after the latch but awaits in-flight ones", async () => {
    const calls: string[] = [];
    let release!: () => void;
    const writer = createVersionedWriter({
      update: (key) => {
        calls.push(key);
        return new Promise<void>((resolve) => { release = resolve; });
      },
      log: noopLog,
    });
    writer.write("a", 1);
    writer.write("b", 2); // queued behind a
    writer.latch();
    writer.write("c", 3);
    release();
    await new Promise((r) => setImmediate(r));
    release?.();
    await writer.flush();
    assert.ok(!calls.includes("c"));
  });

  it("history: a pending debounce timer never fires a write after the latch, dispose is a no-op", async () => {
    const state = memoryState();
    const store = createHistoryStore(state, { flushMs: 5 });
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s1" });
    store.latch();
    await new Promise((r) => setTimeout(r, 30));
    await store.dispose();
    store.upsert({ agentName: "demo-agent", cwd: "/ws", sessionId: "s2" });
    await store.dispose();
    assert.equal(state.writes.length, 0);
    assert.equal(state.get(HISTORY_STORAGE_KEY), undefined);
  });

  it("every versioned store drops later writes", async () => {
    const state = memoryState();
    const consent = createConsentStore(state);
    const favorites = createModelFavorites(state);
    const capability = createCapabilityCache(state);
    const commands = createCommandsCache(state);
    const options = createOptionsCache(state);
    const dismissals = createWorkspaceDismissals(state);
    for (const s of [consent, favorites, capability, commands, options, dismissals]) s.latch();
    consent.grant("demo-agent", { command: "demo-agent", args: [] });
    favorites.set("demo-agent", "model", "m", true);
    capability.update("demo-agent", { sessionList: true, loadSession: true, sessionResume: true });
    commands.update("demo-agent", []);
    options.update("demo-agent", { source: "live", modes: undefined, models: undefined, configOptions: [] } as never);
    dismissals.add("k", 1, Date.now() + 1000);
    await Promise.all([consent.flush(), favorites.flush(), capability.flush(), commands.flush(), options.flush(), dismissals.flush()]);
    assert.equal(state.writes.length, 0);
  });

  it("display modes drop writes after the latch", () => {
    const updates: string[] = [];
    const memento = { get: () => undefined, update: (k: string) => { updates.push(k); } };
    const modes = createDisplayModeState(memento);
    modes.cycle("reasoning", "hide");
    assert.equal(updates.length, 1);
    modes.latch();
    modes.cycle("tool", "hide");
    assert.equal(updates.length, 1);
  });
});
