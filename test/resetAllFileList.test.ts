// Reset-all: the named-file lists cover every file the server writes. This reads
// the TypeScript sources, which works only on Node (scripts/mocha-runtime-gate.cjs),
// so it is apart from the reset behaviour in serverResetAll.test.ts.

import assert from "node:assert/strict";
import { globSync } from "node:fs";
import { CONFIG_DIR_RESET_FILES, STATE_DIR_KEPT_FILES, STATE_DIR_RESET_FILES } from "../src/server/agentDefinitionStoreSupport.js";
import { LOCAL_SERVER_FILE } from "../src/util/localServer.js";
import { callSites, stringConstants } from "./support/sourceScan.js";

describe("reset-all file list", () => {
  it("every static writeAtomicFile target under src/server is in the exported lists; dynamic targets are only the config and credential paths", () => {
    const known = new Set<string>([...STATE_DIR_RESET_FILES, ...STATE_DIR_KEPT_FILES, ...CONFIG_DIR_RESET_FILES]);
    const targets: Array<{ file: string; line: number; name: string }> = [];
    const dynamic: Array<{ file: string; line: number; expression: string }> = [];
    for (const file of globSync("src/server/**/*.ts")) {
      const constants = new Map<string, string>(stringConstants(file).map((c) => [c.name, c.value]));
      constants.set("LOCAL_SERVER_FILE", LOCAL_SERVER_FILE); // imported, not declared here
      for (const call of callSites(file, "writeAtomicFile")) {
        const arg = call.args[1]?.trim() ?? "";
        const literal = /^(["'])(.*)\1$/.exec(arg);
        const name = literal?.[2] ?? constants.get(arg);
        if (name === undefined) dynamic.push({ file, line: call.line, expression: arg });
        else targets.push({ file, line: call.line, name });
      }
    }
    assert.ok(targets.length >= 8, `found ${targets.length} static writeAtomicFile call sites`);
    for (const { file, line, name } of targets) {
      assert.ok(known.has(name), `${file}:${line}: ${name} is not in the reset lists`);
    }
    assert.deepEqual(
      dynamic.map((entry) => `${entry.file}: ${entry.expression}`).sort(),
      [
        "src/server/authFile.ts: basename(path)",
        "src/server/config.ts: fileName",
      ],
      "only the credential file and the configured agents file have dynamic write targets",
    );
    const historyConstants = stringConstants("src/server/historyDocuments.ts").filter((c) => c.name.endsWith("_FILE"));
    assert.ok(historyConstants.length >= 6, `found ${historyConstants.length} history document files`);
    for (const { name, value } of historyConstants) {
      assert.ok(known.has(value), `history document ${value} (${name}) missing from the reset list`);
    }
    assert.ok(STATE_DIR_KEPT_FILES.includes("projects.json") && !STATE_DIR_RESET_FILES.includes("projects.json"));
  });
});
