// 42 Nyquist audit (CONF-01, T-42-04): the strict agent definition save payload is the
// shared validation boundary for both layers. Nothing in the pre-audit suite
// exercised its refusals, bounds or literal preservation, so a forged/invalid
// payload could regress to a write without any test failing.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { validateCommandAuthority } from "../src/server/commandAuthority.js";
import type { AuthorityFacts, CommandPayloads } from "../src/server/authority/types.js";
import { validateAgentDefinitionSavePayload } from "../src/server/authority/payloads.js";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createConfigurationStore } from "../src/server/configurationStore.js";
import { resolveEffectiveSettings, settingsEntryRevision } from "../src/server/settings.js";
import { createRecordingLog } from "./support/recordingLog.js";
import type { PanelHostState } from "../src/wire/intentValidator.js";

const tabId = randomBytes(8).toString("hex");

function facts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
  return {
    lease: () => "active",
    tabId: () => tabId,
    boundProjectId: () => undefined,
    projectExists: projectId => projectId === "p1" || projectId === "p2",
    chatExists: () => false,
    generationOf: () => undefined,
    turnTokenOf: () => undefined,
    requestOwnerOf: () => "unknown",
    authRetryable: () => false,
    authFlowState: () => undefined,
    ...overrides,
  };
}

function state(): PanelHostState {
  return {
    view: "welcome",
    chatId: "",
    live: false,
    crashed: false,
    openChatIds: [],
    pendingCloseChatId: undefined,
    pendingForm: undefined,
    pendingRemoveAgent: undefined,
    authFlow: undefined,
    pendingInteractions: [],
  };
}

function saveEnvelope(agentDefinition: Record<string, unknown>, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    command: "configuration/agent-definition-save",
    projectId: "p1",
    tabId,
    scope: "project",
    name: "agent",
    agentDefinition,
    expectedRevision: null,
    ...extra,
  };
}

function accepted(envelope: Record<string, unknown>): CommandPayloads["configuration/agent-definition-save"] {
  const verdict = validateCommandAuthority(envelope, facts(), state());
  assert.equal(verdict.ok, true, `expected acceptance, got ${JSON.stringify(verdict)}`);
  if (!verdict.ok || verdict.command.command !== "configuration/agent-definition-save") throw new Error("wrong verdict shape");
  return verdict.command.payload;
}

