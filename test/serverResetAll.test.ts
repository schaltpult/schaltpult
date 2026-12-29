// Reset-all (web app server side): the named-file list, deletion rules, the write
// latch at the single file-write choke point, the single-flight controller and the
// wire intent through a real in-process server.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { globSync } from "node:fs";
import {
  CONFIG_DIR_RESET_FILES,
  STATE_DIR_KEPT_FILES,
  STATE_DIR_RESET_FILES,
  clearWriteLatchesForTest,
  drainStartedWrites,
  latchWritesUnder,
  writeAtomicFile,
} from "../src/server/agentDefinitionStoreSupport.js";
import { createFileSurface, createServerReset, resetTargets, tempNamePattern } from "../src/server/resetAll.js";
import { runReset, RESET_PHRASE } from "../src/application/resetAll.js";
import { validateAppResetIntent } from "../src/wire/intentValidator.js";
import { RUNTIME_TAG_HEADER } from "../src/wire/resetPhrase.js";
import { startStandalone } from "../src/server/server.js";
import { redeemCookie } from "./support/httpServer.js";
import { connectClient } from "./support/wsClient.js";
import { LOCAL_SERVER_FILE } from "../src/util/localServer.js";
import { noopLog } from "../src/util/log.js";
import { callSites, stringConstants } from "./support/sourceScan.js";

async function tempRoot(): Promise<string> {
  return mkdtemp(join(tmpdir(), "acp-reset-"));
}

