// 40-15-03 (AM-10, T-40-31): diagnostic retention and privacy edges. The
// ring is bounded exactly at its limits, drop-oldest is explicit, reads are
// non-mutating, hostile framing is escaped, and neither argv nor env values
// ever reach a projection — while the authorized consent preview is untouched.
import assert from "node:assert/strict";
import { createDiagnostics, sanitizeDiagnosticText, type DiagnosticInput } from "../src/server/diagnostics.js";
import { createStandalonePorts } from "../src/server/standalonePorts.js";
import { noopLog, createLevelledLog } from "../src/util/log.js";

const text = (value: string, chatId?: string): DiagnosticInput => ({ kind: "stderr", text: value, ...(chatId ? { chatId } : {}) });

describe("diagnostics ring retention (40-15)", () => {

  it("keeps exactly the project and chat limits, dropping oldest with explicit counts", () => {
    const diagnostics = createDiagnostics({ projectLimit: 3, chatLimit: 2 });
    for (let i = 0; i < 4; i++) diagnostics.record("p", text(`shared ${i}`));
    const project = diagnostics.read("p");
    assert.deepEqual(project?.entries.map(e => e.kind === "stderr" ? e.text : ""), ["shared 1", "shared 2", "shared 3"]);
    assert.equal(project?.truncated.project, 1);
    // A project-only read never attributes project drops to a chat.
    assert.equal(project?.truncated.chat, 0);
    assert.equal(project?.limits.project, 3);
    assert.equal(project?.limits.chat, 2);

    for (let i = 0; i < 3; i++) diagnostics.record("p", text(`chat ${i}`, "c1"));
    const chat = diagnostics.read("p", "c1");
    assert.deepEqual(chat?.entries.map(e => e.kind === "stderr" ? e.text : ""), ["chat 1", "chat 2"]);
    assert.equal(chat?.truncated.chat, 1);
  });

  it("the ±1 boundary is exact", () => {
    const diagnostics = createDiagnostics({ projectLimit: 2, chatLimit: 1 });
    diagnostics.record("p", text("a", "c"));
    assert.equal(diagnostics.read("p", "c")?.truncated.chat, 0);
    diagnostics.record("p", text("b", "c"));
    assert.equal(diagnostics.read("p", "c")?.entries.length, 1);
    assert.equal(diagnostics.read("p", "c")?.truncated.chat, 1);
    assert.equal(diagnostics.read("p")?.truncated.project, 0);
    diagnostics.record("p", text("c", "c"));
    assert.equal(diagnostics.read("p")?.truncated.project, 1);
  });

  it("repeated reads never mutate stored records", () => {
    const diagnostics = createDiagnostics();
    diagnostics.record("p", { kind: "launch", executable: "/bin/agent", argCount: 2, cwd: "/tmp/p", chatId: "c" });
    const first = diagnostics.read("p", "c");
    assert.ok(first);
    const entry = first.entries[0];
    assert.ok(entry && entry.kind === "launch");
    entry.executable = "tampered";
    (first.entries as unknown[]).length = 0;
    const second = diagnostics.read("p", "c");
    assert.equal(second?.entries.length, 1);
    const again = second?.entries[0];
    assert.ok(again && again.kind === "launch");
    assert.equal(again.executable, "/bin/agent");
    assert.equal(first.entries.length, 0);
  });

  it("unknown projects expose no data at all", () => {
    const diagnostics = createDiagnostics();
    diagnostics.record("p", text("only p"));
    assert.equal(diagnostics.read("other"), undefined);
    assert.equal(diagnostics.read("other", "c"), undefined);
  });
});

