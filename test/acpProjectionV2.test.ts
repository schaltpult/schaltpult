// V3: v2-aware options/commands projections. The v1 functions stay untouched
// (D2); these parse the v2 wire names (`configId`, `groupId`, boolean options)
// and v2's tagged command/input unions.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as path from "node:path";
import {
  captureSessionOptions,
  captureSessionOptionsV2,
  parseAvailableCommands,
  parseAvailableCommandsV2,
  parseConfigOptions,
  parseConfigOptionsV2,
} from "../src/domain/acpProjection.js";

const FIXTURES = path.join(__dirname, "..", "..", "test", "fixtures", "protocol", "v2");
const fixture = (name: string): Record<string, unknown> =>
  JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), "utf8"));

describe("acpProjectionV2", () => {
  it("projects v2 select (flat and grouped) and boolean config options", () => {
    const update = fixture("config-option-update");
    const options = parseConfigOptionsV2(update.configOptions);
    assert.ok(options);
    assert.deepEqual(options.map((o) => [o.configId, o.type]), [
      ["mode", "select"],
      ["model", "select"],
      ["brave_mode", "boolean"],
    ]);
    const mode = options[0]!;
    assert.ok(mode.type === "select");
    assert.deepEqual(mode.values, [
      { value: "ask", label: "Ask", description: "Request permission before making any changes" },
      { value: "code", label: "Code", description: "Write and modify code with full tool access" },
    ]);
    const brave = options[2]!;
    assert.ok(brave.type === "boolean");
    assert.equal(brave.currentValue, false);

    const grouped = parseConfigOptionsV2([{
      configId: "model",
      name: "Model",
      type: "select",
      currentValue: "model-1",
      options: [{
        groupId: "recommended",
        name: "Recommended models",
        options: [{ value: "model-1", name: "Model 1", description: "Fast" }],
      }],
    }]);
    assert.deepEqual(grouped?.[0], {
      configId: "model",
      name: "Model",
      type: "select",
      currentValue: "model-1",
      values: [{ value: "model-1", label: "Model 1", description: "Fast", groupId: "recommended", group: "Recommended models" }],
    });
  });

  const valuesOfV2 = (options: unknown) =>
    parseConfigOptionsV2([{ configId: "model", name: "Model", type: "select", currentValue: "x", options }])?.[0];

  it("a group carrying value/name keeps its nested values and never becomes a flat value", () => {
    const option = valuesOfV2([
      { value: "g", name: "Group", groupId: "g", options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] },
      { value: "flat", name: "Flat" },
    ]);
    assert.ok(option?.type === "select");
    assert.deepEqual(option.values, [
      { value: "a", label: "A", groupId: "g", group: "Group" },
      { value: "b", label: "B", groupId: "g", group: "Group" },
      { value: "flat", label: "Flat" },
    ], "the group's own value/name is not an entry");
  });

  it("the group label is the group name, else its id, else absent; groupId stays the id", () => {
    const option = valuesOfV2([
      { groupId: "g1", name: "Named", options: [{ value: "a", name: "A" }] },
      { groupId: "g2", name: 7, options: [{ value: "b", name: "B" }] },
      { groupId: 9, name: "Keyless", options: [{ value: "c", name: "C" }] },
      { options: [{ value: "d", name: "D" }] },
      { group: "v1-key", name: "Other protocol", options: [{ value: "e", name: "E" }] },
    ]);
    assert.ok(option?.type === "select");
    assert.deepEqual(option.values, [
      { value: "a", label: "A", groupId: "g1", group: "Named" },
      { value: "b", label: "B", groupId: "g2", group: "g2" },
      { value: "c", label: "C", group: "Keyless" },
      { value: "d", label: "D" },
      { value: "e", label: "E", group: "Other protocol" },
    ]);
  });

  it("a value without a name is kept with its value as label; a value without value is dropped", () => {
    const option = valuesOfV2([
      { value: "a" },
      { value: "b", name: 1, description: "d" },
      { name: "nope" },
      { value: 5, name: "nope" },
      { groupId: "g", name: "G", options: [{ value: "c" }, { value: 6, name: "nope" }, "junk"] },
    ]);
    assert.ok(option?.type === "select");
    assert.deepEqual(option.values, [
      { value: "a", label: "a" },
      { value: "b", label: "b", description: "d" },
      { value: "c", label: "c", groupId: "g", group: "G" },
    ]);
  });

  it("drops malformed and unknown v2 option entries", () => {
    const parsed = parseConfigOptionsV2([
      { configId: "ok", name: "OK", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
      null,
      "nope",
      { configId: 1, name: "x" },
      { configId: "empty", name: "Empty", type: "select", currentValue: "a", options: [] },
      { configId: "badbool", name: "Bool", type: "boolean", currentValue: "yes" },
      { configId: "future", name: "Future", type: "_com.example/slider", currentValue: 1 },
    ]);
    assert.deepEqual(parsed?.map((o) => o.configId), ["ok"]);
    assert.equal(parseConfigOptionsV2("junk"), undefined);
    assert.equal(parseConfigOptionsV2(undefined), undefined);
  });

  it("v1 parsing is untouched by the v2 variants", () => {
    // v1 wire names still parse, and v2 wire names do not leak into v1.
    const v1 = [{ id: "mode", name: "Mode", type: "select", currentValue: "ask", options: [{ value: "ask", name: "Ask" }] }];
    assert.deepEqual(parseConfigOptions(v1)?.map((o) => o.id), ["mode"]);
    assert.deepEqual(parseConfigOptions([{ configId: "mode", name: "Mode", type: "select", currentValue: "ask", options: [] }]), []);
    assert.equal(parseAvailableCommands([{ name: "x", description: "X", input: { hint: "h" } }])?.[0]?.inputHint, "h");
  });

  it("projects only `command` entries; other command kinds stay hidden", () => {
    const update = fixture("available-commands");
    const commands = parseAvailableCommandsV2(update.availableCommands);
    assert.deepEqual(commands, [
      { name: "web", description: "Search the web for information", inputHint: "query to search for" },
      { name: "test", description: "Run tests for the current project" },
      { name: "plan", description: "Create a detailed implementation plan", inputHint: "description of what to plan" },
    ]);

    const mixed = parseAvailableCommandsV2([
      { type: "command", name: "web", description: "Search" },
      { type: "skill", name: "review", description: "Review code" },
      { type: "_com.example/widget", name: "widget", description: "Custom" },
      { type: "command", description: "no name" },
      { name: "no-type", description: "x" },
      42,
      { type: "command", name: "future-input", description: "X", input: { type: "_com.example/picker" } },
    ]);
    assert.deepEqual(mixed, [
      { name: "web", description: "Search" },
      { name: "future-input", description: "X" },
    ]);
    assert.equal(parseAvailableCommandsV2("junk"), undefined);
  });

  it("captureSessionOptionsV2 has no modes source (D11)", () => {
    const update = fixture("config-option-update");
    const captured = captureSessionOptionsV2({ sessionId: "s1", configOptions: update.configOptions });
    assert.ok(captured.source === "configOptions");
    assert.equal(captured.options.length, 3);

    assert.deepEqual(
      captureSessionOptionsV2({ sessionId: "s1", configOptions: [], modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "M" }] } }),
      { source: "none" },
      "v2 ignores modes even when a peer wrongly sends them",
    );
    assert.deepEqual(captureSessionOptionsV2({ sessionId: "s1" }), { source: "none" });
    assert.deepEqual(captureSessionOptionsV2("junk"), { source: "none" });

    // The v1 never-both cascade still falls back to modes.
    const v1 = captureSessionOptions({ sessionId: "s1", modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "M" }] } });
    assert.equal(v1.source, "modes");
  });
});
