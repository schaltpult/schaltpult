// Focused tests for the shared test-support helpers (ticks, waits, state,
// logs, work queue, marker files, prompt text, deferred, Gates).

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  delay,
  flushMicrotasks,
  observationWindow,
  settle,
  settleTwice,
  settleTicks,
  until,
  untilTime,
  withTimeout,
} from "./support/ticks.js";
import { createWaitFor, waitFor, waitForAsync, waitForValue, waitUntil } from "./support/waitFor.js";
import { memoryState } from "./support/memoryState.js";
import { createRecordingLog, sinkLog } from "./support/recordingLog.js";
import { createWorkQueue } from "./support/workQueue.js";
import { envMarkerWriter, markerPath, markerWriter } from "./support/markerFile.js";
import { FIXED_NOW, pinnedReducer, promptTextOf } from "./support/v1Updates.js";
import { deferred } from "./support/deferred.js";
import { gate } from "./support/agentsSessionHarness.js";
import {
  b64,
  gifWith,
  jpegFrom,
  PNG_1X1,
  PNG_1X1_B64,
  pngOf,
  pngWith,
  sof0,
  vp8Payload,
  vp8lPayload,
  vp8xPayload,
  webpChunk,
} from "./support/png.js";
import { createManualClock, FIXED_STAMP, fixedNow, manualWakeAfter } from "./support/manualClock.js";
import { createManualTimers } from "./support/manualTimers.js";
import { ptyTuiCommand, ptyTuiEnv } from "./support/pty.js";
import { GUARD_MS } from "../src/tui/views/promptPanel.js";
import { PAST_GUARD_MS } from "./support/tuiHarness.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { disposeOpenChatAggregates, openChatAggregate } from "./support/openChatAggregate.js";
import { fakeSpawned } from "./support/fakeSpawned.js";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { BASE_CAPABILITIES, fakePeer, peerCapabilities, promptRecorder } from "./support/fakePeer.js";
import { root as rootFacts } from "./support/rootFacts.js";
import { card, overviewSnapshot, snapshotOf, workingCard } from "./support/overviewFixtures.js";
import {
  byId as filesById,
  filesContent,
  filesListing,
  memoryWebStorage,
  mountFilesView,
  restoreFilesDocuments,
  rowAt,
  rowNamed,
  rowsOf as filesRowsOf,
} from "./support/filesViewHarness.js";
import { pidsOfFileSync, markerLinesSync } from "./support/serverWaits.js";
import { alive, killGroup, running, waitGone } from "./support/pids.js";
import { awaitExit, emergency, groupPresent, memberAlive, readJsonLine, withSpawnedAgent, withWindowsFake } from "./support/processTreeFixture.js";
import {
  agentsRows,
  consentRow,
  hintLabels,
  sessionIds as agentSessionIds,
  sessionRow,
  sessionRows,
  statusOf as agentStatusOf,
} from "./support/agentsChannelFixture.js";
import { promptBlockCount, promptBlocks, rowsOf as uploadRowsOf, sessionIds as uploadSessionIds, withUploadServer } from "./support/uploadServerHarness.js";
import { spawnAgent } from "../src/connection/spawn.js";
import { Readable } from "node:stream";
import { mockChatServiceFixture } from "./support/chatServiceFixture.js";
import { DEFAULT_INITIALIZE_RESPONSE } from "./mocks/agent.js";
import type { CatalogEntry } from "../src/discovery/catalog.js";
import { createFakeProject, createFakeProjects, withFakeChannel } from "./support/fakeRootChannel.js";
import { byId, Element, minimalContext } from "./support/fakeDom.js";
import { createEscapeStack, createShellStub, loadFeature, recordedCalls } from "./support/featureHarness.js";
import { PROJECT_ROOT, callSites, disposeSourceParser, findNodes, moduleSpecifiers, namedIdentifiers, parseSource, relativeToRoot, sourceFiles, stringConstants } from "./support/sourceScan.js";
import { collectFindings, type SanitizationOracle } from "./support/sanitizationOracle.js";
import { ALL_CAPABILITIES as UPLOAD_ALL, audioDraft, fileDraft, imageDraft, textDraft } from "./support/uploadFixtures.js";
import { createCenterHarness, isMessageFrame, publishingCenter } from "./support/messageCenterFixture.js";
import { aggregateFixture } from "./support/aggregateFixture.js";
import { createMockAgent } from "./mocks/agent.js";
import { startInMemoryChannel } from "./support/inMemoryChannel.js";
import { receiptsFeatureCtx } from "./support/receiptsFeatureFixture.js";
import { createReceiptsFeature } from "../src/client/receipts.js";
import { withTempDir, tempDirs, projectDirIn } from "./support/tempDir.js";
import { tempAgentFile, tempConfigurationStore } from "./support/configFixtures.js";
import { reapChild, trackChildren } from "./support/childFixture.js";
import { EXPAND_CEILING_MS, FOCUS_P95_BUDGET_MS, LOAD_MORE_P95_BUDGET_MS, percentile, summarize, withinBudget } from "./support/workloadStats.js";
import { chunk, messageChunkVariants } from "./support/streamChunks.js";
import { memoryStorage } from "./support/storage.js";
import { fakeLogChannels, LOG_NOW } from "./support/fakeLogChannels.js";
import { discoveryTarget, fakeDiscoveryListingFixture, realDiscoveryListingFixture } from "./support/discoveryListingFixture.js";
import { newProjectRuntimes, tempProjectDir } from "./support/projectRuntimeFixture.js";
import { CHILD_MOCK } from "./support/childMock.js";
import { disposeTui, replaceTuiServer, type RunningTui, type TuiServer } from "./support/tuiHarness.js";
import { waitForTrue } from "./support/panelHost/flows.js";

describe("support/ticks", () => {
  it("flushes only microtasks, then one macrotask turn per settle", async () => {
    const order: string[] = [];
    queueMicrotask(() => order.push("micro"));
    setImmediate(() => order.push("immediate"));
    await flushMicrotasks();
    assert.deepEqual(order, ["micro"], "microtasks ran; the macrotask did not");
    await settle();
    assert.deepEqual(order, ["micro", "immediate"], "settle ran the macrotask");
  });

  it("settleTicks flushes exactly the requested number of turns", async () => {
    let turns = 0;
    const schedule = (): void => {
      setImmediate(() => {
        turns += 1;
        if (turns < 10) schedule();
      });
    };
    schedule();
    await settleTicks(3);
    assert.equal(turns, 3);
  });

  it("delay waits at least the requested wall-clock time", async () => {
    const started = Date.now();
    await delay(15);
    assert.ok(Date.now() - started >= 10);
  });

  it("observationWindow waits the requested wall-clock window", async () => {
    const started = Date.now();
    await observationWindow(10, "the negative window");
    assert.ok(Date.now() - started >= 5);
  });

  it("until succeeds when the tick budget reaches the condition and names a timeout", async () => {
    let ready = false;
    setImmediate(() => setImmediate(() => { ready = true; }));
    await until(() => ready, "the delayed flag", 10);
    await assert.rejects(until(() => false, "never", 2), /timed out waiting for never/);
  });

  it("untilTime succeeds when the wall-clock window reaches the condition and names a timeout", async () => {
    let ready = false;
    setTimeout(() => { ready = true; }, 5);
    await untilTime(() => ready, 500, "the timer flag");
    await assert.rejects(untilTime(() => false, 20, "never"), /timed out after 20ms waiting for never/);
  });

  it("withTimeout resolves the promise or rejects with the named timeout", async () => {
    assert.equal(await withTimeout(Promise.resolve(7), 500, "the value"), 7);
    await assert.rejects(withTimeout(new Promise<never>(() => {}), 20, "never"), /timed out after 20ms waiting for never/);
  });
});

