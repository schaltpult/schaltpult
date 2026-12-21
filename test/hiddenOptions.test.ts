// Per-agent hidden session options: definition parsing/validation, the shared
// display-only view filter (configOptions/modes), and the persisted management
// projection for the web settings editor.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  MAX_HIDDEN_OPTIONS,
  MAX_HIDDEN_OPTION_LENGTH,
  parseAgentDefinition,
} from "../src/discovery/agentDefinitionParse.js";
import {
  agentDefinitionEntryRevision,
  cloneAgentDefinition,
  getCatalog,
  resolveEffectiveAgentDefinitions,
} from "../src/discovery/catalog.js";
import {
  agentDefinitionToManagementForm,
  literalFormToAgentDefinition,
  planAgentWrite,
  rawJsonToManagementForm,
  validateLiteralAgentForm,
} from "../src/discovery/agentConfig.js";
import { captureSessionOptions } from "../src/domain/acpProjection.js";
import {
  advertisedSessionOptions,
  hideSessionOptions,
} from "../src/presentation/sessionOptions.js";
import { projectChatOptions } from "../src/presentation/chatSemantics.js";
import { validateAgentDefinitionSavePayload } from "../src/server/authority/payloads.js";
import {
  mergeAgentDefinitionSource,
  validateAgentDefinitionEntry,
} from "../src/server/agentDefinitionStoreSupport.js";

const ids = (count: number, prefix = "id"): string[] => Array.from({ length: count }, (_, i) => `${prefix}${i}`);

