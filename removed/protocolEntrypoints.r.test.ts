// Extracted from ./protocolEntrypoints.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
// 18-04: static guards for the phase-18 protocol boundary — the "pin" suite
// proves the installed SDK tree matches the provenance recorded in sdkPin.ts
// (18-01's upgrade), the entrypoint scan enforces the single /unstable import
// specifier, and the bundle suite proves the extension graph stays off the
// stable root entrypoint and the MCP peer.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import { TESTED_SDK_INTEGRITY } from "./sdkPin.js";

const ROOT = path.resolve(__dirname, "..", "..");

/** Every .ts source file under a directory tree. */
function tsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsFiles(full));
    else if (entry.isFile() && entry.name.endsWith(".ts")) out.push(full);
  }
  return out;
}

/** SDK import specifiers found in one source text (from/require/import forms). */
function sdkSpecifiers(text: string): string[] {
  const specifiers: string[] = [];
  const re = /(?:from\s+|require\(\s*|import\(\s*)["'](@agentclientprotocol\/sdk[^"']*)["']/g;
  for (const m of text.matchAll(re)) specifiers.push(m[1]);
  return specifiers;
}

// Assembled at runtime: a literal experimental/v2 pattern here would match
// this file's own text in the whole-source check below.
const RE_EXPERIMENTAL = new RegExp("@agentclientprotocol" + "[^\\s\"'`]*experimental");
const RE_V2 = new RegExp("@agentclientprotocol" + "[^\\s\"'`]*/v2/");
// Assembled at runtime for the same reason: this file must not itself match
// the whole-source scans below.
const V2_ENTRYPOINT = ["@agentclientprotocol", "sdk", "experimental", "v2", "unstable"].join("/");

describe("protocol entrypoint guards (18-04)", () => {
  describe("pin: installed tree matches the recorded provenance", () => {

    it("pin: generated SessionUpdate mirror header matches the SDK integrity (18-02)", () => {
      const mirror = readFileSync(path.join(ROOT, "src/protocol/sessionUpdateMirror.ts"), "utf8");
      const header = /^\/\/ SDK integrity: (\S+)/m.exec(mirror);
      assert.ok(header, "sessionUpdateMirror.ts must record the SDK integrity it was generated from");
      assert.equal(header[1], TESTED_SDK_INTEGRITY, "an SDK bump without mirror regeneration fails here");
    });

    it("pin: the tsconfig paths target for /unstable exists (IN-06)", () => {
      const dts = path.join(ROOT, "node_modules", "@agentclientprotocol", "sdk", "dist", "v1", "unstable", "acp.d.ts");
      assert.ok(existsSync(dts), `${path.relative(ROOT, dts)} is missing — the tsconfig.json paths pin for @agentclientprotocol/sdk/unstable is stale`);
    });
  });

  describe("entrypoint scan: one v1 specifier, a confined v2 specifier (PROT-01b/D14)", () => {

    // Guard-is-wired proof: the scanner must flag a planted bad specifier.
    it("the scanner flags root and experimental specifiers (guard wired)", () => {
      // Assembled at runtime: the literal specifiers must not appear in this
      // file's own text, or the scan suites above would (correctly) flag it.
      const root = "@agentclientprotocol/sdk";
      const bad = [
        `import { x } from "${root}";`,
        `const y = require("${root}/experimental");`,
        `await import("${root}/v2/unstable");`,
      ].join("\n");
      assert.deepEqual(sdkSpecifiers(bad), [
        "@agentclientprotocol/sdk",
        `${root}/experimental`,
        `${root}/v2/unstable`,
      ]);
      assert.ok(RE_EXPERIMENTAL.test(bad));
      assert.ok(RE_V2.test(bad));
    });
  });
});
