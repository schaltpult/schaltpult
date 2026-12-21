// 44 (SET-01/SET-04): removing a stored layer entry restores inheritance.
// These cases drive the real stores and then the pure resolver, so a removal
// that only clears a view (or writes 0) fails here.

import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noopLog } from "../src/util/log.js";
import { createSettingsStore } from "../src/server/settingsStore.js";
import { createConfigurationStore } from "../src/server/configurationStore.js";
import { resolveEffectiveSettings, settingsEntryRevision } from "../src/server/settings.js";

async function roots(): Promise<{ configDir: string; stateDir: string }> {
  return {
    configDir: await mkdtemp(join(tmpdir(), "acp-removal-config-")),
    stateDir: await mkdtemp(join(tmpdir(), "acp-removal-state-")),
  };
}

describe("settings removal restores inheritance (SET-01/SET-04)", () => {
  it("removing a project override reveals the global value for both keys", async () => {
    const { configDir, stateDir } = await roots();
    const global = createSettingsStore({ configDir, log: noopLog });
    const project = createConfigurationStore({ stateDir, log: noopLog });

    await global.save({ key: "inactivityWarningSeconds", value: 60, expectedRevision: null });
    await global.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: null });
    const projectInactivity = await project.saveSetting({
      projectId: "p1", key: "inactivityWarningSeconds", value: 120, expectedRevision: null,
    });
    const projectApproval = await project.saveSetting({
      projectId: "p1", key: "autoApprovePermissions", value: "ask", expectedRevision: null,
    });
    assert.equal(projectInactivity.ok, true);
    assert.equal(projectApproval.ok, true);
    if (!projectInactivity.ok || !projectApproval.ok) return;

    const overridden = resolveEffectiveSettings({ global: global.current(), project: project.settingsFor("p1") });
    assert.equal(overridden.inactivityWarningSeconds.value, 120);
    assert.equal(overridden.inactivityWarningSeconds.scope, "project");
    assert.equal(overridden.autoApprovePermissions.value, "ask");
    assert.equal(overridden.autoApprovePermissions.scope, "project");

    const removedInactivity = await project.removeSetting({
      projectId: "p1", key: "inactivityWarningSeconds", expectedRevision: projectInactivity.entryRevision,
    });
    const removedApproval = await project.removeSetting({
      projectId: "p1", key: "autoApprovePermissions", expectedRevision: projectApproval.entryRevision,
    });
    assert.equal(removedInactivity.ok, true);
    assert.equal(removedApproval.ok, true);

    const inherited = resolveEffectiveSettings({ global: global.current(), project: project.settingsFor("p1") });
    assert.equal(inherited.inactivityWarningSeconds.value, 60);
    assert.equal(inherited.inactivityWarningSeconds.scope, "global");
    assert.equal(inherited.autoApprovePermissions.value, "allowAll");
    assert.equal(inherited.autoApprovePermissions.scope, "global");

    // The removal deletes the project entries rather than writing 0 / ask.
    const stored = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8")) as {
      records: Array<{ projectId: string; settings: Record<string, unknown> }>;
    };
    assert.deepEqual(stored.records.find(record => record.projectId === "p1")?.settings, {});
    // The global document is untouched.
    const globalFile = JSON.parse(await readFile(join(configDir, "settings.json"), "utf8")) as {
      settings: Record<string, unknown>;
    };
    assert.deepEqual(globalFile.settings, { inactivityWarningSeconds: 60, autoApprovePermissions: "allowAll" });
  });

  it("removing a global value restores the shipped default instead of writing 0", async () => {
    const { configDir, stateDir } = await roots();
    const global = createSettingsStore({ configDir, log: noopLog });
    const project = createConfigurationStore({ stateDir, log: noopLog });
    const inactivity = await global.save({ key: "inactivityWarningSeconds", value: 0, expectedRevision: null });
    const approval = await global.save({ key: "autoApprovePermissions", value: "allowAll", expectedRevision: null });
    assert.equal(inactivity.ok, true);
    assert.equal(approval.ok, true);
    if (!inactivity.ok || !approval.ok) return;

    await global.remove({ key: "inactivityWarningSeconds", expectedRevision: inactivity.entryRevision });
    await global.remove({ key: "autoApprovePermissions", expectedRevision: approval.entryRevision });

    const effective = resolveEffectiveSettings({ global: global.current(), project: project.settingsFor("p1") });
    assert.equal(effective.inactivityWarningSeconds.value, 300);
    assert.equal(effective.inactivityWarningSeconds.scope, "default");
    assert.equal(effective.autoApprovePermissions.value, "ask");
    assert.equal(effective.autoApprovePermissions.scope, "default");

    const stored = JSON.parse(await readFile(join(configDir, "settings.json"), "utf8")) as {
      settings: Record<string, unknown>;
    };
    assert.deepEqual(stored.settings, {}, "removal deletes the key; it never stores 0 or ask");
  });

  it("a removal revealing an invalid global value falls back with its diagnostic", async () => {
    const { configDir, stateDir } = await roots();
    await writeFile(
      join(configDir, "settings.json"),
      JSON.stringify({ version: 1, settings: { inactivityWarningSeconds: "soon" } }, null, 2),
      "utf8",
    );
    const global = createSettingsStore({ configDir, log: noopLog });
    const snapshot = await global.load();
    assert.equal(snapshot.state, "ready");
    const project = createConfigurationStore({ stateDir, log: noopLog });
    const created = await project.saveSetting({
      projectId: "p1", key: "inactivityWarningSeconds", value: 120, expectedRevision: null,
    });
    assert.equal(created.ok, true);
    if (!created.ok) return;
    const removed = await project.removeSetting({
      projectId: "p1", key: "inactivityWarningSeconds", expectedRevision: created.entryRevision,
    });
    assert.equal(removed.ok, true);

    const effective = resolveEffectiveSettings({ global: global.current(), project: project.settingsFor("p1") });
    assert.equal(effective.inactivityWarningSeconds.value, 300);
    assert.equal(effective.inactivityWarningSeconds.scope, "global");
    assert.match(effective.inactivityWarningSeconds.diagnostic ?? "", /schaltpult\.inactivityWarningSeconds/);
  });
});

