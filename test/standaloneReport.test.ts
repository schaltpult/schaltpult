// 45-03 (LOG-04/T-45-07): dedicated sanitization oracle for the standalone
// report. Structural allow-list walk copied from the debugReport suite —
// substring bans are only a secondary check, never the whole gate.

import assert from "node:assert/strict";
import { buildStandaloneReport, type StandaloneReportInputs } from "../src/server/standaloneReport.js";

/** Nested key allow-list: every key reachable in a serialized report. */
const ALLOWED_KEYS: Record<string, string[]> = {
  "": ["server", "project"],
  server: ["platform", "arch", "pathDirs", "clientVersion"],
  project: ["projectId", "layers", "launchShapes", "agentInfo"],
  "project.layers": ["global", "project"],
  "project.launchShapes": ["name", "command", "argCount", "hasEnv", "hasDisplayName"],
  "project.agentInfo": ["agentName", "name", "version", "protocolVersion", "fellBackFromV2"],
};

function collectFindings(value: unknown, path: string, findings: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) collectFindings(item, path, findings);
    return;
  }
  if (typeof value === "object" && value !== null) {
    const allowed = ALLOWED_KEYS[path] ?? [];
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (!allowed.includes(key)) {
        findings.push(`unexpected key "${key}" under "${path}"`);
      }
      collectFindings(child, path === "" ? key : `${path}.${key}`, findings);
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
      env: { SECRET_TOKEN: "tok", OTHER_SECRET: "xyz" },
      displayName: "Demo Agent",
    },
  },
];

const baseInput = (): StandaloneReportInputs => ({
  server: {
    platform: "linux",
    arch: "x64",
    pathDirs: ["/usr/bin", "/a/bin"],
    clientVersion: "1.2.3",
  },
  project: {
    projectId: "proj-1",
    layers: { global: true, project: false },
    catalogEntries: adversarialEntries,
    agentInfo: { "demo-agent": { name: "demo-agent", version: "1.2.3" } },
  },
});

describe("buildStandaloneReport sanitization (LOG-04)", () => {
  it("structural allow-list: every key ∈ expected set, every leaf is primitive", () => {
    const report = buildStandaloneReport(baseInput());
    const serialized = JSON.stringify(report);
    assertStructuralAllowList(report, serialized);
    assert.equal(report.server.platform, "linux");
    assert.equal(report.server.arch, "x64");
    assert.equal(report.server.clientVersion, "1.2.3");
    assert.deepStrictEqual(report.server.pathDirs, ["/usr/bin", "/a/bin"]);
    assert.equal(report.project?.projectId, "proj-1");
  });

  it("adversarial agent definition: no env values/keys, no arg values, no args/env/settings/full-environment keys", () => {
    const report = buildStandaloneReport(baseInput());
    const serialized = JSON.stringify(report);
    assert.ok(!serialized.includes("tok"), "env/arg value leaked");
    assert.ok(!serialized.includes("abc123"), "arg value leaked");
    assert.ok(!serialized.includes("xyz"), "env value leaked");
    assert.ok(!serialized.includes("SECRET_TOKEN"), "env key leaked");
    assert.ok(!serialized.includes("OTHER_SECRET"), "env key leaked");
    for (const forbidden of ["\"args\"", "\"env\"", "\"settings\"", "\"environment\"", "\"process\"", "\"raw\""]) {
      assert.ok(!serialized.includes(forbidden), `${forbidden} key leaked`);
    }
    assert.deepStrictEqual(report.project?.launchShapes, [
      { name: "demo-agent", command: "demo-agent", argCount: 4, hasEnv: true, hasDisplayName: true },
    ]);
  });

  it("PATH dirs only: no KEY= substrings from poisoned env-like entries", () => {
    const input = baseInput();
    input.server.pathDirs = ["/a/bin", "/usr/bin", "/home/u,HOME=/x", "HOME=/secret"];
    const report = buildStandaloneReport(input);
    const serialized = JSON.stringify(report);
    assert.ok(!serialized.includes("HOME="), "env-style KEY= substring leaked");
    assert.deepStrictEqual(report.server.pathDirs, ["/a/bin", "/usr/bin"]);
  });

  it("layers are booleans only and agentInfo carries agentName/name/version", () => {
    const report = buildStandaloneReport(baseInput());
    assert.deepStrictEqual(report.project?.layers, { global: true, project: false });
    assert.deepStrictEqual(report.project?.agentInfo, [{ agentName: "demo-agent", name: "demo-agent", version: "1.2.3" }]);
  });

  it("no project input: server facts only, project section omitted", () => {
    const report = buildStandaloneReport({ server: baseInput().server });
    assert.deepStrictEqual(Object.keys(report), ["server"]);
    assert.ok(!("project" in report));
    assertStructuralAllowList(report, JSON.stringify(report));
  });

  it("malformed inputs degrade to omission, never throw", () => {
    const report = buildStandaloneReport({
      server: {
        platform: 42 as unknown as string,
        arch: undefined as unknown as string,
        pathDirs: ["/bin", 7, null] as unknown as string[],
        clientVersion: { x: 1 } as unknown as string,
      },
      project: {
        projectId: 7 as unknown as string,
        layers: "junk" as unknown as object,
        catalogEntries: [
          { name: "good", agentDefinition: { command: "c" } },
          { name: "no-recipe" },
          "junk",
          { name: "bad-args", agentDefinition: { command: "c", args: "not-an-array", env: "nope" } },
        ] as unknown as unknown[],
        agentInfo: { "demo-agent": { name: "demo-agent", version: "1" }, bad: { name: 1 } } as unknown as Record<
          string,
          { name: string; version: string }
        >,
      },
    });
    assert.deepStrictEqual(report.server, { platform: "", arch: "", pathDirs: ["/bin"], clientVersion: "" });
    assert.deepStrictEqual(report.project?.projectId, "");
    assert.deepStrictEqual(report.project?.layers, { global: false, project: false });
    assert.deepStrictEqual(report.project?.launchShapes, [
      { name: "good", command: "c", argCount: 0, hasEnv: false, hasDisplayName: false },
      { name: "bad-args", command: "c", argCount: 0, hasEnv: false, hasDisplayName: false },
    ]);
    assert.deepStrictEqual(report.project?.agentInfo, [{ agentName: "demo-agent", name: "demo-agent", version: "1" }]);
    assertStructuralAllowList(report, JSON.stringify(report));
  });

  it("standalone launch shape table: malformed catalog entries drop, valid projections survive", () => {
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
    const project = baseInput().project!;
    for (const c of cases) {
      const report = buildStandaloneReport({ server: baseInput().server, project: { ...project, catalogEntries: c.raw } });
      assert.deepStrictEqual(report.project?.launchShapes, c.expected, c.label);
    }
  });
});
