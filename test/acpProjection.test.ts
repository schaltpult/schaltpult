// 06.2-18 (R04/A07): the canonical pure ACP projection — payload/options/
// commands parsing shared by the host wire handlers and the browser status
// bar, with reducer/status-bar agreement proven from real notification
// fixtures (unknown/malformed variants, empty values, cascades).

import assert from "node:assert/strict";
import { captureSessionOptions, parseAvailableCommands, parseConfigOptions } from "../src/domain/acpProjection.js";
import { createTimelineReducer } from "../src/timeline/reducer.js";

const MODE_OPTION = {
  id: "mode", name: "Mode", category: "mode", type: "select" as const, currentValue: "a",
  options: [{ value: "a", name: "Ask" }, { value: "b", name: "Build" }],
};
const GROUPED_MODEL_OPTION = {
  id: "model", name: "Model", category: "model", type: "select" as const, currentValue: "x",
  options: [
    { group: "fast", name: "Fast", options: [{ value: "x", name: "Small" }] },
    { group: "smart", name: "Smart", options: [{ value: "y", name: "Large" }] },
  ],
};
const LEGACY_MODES = {
  modes: { currentModeId: "m1", availableModes: [
    { id: "m1", name: "Plan" }, { id: "m2", name: "Code" },
  ] },
};

