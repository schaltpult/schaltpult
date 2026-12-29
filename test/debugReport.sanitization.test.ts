// AGT-05 (D-13): dedicated sanitization oracle for the debug report.
// Structural allow-list walk (independent-oracle style, test/mocks/safeHtml.ts
// precedent) — every key and leaf type is pinned; substring bans are only a
// secondary check, never the whole gate.

import assert from "node:assert/strict";
import { buildDebugReport, type DebugReportInputs } from "../src/util/debugReport.js";

import { assertStructuralAllowList, type SanitizationOracle } from "./support/sanitizationOracle.js";

/** Nested key allow-list: every key reachable in a serialized report. */
const ORACLE: SanitizationOracle = {
  allowedKeys: {
    "": ["platform", "arch", "searchPath", "workspaceFolders", "configLayers", "agents", "agentInfo"],
    workspaceFolders: ["name", "path"],
    configLayers: ["global", "workspace", "workspaceFolder"],
    agents: ["name", "command", "argCount", "hasEnv", "hasDisplayName"],
    agentInfo: [], // keys are agent names (dynamic); leaf values checked by type
    "agentInfo.*": ["name", "version"],
  },
  dynamicPrefixes: ["agentInfo"],
};

const adversarialEntries = [
  {
    name: "demo-agent",
    agentDefinition: {
      command: "demo-agent",
      args: ["--acp", "--key", "abc123", "tok"],
      env: { SECRET: "tok", OTHER: "xyz" },
      displayName: "Demo Agent",
    },
  },
];

function baseInput(overrides: Partial<DebugReportInputs> = {}): DebugReportInputs {
  return {
    platform: "linux",
    arch: "x64",
    pathDirs: [],
    workspaceFolders: [],
    configLayers: {},
    catalogEntries: [],
    agentInfo: {},
    ...overrides,
  };
}