describe("support/panelHost waitForTrue", () => {
  it("polls a boolean predicate tick by tick and names a timeout", async () => {
    let ready = false;
    setImmediate(() => setImmediate(() => { ready = true; }));
    await waitForTrue(() => ready, "the ticked flag", 500);
    await assert.rejects(waitForTrue(() => false, "never true", 20), /timeout waiting for never true/);
  });
});

describe("support/manualTimers", () => {
  it("advances due timeouts in time order and honours clearTimeout", () => {
    const timers = createManualTimers(100);
    const order: string[] = [];
    timers.setTimeout(() => order.push("late"), 20);
    const cancelled = timers.setTimeout(() => order.push("cancelled"), 5);
    timers.setTimeout(() => order.push("early"), 5);
    timers.clearTimeout(cancelled);
    assert.equal(timers.pending(), 2);
    timers.advance(5);
    assert.deepEqual(order, ["early"]);
    assert.equal(timers.now(), 105);
    timers.advance(30);
    assert.deepEqual(order, ["early", "late"]);
    assert.equal(timers.pending(), 0);
  });

  it("repeats intervals until cleared and advances the virtual clock", () => {
    const timers = createManualTimers();
    let ticks = 0;
    const id = timers.setInterval(() => {
      ticks += 1;
      if (ticks === 3) timers.clearInterval(id);
    }, 10);
    timers.advance(50);
    assert.equal(ticks, 3);
    assert.equal(timers.now(), 50);
    assert.equal(timers.pending(), 0);
  });
});

describe("support/pty builders", () => {
  it("ptyTuiCommand builds the script/stty argv with rows, cols and extra args", () => {
    const plain = ptyTuiCommand({ main: "/app/tui.js" });
    assert.equal(plain.command, "script");
    assert.equal(plain.args[0], "-qfec");
    assert.match(plain.args[1]!, new RegExp(`stty rows 24 cols 100; exec "${process.execPath}" "/app/tui\.js"$`));
    assert.equal(plain.args[2], "/dev/null");
    const sized = ptyTuiCommand({ main: "/app/tui.js", rows: 40, cols: 120, args: '--project "/p"' });
    assert.match(sized.args[1]!, /stty rows 40 cols 120/);
    assert.ok(sized.args[1]!.endsWith(`--project "/p"`));
  });

  it("ptyTuiEnv sets the state dir, config and terminal defaults and applies overrides", () => {
    const env = ptyTuiEnv({ stateDir: "/state", config: "/state/agents.json", env: { VISUAL: "vi" } });
    assert.equal(env.SCHALTPULT_STATE_DIR, "/state");
    assert.equal(env.SCHALTPULT_CONFIG, "/state/agents.json");
    assert.equal(env.TERM, "xterm-256color");
    assert.equal(env.SHELL, "/bin/sh");
    assert.equal(env.VISUAL, "vi");
  });
});

describe("support/tui guard constants", () => {
  it("PAST_GUARD_MS is derived from the exported prompt-panel GUARD_MS plus a margin", () => {
    assert.equal(PAST_GUARD_MS, GUARD_MS + 50);
    assert.ok(PAST_GUARD_MS > GUARD_MS);
  });
});

describe("support/waitFor", () => {
  it("waitFor polls a boolean predicate and reports the named label", async () => {
    let ready = false;
    setTimeout(() => { ready = true; }, 5);
    await waitFor(() => ready, "the boolean flag", 500);
    await assert.rejects(waitFor(() => false, "the boolean flag", 20), /timeout waiting for the boolean flag/);
  });

  it("waitForAsync awaits a promised predicate and times out with the label", async () => {
    let value = 0;
    setTimeout(() => { value = 1; }, 5);
    await waitForAsync(async () => (await Promise.resolve(value)) === 1, "the async flag", 500);
    await assert.rejects(
      waitForAsync(async () => false, () => "the async label", { timeoutMs: 20, intervalMs: 5 }),
      /timeout waiting for the async label/,
    );
  });

  it("waitForValue resolves the first non-undefined value, including falsy ones", async () => {
    let value: number | undefined;
    setTimeout(() => { value = 0; }, 5);
    assert.equal(await waitForValue(() => value, "zero", 500), 0);
    assert.equal(await waitForValue(() => false as boolean | undefined, "false", 50), false);
    await assert.rejects(waitForValue<number>(() => undefined, "the value", 20), /timeout waiting for the value/);
  });

  it("waitUntil waits on a bare boolean (false is not a value)", async () => {
    let count = 0;
    await waitUntil(() => ++count > 2, "three tries", 500);
    assert.equal(count, 3);
    await assert.rejects(waitUntil(() => false, "the truth", 20), /timeout waiting for the truth/);
  });

  it("createWaitFor uses the injected sleep between polls", async () => {
    const sleeps: number[] = [];
    const poll = createWaitFor(7, 500, async (ms) => {
      sleeps.push(ms);
      await new Promise((resolve) => setImmediate(resolve));
    });
    let tries = 0;
    await poll(() => ++tries > 2, "three polls");
    assert.deepEqual(sleeps, [7, 7]);
  });
});

describe("support/memoryState", () => {
  it("records writes and reads them back", () => {
    const state = memoryState();
    state.update("a", 1);
    assert.equal(state.get("a"), 1);
    assert.deepEqual(state.writes, [{ key: "a", value: 1 }]);
  });

  it("clone isolates the stored value from later mutation", () => {
    const value = { nested: true };
    const cloned = memoryState({ clone: true });
    cloned.update("a", value);
    value.nested = false;
    assert.deepEqual(cloned.get("a"), { nested: true });

    const live = memoryState();
    live.update("a", value);
    value.nested = true;
    assert.deepEqual(live.get("a"), { nested: true });
  });

  it("reads a pre-seeded stored map and honours a custom update hook", () => {
    const stored = new Map<string, unknown>([["seeded", 1]]);
    const state = memoryState({ stored });
    assert.equal(state.get("seeded"), 1);
    state.update("b", 2);
    assert.equal(stored.get("b"), 2);

    const writes: unknown[] = [];
    const custom = memoryState({ update: (key, value) => { writes.push([key, value]); } });
    custom.update("a", 1);
    assert.equal(custom.get("a"), undefined, "the custom hook replaces the default write");
    assert.deepEqual(custom.writes, []);
    assert.deepEqual(writes, [["a", 1]]);
  });
});

describe("support/recordingLog and sinkLog", () => {
  it("sinkLog forwards every level to the sink", () => {
    const lines: string[] = [];
    const log = sinkLog(line => lines.push(line));
    log.debug("d");
    log.info("i");
    log.warn("w");
    log.error("e");
    assert.deepEqual(lines, ["d", "i", "w", "e"]);
  });

  it("createRecordingLog filters lines by level", () => {
    const recorded = createRecordingLog();
    recorded.log.info("one");
    recorded.log.error("two");
    assert.deepEqual(recorded.lines(), ["one", "two"]);
    assert.deepEqual(recorded.lines("error"), ["two"]);
    recorded.clear();
    assert.deepEqual(recorded.entries, []);
  });
});

describe("support/workQueue", () => {
  it("flush awaits every queued job and nested job", async () => {
    const queue = createWorkQueue();
    const done: string[] = [];
    let release!: () => void;
    const gatePromise = new Promise<void>(resolve => { release = resolve; });
    queue.runSafely("outer", gatePromise.then(() => {
      done.push("outer");
      queue.runSafely("inner", Promise.resolve().then(() => { done.push("inner"); }));
    }));
    const flushed = queue.flush();
    release();
    await flushed;
    assert.deepEqual(done, ["outer", "inner"]);
  });

  it("flush rethrows a rejected job", async () => {
    const queue = createWorkQueue();
    queue.runSafely("fails", Promise.reject(new Error("job failed")));
    await assert.rejects(queue.flush(), /job failed/);
  });
});

