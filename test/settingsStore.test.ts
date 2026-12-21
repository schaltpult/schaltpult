// 44-01 (SET-01, SET-04): the versioned global settings document. Every config
// root is a temp directory — never the developer's home. The store must land in
// the config directory (beside agents.json), never in the application state dir.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { createSettingsStore, settingsPathFor } from "../src/server/settingsStore.js";
import { resolveEffectiveSettings, settingsEntryRevision } from "../src/server/settings.js";
import { createRecordingLog } from "./support/recordingLog.js";

async function configDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "acp-settings-config-"));
}

describe("global settings document placement", () => {
  it("derives settings.json beside the configured agents.json (F1, not the state dir)", () => {
    assert.equal(
      settingsPathFor(join("/home", "user", ".config", "schaltpult", "agents.json")),
      join("/home", "user", ".config", "schaltpult", "settings.json"),
    );
    assert.equal(
      settingsPathFor(join("/opt", "tenant", "acp", "agents.json")),
      join("/opt", "tenant", "acp", "settings.json"),
    );
  });

  it("resolves a relative config path to an absolute settings location", () => {
    assert.equal(isAbsolute(settingsPathFor("agents.json")), true);
  });

  it("logs load diagnostics once and only once", async () => {
    const config = await configDir();
    await writeFile(
      join(config, "settings.json"),
      JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: "soon" } }, null, 2),
      "utf8",
    );
    const recorded = createRecordingLog();
    const store = createSettingsStore({ configDir: config, log: recorded.log });
    await store.load();
    await store.load();
    const diagnostics = recorded.entries.filter(entry => entry.line.includes("inactivityWarningSeconds"));
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.level, "warn");
  });

  it("writes the versioned document into the config dir and nothing into the state dir", async () => {
    const root = await mkdtemp(join(tmpdir(), "acp-settings-roots-"));
    const config = join(root, "config");
    const state = join(root, "state");
    await mkdir(state, { recursive: true });
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const saved = await store.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: null });
    assert.equal(saved.ok, true);
    const file = JSON.parse(await readFile(join(config, "settings.json"), "utf8"));
    assert.deepEqual(file, { version: 1, settings: { autoApprovePermissions: "allowAll" } });
    await assert.rejects(readFile(join(state, "settings.json"), "utf8"), { code: "ENOENT" });
    assert.deepEqual(store.current(), { autoApprovePermissions: "allowAll" });
  });

  it("loads a missing file as an empty ready document without creating it", async () => {
    const config = await configDir();
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const snapshot = await store.load();
    assert.equal(snapshot.state, "ready");
    if (snapshot.state !== "ready") return;
    assert.deepEqual(snapshot.settings, {});
    assert.deepEqual(snapshot.diagnostics, []);
    await assert.rejects(stat(join(config, "settings.json")), { code: "ENOENT" });
  });
});

describe("global settings document states", () => {
  it("reports malformed JSON as an error state and never writes from it", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    await writeFile(path, "{ not json", "utf8");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const snapshot = await store.load();
    assert.equal(snapshot.state, "error");
    if (snapshot.state === "error") assert.equal(snapshot.error.kind, "malformed");
    const rejected = await store.save({ key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "config-error");
    assert.equal(await readFile(path, "utf8"), "{ not json");
  });

  it("reports an unsupported version as an error state", async () => {
    const config = await configDir();
    await writeFile(join(config, "settings.json"), JSON.stringify({ version: 2, settings: {} }), "utf8");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const snapshot = await store.load();
    assert.equal(snapshot.state, "error");
    if (snapshot.state === "error") assert.equal(snapshot.error.kind, "unsupported-version");
  });

  it("reports a non-object settings section as malformed", async () => {
    const config = await configDir();
    await writeFile(join(config, "settings.json"), JSON.stringify({ version: 1, settings: [] }), "utf8");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const snapshot = await store.load();
    assert.equal(snapshot.state, "error");
    if (snapshot.state === "error") assert.equal(snapshot.error.kind, "malformed");
  });
});