describe("diagnostic text safety (T-40-31)", () => {
  it("escapes newline injection so a hostile line cannot forge records", () => {
    const diagnostics = createDiagnostics();
    diagnostics.record("p", text("first line\nsecond line\r\nthird"));
    const entry = diagnostics.read("p")?.entries[0];
    assert.ok(entry && entry.kind === "stderr");
    assert.equal(entry.text, "first line\\nsecond line\\nthird");
  });

  it("replaces control bytes and bounds text with an explicit truncation fact", () => {
    const diagnostics = createDiagnostics({ textLimit: 10 });
    diagnostics.record("p", text("abcdef\bghijklmnop"));
    const entry = diagnostics.read("p")?.entries[0];
    assert.ok(entry && entry.kind === "stderr");
    assert.equal(entry.text, "abcdef\uFFFDghi…[7 chars omitted]");
    assert.equal(sanitizeDiagnosticText("x\u0000y", 10), "x\uFFFDy");
  });

  it("preserves valid multibyte text untouched", () => {
    const diagnostics = createDiagnostics();
    diagnostics.record("p", text("café 🎉 ¹²³"));
    const entry = diagnostics.read("p")?.entries[0];
    assert.ok(entry && entry.kind === "stderr");
    assert.equal(entry.text, "café 🎉 ¹²³");
  });
});

describe("launch privacy sentinels (T-40-31)", () => {
  it("argv/env credential values never appear in diagnostics; the launch fact keeps only executable/argCount/cwd", async () => {
    const ARGV_SECRET = "ARGV_SECRET_40_15_UNIT";
    const ENV_SECRET = "ENV_SECRET_40_15_UNIT";
    const ports = createStandalonePorts({ log: noopLog, clientVersion: "0.0.0-test" });
    const deps = ports.createHostDeps("privacy", "project-privacy", "chat-privacy");
    const spawned = deps.spawnAgent({
      command: process.execPath,
      args: ["test/support/diagnosticsAgent.ts", ARGV_SECRET],
      env: { DIAG_SECRET: ENV_SECRET },
    }, process.cwd());
    try {
      // Wait for the agent to echo its credential to stderr.
      let entries = ports.diagnostics.read("project-privacy", "chat-privacy")?.entries ?? [];
      for (let i = 0; i < 50 && !entries.some(entry => entry.kind === "stderr" && entry.text.startsWith("credential=")); i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        entries = ports.diagnostics.read("project-privacy", "chat-privacy")?.entries ?? [];
      }
      const launch = entries.find(entry => entry.kind === "launch");
      assert.ok(launch && launch.kind === "launch");
      assert.equal(launch.executable, process.execPath);
      assert.equal(launch.argCount, 2);
      assert.equal(launch.cwd, process.cwd());
      const serialized = JSON.stringify(entries);
      assert.equal(serialized.includes(ARGV_SECRET), false, "argv value leaked");
      assert.equal(serialized.includes(ENV_SECRET), false, "env value leaked");
      // The authorized exact-consent preview is a different surface: it still
      // shows argv. Diagnostics add no second copy of it.
      assert.equal(JSON.stringify(entries).includes("--secret"), false);
    } finally {
      try { spawned.forceKill(); } catch { /* retired */ }
    }
  });
});

describe("diagnostics ring independence from the levelled log", () => {
  it("records launch and stderr entries even when the server log level is error", async () => {
    const lines: string[] = [];
    const log = createLevelledLog({ write: line => lines.push(line), level: "error", now: () => new Date() });
    const ports = createStandalonePorts({ log, clientVersion: "0.0.0-test" });
    const deps = ports.createHostDeps("level", "project-level", "chat-level");
    const spawned = deps.spawnAgent({
      command: process.execPath,
      args: ["test/support/diagnosticsAgent.ts"],
    }, process.cwd());
    try {
      let entries = ports.diagnostics.read("project-level", "chat-level")?.entries ?? [];
      for (let i = 0; i < 50 && !entries.some(entry => entry.kind === "stderr"); i++) {
        await new Promise(resolve => setTimeout(resolve, 20));
        entries = ports.diagnostics.read("project-level", "chat-level")?.entries ?? [];
      }
      assert.ok(entries.some(entry => entry.kind === "launch"), "the launch entry is recorded at log level error");
      assert.ok(entries.some(entry => entry.kind === "stderr"), "the stderr entry is recorded at log level error");
      assert.equal(lines.some(line => line.includes("standalone ports: spawned agent")), false, "info log is suppressed at error");
      assert.equal(lines.every(line => line.includes("[error]")), true, `only error lines are written: ${JSON.stringify(lines)}`);
    } finally {
      try { spawned.forceKill(); } catch { /* retired */ }
    }
  });
});