describe("acpProjection (R04/A07 canonical pure module)", () => {
  it("projects a real initialize/newSession payload with grouped select values", () => {
    const view = captureSessionOptions({
      sessionId: "s1",
      configOptions: [MODE_OPTION, GROUPED_MODEL_OPTION],
      ...LEGACY_MODES,
    });
    assert.ok(view.source === "configOptions");
    assert.deepEqual(view.options[1].values, [
      { value: "x", label: "Small", group: "Fast" },
      { value: "y", label: "Large", group: "Smart" },
    ], "grouped value lists flatten with the group's display name preserved");
  });

  const valuesOf = (options: unknown) => parseConfigOptions([{ id: "model", name: "Model", type: "select", currentValue: "x", options }])?.[0]?.values;

  it("a group carrying value/name keeps its nested values and never becomes a flat value", () => {
    assert.deepEqual(valuesOf([
      { value: "g", name: "Group", group: "g", options: [{ value: "a", name: "A" }, { value: "b", name: "B" }] },
      { value: "flat", name: "Flat" },
    ]), [
      { value: "a", label: "A", group: "Group" },
      { value: "b", label: "B", group: "Group" },
      { value: "flat", label: "Flat" },
    ], "the group's own value/name is not an entry");
  });

  it("the group label is the group name, else its id, else absent", () => {
    assert.deepEqual(valuesOf([
      { group: "g1", name: "Named", options: [{ value: "a", name: "A" }] },
      { group: "g2", name: 7, options: [{ value: "b", name: "B" }] },
      { group: 9, name: "Keyless", options: [{ value: "c", name: "C" }] },
      { options: [{ value: "d", name: "D" }] },
    ]), [
      { value: "a", label: "A", group: "Named" },
      { value: "b", label: "B", group: "g2" },
      { value: "c", label: "C", group: "Keyless" },
      { value: "d", label: "D" },
    ]);
  });

  it("a value without a name is kept with its value as label; a value without value is dropped", () => {
    assert.deepEqual(valuesOf([
      { value: "a" },
      { value: "b", name: 1, description: "d" },
      { name: "nope" },
      { value: 5, name: "nope" },
      { group: "g", name: "G", options: [{ value: "c" }, { value: 6, name: "nope" }, "junk"] },
    ]), [
      { value: "a", label: "a" },
      { value: "b", label: "b", description: "d" },
      { value: "c", label: "c", group: "G" },
    ]);
  });

  it("malformed-entry table: non-array → undefined, each skip rule drops its entry", () => {
    const cases: { label: string; input: unknown; expected: unknown }[] = [
      { label: "non-array string", input: "junk", expected: undefined },
      { label: "undefined", input: undefined, expected: undefined },
      { label: "plain object", input: { id: "mode" }, expected: undefined },
      { label: "empty array", input: [], expected: [] },
      {
        label: "missing id/name and non-object entries",
        input: [
          null,
          "nope",
          { id: 1, name: 2 },
          { name: "no id", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
          { id: "no-name", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
        ],
        expected: [],
      },
      {
        label: "non-select type",
        input: [{ id: "b", name: "B", type: "boolean", currentValue: true, options: [] }],
        expected: [],
      },
      {
        label: "select without a string currentValue",
        input: [{ id: "n", name: "N", type: "select", currentValue: 1, options: [{ value: "a", name: "A" }] }],
        expected: [],
      },
      {
        label: "select with empty values",
        input: [{ id: "e", name: "E", type: "select", currentValue: "z", options: [] }],
        expected: [],
      },
      {
        label: "valid option survives next to malformed entries",
        input: [null, MODE_OPTION, { id: "b", name: "B", type: "boolean", currentValue: true }],
        expected: [{
          id: "mode",
          name: "Mode",
          currentValue: "a",
          values: [{ value: "a", label: "Ask" }, { value: "b", label: "Build" }],
          category: "mode",
        }],
      },
    ];
    for (const c of cases) {
      assert.deepEqual(parseConfigOptions(c.input), c.expected, c.label);
    }
  });

  it("empty-but-well-formed configOptions array does not win the never-both cascade", () => {
    const view = captureSessionOptions({ sessionId: "s1", configOptions: [], ...LEGACY_MODES });
    assert.ok(view.source === "modes", "empty list falls through to legacy modes");
    assert.equal(view.currentId, "m1");
  });

  it("empty modes list is a well-formed replacement, not 'none'", () => {
    const view = captureSessionOptions({ sessionId: "s1", modes: { currentModeId: null, availableModes: [] } });
    assert.ok(view.source === "modes");
    assert.deepEqual(view.available, []);
  });

  it("no options and no modes → explicit none state (D-04)", () => {
    assert.deepEqual(captureSessionOptions({ sessionId: "s1" }), { source: "none" });
    assert.deepEqual(captureSessionOptions("junk"), { source: "none" });
  });

  it("available_commands_update fixture projects identically to the reducer envelope", () => {
    const fixture = {
      jsonrpc: "2.0" as const,
      method: "session/update",
      params: {
        sessionId: "s1",
        update: {
          sessionUpdate: "available_commands_update",
          availableCommands: [
            { name: "plan", description: "Plan work", input: { hint: "describe the task" } },
            { description: "no name — malformed, dropped" },
            42,
          ],
        },
      },
    };
    const commands = parseAvailableCommands(fixture.params.update.availableCommands);
    assert.deepEqual(commands, [{ name: "plan", description: "Plan work", inputHint: "describe the task" }]);
    const env = createTimelineReducer("c1").apply(fixture.params.update);
    assert.ok(env !== null && env.op.kind === "commands");
    assert.ok(env.op.kind === "commands");
    assert.deepEqual(env.op.commands, commands);
  });

  it("malformed available_commands_update leaves the timeline unchanged", () => {
    const reducer = createTimelineReducer("c1");
    assert.equal(reducer.apply({
      sessionUpdate: "available_commands_update", availableCommands: "nope",
    }), null);
  });

  it("config_option_update fixture projects to the same canonical view the reducer emits", () => {
    const raw = { configOptions: [MODE_OPTION, GROUPED_MODEL_OPTION] };
    const options = parseConfigOptions(raw.configOptions)!;
    const env = createTimelineReducer("c1").apply({
      sessionUpdate: "config_option_update", ...raw,
    });
    assert.ok(env !== null && env.op.kind === "options" && env.op.configOptions !== undefined);
    assert.deepEqual(env.op.configOptions, options, "reducer and direct projection share one canonical semantics");
  });
});
