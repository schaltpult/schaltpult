import assert from "node:assert/strict";
import { cloneAgentDefinition } from "../src/discovery/catalog.js";
import { omitKeys } from "../src/storage/jsonDocumentCodec.js";
import {
  normalizeStateDir,
  type ResolvedStateDir,
  type StateDirInput,
} from "../src/server/agentDefinitionStoreSupport.js";
import { isDirectoryLike, pathDirs } from "../src/util/pathDirs.js";

const documentExtras = (document: Record<string, unknown>): Record<string, unknown> => omitKeys(document, ["version", "projects"]);

describe("server store helpers", () => {
  describe("normalizeStateDir", () => {
    const cases: { name: string; input: StateDirInput; expected: ResolvedStateDir }[] = [
      { name: "absolute string", input: "/var/lib/schaltpult", expected: { ok: true, stateDir: "/var/lib/schaltpult" } },
      { name: "relative string", input: "state", expected: { ok: false, detail: "state root must be an absolute path" } },
      { name: "empty string", input: "", expected: { ok: false, detail: "state root must be an absolute path" } },
      {
        name: "ready result",
        input: { kind: "ready", stateDir: "/resolved/state", diagnostics: ["one"] },
        expected: { ok: true, stateDir: "/resolved/state" },
      },
      {
        name: "error result",
        input: { kind: "error", detail: "explicit refusal", diagnostics: [] },
        expected: { ok: false, detail: "explicit refusal" },
      },
    ];

    for (const { name, input, expected } of cases) {
      it(name, () => {
        assert.deepEqual(normalizeStateDir(input), expected);
      });
    }
  });

  describe("documentExtras", () => {
    it("only version and projects yields no extras", () => {
      assert.deepEqual(documentExtras({ version: 1, projects: {} }), {});
    });

    it("carries every other own key", () => {
      assert.deepEqual(
        documentExtras({ version: 1, projects: {}, owner: { label: "hand edit" }, schemaHint: "future" }),
        { owner: { label: "hand edit" }, schemaHint: "future" },
      );
    });

    it("keeps an own __proto__ key as data without polluting the prototype", () => {
      const parsed = JSON.parse('{"version":1,"projects":{},"__proto__":{"polluted":true}}') as Record<string, unknown>;
      const extras = documentExtras(parsed);
      assert.equal(Object.hasOwn(extras, "__proto__"), true);
      assert.deepEqual(extras["__proto__"], { polluted: true });
      assert.equal(Object.getPrototypeOf(extras), Object.prototype);
      assert.equal(({} as Record<string, unknown>).polluted, undefined);
    });
  });

  describe("isDirectoryLike", () => {
    const cases: { name: string; value: string; expected: boolean }[] = [
      { name: "posix absolute", value: "/usr/local/bin", expected: true },
      { name: "windows drive with backslash", value: "C:\\tools\\bin", expected: true },
      { name: "windows drive with slash", value: "D:/tools", expected: true },
      { name: "windows drive without separator", value: "C:tools", expected: false },
      { name: "relative path", value: "relative/path", expected: false },
      { name: "absolute path without =", value: "/usr/bin", expected: true },
      { name: "env-style assignment", value: "KEY=/usr/bin", expected: false },
      { name: "absolute path containing =", value: "/tmp/KEY=value", expected: false },
      { name: "empty string", value: "", expected: false },
    ];

    for (const { name, value, expected } of cases) {
      it(name, () => {
        assert.equal(isDirectoryLike(value), expected);
      });
    }
  });

  describe("pathDirs", () => {
    it("keeps only absolute directory-looking strings", () => {
      assert.deepEqual(pathDirs(["/usr/bin", 7, null, "relative", "A=B", "D:\\tools"]), ["/usr/bin", "D:\\tools"]);
    });

    it("empty array", () => {
      assert.deepEqual(pathDirs([]), []);
    });

    const nonArrayCases: { name: string; value: unknown }[] = [
      { name: "undefined", value: undefined },
      { name: "null", value: null },
      { name: "string", value: "/usr/bin" },
      { name: "object", value: { 0: "/usr/bin" } },
    ];
    for (const { name, value } of nonArrayCases) {
      it(`non-array: ${name}`, () => {
        assert.deepEqual(pathDirs(value), []);
      });
    }
  });

  describe("cloneAgentDefinition", () => {
    it("copies args and env", () => {
      const source = { command: "agent", args: ["--acp"], env: { TOKEN: "x" }, displayName: "Agent", protocol: "v2" as const };
      const clone = cloneAgentDefinition(source);
      assert.deepEqual(clone, source);
      assert.notEqual(clone.args, source.args);
      assert.notEqual(clone.env, source.env);
      clone.args!.push("--extra");
      clone.env!.TOKEN = "changed";
      assert.deepEqual(source.args, ["--acp"]);
      assert.deepEqual(source.env, { TOKEN: "x" });
    });

    it("omits undefined fields", () => {
      assert.deepEqual(cloneAgentDefinition({ command: "agent" }), { command: "agent" });
    });
  });
});