describe("global settings per-key compare-and-commit", () => {
  it("creates, updates and removes one key under content-hash revisions", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const created = await store.save({ key: "inactivityWarningSeconds", value: 0, expectedRevision: null });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.created, true);
    assert.equal(created.entryRevision, settingsEntryRevision("inactivityWarningSeconds", 0));
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).settings, { inactivityWarningSeconds: 0 });

    const updated = await store.save({ key: "inactivityWarningSeconds", value: 120, expectedRevision: created.entryRevision });
    assert.equal(updated.ok, true);
    if (!updated.ok) return;
    assert.equal(updated.created, false);

    const removed = await store.remove({ key: "inactivityWarningSeconds", expectedRevision: updated.entryRevision });
    assert.equal(removed.ok, true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).settings, {});
  });

  it("a stale save changes nothing and returns the current value and revision", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    await store.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    const before = await readFile(path, "utf8");
    const rejected = await store.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: "not-the-current-revision" });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "stale");
    assert.equal(rejected.current, "ask");
    assert.equal(rejected.entryRevision, settingsEntryRevision("autoApprovePermissions", "ask"));
    assert.equal(typeof rejected.revision, "string");
    assert.equal(await readFile(path, "utf8"), before);
  });

  it("expectedRevision null on an existing key refuses and writes nothing", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    await store.save({ key: "inactivityWarningSeconds", value: 300, expectedRevision: null });
    const before = await readFile(path, "utf8");
    const rejected = await store.save({ key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "stale");
    assert.equal(await readFile(path, "utf8"), before);
  });

  it("a stale remove deletes nothing; an absent key is not-found", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    await store.save({ key: "inactivityWarningSeconds", value: 0, expectedRevision: null });
    const before = await readFile(path, "utf8");
    const stale = await store.remove({ key: "inactivityWarningSeconds", expectedRevision: "wrong" });
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.reason, "stale");
    assert.equal(await readFile(path, "utf8"), before);
    const absent = await store.remove({ key: "autoApprovePermissions", expectedRevision: null });
    assert.equal(absent.ok, false);
    if (!absent.ok) assert.equal(absent.reason, "not-found");
  });

  it("rejects an invalid value before persistence", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const rejected = await store.save({ key: "inactivityWarningSeconds", value: "soon", expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "invalid");
    assert.match(rejected.diagnostic ?? "", /inactivityWarningSeconds/);
    await assert.rejects(stat(path), { code: "ENOENT" });
  });

  it("saves, loads and removes logLevel as a global key", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const created = await store.save({ key: "logLevel", value: "debug", expectedRevision: null });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    assert.equal(created.entryRevision, settingsEntryRevision("logLevel", "debug"));
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).settings, { logLevel: "debug" });

    const reopened = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const snapshot = await reopened.load();
    assert.equal(snapshot.state, "ready");
    if (snapshot.state === "ready") assert.deepEqual(snapshot.settings, { logLevel: "debug" });
    assert.deepEqual(reopened.current(), { logLevel: "debug" });

    const removed = await store.remove({ key: "logLevel", expectedRevision: created.entryRevision });
    assert.equal(removed.ok, true);
    assert.deepEqual(JSON.parse(await readFile(path, "utf8")).settings, {});
    assert.deepEqual(store.current(), {});
  });

  it("rejects an invalid logLevel with a diagnostic before persistence", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    for (const value of ["verbose", "INFO", 1, null]) {
      const rejected = await store.save({ key: "logLevel", value, expectedRevision: null });
      assert.equal(rejected.ok, false, `logLevel ${JSON.stringify(value)} must be refused`);
      if (rejected.ok) continue;
      assert.equal(rejected.reason, "invalid");
      assert.match(rejected.diagnostic ?? "", /logLevel must be one of/);
    }
    await assert.rejects(stat(path), { code: "ENOENT" });
  });
});