describe("configuration/agent-definition-save strict validation (CONF-01, T-42-04)", () => {
  it("preserves args undefined, [] and [\"\"] as three distinct literal values", () => {
    const omitted = accepted(saveEnvelope({ command: "/bin/a" }));
    const empty = accepted(saveEnvelope({ command: "/bin/b", args: [] }));
    const oneEmpty = accepted(saveEnvelope({ command: "/bin/c", args: [""] }));
    assert.equal(omitted.agentDefinition.args, undefined);
    assert.deepEqual(empty.agentDefinition.args, []);
    assert.deepEqual(oneEmpty.agentDefinition.args, [""]);
  });

  it("refuses unknown envelope keys instead of forwarding them to the layer", () => {
    const result = validateAgentDefinitionSavePayload(saveEnvelope({ command: "/bin/a" }, { owner: "someone-else" }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /unknown key "owner"/);
    assert.equal(validateCommandAuthority(saveEnvelope({ command: "/bin/a" }, { owner: "x" }), facts(), state()).ok, false);
  });

  it("refuses unknown agent definition keys and a non-object agent definition", () => {
    for (const agentDefinition of [{ command: "/bin/a", cwd: "/tmp" }, null, [], "demo-agent"]) {
      const result = validateAgentDefinitionSavePayload(saveEnvelope(agentDefinition as never));
      assert.equal(result.ok, false, `agent definition ${JSON.stringify(agentDefinition)} must be refused`);
    }
  });

  it("refuses a non-string argv element (the structured form's lossy case)", () => {
    const result = validateAgentDefinitionSavePayload(saveEnvelope({ command: "/bin/a", args: [1] }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /args must be an array of strings/);
  });

  it("accepts the protocol enum and refuses an unknown value", () => {
    for (const protocol of ["v1", "v2", "auto"] as const) {
      const payload = accepted(saveEnvelope({ command: "/bin/a", protocol }));
      assert.equal(payload.agentDefinition.protocol, protocol);
    }
    const invalid = validateAgentDefinitionSavePayload(saveEnvelope({ command: "/bin/a", protocol: "v3" }));
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.match(invalid.reason, /protocol must be/);
  });

  it("refuses env values that are not strings", () => {
    const result = validateAgentDefinitionSavePayload(saveEnvelope({ command: "/bin/a", env: { PORT: 8080 } }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.match(result.reason, /env must be an object with string values/);
  });

  it("enforces the argument, env-key, name and serialized-size bounds", () => {
    const tooManyArgs = validateAgentDefinitionSavePayload(saveEnvelope({ command: "/bin/a", args: Array.from({ length: 257 }, () => "x") }));
    assert.equal(tooManyArgs.ok, false);
    if (!tooManyArgs.ok) assert.match(tooManyArgs.reason, /exceeds 256 args/);

    const env = Object.fromEntries(Array.from({ length: 129 }, (_, index) => [`K${index}`, "v"]));
    const tooManyEnv = validateAgentDefinitionSavePayload(saveEnvelope({ command: "/bin/a", env }));
    assert.equal(tooManyEnv.ok, false);
    if (!tooManyEnv.ok) assert.match(tooManyEnv.reason, /exceeds 128 env keys/);

    const huge = validateAgentDefinitionSavePayload(saveEnvelope({ command: "/bin/a", env: { BLOB: "x".repeat(70_000) } }));
    assert.equal(huge.ok, false);
    if (!huge.ok) assert.match(huge.reason, /exceeds 65536 bytes/);

    for (const name of ["", "x".repeat(257), " spaced", "dotted.name"]) {
      const result = validateAgentDefinitionSavePayload({ ...saveEnvelope({ command: "/bin/a" }), name });
      assert.equal(result.ok, false, `name ${JSON.stringify(name)} must be refused`);
    }
  });

  it("requires expectedRevision to be null or a non-empty string", () => {
    for (const expectedRevision of [undefined, 1, ""]) {
      const result = validateAgentDefinitionSavePayload({ ...saveEnvelope({ command: "/bin/a" }), expectedRevision });
      assert.equal(result.ok, false, `expectedRevision ${JSON.stringify(expectedRevision)} must be refused`);
    }
  });

  it("refuses a configuration save from a connection bound to another project (T-42-12)", () => {
    const verdict = validateCommandAuthority(saveEnvelope({ command: "/bin/a" }), facts({ boundProjectId: () => "p2" }), state());
    assert.equal(verdict.ok, false);
    if (!verdict.ok) assert.match(verdict.reason, /bound to another project/);
  });

  it("refuses an unknown project and a disconnected lease before validation", () => {
    const unknown = validateCommandAuthority({ ...saveEnvelope({ command: "/bin/a" }), projectId: "missing" }, facts(), state());
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.match(unknown.reason, /unknown project/);
    const disconnected = validateCommandAuthority(saveEnvelope({ command: "/bin/a" }), facts({ lease: () => "disconnected" }), state());
    assert.equal(disconnected.ok, false);
    if (!disconnected.ok) assert.match(disconnected.reason, /disconnected/);
  });

  it("accepts project-less global authoring and a project-less management read (WR-05)", () => {
    const globalSave = validateCommandAuthority({
      command: "configuration/agent-definition-save",
      tabId,
      scope: "global",
      name: "welcome-global",
      agentDefinition: { command: "/bin/welcome" },
      expectedRevision: null,
    }, facts(), state());
    assert.equal(globalSave.ok, true, JSON.stringify(globalSave));
    if (globalSave.ok && globalSave.command.command === "configuration/agent-definition-save") {
      assert.equal(globalSave.command.target.projectId, null);
      assert.equal(globalSave.command.payload.scope, "global");
    }

    const read = validateCommandAuthority({ command: "configuration/read", tabId }, facts(), state());
    assert.equal(read.ok, true, JSON.stringify(read));
    if (read.ok && read.command.command === "configuration/read") assert.equal(read.command.target.projectId, null);

    const projectSave = validateCommandAuthority({
      command: "configuration/agent-definition-save",
      tabId,
      scope: "project",
      name: "needs-project",
      agentDefinition: { command: "/bin/needs" },
      expectedRevision: null,
    }, facts(), state());
    assert.equal(projectSave.ok, false);
    if (!projectSave.ok) assert.match(projectSave.reason, /without a project authority/);
  });
});

// 44-03 (SET-01/SET-02/SET-04, T-44-05/T-44-06): the settings family and the
// temporary root-chat toggle ride the same typed authority chain as the
// configuration family, with bounded values and no new panel intents.
describe("settings command authority (SET-01/02/04)", () => {
  function settingsEnvelope(command: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { command, projectId: "p1", tabId, ...extra };
  }

  function chatFacts(overrides: Partial<AuthorityFacts> = {}): AuthorityFacts {
    return facts({ chatExists: (projectId, chatId) => projectId === "p1" && chatId === "c1", ...overrides });
  }

  function saveEnvelope(key: string, value: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return settingsEnvelope("settings/save", { scope: "project", key, value, expectedRevision: null, ...extra });
  }

  it("accepts project and global settings saves with a typed settings target", () => {
    const project = validateCommandAuthority(saveEnvelope("inactivityWarningSeconds", 300), facts(), state());
    assert.equal(project.ok, true, JSON.stringify(project));
    if (project.ok && project.command.command === "settings/save") {
      assert.equal(project.command.target.kind, "settings");
      assert.equal(project.command.target.projectId, "p1");
      assert.equal(project.command.payload.value, 300);
    }

    const global = validateCommandAuthority(settingsEnvelope("settings/save", {
      projectId: undefined,
      scope: "global",
      key: "autoApprovePermissions",
      value: "allowAll",
      expectedRevision: null,
    }), facts(), state());
    assert.equal(global.ok, true, JSON.stringify(global));
    if (global.ok && global.command.command === "settings/save") assert.equal(global.command.target.projectId, null);
  });

  it("refuses unknown envelope keys with the has-unknown-key diagnostic", () => {
    for (const command of ["settings/read", "settings/save", "settings/remove"]) {
      const envelope = command === "settings/save"
        ? saveEnvelope("inactivityWarningSeconds", 300, { owner: "someone-else" })
        : command === "settings/remove"
          ? settingsEnvelope(command, { scope: "project", key: "inactivityWarningSeconds", expectedRevision: null, owner: "someone-else" })
          : settingsEnvelope(command, { owner: "someone-else" });
      const verdict = validateCommandAuthority(envelope, facts(), state());
      assert.equal(verdict.ok, false, `${command} with an unknown key must be refused`);
      if (!verdict.ok) assert.match(verdict.reason, new RegExp(`${command} has unknown key "owner"`));
    }
  });

  it("refuses unknown settings keys and non-enum approval values", () => {
    const unknown = validateCommandAuthority(saveEnvelope("parallelRoots", true), facts(), state());
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.match(unknown.reason, /known settings key/);

    for (const value of ["always", true, null, 1]) {
      const verdict = validateCommandAuthority(saveEnvelope("autoApprovePermissions", value), facts(), state());
      assert.equal(verdict.ok, false, `autoApprovePermissions ${JSON.stringify(value)} must be refused`);
    }
    for (const value of ["ask", "allowAll"]) {
      assert.equal(validateCommandAuthority(saveEnvelope("autoApprovePermissions", value), facts(), state()).ok, true);
    }
  });

  it("bounds inactivityWarningSeconds to a finite integer in [0, 86400]", () => {
    for (const value of [-1, 1.5, "300", 86401, Number.POSITIVE_INFINITY, Number.NaN, null, true]) {
      const verdict = validateCommandAuthority(saveEnvelope("inactivityWarningSeconds", value), facts(), state());
      assert.equal(verdict.ok, false, `inactivityWarningSeconds ${JSON.stringify(value)} must be refused`);
    }
    for (const value of [0, 86400, 300]) {
      assert.equal(validateCommandAuthority(saveEnvelope("inactivityWarningSeconds", value), facts(), state()).ok, true);
    }
  });

  it("refuses unauthorized, unbound and foreign-project settings writes", () => {
    const projectLess = validateCommandAuthority({
      command: "settings/save",
      tabId,
      scope: "project",
      key: "inactivityWarningSeconds",
      value: 300,
      expectedRevision: null,
    }, facts(), state());
    assert.equal(projectLess.ok, false);
    if (!projectLess.ok) assert.match(projectLess.reason, /without a project authority/);

    const foreign = validateCommandAuthority(saveEnvelope("inactivityWarningSeconds", 300), facts({ boundProjectId: () => "p2" }), state());
    assert.equal(foreign.ok, false);
    if (!foreign.ok) assert.match(foreign.reason, /bound to another project/);

    const disconnected = validateCommandAuthority(saveEnvelope("inactivityWarningSeconds", 300), facts({ lease: () => "disconnected" }), state());
    assert.equal(disconnected.ok, false);
    if (!disconnected.ok) assert.match(disconnected.reason, /disconnected/);
  });

  it("accepts a removal on either layer and a project-less global read", () => {
    const remove = validateCommandAuthority(settingsEnvelope("settings/remove", {
      scope: "project", key: "inactivityWarningSeconds", expectedRevision: "abc",
    }), facts(), state());
    assert.equal(remove.ok, true, JSON.stringify(remove));
    if (remove.ok && remove.command.command === "settings/remove") assert.equal(remove.command.payload.expectedRevision, "abc");

    const read = validateCommandAuthority(settingsEnvelope("settings/read", { projectId: undefined }), facts(), state());
    assert.equal(read.ok, true, JSON.stringify(read));
    if (read.ok && read.command.command === "settings/read") assert.equal(read.command.target.projectId, null);
  });

  it("bounds the root-chat toggle to a boolean on a known chat", () => {
    const accepted = validateCommandAuthority(settingsEnvelope("chat/auto-approve-toggle", { chatId: "c1", enabled: true }), chatFacts(), state());
    assert.equal(accepted.ok, true, JSON.stringify(accepted));
    if (accepted.ok && accepted.command.command === "chat/auto-approve-toggle") {
      assert.equal(accepted.command.target.kind, "chat");
      assert.equal(accepted.command.target.chatId, "c1");
      assert.equal(accepted.command.payload.enabled, true);
    }

    for (const enabled of ["true", 1, null, undefined]) {
      const verdict = validateCommandAuthority(
        settingsEnvelope("chat/auto-approve-toggle", { chatId: "c1", enabled }),
        chatFacts(),
        state(),
      );
      assert.equal(verdict.ok, false, `enabled ${JSON.stringify(enabled)} must be refused`);
    }

    const unknownChat = validateCommandAuthority(settingsEnvelope("chat/auto-approve-toggle", { chatId: "c2", enabled: true }), chatFacts(), state());
    assert.equal(unknownChat.ok, false);
    if (!unknownChat.ok) assert.match(unknownChat.reason, /unknown chat/);

    const unknownKey = validateCommandAuthority(
      settingsEnvelope("chat/auto-approve-toggle", { chatId: "c1", enabled: true, perTab: true }),
      chatFacts(),
      state(),
    );
    assert.equal(unknownKey.ok, false);
    if (!unknownKey.ok) assert.match(unknownKey.reason, /has unknown key "perTab"/);
  });
});


describe("logLevel scope authority", () => {
  function settingsEnvelope(command: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { command, projectId: "p1", tabId, ...extra };
  }
  function saveEnvelope(key: string, value: unknown, scope: "global" | "project" = "global"): Record<string, unknown> {
    return settingsEnvelope("settings/save", {
      ...(scope === "global" ? { projectId: undefined } : {}),
      scope,
      key,
      value,
      expectedRevision: null,
    });
  }
  function removeEnvelope(key: string, scope: "global" | "project" = "global"): Record<string, unknown> {
    return settingsEnvelope("settings/remove", {
      ...(scope === "global" ? { projectId: undefined } : {}),
      scope,
      key,
      expectedRevision: null,
    });
  }

  it("accepts a global logLevel save and remove through the authority chain", () => {
    for (const value of ["error", "warn", "info", "debug"]) {
      const verdict = validateCommandAuthority(saveEnvelope("logLevel", value), facts(), state());
      assert.equal(verdict.ok, true, JSON.stringify(verdict));
      if (verdict.ok && verdict.command.command === "settings/save") {
        assert.equal(verdict.command.payload.scope, "global");
        assert.equal(verdict.command.payload.key, "logLevel");
        assert.equal(verdict.command.payload.value, value);
        assert.equal(verdict.command.target.projectId, null);
      }
    }
    const removed = validateCommandAuthority(removeEnvelope("logLevel", "global"), facts(), state());
    assert.equal(removed.ok, true, JSON.stringify(removed));
    if (removed.ok && removed.command.command === "settings/remove") {
      assert.equal(removed.command.payload.key, "logLevel");
      assert.equal(removed.command.payload.scope, "global");
    }
  });

  it("refuses project-scoped logLevel save and remove through the shared scope metadata", () => {
    for (const verdict of [
      validateCommandAuthority(saveEnvelope("logLevel", "debug", "project"), facts(), state()),
      validateCommandAuthority(removeEnvelope("logLevel", "project"), facts(), state()),
    ]) {
      assert.equal(verdict.ok, false);
      if (!verdict.ok) assert.match(verdict.reason, /does not allow logLevel in the project scope/);
    }
  });

  it("refuses an invalid global logLevel value and still refuses unknown keys", () => {
    for (const value of ["verbose", "INFO", 1, null]) {
      const verdict = validateCommandAuthority(saveEnvelope("logLevel", value), facts(), state());
      assert.equal(verdict.ok, false, `logLevel ${JSON.stringify(value)} must be refused`);
      if (!verdict.ok) assert.match(verdict.reason, /logLevel must be one of/);
    }
    for (const verdict of [
      validateCommandAuthority(saveEnvelope("future", true), facts(), state()),
      validateCommandAuthority(removeEnvelope("future"), facts(), state()),
    ]) {
      assert.equal(verdict.ok, false);
      if (!verdict.ok) assert.match(verdict.reason, /known settings key/);
    }
  });
});

describe("configuration store scope enforcement", () => {
  it("rejects a project-scoped logLevel save without writing", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-scope-state-"));
    const store = createConfigurationStore({ stateDir, log: createRecordingLog().log });
    const rejected = await store.saveSetting({ projectId: "p1", key: "logLevel", value: "debug", expectedRevision: null });
    assert.equal(rejected.ok, false);
    if (rejected.ok) return;
    assert.equal(rejected.reason, "invalid");
    assert.match(rejected.diagnostic ?? "", /not allowed in the project scope/);
    await assert.rejects(readFile(join(stateDir, "configuration.json"), "utf8"), { code: "ENOENT" });
  });

  it("ignores a hand-written project logLevel in resolution and warns once at warn level", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-scope-state-"));
    await writeFile(
      join(stateDir, "configuration.json"),
      JSON.stringify({
        version: 2,
        records: [{
          projectId: "p1",
          agentDefinitions: {},
          settings: { logLevel: "error", inactivityWarningSeconds: 60 },
        }],
      }),
      "utf8",
    );
    const recorded = createRecordingLog();
    const store = createConfigurationStore({ stateDir, log: recorded.log });
    const snapshot = await store.load();
    assert.equal(snapshot.state, "ready");

    const scopeWarnings = (): typeof recorded.entries => recorded.entries.filter(entry =>
      entry.level === "warn" && entry.line.includes("not allowed in the project scope"));
    assert.equal(scopeWarnings().length, 1);
    assert.match(scopeWarnings()[0]!.line, /project "p1" setting "logLevel"/);
    assert.match(scopeWarnings()[0]!.line, /ignored/);

    await store.load();
    assert.equal(scopeWarnings().length, 1, "a repeated load does not re-log");
    const saved = await store.saveSetting({ projectId: "p1", key: "autoApprovePermissions", value: "ask", expectedRevision: null });
    assert.equal(saved.ok, true);
    assert.equal(scopeWarnings().length, 1, "a refresh re-reading the same content does not re-log");

    const withGlobal = resolveEffectiveSettings({ global: { logLevel: "debug" }, project: store.settingsFor("p1") });
    assert.equal(withGlobal.logLevel.value, "debug");
    assert.equal(withGlobal.logLevel.scope, "global");
    assert.equal(withGlobal.logLevel.layers.project, undefined);
    const projectOnly = resolveEffectiveSettings({ global: {}, project: store.settingsFor("p1") });
    assert.equal(projectOnly.logLevel.value, "info");
    assert.equal(projectOnly.logLevel.scope, "default");
    assert.deepEqual(projectOnly.logLevel.layers, {});
  });

  it("removeSetting can clean a hand-written project logLevel", async () => {
    const stateDir = await mkdtemp(join(tmpdir(), "acp-config-scope-state-"));
    await writeFile(
      join(stateDir, "configuration.json"),
      JSON.stringify({
        version: 2,
        records: [{ projectId: "p1", agentDefinitions: {}, settings: { logLevel: "error" } }],
      }),
      "utf8",
    );
    const store = createConfigurationStore({ stateDir, log: createRecordingLog().log });
    await store.load();
    const removed = await store.removeSetting({
      projectId: "p1",
      key: "logLevel",
      expectedRevision: settingsEntryRevision("logLevel", "error"),
    });
    assert.equal(removed.ok, true);
    assert.deepEqual(store.settingsFor("p1"), {});
    const stored = JSON.parse(await readFile(join(stateDir, "configuration.json"), "utf8")) as {
      records: Array<{ projectId: string; settings: Record<string, unknown> }>;
    };
    assert.deepEqual(stored.records.find(record => record.projectId === "p1")?.settings, {});
  });
});