describe("logLevel removal and hand-written project cleanup", () => {
  it("removing the global logLevel restores the default info", async () => {
    const { configDir, stateDir } = await roots();
    const global = createSettingsStore({ configDir, log: noopLog });
    const project = createConfigurationStore({ stateDir, log: noopLog });
    const saved = await global.save({ key: "logLevel", value: "error", expectedRevision: null });
    assert.equal(saved.ok, true);
    if (!saved.ok) return;

    const before = resolveEffectiveSettings({ global: global.current(), project: project.settingsFor("p1") });
    assert.equal(before.logLevel.value, "error");
    assert.equal(before.logLevel.scope, "global");

    const removed = await global.remove({ key: "logLevel", expectedRevision: saved.entryRevision });
    assert.equal(removed.ok, true);
    const effective = resolveEffectiveSettings({ global: global.current(), project: project.settingsFor("p1") });
    assert.equal(effective.logLevel.value, "info");
    assert.equal(effective.logLevel.scope, "default");
    assert.equal(effective.logLevel.entryRevision, null);

    const stored = JSON.parse(await readFile(join(configDir, "settings.json"), "utf8")) as {
      settings: Record<string, unknown>;
    };
    assert.deepEqual(stored.settings, {}, "removal deletes the key; it never stores info");
  });

  it("removes a hand-written project logLevel and never lets it win over global", async () => {
    const { configDir, stateDir } = await roots();
    await writeFile(
      join(configDir, "settings.json"),
      JSON.stringify({ version: 1, settings: { logLevel: "debug" } }),
      "utf8",
    );
    await writeFile(
      join(stateDir, "configuration.json"),
      JSON.stringify({
        version: 2,
        records: [{ projectId: "p1", agentDefinitions: {}, settings: { logLevel: "error" } }],
      }),
      "utf8",
    );
    const global = createSettingsStore({ configDir, log: noopLog });
    const project = createConfigurationStore({ stateDir, log: noopLog });
    await Promise.all([global.load(), project.load()]);

    const before = resolveEffectiveSettings({ global: global.current(), project: project.settingsFor("p1") });
    assert.equal(before.logLevel.value, "debug");
    assert.equal(before.logLevel.scope, "global");

    const removed = await project.removeSetting({
      projectId: "p1",
      key: "logLevel",
      expectedRevision: settingsEntryRevision("logLevel", "error"),
    });
    assert.equal(removed.ok, true);
    const stored = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8")) as {
      records: Array<{ projectId: string; settings: Record<string, unknown> }>;
    };
    assert.deepEqual(stored.records.find(record => record.projectId === "p1")?.settings, {});
    const after = resolveEffectiveSettings({ global: global.current(), project: project.settingsFor("p1") });
    assert.equal(after.logLevel.value, "debug");
    assert.equal(after.logLevel.scope, "global");
  });
});