describe("global settings raw preservation", () => {
  it("preserves an unknown key verbatim across a known-key save and diagnoses it", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    await writeFile(path, JSON.stringify({ version: 1, settings: { autoApprovePermissions: "ask", future: { policy: ["a", 1] } } }), "utf8");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const snapshot = await store.load();
    assert.equal(snapshot.state, "ready");
    if (snapshot.state === "ready") {
      assert.equal(snapshot.diagnostics.some(line => line.includes("future")), true);
    }
    const saved = await store.save({ key: "inactivityWarningSeconds", value: 120, expectedRevision: null });
    assert.equal(saved.ok, true);
    const after = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(after.settings.future, { policy: ["a", 1] });
    assert.equal(after.settings.autoApprovePermissions, "ask");
    assert.equal(after.settings.inactivityWarningSeconds, 120);
  });

  it("preserves a wrong-typed known value verbatim and diagnoses it", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    await writeFile(path, JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: "soon" } }), "utf8");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    const snapshot = await store.load();
    assert.equal(snapshot.state, "ready");
    if (snapshot.state === "ready") {
      assert.equal(snapshot.diagnostics.some(line => line.includes("inactivityWarningSeconds")), true);
    }
    const saved = await store.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: null });
    assert.equal(saved.ok, true);
    const after = JSON.parse(await readFile(path, "utf8"));
    assert.equal(after.settings.inactivityWarningSeconds, "soon");
  });

  it("re-reads the file inside the mutation FIFO so a hand edit survives a save", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    await store.load();
    await writeFile(path, JSON.stringify({ version: 1, settings: { hand: true } }), "utf8");
    const saved = await store.save({ key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(saved.ok, true);
    const after = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(after.settings, { hand: true, autoApprovePermissions: "ask" });
  });


  it("logs unknown keys and an invalid logLevel at warn level on load", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    await writeFile(path, JSON.stringify({ version: 1, settings: { future: true, logLevel: "verbose" } }), "utf8");
    const recorded = createRecordingLog();
    const store = createSettingsStore({ configDir: config, log: recorded.log });
    const snapshot = await store.load();
    assert.equal(snapshot.state, "ready");
    if (snapshot.state === "ready") {
      assert.equal(snapshot.settings.logLevel, "verbose", "the invalid value is preserved verbatim");
      assert.equal(snapshot.diagnostics.some(line => line.includes("future")), true);
      assert.equal(snapshot.diagnostics.some(line => line.includes("logLevel")), true);
    }
    assert.equal(recorded.entries.length, 2);
    assert.equal(recorded.entries.every(entry => entry.level === "warn"), true);
    assert.ok(recorded.lines().some(line => line.includes("future")));
    assert.ok(recorded.lines().some(line => line.includes("logLevel")));
  });

  it("logs a hand-edited invalid logLevel once on later saves while falling back to info", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const recorded = createRecordingLog();
    const store = createSettingsStore({ configDir: config, log: recorded.log });
    await store.load();
    await writeFile(path, JSON.stringify({ version: 1, settings: { logLevel: "verbose" } }), "utf8");
    const first = await store.save({ key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
    assert.equal(first.ok, true);
    const second = await store.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: null });
    assert.equal(second.ok, true);
    const diagnostics = recorded.entries.filter(entry => entry.line.includes("logLevel"));
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0]!.level, "warn");
    assert.match(diagnostics[0]!.line, /settings\.logLevel must be one of/);
    const effective = resolveEffectiveSettings({ global: store.current(), project: {} });
    assert.equal(effective.logLevel.value, "info");
    assert.equal(effective.logLevel.scope, "global");
  });

  it("re-reads a hand-edited logLevel on the next save", async () => {
    const config = await configDir();
    const path = join(config, "settings.json");
    const store = createSettingsStore({ configDir: config, log: createRecordingLog().log });
    await store.load();
    await writeFile(path, JSON.stringify({ version: 1, settings: { logLevel: "error" } }), "utf8");
    const saved = await store.save({ key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
    assert.equal(saved.ok, true);
    assert.deepEqual(store.current(), { logLevel: "error", inactivityWarningSeconds: 60 });
    const after = JSON.parse(await readFile(path, "utf8"));
    assert.deepEqual(after.settings, { logLevel: "error", inactivityWarningSeconds: 60 });
  });
});