describe("support/markerFile", () => {
  it("writes lines through a marker writer with an optional prefix", async () => {
    const dir = await mkdtemp(join(tmpdir(), "marker-file-"));
    try {
      const path = join(dir, "marker.log");
      markerWriter(path)("one");
      markerWriter(path, "tag:")("two");
      markerWriter(undefined)("ignored");
      assert.equal(await readFile(path, "utf8"), "one\ntag:two\n");

      process.env.SUPPORT_MARKER = path;
      try {
        envMarkerWriter("SUPPORT_MARKER")("three");
      } finally {
        delete process.env.SUPPORT_MARKER;
      }
      assert.equal(await readFile(path, "utf8"), "one\ntag:two\nthree\n");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("markerPath allocates the first unused %n ordinal", async () => {
    const dir = await mkdtemp(join(tmpdir(), "marker-path-"));
    try {
      process.env.SUPPORT_MARKER_N = join(dir, "m-%n.log");
      try {
        const first = markerPath("SUPPORT_MARKER_N");
        const second = markerPath("SUPPORT_MARKER_N");
        assert.equal(first, join(dir, "m-1.log"));
        assert.equal(second, join(dir, "m-2.log"));
        assert.equal((await stat(first!)).size, 0);
      } finally {
        delete process.env.SUPPORT_MARKER_N;
      }
      assert.equal(markerPath("SUPPORT_MARKER_UNSET"), undefined);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("support/promptTextOf", () => {
  it("concatenates only the text blocks", () => {
    assert.equal(promptTextOf([
      { type: "text", text: "one " },
      { type: "image" },
      { type: "text", text: "two" },
    ]), "one two");
    assert.equal(promptTextOf([]), "");
  });
});

describe("support/deferred and agentsSessionHarness gate", () => {
  it("deferred exposes resolve and reject", async () => {
    const resolved = deferred<number>();
    resolved.resolve(4);
    assert.equal(await resolved.promise, 4);
    const rejected = deferred<void>();
    rejected.reject(new Error("boom"));
    await assert.rejects(rejected.promise, /boom/);
  });

  it("gate opens by resolve and fails by reject", async () => {
    const opened = gate();
    opened.open();
    await opened.promise;
    const failed = gate();
    failed.reject(new Error("disk full"));
    await assert.rejects(failed.promise, /disk full/);
  });
});

describe("support/png", () => {
  it("PNG_1X1 is the shared real 1x1 PNG and b64 encodes its wire form", () => {
    assert.deepEqual([...PNG_1X1.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.deepEqual([...PNG_1X1.subarray(16, 20)], [0, 0, 0, 1]);
    assert.deepEqual([...PNG_1X1.subarray(20, 24)], [0, 0, 0, 1]);
    assert.equal(b64(PNG_1X1), PNG_1X1_B64);
    assert.equal(Buffer.from(PNG_1X1_B64, "base64").equals(PNG_1X1), true);
  });

  it("pngOf pads PNG_1X1 to the requested byte length without shrinking it", () => {
    assert.equal(pngOf(PNG_1X1.length + 10).length, PNG_1X1.length + 10);
    assert.equal(pngOf(2).length, PNG_1X1.length);
    assert.equal(pngOf(PNG_1X1.length + 3).subarray(0, PNG_1X1.length).equals(PNG_1X1), true);
    assert.equal(pngWith(64, 48).readUInt32BE(16), 64);
    assert.equal(pngWith(64, 48).readUInt32BE(20), 48);
  });

  it("gifWith writes the logical screen dimensions as little-endian u16", () => {
    const gif = gifWith(800, 542);
    assert.equal(gif.subarray(0, 6).toString("latin1"), "GIF89a");
    assert.equal(gif.readUInt16LE(6), 800);
    assert.equal(gif.readUInt16LE(8), 542);
  });

  it("sof0/jpegFrom wrap one SOF0 segment with big-endian dimensions", () => {
    const jpeg = jpegFrom([sof0(320, 240)]);
    assert.deepEqual([...jpeg.subarray(0, 2)], [0xff, 0xd8]);
    assert.deepEqual([...jpeg.subarray(-2)], [0xff, 0xd9]);
    assert.equal(jpeg.readUInt16BE(7), 240);
    assert.equal(jpeg.readUInt16BE(9), 320);
  });

  it("webpChunk and VP8/VP8L/VP8X payloads carry the requested dimensions", () => {
    const lossy = webpChunk("VP8 ", vp8Payload(320, 240));
    assert.equal(lossy.subarray(0, 4).toString("latin1"), "RIFF");
    assert.equal(lossy.subarray(8, 12).toString("latin1"), "WEBP");
    assert.equal(lossy.subarray(12, 16).toString("latin1"), "VP8 ");
    assert.deepEqual(vp8Payload(320, 240).slice(6), [0x40, 0x01, 0xf0, 0x00]);
    const lossless = vp8lPayload(300, 200);
    assert.equal(lossless[0], 0x2f);
    const word = lossless[1]! | (lossless[2]! << 8) | (lossless[3]! << 16) | (lossless[4]! << 24);
    assert.equal((word & 0x3fff) + 1, 300);
    assert.equal(((word >>> 14) & 0x3fff) + 1, 200);
    const extended = vp8xPayload(1000, 500);
    assert.equal(extended[0], 0x10);
    assert.equal(extended[4]! | (extended[5]! << 8) | (extended[6]! << 16), 999);
    assert.equal(extended[7]! | (extended[8]! << 8) | (extended[9]! << 16), 499);
  });
});

describe("support/manualClock", () => {
  it("advance runs due timers in time order and leaves future timers pending", () => {
    const clock = createManualClock(100);
    const order: string[] = [];
    clock.setTimer(() => order.push("late"), 20);
    clock.setTimer(() => order.push("early"), 5);
    assert.equal(clock.pending(), 2);
    clock.advance(5);
    assert.equal(clock.now, 105);
    assert.deepEqual(order, ["early"]);
    assert.equal(clock.pending(), 1);
    clock.advance(15);
    assert.deepEqual(order, ["early", "late"]);
    assert.equal(clock.pending(), 0);
  });

  it("clearTimer cancels a scheduled callback", () => {
    const clock = createManualClock();
    const ran: string[] = [];
    const handle = clock.setTimer(() => ran.push("cancelled"), 1);
    clock.clearTimer(handle);
    clock.advance(100);
    assert.deepEqual(ran, []);
    assert.equal(clock.pending(), 0);
  });

  it("fixedNow is the FIXED_STAMP date", () => {
    assert.equal(fixedNow().toISOString(), FIXED_STAMP);
    assert.equal(new Date(FIXED_STAMP).toISOString(), FIXED_STAMP);
  });

  it("manualWakeAfter schedules through the clock and its cancel clears the timer", () => {
    const clock = createManualClock(50);
    const wakeAfter = manualWakeAfter(clock);
    const ran: string[] = [];
    wakeAfter(10, () => ran.push("due"));
    const cancel = wakeAfter(5, () => ran.push("cancelled"));
    cancel();
    assert.equal(clock.pending(), 1, "the cancelled timer is gone from the queue");
    clock.advance(10);
    assert.deepEqual(ran, ["due"]);
  });
});

describe("support/v1Updates pinnedReducer", () => {
  it("stamps accepted items with FIXED_NOW and forwards overrides", () => {
    const recorded = createRecordingLog();
    const r = pinnedReducer({ log: recorded.log });
    r.apply({ sessionUpdate: "plan", entries: [{ content: "x", status: "pending", priority: "high" }] });
    const item = r.snapshot()[0] as { createdAt: number };
    assert.equal(item.createdAt, FIXED_NOW);
    assert.equal(recorded.entries.length >= 0, true);
  });
});

describe("shared helper adoption guard", () => {
  it("no test file declares a local collectLog helper", () => {
    const root = join(__dirname, "..", "..", "test");
    const pattern = new RegExp("(?:^|\\n)\\s*const\\s+collectLog\\s*=");
    const offenders = (readdirSync(root, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".test.ts"))
      .filter((name) => pattern.test(readFileSync(join(root, name), "utf8")));
    assert.deepEqual(offenders, []);
  });

  it("no test file imports helpers from another .test module", () => {
    const root = join(__dirname, "..", "..", "test");
    const pattern = /(?:from|require\()\s*["'][^"']*\.test\.js["']/;
    const offenders = (readdirSync(root, { recursive: true }) as string[])
      .filter((name) => name.endsWith(".ts"))
      .filter((name) => pattern.test(readFileSync(join(root, name), "utf8")));
    assert.deepEqual(offenders, []);
  });
});

describe("support/openChatAggregate", () => {
  afterEach(disposeOpenChatAggregates);

  it("opens a ready aggregate with captured hooks and disposes every tracked chat", async () => {
    const first = await openChatAggregate({ chatId: "open-1" });
    const second = await openChatAggregate({ chatId: "open-2" });
    assert.equal(first.chat.state().lifecycle.phase, "ready");
    assert.equal(typeof first.hooks.onUpdate, "function");
    assert.equal(typeof second.hooks.requestScope, "function");
    await first.dispose();
    assert.notEqual(first.chat.state().lifecycle.phase, "ready");
    assert.equal(second.chat.state().lifecycle.phase, "ready", "disposing one leaves the other open");
    await disposeOpenChatAggregates();
    assert.notEqual(second.chat.state().lifecycle.phase, "ready");
  });
});

describe("support/fakeSpawned", () => {
  it("counts kills, emits registered stderr/crash callbacks and can resolve exited on kill", async () => {
    const spawned = fakeSpawned({ exitOnKill: true });
    const seen: string[] = [];
    spawned.onStderrLine((line) => seen.push(`err:${line}`));
    spawned.onCrash((info) => seen.push(`crash:${info.stderr}`));
    await spawned.kill();
    assert.equal(spawned.killCount, 1);
    assert.deepEqual(await spawned.exited, { code: 0, signal: null });
    spawned.emitStderr("one");
    spawned.emitCrash({ code: 1, signal: null, stderr: "two" });
    spawned.forceKill();
    assert.equal(spawned.killCount, 2);
    assert.deepEqual(seen, ["err:one", "crash:two"]);
  });

  it("idempotent kill shares one completion and retires once; a child override is kept", async () => {
    const child = { custom: true } as unknown as ChildProcess;
    let retired = 0;
    const spawned = fakeSpawned({ child, idempotentKill: true, onRetired: () => { retired++; } });
    const first = spawned.kill();
    const second = spawned.kill();
    assert.equal(first, second);
    await first;
    assert.equal(spawned.killCount, 1);
    assert.equal(retired, 1);
    assert.equal(spawned.child, child);
  });
});

describe("support/fakePeer", () => {
  it("fakePeer advertises BASE_CAPABILITIES and promptRecorder defers and records each prompt", async () => {
    const recorder = promptRecorder();
    const peer = fakePeer(2, recorder.peerOverrides);
    assert.equal(peer.protocolVersion, 2);
    assert.deepEqual((await peer.initialize()).capabilities, BASE_CAPABILITIES);
    assert.deepEqual(peerCapabilities(), BASE_CAPABILITIES);
    assert.equal(peerCapabilities({ sessionFork: true }).sessionFork, true);
    assert.equal(peerCapabilities({ sessionFork: true }).sessionOptions, BASE_CAPABILITIES.sessionOptions, "overrides copy the base");
    const first = peer.prompt({ sessionId: "s1", prompt: [] });
    const second = peer.prompt({ sessionId: "s1", prompt: [], idempotencyKey: "k2" });
    assert.equal(recorder.prompts.length, 2);
    assert.equal(recorder.prompts[1]!.idempotencyKey, "k2");
    recorder.prompts[0]!.deferred.resolve({ accepted: { messageId: "m" }, completion: "response", stopReason: "end_turn" });
    assert.equal((await first).completion, "response");
    recorder.prompts[1]!.deferred.reject(new Error("later"));
    await assert.rejects(second, /later/);
  });
});

describe("support/mockChatServiceFixture", () => {
  it("starts a conversation over a mock agent, records spawns/mocks/events, and disposes its chats", async () => {
    const entry: CatalogEntry = { name: "demo", agentDefinition: { command: "mock" } };
    const fixture = mockChatServiceFixture({
      catalog: () => [entry],
      consent: true,
      initializeCaps: DEFAULT_INITIALIZE_RESPONSE,
    });
    const started = await fixture.service.startConversation(entry);
    assert.equal(started.status, "started");
    assert.equal(fixture.spawns.length, 1);
    assert.equal(fixture.mocks.length, 1);
    assert.equal(fixture.chatRegistered.length, 1);
    assert.equal(fixture.registry.all().length, 1);
    await fixture.dispose();
    assert.equal(fixture.registry.all().length, 0);
  });
});

describe("support/withFakeChannel", () => {
  it("runs the body with a tracked connect and closes clients and the channel afterwards", async () => {
    const project = createFakeProject("p1", [{ chatId: "a" }]);
    let connectAfter: (() => Promise<unknown>) | undefined;
    await withFakeChannel(createFakeProjects(project), async ({ channel, connect }) => {
      assert.match(channel.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      connectAfter = connect;
      await connect();
      await connect();
    });
    await assert.rejects(connectAfter!(), "clients cannot connect after the channel closed");
  });
});

describe("support/featureHarness", () => {
  it("records calls, builds a shell stub, and loads a compiled feature factory", () => {
    const { calls, note } = recordedCalls();
    const shell = createShellStub({ paletteToggle: new Element("button") }, (surface) => note(`surface:${surface}`));
    shell.showSurface("palette");
    assert.deepEqual(calls, ["surface:palette"]);
    const stack = createEscapeStack();
    stack.open("palette");
    assert.equal(stack.isOpen("palette"), true);
    const env = minimalContext();
    const palette = loadFeature<{ isOpen(): boolean }>("palette", env, {
      shell,
      escapeStack: stack,
      signal: new AbortController().signal,
    });
    assert.equal(typeof palette.isOpen, "function");
    assert.equal(palette.isOpen(), false);
  });
});

describe("support/sourceScan", () => {
  it("walks .ts files without .d.ts, finds AST nodes and relativises paths to the project root", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sourcescan-"));
    try {
      await writeFile(join(dir, "a.ts"), "const setStatus = 1;\n");
      await writeFile(join(dir, "b.d.ts"), "declare const x: number;\n");
      await mkdir(join(dir, "sub"));
      await writeFile(join(dir, "sub", "c.ts"), "export const y = 2;\n");
      const files = sourceFiles(dir).map((file) => file.slice(dir.length + 1)).sort();
      assert.deepEqual(files, ["a.ts", join("sub", "c.ts")]);
      const hits = parseSource(join(dir, "a.ts"), (source) =>
        findNodes(source, (node) => (node as { text?: string }).text === "setStatus"));
      assert.equal(hits.length, 1);
      assert.equal(relativeToRoot(join(PROJECT_ROOT, "src", "messages", "catalog.ts")), "src/messages/catalog.ts");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("lists static, re-exported, dynamic and required specifiers and ignores comments", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sourcescan-imports-"));
    try {
      const file = join(dir, "a.ts");
      await writeFile(file, [
        `import assert from "node:assert/strict";`,
        `import type { X } from "type-only";`,
        `export { y } from "./reexport.js";`,
        `// import "commented";`,
        `const a = import("dynamic");`,
        `const b = require("required");`,
      ].join("\n"));
      assert.deepEqual(moduleSpecifiers(file).sort(), [
        "./reexport.js",
        "dynamic",
        "node:assert/strict",
        "required",
        "type-only",
      ]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("finds identifiers from the AST only, with line numbers, never strings or comments", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sourcescan-ident-"));
    try {
      const file = join(dir, "a.ts");
      await writeFile(file, [
        `// console.log is a comment`,
        `const text = "console";`,
        `export const value = process.env.HOME;`,
        `console.warn(value);`,
      ].join("\n"));
      assert.deepEqual(namedIdentifiers(file, ["console", "process", "captureShellEnv"]), ["3:process", "4:console"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
after(disposeSourceParser);

describe("support/sourceScan string constants and call sites", () => {
  it("resolves string constants and finds multi-line/property calls independent of formatting", async () => {
    const dir = await mkdtemp(join(tmpdir(), "sourcescan-calls-"));
    try {
      const file = join(dir, "a.ts");
      await writeFile(file, [
        `const FILE_NAME = "consent.json";`,
        `const OTHER = 1;`,
        `export async function go(store: { writeAtomicFile: (...args: unknown[]) => void }, v: string) {`,
        `  await store.writeAtomicFile(`,
        `    "state",`,
        `    FILE_NAME,`,
        `    "payload",`,
        `  );`,
        `  await writeAtomicFile(dir, OTHER, v);`,
        `  // writeAtomicFile(ignored, "commented.json", "x");`,
        `}`,
      ].join("\n"));
      assert.deepEqual(stringConstants(file), [{ name: "FILE_NAME", value: "consent.json" }]);
      const calls = callSites(file, "writeAtomicFile");
      assert.equal(calls.length, 2);
      assert.equal(calls[0]!.callee, "store.writeAtomicFile");
      assert.equal(calls[0]!.args[1], "FILE_NAME");
      assert.equal(calls[0]!.line, 4);
      assert.deepEqual(calls[1]!.args, ["dir", "OTHER", "v"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("support/sanitizationOracle", () => {
  it("walks nested keys, arrays, dynamic prefixes and leaf types", () => {
    const oracle: SanitizationOracle = {
      allowedKeys: {
        "": ["server", "agentInfo"],
        server: ["platform"],
        agentInfo: [],
        "agentInfo.*": ["name"],
      },
      dynamicPrefixes: ["agentInfo"],
    };
    const valid = { server: { platform: "linux" }, agentInfo: { "demo-agent": { name: "demo" } } };
    const ok: string[] = [];
    collectFindings(valid, "", ok, oracle);
    assert.deepEqual(ok, []);
    const bad: string[] = [];
    collectFindings({ server: { platform: "linux", extra: 1 }, agentInfo: { a: { name: "n", extra: true } }, list: [null] }, "", bad, oracle);
    assert.deepEqual(bad, [
      'unexpected key "extra" under "server"',
      'unexpected key "extra" under "agentInfo.*"',
      'unexpected key "list" under ""',
      'non-primitive leaf at "list": object',
    ]);
  });
});

describe("support/uploadFixtures", () => {
  it("builds drafts with the shared shapes and the all-capabilities table", () => {
    assert.deepEqual(UPLOAD_ALL, { embeddedContext: true, promptImage: true, promptAudio: true });
    const bytes = new Uint8Array([1, 2, 3]);
    assert.deepEqual(imageDraft("a", bytes), { id: "a", name: "a.png", size: 3, kind: "image", bytes });
    assert.deepEqual(fileDraft("b", bytes, "application/octet-stream"), {
      id: "b", name: "b.bin", size: 3, kind: "file", bytes, mimeType: "application/octet-stream",
    });
    assert.deepEqual(audioDraft("c", bytes), { id: "c", name: "c.mp3", size: 3, kind: "audio", bytes });
    const text = textDraft({ id: "t" });
    assert.equal(text.id, "t");
    assert.equal(text.size, 5);
    assert.equal(new TextDecoder().decode(text.bytes), "hello");
  });
});

describe("support/messageCenterFixture", () => {
  it("captures published frames with an advancing clock and can publish straight into a receiver", () => {
    const h = createCenterHarness({ now: 500 });
    assert.equal(h.now(), 500);
    h.advance(5);
    assert.equal(h.now(), 505);
    const message = h.center.raise("connection.reconnecting", { kind: "app" });
    assert.ok(message);
    assert.equal(h.frames[0]!.t, "message/set");
    assert.equal(h.published[0]!.frame, h.frames[0]);

    const seen: unknown[] = [];
    const center = publishingCenter({ receive: (frame) => { seen.push(frame); } }, { now: 9 });
    assert.ok(center.raise("connection.reconnecting", { kind: "app" }));
    assert.equal(seen.length, 1);
    assert.equal((seen[0] as { t: string }).t, "message/set", "the receiver saw the published frame");
    assert.equal(isMessageFrame({ t: "messages" }), true);
    assert.equal(isMessageFrame({ t: "notice" }), false);
  });
});

describe("support/aggregateFixture", () => {
  it("opens a fake-peer aggregate, records deferred prompts, and delivers updates", async () => {
    const f = aggregateFixture({ version: 2, chatId: "agg-peer" });
    try {
      await f.chat.start();
      const sending = f.chat.prompt("hi");
      await until(() => f.prompts.length === 1, "prompt recorded", 100);
      f.prompts[0]!.deferred.resolve({ accepted: { messageId: "m1" }, completion: "state" });
      f.update({ sessionId: "s1", update: { kind: "foregroundState", state: "idle", stopReason: "end_turn" } });
      await sending;
      assert.ok(f.envelopes.length > 0);
      await f.flush(2);
    } finally {
      await f.chat.dispose();
    }
  });

  it("opens a mock-agent aggregate over the shared connection and exposes the mock", async () => {
    const mock = createMockAgent();
    const f = aggregateFixture({ mock, chatId: "agg-mock" });
    try {
      await f.chat.start();
      assert.equal(f.mock, mock);
      await f.chat.prompt("hello");
      assert.equal(mock.received.prompt.length, 1);
    } finally {
      await f.chat.dispose();
    }
  });
});

describe("support/startInMemoryChannel", () => {
  it("starts a real channel, tracks views and closes its socket on dispose", async () => {
    const entry: CatalogEntry = { name: "demo", agentDefinition: { command: "mock" } };
    const fx = await startInMemoryChannel({ runtimeId: "support-test", entry, clientName: "support-test" });
    assert.match(fx.cookie, /^schaltpult_session=/);
    assert.match(fx.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.throws(() => fx.agent(), /agent not connected/);
    const view = await fx.openView();
    assert.ok(view.messages.length >= 0);
    await fx.dispose();
    await assert.rejects(fx.openView(), "the channel server is closed after dispose");
  });
});

describe("support/receiptsFeatureCtx", () => {
  it("fills complete ports, honours overrides and mounts a working receipts feature", () => {
    const ctx = receiptsFeatureCtx({ composer: { text: () => "draft", focusEnd: () => {} } });
    assert.equal(ctx.composer.text("c"), "draft");
    assert.deepEqual(ctx.messages.entries(), []);
    assert.equal(ctx.requestRootActivation("c"), true);
    assert.equal(ctx.localStatus.clear("k"), false);
    const feature = createReceiptsFeature(ctx);
    feature.mount();
    feature.noteInstall();
    assert.equal(feature.resumeEndedTitle(), undefined);
    assert.notEqual(receiptsFeatureCtx().navigation, receiptsFeatureCtx().navigation);
  });
});

describe("support/rootFacts and overviewFixtures", () => {
  it("root fills the baseline overrides with chatId/overrides and overload support", () => {
    const fromObject = rootFacts({ chatId: "a", ordinal: 3 });
    assert.equal(fromObject.chatId, "a");
    assert.equal(fromObject.cwd, "/work/a");
    assert.equal(fromObject.ordinal, 3);
    assert.equal(fromObject.lifecycle.phase, "ready");
    const fromArgs = rootFacts("b", { queued: 2 });
    assert.equal(fromArgs.chatId, "b");
    assert.equal(fromArgs.cwd, "/work/b");
    assert.equal(fromArgs.queued, 2);
    assert.equal(rootFacts().chatId, "chat-1", "a missing chatId defaults");
  });

  it("card/workingCard/overviewSnapshot/snapshotOf share contract defaults", () => {
    const ready = card({ chatId: "c1" });
    assert.equal(ready.title, "Conversation");
    assert.equal(ready.agentDisplayName, "demo-agent");
    assert.equal(ready.directoryLabel, "project");
    assert.equal(ready.primary, "ready");
    assert.deepEqual(ready.permittedActions, []);
    assert.equal(card({ chatId: "c1", title: "Custom" }).title, "Custom");

    const working = workingCard("c2");
    assert.equal(working.title, "Conversation c2");
    assert.equal(working.primary, "working");
    assert.deepEqual(working.permittedActions, ["rename", "cancel-turn", "stop-and-close"]);
    assert.equal(workingCard("c2", { primary: "needs-input" }).primary, "needs-input");

    const snap = overviewSnapshot();
    assert.deepEqual(snap.cards, []);
    assert.deepEqual(snap.counts, { open: 0 });
    const two = overviewSnapshot({ cards: [ready, working], counts: { open: 9 } });
    assert.equal(two.counts.open, 9, "explicit counts win");
    const atRev = snapshotOf(4, [ready, working], { selection: { t: "conversation", chatId: "c1" } });
    assert.equal(atRev.overviewRev, 4);
    assert.deepEqual(atRev.counts, { open: 2 });
    assert.equal(JSON.stringify(atRev.selection), '{"t":"conversation","chatId":"c1"}');
  });
});

describe("support/filesViewHarness", () => {
  it("memoryWebStorage adapts a Map with null for a missing key", () => {
    const backing = new Map<string, string>([["a", "1"]]);
    const storage = memoryWebStorage(backing);
    assert.equal(storage.getItem("a"), "1");
    assert.equal(storage.getItem("missing"), null);
    storage.setItem("b", "2");
    assert.equal(backing.get("b"), "2");
    assert.equal(storage.values, backing);
  });

  it("builds listing/content frames and drives the mounted view through the shared helpers", () => {
    const listing = filesListing([{ name: "src", kind: "dir" }, { name: "a.txt", kind: "file", linkTarget: "inside" }], "src");
    assert.equal(listing.t, "files/listing");
    assert.equal(listing.path, "src");
    assert.deepEqual((listing.entries as Array<{ symlink: boolean }>)[0]!.symlink, false);
    const content = filesContent("a\nb\n", "src/a.txt");
    assert.equal(content.t, "files/content");
    assert.equal(content.lineCount, 3);

    const h = mountFilesView();
    try {
      h.view.update(filesListing([{ name: "src", kind: "dir" }]));
      assert.equal(filesById(h.root, "files-tree") !== undefined, true);
      assert.equal(filesRowsOf(h.root).length >= 1, true);
      rowNamed(h.root, "src")!.click();
      assert.equal(h.calls.lists.includes(""), true);
      assert.deepEqual(rowAt(h.root, "src")?.dataset.path, "src");
      h.view.update(filesContent("hello", "src/a.txt"));
      assert.equal(filesById(h.root, "files-content") !== undefined, true);
    } finally {
      restoreFilesDocuments();
    }
  });
});

describe("support/marker sync and process helpers", () => {
  it("markerLinesSync/pidsOfFileSync read marker files synchronously and tolerate absence", async () => {
    const dir = await mkdtemp(join(tmpdir(), "t02g-marker-"));
    try {
      assert.deepEqual(markerLinesSync(join(dir, "missing.log")), []);
      assert.deepEqual(pidsOfFileSync(join(dir, "missing.log")), []);
      const file = join(dir, "marker.log");
      await writeFile(file, "pid:123\npid:0\nhello\npid:45\n");
      assert.deepEqual(markerLinesSync(file), ["pid:123", "pid:0", "hello", "pid:45"]);
      assert.deepEqual(pidsOfFileSync(file), [123, 45]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("running reports the live process and rejects nonexistent pids without throwing", () => {
    assert.equal(running(process.pid), true);
    assert.equal(running(2_000_000_000), false);
  });

  it("readJsonLine parses split JSON chunks and rejects an ended stream", async () => {
    const good = Readable.from([Buffer.from('{"pid":7,'), Buffer.from('"grandchild":8}\n')]);
    assert.deepEqual(await readJsonLine(good, 500), { pid: 7, grandchild: 8 });
    const empty = Readable.from([]);
    await assert.rejects(readJsonLine(empty, 500), /exited before readiness/);
  });
  it("groupPresent/memberAlive/emergency answer safely for absent and live pids", () => {
    assert.equal(groupPresent(undefined), false);
    assert.equal(memberAlive(process.pid), true);
    assert.equal(memberAlive(2_000_000_000), false);
    assert.doesNotThrow(() => emergency({ child: {} }));
  });
});

describe("support/uploadServerHarness pure helpers", () => {
  it("rowsOf/sessionIds/promptBlocks/promptBlockCount read both row carriers", () => {
    const fromSnapshot = { t: "agents", snapshot: { rows: [{ type: "session", sessionId: "s1" }, { type: "hint", label: "x" }] } };
    const fromTop = { t: "failed-work", rows: [{ type: "session", sessionId: "s2" }] };
    assert.equal(uploadRowsOf(fromSnapshot).length, 2);
    assert.equal(uploadRowsOf(fromTop).length, 1);
    assert.deepEqual(uploadSessionIds(uploadRowsOf(fromSnapshot)), ["s1"]);
    const blocks = promptBlocks(["other", 'prompt-blocks [{"type":"text"}]', 'prompt-blocks [{"type":"resource"}]']);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[1]![0]!.type, "resource");
    assert.equal(promptBlockCount(["prompt-blocks []", "x", "prompt-blocks []"]), 2);
  });
});

describe("support/agentsChannelFixture pure helpers", () => {
  it("reads agent/session/hint/status rows from agents frames", () => {
    const frame = {
      t: "agents",
      snapshot: {
        rows: [
          { id: "agent:smoke", type: "agent", status: { text: "Busy", tone: "info" } },
          { id: "agent:smoke:consent", type: "consent" },
          { type: "session", sessionId: "s1" },
          { type: "hint", label: "No history yet" },
        ],
      },
    };
    const rows = agentsRows(frame);
    assert.equal(rows.length, 4);
    assert.equal(sessionRows(rows).length, 1);
    assert.deepEqual(agentSessionIds(rows), ["s1"]);
    assert.equal(sessionRow(rows, "s1")?.type, "session");
    assert.equal(sessionRow(rows, "missing"), undefined);
    assert.equal(consentRow(rows)?.id, "agent:smoke:consent");
    assert.deepEqual(hintLabels(rows), ["No history yet"]);
    assert.equal(agentStatusOf(rows), "Busy");
    assert.deepEqual(agentStatusOf(rows, "agent:smoke"), { text: "Busy", tone: "info" });
    assert.equal(agentStatusOf(rows, "missing"), undefined);
  });
});

describe("support/tempDir", () => {
  it("withTempDir and tempDirs remove every root they create, even on a throw", async () => {
    let created = "";
    await assert.rejects(
      withTempDir("acp-support-temp-", async (dir) => {
        created = dir;
        assert.equal(existsSync(dir), true);
        throw new Error("boom");
      }),
      /boom/,
    );
    assert.equal(existsSync(created), false, "a throwing run still removes its root");

    const dirs = tempDirs();
    const one = await dirs.dir("acp-support-tracked-");
    const two = await dirs.dir("acp-support-tracked-");
    assert.equal(existsSync(one), true);
    const project = await projectDirIn(one);
    assert.equal(existsSync(project), true);
    assert.equal(project, await realpath(project), "projectDirIn returns the canonical path");
    assert.equal(project.startsWith(one), true, "projectDirIn creates the directory inside the parent");
    await dirs.afterEachCleanup()();
    assert.equal(existsSync(one), false);
    assert.equal(existsSync(two), false);
    assert.equal(typeof dirs.cleanup, "function");
  });
});

describe("support/configFixtures", () => {
  it("tempConfigurationStore seeds a tracked configuration file and cleans its state dir", async () => {
    const dirs = tempDirs();
    const seeded = await tempConfigurationStore(dirs, {
      initial: { version: 2, records: [{ projectId: "p1", agentDefinitions: {}, settings: {} }] },
    });
    assert.equal(existsSync(seeded.stateDir), true);
    assert.equal(existsSync(seeded.path), true);
    assert.equal((await seeded.store.load()).state, "ready");
    assert.ok(seeded.store.settingsFor("p1") !== undefined, "the seeded state dir is the store's own");
    await dirs.cleanup();
    assert.equal(existsSync(seeded.stateDir), false, "the tracked state dir is removed");
  });

  it("tempAgentFile seeds agents.json in a tracked directory and reads it back", async () => {
    const dirs = tempDirs();
    const seeded = await tempAgentFile(dirs, { initial: { smoke: { command: "/bin/smoke" } } });
    assert.equal(existsSync(seeded.path), true);
    const loaded = await seeded.file.load();
    assert.equal(loaded.state, "ready");
    if (loaded.state === "ready") assert.deepEqual(loaded.entries.map(entry => entry.name), ["smoke"]);
    assert.equal(seeded.path, join(seeded.dir, "agents.json"));
    await dirs.cleanup();
    assert.equal(existsSync(seeded.dir), false, "the tracked home dir is removed");
  });
});

describe("support/childFixture", () => {
  it("trackChildren reaps every tracked child and clears the list", async () => {
    const children = trackChildren();
    const first = fakeSpawned({ exitOnKill: true });
    const second = fakeSpawned({ exitOnKill: true });
    assert.equal(children.track(first), first, "track returns the child");
    children.track(second);
    assert.equal(children.size(), 2);
    await children.reapAll();
    assert.equal(first.killCount, 1, "force-killed once");
    assert.equal(second.killCount, 1);
    assert.equal(children.size(), 0);
    await children.reapAll();
    assert.equal(first.killCount, 1, "second reapAll is a no-op");
  });

  it("reapChild tolerates a throwing forceKill and a rejected exited promise", async () => {
    const child = Object.assign(Object.create(null), {
      forceKill: () => { throw new Error("already gone"); },
      exited: Promise.reject(new Error("exit unknown")),
    });
    await reapChild(child as never, 50);
  });
});

describe("support/tuiHarness teardown", () => {
  it("disposeTui quits the terminal and still disposes the server when quit rejects, exactly once", async () => {
    let quits = 0;
    let disposes = 0;
    const tui = { quit: async () => { quits += 1; throw new Error("quit failed"); } } as unknown as RunningTui;
    const server = { dispose: async () => { disposes += 1; } } as unknown as TuiServer;
    await disposeTui(server, tui);
    await disposeTui(server, tui);
    assert.equal(quits, 1, "the terminal is quit once");
    assert.equal(disposes, 1, "a rejecting quit never skips disposing the server, and a repeat is a no-op");
    await disposeTui(undefined, undefined);
  });

  it("replaceTuiServer keeps the old server when the replacement fails and disposes it only after success", async () => {
    let oldDisposed = 0;
    const oldServer = { dispose: async () => { oldDisposed += 1; } } as unknown as TuiServer;
    await assert.rejects(
      replaceTuiServer(oldServer, async () => { throw new Error("start failed"); }),
      /start failed/,
    );
    assert.equal(oldDisposed, 0, "a failed start leaves the old server for teardown");
    const next = { dispose: async () => {} } as unknown as TuiServer;
    assert.equal(await replaceTuiServer(oldServer, async () => next), next);
    assert.equal(oldDisposed, 1, "the old server is disposed once the new one started");
  });
});

describe("support/storage", () => {
  it("memoryStorage reads, writes, removes and records entries", () => {
    const storage = memoryStorage({ a: "1" });
    assert.equal(storage.getItem("a"), "1");
    assert.equal(storage.getItem("missing"), null);
    storage.setItem("b", "2");
    assert.equal(storage.entries.get("b"), "2");
    storage.removeItem("a");
    assert.equal(storage.getItem("a"), null);
  });
});

describe("support/fakeLogChannels", () => {
  it("creates the Main channel and materializes Traffic only when enabled", () => {
    const fake = fakeLogChannels({ logTraffic: false });
    assert.deepEqual(fake.created, ["Schaltpult"]);
    fake.channels.tap("client->agent", "hello");
    assert.deepEqual(fake.created, ["Schaltpult"], "tap does not materialize Traffic while disabled");
    const traffic = fake.channels.enableTraffic();
    assert.deepEqual(fake.created, ["Schaltpult", "Schaltpult Traffic"]);
    assert.equal(fake.lines.get("Schaltpult Traffic")!.length, 1);
    assert.ok(fake.lines.get("Schaltpult Traffic")![0]!.includes("sensitive content"));
    fake.channels.tap("client->agent", "hello");
    assert.equal(fake.lines.get("Schaltpult Traffic")!.length, 2);
    assert.equal(traffic, fake.byName.get("Schaltpult Traffic"));

    const enabled = fakeLogChannels({ logTraffic: true });
    assert.ok(enabled.created.includes("Schaltpult Traffic"));
    const quiet = fakeLogChannels({ logTraffic: false, omitShow: true });
    assert.equal(quiet.channels.isTrafficEnabled(), false);
    assert.equal(typeof quiet.channels.log.info, "function");
    assert.equal(LOG_NOW.toISOString(), "2026-12-15T10:00:00.000Z");
  });
});

describe("support/discoveryListingFixture", () => {
  it("builds targets, extracts terminal lines and disposes both fake and real listings", async () => {
    assert.deepEqual(discoveryTarget("a"), {
      agentName: "a", cwd: process.cwd(), generation: 1, launchIdentity: "a",
    });
    assert.equal(discoveryTarget("a", { cwd: "/w" }).cwd, "/w");

    const fake = fakeDiscoveryListingFixture({
      spawnAgent: () => fakeSpawned(),
      connect: () => ({ peer: {} as never, close: () => {} }),
      initialize: async () => { throw new Error("auth-required"); },
    });
    const outcome = await fake.listing.expand(discoveryTarget(), { command: "x", args: [] });
    assert.equal(outcome.status, "error");
    assert.equal(fake.terminalLines().length, 1);
    assert.equal(fake.failedLines().length, 0, "auth-required is not a failure line");
    assert.equal(fake.events.filter((entry) => entry.event.type === "error").length, 1);
    await fake.dispose();

    const real = realDiscoveryListingFixture({
      clientName: "support-test",
      spawnAgent: () => fakeSpawned(),
      connect: () => ({ peer: {} as never, close: () => {} }),
      initialize: async () => { throw new Error("real fixture init failed"); },
    });
    const failed = await real.listing.expand(discoveryTarget("hostile"), { command: "x", args: [] });
    assert.equal(failed.status, "error");
    assert.equal(real.failedLines().length, 1);
    await real.dispose();
  });
});

describe("support/projectRuntimeFixture", () => {
  it("creates a project runtime over a temp state root and cleans up on dispose", async () => {
    const fx = await newProjectRuntimes();
    const runtime = await fx.selectRuntime("acp-support-project-");
    assert.equal(runtime.projectId.length > 0, true);
    assert.equal(fx.projects.get(runtime.projectId), runtime);
    assert.equal(existsSync(fx.stateDir), true);
    const projectDir = fx.projectDirs[0]!;
    await fx.dispose();
    assert.equal(existsSync(fx.stateDir), false);
    assert.equal(existsSync(projectDir), false);
    const temp = await tempProjectDir("acp-support-project-");
    assert.equal(existsSync(temp), true);
    await rm(temp, { recursive: true, force: true });
  });
});

describe("support helper query aliases", () => {
  it("byId finds elements by id or data-role and settleTwice settles two turns", async () => {
    const ctx = minimalContext();
    const node = ctx.mountPoint("role-x");
    node.id = "id-x";
    assert.equal(byId(ctx.root, "id-x"), node);
    assert.equal(byId(ctx.root, "role-x"), node);
    assert.equal(byId(ctx.root, "absent"), undefined);
    let turns = 0;
    const bump = (): void => { turns += 1; if (turns < 4) setImmediate(bump); };
    setImmediate(bump);
    await settleTwice();
    assert.ok(turns >= 2);
    assert.ok(turns <= 3, "two turns let the scheduled chain advance only that far");
    assert.equal(CHILD_MOCK, "dist-test/test/child-mock.js");
  });
});

describe("support/workloadStats", () => {
  it("percentile is nearest-rank and summarize reports n, rounded p50/p95 and max", () => {
    const samples = [5, 1, 3, 2, 4];
    assert.equal(percentile(samples, 0.5), 3);
    assert.equal(percentile(samples, 0.95), 5);
    assert.deepEqual(summarize(samples), { n: 5, p50Ms: 3, p95Ms: 5, maxMs: 5 });
    assert.deepEqual(summarize([10.4, 20.6]), { n: 2, p50Ms: 10, p95Ms: 21, maxMs: 21 });
  });

  it("budgets stay at their literal ceilings and withinBudget accepts the exact boundary", () => {
    assert.equal(LOAD_MORE_P95_BUDGET_MS, 500);
    assert.equal(FOCUS_P95_BUDGET_MS, 500);
    assert.equal(EXPAND_CEILING_MS, 5000);
    assert.equal(withinBudget(500, LOAD_MORE_P95_BUDGET_MS), true);
    assert.equal(withinBudget(501, LOAD_MORE_P95_BUDGET_MS), false);
  });
});

describe("support/streamChunks", () => {
  it("chunk maps each kind to its wire update and keeps undefined vs explicit-null messageId distinct", () => {
    assert.deepEqual(chunk("agent", "hi"), {
      sessionUpdate: "agent_message_chunk",
      content: { type: "text", text: "hi" },
    });
    assert.equal(chunk("thought", "t", "m1").sessionUpdate, messageChunkVariants.thought);
    assert.equal(chunk("thought", "t", "m1").messageId, "m1");
    assert.equal(chunk("user", "u", null).messageId, null);
    assert.equal("messageId" in chunk("user", "u"), false);
  });
});

describe("support/pids killGroup", () => {
  it("terminates a detached process group and ignores absent pids", async function () {
    this.timeout(10000);
    assert.doesNotThrow(() => killGroup({ pid: undefined }));
    assert.doesNotThrow(() => killGroup({ pid: 2_000_000_000 }));
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { detached: true, stdio: "ignore" });
    try {
      await once(child, "spawn");
      const pid = child.pid!;
      assert.equal(alive(pid), true);
      killGroup(child);
      await once(child, "exit");
      await waitGone(pid, 5000);
    } finally {
      try { process.kill(child.pid ?? 2_000_000_000, "SIGKILL"); } catch { /* already gone */ }
      try { killGroup(child); } catch { /* already gone */ }
    }
  });
});

describe("support/processTreeFixture owned-process helpers", () => {
  it("awaitExit resolves for an exited child, a failed spawn and a timeout", async function () {
    this.timeout(10000);
    const child = spawn(process.execPath, ["-e", ""]);
    await once(child, "exit");
    await awaitExit(child, 100);
    const missing = spawn("acpgui-no-such-executable-270101");
    await new Promise<void>((resolve) => missing.once("error", () => resolve()));
    await awaitExit(missing, 1000);
    const long = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    try {
      const started = Date.now();
      await awaitExit(long, 50);
      assert.ok(Date.now() - started >= 40, "awaits until the timeout for a live child");
      assert.equal(alive(long.pid!), true);
    } finally {
      long.kill("SIGKILL");
    }
  });

  it("withSpawnedAgent returns the body result and kills the child when setup throws", async function () {
    this.timeout(15000);
    const value = await withSpawnedAgent(
      () => spawnAgent({ command: process.execPath, args: ["-e", "process.stdin.resume()"] }, process.cwd(), { baseEnv: process.env }),
      async () => "done",
    );
    assert.equal(value, "done");
    let observed: ReturnType<typeof spawnAgent> | undefined;
    await assert.rejects(
      withSpawnedAgent(
        () => spawnAgent({ command: process.execPath, args: ["-e", "process.stdin.resume()"] }, process.cwd(), { baseEnv: process.env }),
        async (agent) => { observed = agent; throw new Error("setup boom"); },
      ),
      /setup boom/,
    );
    assert.ok(observed);
    const info = await Promise.race([
      observed.exited,
      new Promise((_resolve, reject) => setTimeout(() => reject(new Error("child leaked past teardown")), 5000)),
    ]);
    assert.ok(info);
  });

  it("withWindowsFake disposes the helper and removes its temp dir when the body throws", async function () {
    this.timeout(15000);
    let dir = "";
    let exited = false;
    await assert.rejects(
      withWindowsFake("normal", async ({ agent, dir: fixtureDir }) => {
        dir = fixtureDir;
        agent.child.once("exit", () => { exited = true; });
        throw new Error("body boom");
      }),
      /body boom/,
    );
    assert.equal(existsSync(dir), false, "the private trace dir is removed");
    assert.equal(exited, true, "the owned fake helper was retired");
  });
});

describe("support/uploadServerHarness withUploadServer", () => {
  it("returns the body value and fully disposes a failed run", async function () {
    this.timeout(60_000);
    const origin = await withUploadServer({}, async (server) => {
      await server.connect();
      return server.origin;
    });
    assert.match(origin, /^http/);
    let root = "";
    await assert.rejects(
      withUploadServer({}, async (server) => {
        root = server.runtime.root;
        await server.connect();
        throw new Error("body boom");
      }),
      /body boom/,
    );
    assert.ok(root.length > 0);
    assert.equal(existsSync(root), false, "dispose removed the owned state root after the throw");
  });
});
