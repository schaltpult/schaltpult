// AGT-05 (D-13): dedicated sanitization oracle for the debug report.
// Structural allow-list walk (independent-oracle style, test/mocks/safeHtml.ts
// precedent) — every key and leaf type is pinned; substring bans are only a
// secondary check, never the whole gate.

import assert from "node:assert/strict";
import { buildDebugReport, type DebugReportInputs } from "../src/util/debugReport.js";

/** Nested key allow-list: every key reachable in a serialized report. */
const ALLOWED_KEYS: Record<string, string[]> = {
  "": ["platform", "arch", "searchPath", "workspaceFolders", "configLayers", "agents", "agentInfo"],
  workspaceFolders: ["name", "path"],
  configLayers: ["global", "workspace", "workspaceFolder"],
  agents: ["name", "command", "argCount", "hasEnv", "hasDisplayName"],
  agentInfo: [], // keys are agent names (dynamic); leaf values checked by type
  "agentInfo.*": ["name", "version"],
};

function collectFindings(value: unknown, path: string, findings: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectFindings(item, path, findings);
    return;
  }
  if (typeof value === "object" && value !== null) {
    const allowed = ALLOWED_KEYS[path] ?? [];
    const dynamic = path === "agentInfo";
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (!dynamic && !allowed.includes(key)) {
        findings.push(`unexpected key "${key}" under "${path}"`);
      }
      collectFindings(child, dynamic ? "agentInfo.*" : path === "" ? key : `${path}.${key}`, findings);
    }
    return;
  }
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    findings.push(`non-primitive leaf at "${path}": ${typeof value}`);
  }
}

function assertStructuralAllowList(report: unknown, serialized: string): void {
  const findings: string[] = [];
  collectFindings(report, "", findings);
  assert.deepStrictEqual(findings, [], `structural violations in: ${serialized}`);
}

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
    assertStructuralAllowList(report, serialized);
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

  it("empty inputs: builds with empty arrays, no throw", () => {
    const report = buildDebugReport({
      platform: "",
      arch: "",
      pathDirs: [],
      workspaceFolders: [],
      configLayers: {},
      catalogEntries: [],
      agentInfo: {},
    });
    assert.deepStrictEqual(report.workspaceFolders, []);
    assert.deepStrictEqual(report.agents, []);
    assert.deepStrictEqual(report.agentInfo, {});
    assert.deepStrictEqual(report.searchPath, []);
    assertStructuralAllowList(report, JSON.stringify(report));
  });

  it("agentInfo mirrors the store exactly; never-connected agents are absent", () => {
    const report = buildDebugReport({
      platform: "linux",
      arch: "x64",
      pathDirs: [],
      workspaceFolders: [],
      configLayers: {},
      catalogEntries: [],
      agentInfo: { "demo-agent": { name: "demo-agent", version: "1.2.3" } },
    });
    assert.deepStrictEqual(report.agentInfo, { "demo-agent": { name: "demo-agent", version: "1.2.3" } });
    assert.ok(!("ghost" in report.agentInfo));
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
