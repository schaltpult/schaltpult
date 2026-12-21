// 4A characterisation: the v1 and v2 option projections are deliberately
// different (renamed keys, dropped vs kept grouped descriptions, boolean
// options on v2 only). These tables pin exact values AND key order because
// downstream views are deduplicated via JSON.stringify.

import assert from "node:assert/strict";
import {
  captureSessionOptions,
  captureSessionOptionsV2,
  parseConfigOptions,
  parseConfigOptionsV2,
} from "../src/domain/acpProjection.js";

type Row = { label: string; input: unknown; expected: unknown };

function expectExact(actual: unknown, expected: unknown, label: string): void {
  assert.deepEqual(actual, expected, label);
  assert.equal(JSON.stringify(actual), JSON.stringify(expected), `${label}: key order`);
}

function runTable(parse: (input: unknown) => unknown, rows: Row[]): void {
  for (const row of rows) expectExact(parse(row.input), row.expected, row.label);
}

const v1Select = (options: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: "opt", name: "Opt", type: "select", currentValue: "a", options, ...extra,
});
const v2Select = (options: unknown, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  configId: "opt", name: "Opt", type: "select", currentValue: "a", options, ...extra,
});

describe("config option parsers (4A characterisation)", () => {
  describe("parseConfigOptions (v1)", () => {
    it("projects flat, grouped and mixed select values with v1 key order", () => {
      runTable(parseConfigOptions, [
        {
          label: "flat values keep description, drop wrongly typed description",
          input: [v1Select([
            { value: "ask", name: "Ask" },
            { value: "code", name: "Code", description: "write code" },
            { value: "skip", name: "Skip", description: 42 },
          ])],
          expected: [{
            id: "opt", name: "Opt", currentValue: "a",
            values: [
              { value: "ask", label: "Ask" },
              { value: "code", label: "Code", description: "write code" },
              { value: "skip", label: "Skip" },
            ],
          }],
        },
        {
          label: "grouped values flatten to group and DROP the value description",
          input: [v1Select([
            {
              group: "Fast", name: "Fast models", options: [
                { value: "m1", name: "Model 1", description: "v1 drops this" },
                { value: "m2", name: "Model 2" },
                null,
                { value: 3, name: "bad value" },
              ],
            },
          ])],
          expected: [{
            id: "opt", name: "Opt", currentValue: "a",
            values: [
              { value: "m1", label: "Model 1", group: "Fast" },
              { value: "m2", label: "Model 2", group: "Fast" },
            ],
          }],
        },
        {
          label: "mixed flat and grouped values keep source order",
          input: [v1Select([
            { value: "a", name: "A", description: "flat" },
            { group: "G", name: "G", options: [{ value: "b", name: "B", description: "dropped" }] },
            { value: "c", name: "C" },
          ])],
          expected: [{
            id: "opt", name: "Opt", currentValue: "a",
            values: [
              { value: "a", label: "A", description: "flat" },
              { value: "b", label: "B", group: "G" },
              { value: "c", label: "C" },
            ],
          }],
        },
        {
          label: "malformed group entries and non-object values are skipped",
          input: [v1Select([
            { value: "ok", name: "OK" },
            { group: "G", name: "Missing options" },
            { group: "G", name: "Non-array options", options: "nope" },
            { group: 7, name: "Non-string group", options: [{ value: "x", name: "X" }] },
            { group: "G", options: [{ value: "x", name: "X" }] },
            null,
            "nope",
            42,
          ])],
          expected: [{ id: "opt", name: "Opt", currentValue: "a", values: [{ value: "ok", label: "OK" }] }],
        },
        {
          label: "select without any usable value is dropped",
          input: [
            v1Select([]),
            { id: "no-options", name: "No options", type: "select", currentValue: "a" },
            v1Select([{ group: "G", name: "G", options: [] }]),
            v1Select([{ value: 1, name: "num value" }, { value: "x" }, { name: "no value" }, []]),
          ],
          expected: [],
        },
      ]);
    });

    it("keeps v1 option keys and gates (description/category, type, currentValue, id/name)", () => {
      runTable(parseConfigOptions, [
        {
          label: "description then category follow values",
          input: [v1Select([{ value: "a", name: "A" }], { description: "desc", category: "model" })],
          expected: [{
            id: "opt", name: "Opt", currentValue: "a",
            values: [{ value: "a", label: "A" }],
            description: "desc", category: "model",
          }],
        },
        {
          label: "wrongly typed description/category are omitted",
          input: [v1Select([{ value: "a", name: "A" }], { description: 7, category: ["model"] })],
          expected: [{ id: "opt", name: "Opt", currentValue: "a", values: [{ value: "a", label: "A" }] }],
        },
        {
          label: "non-string currentValue drops the select",
          input: [{ id: "opt", name: "Opt", type: "select", currentValue: 1, options: [{ value: "a", name: "A" }] }],
          expected: [],
        },
        {
          label: "unknown and boolean option types are ignored",
          input: [
            { id: "future", name: "Future", type: "_com.example/slider", currentValue: 1, options: [{ value: "a", name: "A" }] },
            { id: "bool", name: "Bool", type: "boolean", currentValue: true, options: [{ value: "a", name: "A" }] },
          ],
          expected: [],
        },
        {
          label: "non-object and missing id/name/type entries drop",
          input: [
            null,
            "junk",
            42,
            [],
            { name: "no id", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
            { id: "no-name", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
            { id: "no-type", name: "No type", currentValue: "a", options: [{ value: "a", name: "A" }] },
          ],
          expected: [],
        },
        {
          label: "v1 rejects v2-shaped options and groupId-grouped values",
          input: [
            { configId: "mode", name: "Mode", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
            v1Select([{ groupId: "G", name: "G", options: [{ value: "x", name: "X" }] }]),
          ],
          expected: [],
        },
        { label: "non-array input is undefined", input: "junk", expected: undefined },
        { label: "plain object input is undefined", input: { id: "opt" }, expected: undefined },
        { label: "undefined input is undefined", input: undefined, expected: undefined },
        { label: "empty array is a well-formed empty list", input: [], expected: [] },
      ]);
    });
  });

  describe("parseConfigOptionsV2", () => {
    it("projects flat, grouped and mixed select values with v2 key order", () => {
      runTable(parseConfigOptionsV2, [
        {
          label: "flat values keep description, drop wrongly typed description",
          input: [v2Select([
            { value: "ask", name: "Ask" },
            { value: "code", name: "Code", description: "write code" },
            { value: "skip", name: "Skip", description: false },
          ])],
          expected: [{
            configId: "opt", name: "Opt", type: "select", currentValue: "a",
            values: [
              { value: "ask", label: "Ask" },
              { value: "code", label: "Code", description: "write code" },
              { value: "skip", label: "Skip" },
            ],
          }],
        },
        {
          label: "grouped values use groupId and KEEP the value description after it",
          input: [v2Select([
            {
              groupId: "recommended", name: "Recommended", options: [
                { value: "m1", name: "Model 1", description: "kept" },
                { value: "m2", name: "Model 2" },
                null,
                { value: 9, name: "bad value" },
              ],
            },
          ])],
          expected: [{
            configId: "opt", name: "Opt", type: "select", currentValue: "a",
            values: [
              { value: "m1", label: "Model 1", groupId: "recommended", description: "kept" },
              { value: "m2", label: "Model 2", groupId: "recommended" },
            ],
          }],
        },
        {
          label: "mixed flat and grouped values keep source order",
          input: [v2Select([
            { value: "a", name: "A", description: "flat" },
            { groupId: "G", name: "G", options: [{ value: "b", name: "B", description: "kept" }] },
            { value: "c", name: "C" },
          ])],
          expected: [{
            configId: "opt", name: "Opt", type: "select", currentValue: "a",
            values: [
              { value: "a", label: "A", description: "flat" },
              { value: "b", label: "B", groupId: "G", description: "kept" },
              { value: "c", label: "C" },
            ],
          }],
        },
        {
          label: "malformed group entries and non-object values are skipped",
          input: [v2Select([
            { value: "ok", name: "OK" },
            { groupId: "G", name: "Missing options" },
            { groupId: "G", name: "Non-array options", options: "nope" },
            { groupId: 7, name: "Non-string groupId", options: [{ value: "x", name: "X" }] },
            { groupId: "G", options: [{ value: "x", name: "X" }] },
            null,
            "nope",
            42,
          ])],
          expected: [{ configId: "opt", name: "Opt", type: "select", currentValue: "a", values: [{ value: "ok", label: "OK" }] }],
        },
        {
          label: "select without any usable value is dropped",
          input: [
            v2Select([]),
            { configId: "no-options", name: "No options", type: "select", currentValue: "a" },
            v2Select([{ groupId: "G", name: "G", options: [] }]),
            v2Select([{ value: 1, name: "num value" }, { value: "x" }, { name: "no value" }, []]),
          ],
          expected: [],
        },
      ]);
    });

    it("keeps v2 option keys and gates (description/category, boolean, currentValue)", () => {
      runTable(parseConfigOptionsV2, [
        {
          label: "description then category precede type, currentValue and values",
          input: [v2Select([{ value: "a", name: "A" }], { description: "desc", category: "model" })],
          expected: [{
            configId: "opt", name: "Opt", description: "desc", category: "model",
            type: "select", currentValue: "a", values: [{ value: "a", label: "A" }],
          }],
        },
        {
          label: "wrongly typed description/category are omitted",
          input: [v2Select([{ value: "a", name: "A" }], { description: 7, category: ["model"] })],
          expected: [{ configId: "opt", name: "Opt", type: "select", currentValue: "a", values: [{ value: "a", label: "A" }] }],
        },
        {
          label: "valid boolean option (no values key)",
          input: [{
            configId: "brave", name: "Brave", description: "mode", category: "mode",
            type: "boolean", currentValue: false,
          }],
          expected: [{
            configId: "brave", name: "Brave", description: "mode", category: "mode",
            type: "boolean", currentValue: false,
          }],
        },
        {
          label: "boolean with non-boolean currentValue drops",
          input: [{ configId: "brave", name: "Brave", type: "boolean", currentValue: "yes" }],
          expected: [],
        },
        {
          label: "select with non-string currentValue drops",
          input: [{ configId: "opt", name: "Opt", type: "select", currentValue: 1, options: [{ value: "a", name: "A" }] }],
          expected: [],
        },
        {
          label: "unknown option types are ignored",
          input: [{ configId: "future", name: "Future", type: "_com.example/slider", currentValue: 1 }],
          expected: [],
        },
        {
          label: "non-object and missing configId/name entries drop",
          input: [
            null,
            "junk",
            42,
            [],
            { name: "no configId", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
            { configId: "no-name", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
          ],
          expected: [],
        },
        {
          label: "v2 rejects v1-shaped options and group-grouped values",
          input: [
            { id: "mode", name: "Mode", type: "select", currentValue: "a", options: [{ value: "a", name: "A" }] },
            v2Select([{ group: "G", name: "G", options: [{ value: "x", name: "X" }] }]),
          ],
          expected: [],
        },
        { label: "non-array input is undefined", input: "junk", expected: undefined },
        { label: "plain object input is undefined", input: { configId: "opt" }, expected: undefined },
        { label: "undefined input is undefined", input: undefined, expected: undefined },
        { label: "empty array is a well-formed empty list", input: [], expected: [] },
      ]);
    });
  });

  describe("captureSessionOptions (v1)", () => {
    it("applies the never-both cascade and mode projection with v1 key order", () => {
      runTable(captureSessionOptions, [
        {
          label: "configOptions win over modes",
          input: {
            sessionId: "s1",
            configOptions: [v1Select([{ value: "a", name: "A" }], { description: "desc" })],
            modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "Plan" }] },
          },
          expected: {
            source: "configOptions",
            options: [{
              id: "opt", name: "Opt", currentValue: "a",
              values: [{ value: "a", label: "A" }],
              description: "desc",
            }],
          },
        },
        {
          label: "grouped configOptions keep group and drop value descriptions",
          input: {
            configOptions: [v1Select([
              { group: "G", name: "G", options: [{ value: "x", name: "X", description: "dropped" }] },
            ])],
          },
          expected: {
            source: "configOptions",
            options: [{
              id: "opt", name: "Opt", currentValue: "a",
              values: [{ value: "x", label: "X", group: "G" }],
            }],
          },
        },
        {
          label: "modes fallback keeps available order and drops malformed modes",
          input: {
            modes: {
              currentModeId: "m1",
              availableModes: [
                { id: "m1", name: "Plan", description: "plan work" },
                { id: "m2", name: "Code" },
                null,
                { id: 1, name: "bad" },
              ],
            },
          },
          expected: {
            source: "modes",
            currentId: "m1",
            available: [
              { id: "m1", name: "Plan", description: "plan work" },
              { id: "m2", name: "Code" },
            ],
          },
        },
        {
          label: "empty modes list is a well-formed replacement with a null currentId",
          input: { modes: { currentModeId: null, availableModes: [] } },
          expected: { source: "modes", currentId: null, available: [] },
        },
        {
          label: "empty configOptions fall through to modes",
          input: { configOptions: [], modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "M" }] } },
          expected: { source: "modes", currentId: "m1", available: [{ id: "m1", name: "M" }] },
        },
        {
          label: "non-array configOptions fall through to modes",
          input: { configOptions: "nope", modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "M" }] } },
          expected: { source: "modes", currentId: "m1", available: [{ id: "m1", name: "M" }] },
        },
        {
          label: "configOptions with only dropped entries fall through to modes",
          input: {
            configOptions: [{ id: "bool", name: "Bool", type: "boolean", currentValue: true }],
            modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "M" }] },
          },
          expected: { source: "modes", currentId: "m1", available: [{ id: "m1", name: "M" }] },
        },
        {
          label: "invalid availableModes is not a modes source",
          input: { configOptions: "nope", modes: { currentModeId: "m1", availableModes: "nope" } },
          expected: { source: "none" },
        },
        { label: "no configOptions and no modes is none", input: { sessionId: "s1" }, expected: { source: "none" } },
        { label: "non-object response is none", input: "junk", expected: { source: "none" } },
        { label: "null response is none", input: null, expected: { source: "none" } },
        { label: "v2-shaped configOptions are not v1 options", input: { configOptions: [v2Select([{ value: "a", name: "A" }])] }, expected: { source: "none" } },
      ]);
    });
  });

  describe("captureSessionOptionsV2", () => {
    it("projects configOptions only and keeps v2 key order", () => {
      runTable(captureSessionOptionsV2, [
        {
          label: "select configOptions win",
          input: {
            sessionId: "s1",
            configOptions: [v2Select([
              { value: "a", name: "A" },
              { groupId: "G", name: "G", options: [{ value: "b", name: "B", description: "kept" }] },
            ])],
            modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "Plan" }] },
          },
          expected: {
            source: "configOptions",
            options: [{
              configId: "opt", name: "Opt", type: "select", currentValue: "a",
              values: [
                { value: "a", label: "A" },
                { value: "b", label: "B", groupId: "G", description: "kept" },
              ],
            }],
          },
        },
        {
          label: "boolean configOptions are captured",
          input: { configOptions: [{ configId: "brave", name: "Brave", type: "boolean", currentValue: true }] },
          expected: {
            source: "configOptions",
            options: [{ configId: "brave", name: "Brave", type: "boolean", currentValue: true }],
          },
        },
        {
          label: "empty configOptions is none even when modes are present",
          input: { configOptions: [], modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "M" }] } },
          expected: { source: "none" },
        },
        {
          label: "non-array configOptions is none",
          input: { configOptions: "nope", modes: { currentModeId: "m1", availableModes: [{ id: "m1", name: "M" }] } },
          expected: { source: "none" },
        },
        {
          label: "v1-shaped configOptions are not v2 options",
          input: { configOptions: [v1Select([{ value: "a", name: "A" }])] },
          expected: { source: "none" },
        },
        { label: "no response fields is none", input: { sessionId: "s1" }, expected: { source: "none" } },
        { label: "non-object response is none", input: "junk", expected: { source: "none" } },
        { label: "null response is none", input: null, expected: { source: "none" } },
      ]);
    });
  });
});