describe("reset-all file list", () => {
  it("every static writeAtomicFile target under src/server is in the exported lists; dynamic targets are only the config and credential paths", () => {
    const known = new Set<string>([...STATE_DIR_RESET_FILES, ...STATE_DIR_KEPT_FILES, ...CONFIG_DIR_RESET_FILES]);
    const targets: Array<{ file: string; line: number; name: string }> = [];
    const dynamic: Array<{ file: string; line: number; expression: string }> = [];
    for (const file of globSync("src/server/**/*.ts")) {
      const constants = new Map<string, string>(stringConstants(file).map((c) => [c.name, c.value]));
      constants.set("LOCAL_SERVER_FILE", LOCAL_SERVER_FILE); // imported, not declared here
      for (const call of callSites(file, "writeAtomicFile")) {
        const arg = call.args[1]?.trim() ?? "";
        const literal = /^(["'])(.*)\1$/.exec(arg);
        const name = literal?.[2] ?? constants.get(arg);
        if (name === undefined) dynamic.push({ file, line: call.line, expression: arg });
        else targets.push({ file, line: call.line, name });
      }
    }
    assert.ok(targets.length >= 8, `found ${targets.length} static writeAtomicFile call sites`);
    for (const { file, line, name } of targets) {
      assert.ok(known.has(name), `${file}:${line}: ${name} is not in the reset lists`);
    }
    assert.deepEqual(
      dynamic.map((entry) => `${entry.file}: ${entry.expression}`).sort(),
      [
        "src/server/authFile.ts: basename(path)",
        "src/server/config.ts: fileName",
      ],
      "only the credential file and the configured agents file have dynamic write targets",
    );
    const historyConstants = stringConstants("src/server/historyDocuments.ts").filter((c) => c.name.endsWith("_FILE"));
    assert.ok(historyConstants.length >= 6, `found ${historyConstants.length} history document files`);
    for (const { name, value } of historyConstants) {
      assert.ok(known.has(value), `history document ${value} (${name}) missing from the reset list`);
    }
    assert.ok(STATE_DIR_KEPT_FILES.includes("projects.json") && !STATE_DIR_RESET_FILES.includes("projects.json"));
  });
});

describe("reset-all file surface", () => {
  it("deletes named files and their temp leftovers only; keeps projects.json and unrelated files; unlinks symlinks", async () => {
    const root = await tempRoot();
    try {
      const config = join(root, "cfg");
      const state = join(root, "state");
      await mkdir(config); await mkdir(state);
      for (const name of STATE_DIR_RESET_FILES) await writeFile(join(state, name), "{}");
      await writeFile(join(state, "projects.json"), "{}");
      await writeFile(join(state, "notes.txt"), "mine");
      await writeFile(join(state, ".history.json.123.abcdef.tmp"), "x");
      await writeFile(join(state, ".projects.json.123.abcdef.tmp"), "x");
      await writeFile(join(config, "custom.json"), "{}");
      await writeFile(join(config, "settings.json"), "{}");
      await writeFile(join(config, "other.json"), "{}");
      await writeFile(join(root, "target.json"), "keep me");
      await symlink(join(root, "target.json"), join(state, "consent.json").replace("consent", "consent-link"));
      await rm(join(state, "consent.json"));
      await symlink(join(root, "target.json"), join(state, "consent.json"));
      const failures: string[] = [];
      const outcome = await runReset({
        latch() {}, drain() {}, quiesce() {}, report() {}, restart() {},
        surfaces: [createFileSurface(resetTargets(join(config, "custom.json"), state), noopLog)],
      });
      failures.push(...outcome.failures.map((f) => f.item));
      assert.deepEqual(failures, []);
      assert.deepEqual((await readdir(state)).sort(), [".projects.json.123.abcdef.tmp", "consent-link.json", "notes.txt", "projects.json"].sort());
      assert.deepEqual((await readdir(config)).sort(), ["other.json"]);
      assert.equal(await readFile(join(root, "target.json"), "utf8"), "keep me", "symlink target kept");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("ENOENT counts as success; an unusable state dir fails the state files but still deletes config files", async () => {
    const root = await tempRoot();
    try {
      await writeFile(join(root, "agents.json"), "{}");
      const outcome = await runReset({
        latch() {}, drain() {}, quiesce() {}, report() {}, restart() {},
        surfaces: [createFileSurface(resetTargets(join(root, "agents.json"), { kind: "error", detail: "bad dir", diagnostics: [] }), noopLog)],
      });
      assert.equal(existsSync(join(root, "agents.json")), false);
      assert.equal(outcome.failures.length, STATE_DIR_RESET_FILES.length);
      assert.ok(outcome.failures[0].reason.includes("bad dir"));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("temp pattern matches only .<name>.<pid>.<hex>.tmp", () => {
    const pattern = tempNamePattern("history.json");
    assert.ok(pattern.test(".history.json.42.0a1b2c.tmp"));
    assert.ok(!pattern.test("history.json.42.0a1b2c.tmp"));
    assert.ok(!pattern.test(".historyXjson.42.0a1b2c.tmp"));
    assert.ok(!pattern.test(".history.json.tmp"));
  });
});

describe("reset-all write latch", () => {
  afterEach(() => clearWriteLatchesForTest());

  it("drops later writes into a latched directory, drains writes that already started, leaves other dirs alone", async () => {
    const root = await tempRoot();
    try {
      const a = join(root, "a"); const b = join(root, "b");
      const started = writeAtomicFile(a, "x.json", "1");
      latchWritesUnder([a]);
      await writeAtomicFile(a, "late.json", "2");
      await writeAtomicFile(b, "y.json", "3");
      await drainStartedWrites();
      await started;
      assert.ok(existsSync(join(a, "x.json")), "write started before the latch is durable after drain");
      assert.ok(!existsSync(join(a, "late.json")));
      assert.ok(existsSync(join(b, "y.json")));
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("reset-all controller", () => {
  function controller(order: string[], over: { restart?: () => Promise<void> } = {}) {
    const stopped: string[] = [];
    const reset = createServerReset({
      targets: { files: [] },
      latch: () => { order.push("latch"); },
      drain: async () => { order.push("drain"); },
      quiesce: async () => { order.push("quiesce"); },
      broadcast: async () => { order.push("broadcast"); },
      restart: over.restart ?? (async () => { order.push("restart"); }),
      stop: (reason) => { stopped.push(reason); },
      log: noopLog,
    });
    return { reset, stopped };
  }

  it("a wrong phrase is refused with no step run", async () => {
    const order: string[] = [];
    const { reset } = controller(order);
    for (const bad of ["", "Yes, I want to reset", "yes, I want  to reset", `${RESET_PHRASE} `, 5, undefined]) {
      assert.deepEqual(reset.start(bad, undefined), { accepted: false, reason: "phrase mismatch" });
    }
    assert.deepEqual(order, []);
    assert.equal(reset.active(), false);
  });

  it("runs latch, drain, quiesce, broadcast, restart in order; a second reset is refused", async () => {
    const order: string[] = [];
    const { reset } = controller(order);
    assert.deepEqual(reset.start(RESET_PHRASE, undefined), { accepted: true });
    assert.equal(reset.active(), true);
    assert.deepEqual(reset.start(RESET_PHRASE, undefined), { accepted: false, reason: "reset in progress" });
    await reset.done();
    assert.deepEqual(order, ["latch", "drain", "quiesce", "broadcast", "restart"]);
  });

  it("a failed restart stops the process", async () => {
    const { reset, stopped } = controller([], { restart: async () => { throw new Error("port taken"); } });
    reset.start(RESET_PHRASE, undefined);
    await reset.done();
    assert.deepEqual(stopped, ["port taken"]);
  });
});

describe("app/reset-all intent validation", () => {
  it("accepts only {command, phrase:string}", () => {
    assert.equal(validateAppResetIntent({ command: "app/reset-all", phrase: "x" }).accepted, true);
    for (const bad of [null, [], { command: "app/reset-all" }, { command: "app/reset-all", phrase: 1 }, { command: "app/reset-all", phrase: "x", extra: 1 }, { command: "other", phrase: "x" }]) {
      assert.equal(validateAppResetIntent(bad).accepted, false);
    }
  });
});

describe("app/reset-all through a real server", () => {
  afterEach(() => clearWriteLatchesForTest());

  it("refuses a wrong phrase without mutation; a right phrase deletes the files, broadcasts reset-done, keeps projects.json, never writes back", async () => {
    const root = await tempRoot();
    const config = join(root, "cfg");
    const state = join(root, "state");
    await mkdir(config); await mkdir(state);
    const restarts: string[] = [];
    let runtime: Awaited<ReturnType<typeof startStandalone>> | undefined;
    const clients: Array<{ ws: { terminate(): void } }> = [];
    try {
      await writeFile(join(config, "agents.json"), '{"mine":{"command":"x"}}');
      await writeFile(join(state, "history.json"), "{}");
      await writeFile(join(state, "projects.json"), '{"version":1,"projects":[]}');
      await writeFile(join(state, "notes.txt"), "keep");
      runtime = await startStandalone({
        port: 0, config: { kind: "path", path: join(config, "agents.json") }, stateDir: state,
        resetHooks: { restart: async () => { restarts.push("restart"); }, stop: () => {} },
      });
      const origin = new URL(runtime.url).origin;
      const cookie = await redeemCookie(Number(new URL(origin).port), new URL(runtime.url).hash.slice(1));
      const first = await connectClient(origin, cookie);
      const second = await connectClient(origin, cookie);
      clients.push(first, second);

      first.send({ command: "app/reset-all", phrase: "Yes, I want to reset" });
      const refused = await first.waitFor((f) => f.t === "app/reset-refused", "refusal");
      assert.equal(refused.reason, "phrase mismatch");
      assert.ok(existsSync(join(config, "agents.json")) && existsSync(join(state, "history.json")));
      assert.deepEqual(restarts, []);

      first.send({ command: "app/reset-all", phrase: RESET_PHRASE });
      const done = await first.waitFor((f) => f.t === "app/reset-done", "reset-done");
      const doneOther = await second.waitFor((f) => f.t === "app/reset-done", "reset-done (other tab)");
      assert.equal(done.initiator, true);
      assert.equal(doneOther.initiator, false);
      assert.equal(done.ok, true);
      // The dying process names itself, and its HTTP answers carry the same tag.
      assert.equal(typeof done.runtime, "string");
      assert.equal((await fetch(`${origin}/`)).headers.get(RUNTIME_TAG_HEADER), done.runtime);
      await runtime.server.reset.done();
      assert.deepEqual(restarts, ["restart"]);
      assert.ok(!existsSync(join(config, "agents.json")));
      assert.ok(!existsSync(join(state, "history.json")));
      assert.ok(existsSync(join(state, "projects.json")) && existsSync(join(state, "notes.txt")));

      // A later flush (the old shutdown path) must not write old state back.
      await runtime.server.historyDocuments.flush();
      await runtime.server.messageDismissals.flush();
      assert.ok(!existsSync(join(state, "history.json")));

      // Quiesce: every other intent is refused with the same reason.
      // The app sends frames on its own (acks); answering them with a refusal would
      // land in a tab's reset dialog, so they are dropped silently. Only a reset
      // request is answered: the frames of one socket are handled in order.
      second.send({ command: "chat/send", chatId: "x", text: "hi" });
      second.send({ command: "app/reset-all", phrase: RESET_PHRASE });
      const refusedBusy = await second.waitFor((f) => f.t === "app/reset-refused", "busy refusal");
      assert.equal(refusedBusy.reason, "reset in progress");
      assert.equal(second.frames.filter((f) => f.t === "app/reset-refused").length, 1, "the non-reset frame got no refusal");
      first.send({ command: "app/reset-all", phrase: RESET_PHRASE });
      await first.waitFor((f) => f.t === "app/reset-refused" && f.reason === "reset in progress", "second reset refused");
    } finally {
      for (const client of clients) client.ws.terminate();
      await runtime?.dispose().catch(() => {});
      await rm(root, { recursive: true, force: true });
    }
  });
});