describe("buildDebugReport sanitization (AGT-05, D-13)", () => {
  it("structural allow-list: every key ∈ expected set, every leaf string|number|boolean", () => {
    const report = buildDebugReport({
      platform: "linux",
      arch: "x64",
      pathDirs: ["/usr/bin"],
      workspaceFolders: [{ name: "acpgui", path: "/home/u/code/acpgui" }],
      configLayers: { globalValue: { "demo-agent": {} }, workspaceValue: undefined },
      catalogEntries: adversarialEntries,
      agentInfo: { "demo-agent": { name: "demo-agent", version: "1.2.3" } },
    });
    const serialized = JSON.stringify(report);
    assertStructuralAllowList(report, serialized, ORACLE);
  });

  it("adversarial agent definition: no env values/keys, no arg values; launch shape is the A3 projection", () => {
    const report = buildDebugReport({
      platform: "linux",
      arch: "x64",
      pathDirs: [],
      workspaceFolders: [],
      configLayers: {},
      catalogEntries: adversarialEntries,
      agentInfo: {},
    });
    const serialized = JSON.stringify(report);
    assert.ok(!serialized.includes("tok"), "env value leaked");
    assert.ok(!serialized.includes("abc123"), "arg value leaked");
    assert.ok(!serialized.includes("SECRET"), "env key leaked");
    assert.ok(!serialized.includes("OTHER"), "env key leaked");
    assert.deepStrictEqual(report.agents, [
      { name: "demo-agent", command: "demo-agent", argCount: 4, hasEnv: true, hasDisplayName: true },
    ]);
  });

  it("raw inspect object → only layer booleans, no scope values", () => {
    const report = buildDebugReport({
      platform: "linux",
      arch: "x64",
      pathDirs: [],
      workspaceFolders: [],
      configLayers: {
        key: "agents",
        globalValue: { "demo-agent": { command: "/secret/path/demo-agent" } },
        workspaceValue: undefined,
        workspaceFolderValue: undefined,
        defaultValue: { "demo-agent": { command: "demo-agent" } },
      },
      catalogEntries: [],
      agentInfo: {},
    });
    assert.deepStrictEqual(report.configLayers, { global: true, workspace: false, workspaceFolder: false });
    const serialized = JSON.stringify(report);
    assert.ok(!serialized.includes("/secret/path"), "inspect value leaked");
    assert.ok(!serialized.includes("defaultValue"), "raw inspect key leaked");
  });

  it("PATH dirs only: no KEY= substrings from poisoned env-like entries", () => {
    const report = buildDebugReport({
      platform: "linux",
      arch: "x64",
      pathDirs: ["/a/bin", "/usr/bin", "/home/u,HOME=/x"],
      workspaceFolders: [],
      configLayers: {},
      catalogEntries: [],
      agentInfo: {},
    });
    const serialized = JSON.stringify(report);
    assert.ok(!serialized.includes("HOME="), "env-style KEY= substring leaked");
    assert.deepStrictEqual(report.searchPath, ["/a/bin", "/usr/bin"]);
  });

  it("malformed inputs degrade to omission, never throw", () => {
    const report = buildDebugReport({
      platform: 42 as unknown as string,
      arch: undefined as unknown as string,
      pathDirs: ["/bin", 7, null] as unknown as string[],
      workspaceFolders: [{ name: "ok", path: "/w" }, { name: 3 }, "junk"] as unknown as { name: string; path: string }[],
      configLayers: "junk" as unknown as object,
      catalogEntries: [
        { name: "good", agentDefinition: { command: "c" } },
        { name: "no-recipe" },
        "junk",
      ] as unknown as DebugReportInputs["catalogEntries"],
      agentInfo: { "demo-agent": { name: "demo-agent", version: "1.2.3" }, bad: { name: 1 } } as unknown as Record<
        string,
        { name: string; version: string }
      >,
    });
    assert.deepStrictEqual(report.platform, "");
    assert.deepStrictEqual(report.arch, "");
    assert.deepStrictEqual(report.searchPath, ["/bin"]);
    assert.deepStrictEqual(report.workspaceFolders, [{ name: "ok", path: "/w" }]);
    assert.deepStrictEqual(report.configLayers, { global: false, workspace: false, workspaceFolder: false });
    assert.deepStrictEqual(report.agents, [
      { name: "good", command: "c", argCount: 0, hasEnv: false, hasDisplayName: false },
    ]);
    assert.deepStrictEqual(report.agentInfo, { "demo-agent": { name: "demo-agent", version: "1.2.3" } });
  });

  it("workspace folder table: malformed entries drop, valid ones survive", () => {
    const cases: { label: string; raw: unknown; expected: { name: string; path: string }[] }[] = [
      { label: "undefined", raw: undefined, expected: [] },
      { label: "non-array string", raw: "junk", expected: [] },
      { label: "plain object", raw: { name: "x", path: "/x" }, expected: [] },
      {
        label: "mixed malformed and valid entries",
        raw: [
          null,
          "junk",
          [],
          { name: "only-name" },
          { path: "/only-path" },
          { name: 1, path: "/w" },
          { name: "ok", path: "/w" },
        ],
        expected: [{ name: "ok", path: "/w" }],
      },
      { label: "empty strings are strings", raw: [{ name: "", path: "" }], expected: [{ name: "", path: "" }] },
    ];
    for (const c of cases) {
      const report = buildDebugReport(baseInput({
        workspaceFolders: c.raw as DebugReportInputs["workspaceFolders"],
      }));
      assert.deepStrictEqual(report.workspaceFolders, c.expected, c.label);
    }
  });

  it("debug launch shape table: malformed catalog entries drop, valid projections survive", () => {
    const cases: { label: string; raw: unknown; expected: unknown[] }[] = [
      { label: "undefined", raw: undefined, expected: [] },
      { label: "non-array string", raw: "junk", expected: [] },
      { label: "plain object", raw: { name: "demo-agent" }, expected: [] },
      {
        label: "mixed malformed and valid entries",
        raw: [
          null,
          "junk",
          [],
          { name: "no-agent-definition" },
          { name: 1, agentDefinition: { command: "c" } },
          { name: "null-command", agentDefinition: null },
          { name: "bad-command", agentDefinition: { command: 1 } },
          { name: "ok", agentDefinition: { command: "c" } },
        ],
        expected: [{ name: "ok", command: "c", argCount: 0, hasEnv: false, hasDisplayName: false }],
      },
      {
        label: "defaults for malformed args, env and displayName",
        raw: [{ name: "defaults", agentDefinition: { command: "c", args: "nope", env: "nope", displayName: 1 } }],
        expected: [{ name: "defaults", command: "c", argCount: 0, hasEnv: false, hasDisplayName: false }],
      },
      {
        label: "full projection",
        raw: [{ name: "full", agentDefinition: { command: "c", args: ["a", "b"], env: {}, displayName: "Full" } }],
        expected: [{ name: "full", command: "c", argCount: 2, hasEnv: true, hasDisplayName: true }],
      },
    ];
    for (const c of cases) {
      const report = buildDebugReport(baseInput({ catalogEntries: c.raw }));
      assert.deepStrictEqual(report.agents, c.expected, c.label);
    }
  });
});

describe("buildDebugReport sanitization — prototype-named agents", () => {
  it("keeps own agentInfo entries for __proto__/constructor and reads only own protocol records", () => {
    const report = buildDebugReport(baseInput({
      catalogEntries: [
        { name: "__proto__", agentDefinition: { command: "p" } },
        { name: "constructor", agentDefinition: { command: "c" } },
        { name: "normal", agentDefinition: { command: "n" } },
      ],
      agentInfo: JSON.parse('{"__proto__":{"name":"P","version":"1.0"},"constructor":{"name":"C","version":"2.0"},"normal":{"name":"N","version":"3.0"}}'),
      protocolInfo: JSON.parse('{"__proto__":{"version":2,"fellBackFromV2":true},"normal":{"version":1,"fellBackFromV2":false}}'),
    }));
    assert.deepStrictEqual(Object.keys(report.agentInfo).sort(), ["__proto__", "constructor", "normal"]);
    assert.deepStrictEqual(report.agentInfo["__proto__"], { name: "P", version: "1.0", protocolVersion: 2, fellBackFromV2: true });
    assert.deepStrictEqual(report.agentInfo["constructor"], { name: "C", version: "2.0" }, "no inherited protocol record");
    assert.deepStrictEqual(report.agentInfo["normal"], { name: "N", version: "3.0", protocolVersion: 1 });
    assert.deepStrictEqual(report.agents.map((agent) => agent.name), ["__proto__", "constructor", "normal"]);
  });
});