describe("hiddenOptions definition parsing", () => {
  it("strict parse keeps a valid array deduplicated in first-occurrence order", () => {
    const result = parseAgentDefinition({
      command: "agent",
      hiddenOptions: ["busy_prompt", "mode", "busy_prompt"],
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.deepEqual(result.value.hiddenOptions, ["busy_prompt", "mode"]);
    const absent = parseAgentDefinition({ command: "agent" });
    assert.equal(absent.ok, true);
    if (absent.ok) assert.equal("hiddenOptions" in absent.value, false);
  });

  it("strict parse faults non-array, malformed entries, long ids and the entry bound", () => {
    const cases: unknown[] = [
      "busy_prompt",
      null,
      ["ok", 7],
      ["ok", ""],
      ["ok", "x".repeat(MAX_HIDDEN_OPTION_LENGTH + 1)],
      ids(MAX_HIDDEN_OPTIONS + 1),
    ];
    for (const hiddenOptions of cases) {
      const result = parseAgentDefinition({ command: "agent", hiddenOptions });
      assert.equal(result.ok, false, JSON.stringify(hiddenOptions));
      if (!result.ok) assert.equal(result.fault.field, "hiddenOptions");
    }
  });

  it("strict parse accepts the maximum entry count and id length", () => {
    const atBounds = parseAgentDefinition({
      command: "agent",
      hiddenOptions: [...ids(MAX_HIDDEN_OPTIONS - 1), "x".repeat(MAX_HIDDEN_OPTION_LENGTH)],
    });
    assert.equal(atBounds.ok, true);
    if (atBounds.ok) {
      assert.equal(atBounds.value.hiddenOptions?.length, MAX_HIDDEN_OPTIONS);
      assert.equal(atBounds.value.hiddenOptions?.at(-1)?.length, MAX_HIDDEN_OPTION_LENGTH);
    }
  });

  it("catalog lenient mode drops malformed entries, dedupes and truncates to 64", () => {
    const mixed = getCatalog({
      agents: {
        mixed: {
          command: "agent",
          hiddenOptions: ["a", "", 5, "b", "a", "x".repeat(MAX_HIDDEN_OPTION_LENGTH + 1)],
        },
      },
    });
    assert.deepEqual(mixed.find(entry => entry.name === "mixed")?.agentDefinition.hiddenOptions, ["a", "b"]);

    const nonArray = getCatalog({ agents: { nonArray: { command: "agent", hiddenOptions: "a" } } });
    assert.equal("hiddenOptions" in nonArray.find(entry => entry.name === "nonArray")!.agentDefinition, false);

    const many = getCatalog({ agents: { many: { command: "agent", hiddenOptions: ids(MAX_HIDDEN_OPTIONS + 10) } } });
    assert.deepEqual(
      many.find(entry => entry.name === "many")?.agentDefinition.hiddenOptions,
      ids(MAX_HIDDEN_OPTIONS),
    );
  });

  it("hiddenOptions follows global → project whole-definition layering", () => {
    const effective = resolveEffectiveAgentDefinitions({
      global: { agent: { command: "global", hiddenOptions: ["global_one", "global_two"] } },
      project: {},
    });
    assert.equal(effective[0].scope, "global");
    assert.deepEqual(effective[0].agentDefinition.hiddenOptions, ["global_one", "global_two"]);

    const replaced = resolveEffectiveAgentDefinitions({
      global: { agent: { command: "global", hiddenOptions: ["global_one"] } },
      project: { agent: { command: "project" } },
    });
    assert.equal(replaced[0].scope, "project");
    assert.equal(replaced[0].agentDefinition.hiddenOptions, undefined);
  });

  it("cloning copies the list and the content revision changes with it", () => {
    const original = { command: "agent", hiddenOptions: ["a"] };
    const clone = cloneAgentDefinition(original);
    assert.deepEqual(clone.hiddenOptions, ["a"]);
    assert.notEqual(clone.hiddenOptions, original.hiddenOptions);
    assert.notEqual(
      agentDefinitionEntryRevision("agent", original),
      agentDefinitionEntryRevision("agent", { command: "agent", hiddenOptions: ["b"] }),
    );
  });
});

describe("hiddenOptions VS Code schema", () => {
  it("package.json declares hiddenOptions as a string array with display-only documentation", async () => {
    const pkg = JSON.parse(await readFile(join(process.cwd(), "package.json"), "utf8")) as {
      contributes: {
        configuration: {
          properties: Record<string, {
            additionalProperties: {
              properties: Record<string, { type?: string; items?: { type?: string }; description?: string }>;
            };
          }>;
        };
      };
    };
    const schema = pkg.contributes.configuration.properties["schaltpult.agents"]!
      .additionalProperties.properties.hiddenOptions!;
    assert.equal(schema.type, "array");
    assert.equal(schema.items?.type, "string");
    assert.match(schema.description ?? "", /session option ids to hide/i);
    assert.match(schema.description ?? "", /"mode"/);
    assert.match(schema.description ?? "", /display only/i);
  });
});

describe("hiddenOptions form and persistence validation", () => {
  it("planAgentWrite preserves stored hiddenOptions when the form cannot express them and writes explicit values", () => {
    const inspection = { globalValue: { agent: { command: "c", hiddenOptions: ["busy_prompt"] } } };
    const preserved = planAgentWrite(inspection, "agent", { command: "c2" });
    assert.deepEqual((preserved.merged as Record<string, { hiddenOptions?: string[] }>).agent.hiddenOptions, ["busy_prompt"]);
    const replaced = planAgentWrite(inspection, "agent", { command: "c2", hiddenOptions: ["mode"] });
    assert.deepEqual((replaced.merged as Record<string, { hiddenOptions?: string[] }>).agent.hiddenOptions, ["mode"]);
    const cleared = planAgentWrite(inspection, "agent", { command: "c2", hiddenOptions: [] });
    assert.deepEqual((cleared.merged as Record<string, { hiddenOptions?: string[] }>).agent.hiddenOptions, []);
  });

  it("literal form validation, serialization and management projection carry hiddenOptions", () => {
    const base = { name: "agent", displayName: "", command: "agent", args: [] };
    assert.equal(validateLiteralAgentForm({ ...base, hiddenOptions: ["a", "b"] }).ok, true);
    for (const hiddenOptions of [
      "a",
      ["ok", 1],
      ["ok", ""],
      ["x".repeat(MAX_HIDDEN_OPTION_LENGTH + 1)],
      ids(MAX_HIDDEN_OPTIONS + 1),
    ] as unknown[]) {
      const verdict = validateLiteralAgentForm({ ...base, hiddenOptions } as never);
      assert.equal(verdict.ok, false, JSON.stringify(hiddenOptions));
      if (!verdict.ok) assert.ok(verdict.errors.hiddenOptions);
    }
    assert.deepEqual(literalFormToAgentDefinition({ ...base, hiddenOptions: ["busy_prompt"] }).hiddenOptions, ["busy_prompt"]);
    const management = agentDefinitionToManagementForm({ command: "agent", hiddenOptions: ["busy_prompt"] });
    assert.equal(management.ok, true);
    if (management.ok) assert.deepEqual(management.values.hiddenOptions, ["busy_prompt"]);
    const raw = rawJsonToManagementForm({ name: "agent", command: "agent", hiddenOptions: ["mode"] }, { fallbackName: "x" });
    assert.equal(raw.ok, true);
    if (raw.ok) assert.deepEqual(raw.values.hiddenOptions, ["mode"]);
    const badRaw = rawJsonToManagementForm({ name: "agent", command: "agent", hiddenOptions: "mode" }, { fallbackName: "x" });
    assert.equal(badRaw.ok, false);
  });

  it("server save payload accepts and dedupes hiddenOptions; malformed values are refused", () => {
    const envelope = (hiddenOptions: unknown) => ({
      command: "configuration/agent-definition-save",
      projectId: "p1",
      tabId: "t1",
      scope: "project",
      name: "agent",
      agentDefinition: { command: "/bin/agent", hiddenOptions },
      expectedRevision: null,
    });
    const accepted = validateAgentDefinitionSavePayload(envelope(["busy_prompt", "busy_prompt", "mode"]));
    assert.equal(accepted.ok, true);
    if (accepted.ok) assert.deepEqual(accepted.payload.agentDefinition.hiddenOptions, ["busy_prompt", "mode"]);
    for (const bad of ["busy_prompt", [1], [""], ["x".repeat(MAX_HIDDEN_OPTION_LENGTH + 1)], ids(MAX_HIDDEN_OPTIONS + 1)]) {
      const verdict = validateAgentDefinitionSavePayload(envelope(bad));
      assert.equal(verdict.ok, false, JSON.stringify(bad));
    }
  });

  it("stored-entry validation keeps hiddenOptions and raw-source writes add or delete the field", () => {
    const valid = validateAgentDefinitionEntry("agent", { command: "agent", hiddenOptions: ["busy_prompt"] });
    assert.equal(valid.ok, true);
    if (valid.ok) assert.deepEqual(valid.agentDefinition.hiddenOptions, ["busy_prompt"]);
    assert.equal(validateAgentDefinitionEntry("agent", { command: "agent", hiddenOptions: [1] }).ok, false);
    const merged = mergeAgentDefinitionSource(
      { command: "agent", hiddenOptions: ["old"], extra: 1 },
      { command: "agent", hiddenOptions: ["new"] },
    ) as Record<string, unknown>;
    assert.deepEqual(merged.hiddenOptions, ["new"]);
    assert.equal(merged.extra, 1);
    const cleared = mergeAgentDefinitionSource(
      { command: "agent", hiddenOptions: ["old"] },
      { command: "agent" },
    ) as Record<string, unknown>;
    assert.equal("hiddenOptions" in cleared, false);
  });
});

describe("hiddenOptions validators agree on accept or refuse", () => {
  it("the canonical check, the VS Code form and the server save payload reach the same verdict", () => {
    const cases: unknown[] = [
      undefined,
      [],
      ["a", "b"],
      ["a", "a"],
      ["a", "b", "a"],
      ids(MAX_HIDDEN_OPTIONS),
      [...ids(MAX_HIDDEN_OPTIONS), "id0"],
      ["x".repeat(MAX_HIDDEN_OPTION_LENGTH)],
      "busy_prompt",
      null,
      42,
      ["ok", 7],
      ["ok", null],
      ["ok", ""],
      [""],
      ["ok", "x".repeat(MAX_HIDDEN_OPTION_LENGTH + 1)],
      ids(MAX_HIDDEN_OPTIONS + 1),
    ];
    for (const hiddenOptions of cases) {
      const canonical = parseAgentDefinition(
        hiddenOptions === undefined ? { command: "agent" } : { command: "agent", hiddenOptions },
      ).ok;
      const form = validateLiteralAgentForm({
        name: "agent",
        displayName: "",
        command: "agent",
        args: [],
        ...(hiddenOptions === undefined ? {} : { hiddenOptions }),
      } as never).ok;
      const server = validateAgentDefinitionSavePayload({
        command: "configuration/agent-definition-save",
        projectId: "p1",
        tabId: "t1",
        scope: "project",
        name: "agent",
        agentDefinition: hiddenOptions === undefined
          ? { command: "/bin/agent" }
          : { command: "/bin/agent", hiddenOptions },
        expectedRevision: null,
      }).ok;
      const label = JSON.stringify(hiddenOptions) ?? "undefined";
      assert.equal(form, canonical, `form disagrees with the canonical check for ${label}`);
      assert.equal(server, canonical, `server payload disagrees with the canonical check for ${label}`);
    }
  });
});

describe("hideSessionOptions filter", () => {
  const configView = captureSessionOptions({
    configOptions: [
      { id: "model", name: "Model", type: "select", currentValue: "m1", options: [{ value: "m1", name: "One" }] },
      { id: "busy_prompt", name: "Busy prompt", type: "select", currentValue: "steer", options: [{ value: "steer", name: "Steer" }] },
      { id: "thought", name: "Thought", type: "select", currentValue: "on", options: [{ value: "on", name: "On" }] },
    ],
  });
  const modesView = captureSessionOptions({
    modes: { currentModeId: "ask", availableModes: [{ id: "ask", name: "Ask" }, { id: "code", name: "Code" }] },
  });

  it("configOptions hides exact ids, ignores unknown ids and is identity for empty/absent lists", () => {
    assert.equal(hideSessionOptions(configView, []), configView);
    assert.equal(hideSessionOptions(configView, undefined), configView);
    const filtered = hideSessionOptions(configView, ["busy_prompt"]);
    assert.equal(filtered.source, "configOptions");
    if (filtered.source === "configOptions") assert.deepEqual(filtered.options.map(option => option.id), ["model", "thought"]);
    assert.equal(hideSessionOptions(configView, ["does_not_exist"]), configView);
    const allHidden = hideSessionOptions(configView, ["model", "busy_prompt", "thought"]);
    assert.equal(allHidden.source, "configOptions");
    if (allHidden.source === "configOptions") assert.deepEqual(allHidden.options, []);
  });

  it("modes hides the mode selector only for the literal id mode", () => {
    assert.equal(modesView.source, "modes");
    assert.equal(hideSessionOptions(modesView, ["not_mode"]), modesView);
    assert.deepEqual(hideSessionOptions(modesView, ["mode"]), { source: "none" });
    assert.deepEqual(hideSessionOptions({ source: "none" }, ["mode"]), { source: "none" });
  });

  it("advertisedSessionOptions names the legacy mode selector as mode and lists display names", () => {
    assert.deepEqual(advertisedSessionOptions(configView), [
      { id: "model", name: "Model" },
      { id: "busy_prompt", name: "Busy prompt" },
      { id: "thought", name: "Thought" },
    ]);
    assert.deepEqual(advertisedSessionOptions(modesView), [{ id: "mode", name: "Mode" }]);
    assert.deepEqual(advertisedSessionOptions({ source: "none" }), []);
  });

  it("projectChatOptions filters both captured and pre-filled cached views", () => {
    const chat = { sessionOptions: () => configView };
    const captured = projectChatOptions(chat, undefined, ["thought"]);
    assert.equal(captured?.source, "configOptions");
    if (captured?.source === "configOptions") assert.deepEqual(captured.options.map(o => o.id), ["model", "busy_prompt"]);
    const prefill = projectChatOptions(undefined, configView, ["model", "busy_prompt"]);
    assert.equal(prefill?.source, "configOptions");
    if (prefill?.source === "configOptions") assert.deepEqual(prefill.options.map(o => o.id), ["thought"]);
    assert.equal(projectChatOptions(undefined, undefined, ["thought"]), null);
  });
});
