// AGT-01/AGT-02: catalog read over user-defined schaltpult.agents entries (no shipped default).

import assert from "node:assert";
import { getCatalog, agentDefinitionEntryRevision } from "../src/discovery/catalog.js";
import type { Log } from "../src/util/log.js";
const collectLog = (sink: (line: string) => void): Log => ({ error: sink, warn: sink, info: sink, debug: sink });

const logs: string[] = [];
const log = collectLog((line) => logs.push(line));

describe("getCatalog", () => {
  beforeEach(() => logs.length = 0);

  it("no user setting: an empty catalog", () => {
    const catalog = getCatalog({}, log);
    assert.deepStrictEqual(catalog, []);
    assert.strictEqual(logs.length, 0);
  });

  it("user entries are merged and sorted by name", () => {
    const catalog = getCatalog(
      {
        agents: {
          "demo-agent": { command: "/usr/local/bin/demo-agent", args: ["--acp", "--verbose"] },
          foo: { command: "foo-agent" },
        },
      },
      log,
    );
    assert.deepStrictEqual(catalog.map((e) => e.name), ["demo-agent", "foo"]);
    assert.deepStrictEqual(catalog[0].agentDefinition, { command: "/usr/local/bin/demo-agent", args: ["--acp", "--verbose"] });
    assert.deepStrictEqual(catalog[1].agentDefinition, { command: "foo-agent" });
  });

  it("explicitly empty user object {} is skipped with the missing-string-command warning", () => {
    const catalog = getCatalog({ agents: { "demo-agent": {} } }, log);
    assert.deepStrictEqual(catalog, []);
    assert.strictEqual(logs.length, 1);
    assert.match(logs[0], /demo-agent.*missing string "command"/);
  });

  it("malformed entries (non-object values) are skipped with a log line, never crash", () => {
    const catalog = getCatalog(
      { agents: { "demo-agent": "not-an-object", evil: 42, arr: ["nope"], nil: null } },
      log,
    );
    assert.deepStrictEqual(catalog, []);
    assert.strictEqual(logs.length, 4);
    for (const line of logs) assert.match(line, /evil|arr|nil|demo-agent/);
  });

  it("user entry without a string command is skipped", () => {
    const catalog = getCatalog({ agents: { bad: { args: ["x"] } } }, log);
    assert.deepStrictEqual(catalog, []);
    assert.ok(logs.some((l) => l.includes("bad")));
  });
});

describe("canonical agent definition revision", () => {
  it("an own __proto__ env key participates in the hash", () => {
    const first = JSON.parse('{"__proto__":"one"}') as Record<string, string>;
    const second = JSON.parse('{"__proto__":"two"}') as Record<string, string>;
    assert.notEqual(
      agentDefinitionEntryRevision("agent", { command: "/bin/agent", env: first }),
      agentDefinitionEntryRevision("agent", { command: "/bin/agent", env: second }),
    );
    // It is an own key, not a prototype mutation.
    assert.equal(Object.prototype.hasOwnProperty.call(first, "__proto__"), true);
  });
});
