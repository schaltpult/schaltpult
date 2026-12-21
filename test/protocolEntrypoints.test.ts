// 18-04: static guards for the phase-18 protocol boundary — the "pin" suite
// proves the installed SDK tree matches the provenance recorded in sdkPin.ts
// (18-01's upgrade), the entrypoint scan enforces the single /unstable import
// specifier, and the bundle suite proves the extension graph stays off the
// stable root entrypoint and the MCP peer.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import * as path from "node:path";
import webpack from "webpack";
import { HELPER_SOURCE_SDK_VERSION, TESTED_RFD_SHA256, TESTED_SDK_INTEGRITY, TESTED_SDK_VERSION } from "./sdkPin.js";

const ROOT = path.resolve(__dirname, "..", "..");

/** Installed SDK package.json via module resolution (its ./package.json subpath is not exported). */
function installedSdkPackage(): { version: string } {
  const unstable = require.resolve("@agentclientprotocol/sdk/unstable");
  // dist/v1/unstable/acp.js -> package root is three levels up
  const pkgPath = path.resolve(path.dirname(unstable), "..", "..", "..", "package.json");
  return JSON.parse(readFileSync(pkgPath, "utf8"));
}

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

/** Plan D14: the v2 entrypoint is confined to the v2 protocol layer and the
 * fake v2 agent fixture. Everything else stays on the v1 /unstable specifier. */
function v2EntrypointAllowed(file: string): boolean {
  const rel = path.relative(ROOT, file).split(path.sep).join("/");
  return rel.startsWith("src/protocol/v2/")
    || rel === "test/support/v2Agent.ts"
    || /^test\/[^/]*V2[^/]*\.test\.ts$/.test(rel);
}

let extensionModules: { resource: string | null }[] | undefined;

/** Compiles the named "extension" webpack config in memory (cached once). */
async function compileExtension(): Promise<{ resource: string | null }[]> {
  if (extensionModules) return extensionModules;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const configs = require(path.join(ROOT, "webpack.config.js"));
  const config = (configs as webpack.Configuration[]).find((c) => c.name === "extension");
  assert.ok(config, "webpack.config.js must keep the named 'extension' config");
  const compiler = webpack({ ...config, output: { ...config.output, path: "/" } });
  const mem = new Map<string, string>();
  compiler.outputFileSystem = {
    join: path.join,
    mkdir: (_p: unknown, cb?: unknown) => { if (typeof cb === "function") (cb as (e?: Error | null) => void)(); },
    mkdirp: (_p: unknown, cb: (e?: Error | null) => void) => cb(),
    writeFile: (f: string, d: string, cb: (e?: Error | null) => void) => { mem.set(f, d); cb(); },
    readFile: (f: string, cb: (e: Error | null, d?: string) => void) => {
      const v = mem.get(f);
      v !== undefined ? cb(null, v) : cb(new Error("not found"));
    },
    stat: (f: string, cb: (e: Error | null, s?: unknown) => void) => {
      const v = mem.get(f);
      v !== undefined ? cb(null, { isFile: () => true, isDirectory: () => false }) : cb(new Error("not found"));
    },
  } as never;
  const modules = await new Promise<{ resource: string | null }[]>((resolve, reject) => {
    compiler.run((err, stats) => {
      compiler.close(() => {});
      if (err) return reject(err);
      const errors = stats!.compilation.getErrors();
      if (errors.length > 0) return reject(errors[0]);
      resolve([...stats!.compilation.modules].map(
        (m) => ({ resource: (m as { resource?: string | null }).resource ?? null }),
      ));
    });
  });
  extensionModules = modules;
  return modules;
}

describe("protocol entrypoint guards (18-04)", () => {
  describe("pin: installed tree matches the recorded provenance", () => {
    it("pin: installed SDK version equals TESTED_SDK_VERSION", () => {
      assert.equal(installedSdkPackage().version, TESTED_SDK_VERSION);
    });

    it("pin: lockfile integrity equals TESTED_SDK_INTEGRITY", () => {
      const lock = JSON.parse(readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
      const entry = lock.packages["node_modules/@agentclientprotocol/sdk"];
      assert.ok(entry, "package-lock has no @agentclientprotocol/sdk entry");
      assert.equal(entry.version, TESTED_SDK_VERSION);
      assert.equal(entry.integrity, TESTED_SDK_INTEGRITY);
    });

    it("pin: RFD snapshot sha256 equals TESTED_RFD_SHA256", () => {
      const bytes = readFileSync(path.join(ROOT, "test/fixtures/protocol/rfd/subagents-2026-10-30.md"));
      const digest = createHash("sha256").update(bytes).digest("hex");
      assert.equal(digest, TESTED_RFD_SHA256);
    });

    it("pin: prelude header names the SDK its helpers were copied from (18-02)", () => {
      const prelude = readFileSync(path.join(ROOT, "src/protocol/mirrorPrelude.ts"), "utf8");
      const source = /^\/\/ Source: helper semantics copied from @agentclientprotocol\/sdk@(\S+) dist\/core\/schema-deserialize\.js/m.exec(prelude);
      assert.ok(source, "mirrorPrelude.ts must name the SDK version its helpers were copied from");
      assert.equal(source[1], HELPER_SOURCE_SDK_VERSION);
    });
  });

  describe("entrypoint scan: one v1 specifier, a confined v2 specifier (PROT-01b/D14)", () => {
    it("every SDK import specifier is /unstable, or the v2 entrypoint inside the v2 layer", () => {
      for (const tree of ["src", "test"]) {
        for (const file of tsFiles(path.join(ROOT, tree))) {
          for (const specifier of sdkSpecifiers(readFileSync(file, "utf8"))) {
            if (specifier === "@agentclientprotocol/sdk/unstable") continue;
            assert.equal(
              specifier,
              V2_ENTRYPOINT,
              `${path.relative(ROOT, file)} imports ${specifier} — only /unstable and the v2 entrypoint are allowed`,
            );
            assert.ok(
              v2EntrypointAllowed(file),
              `${path.relative(ROOT, file)} may not import the v2 entrypoint`,
            );
          }
        }
      }
    });

    it("the v2 entrypoint is referenced only in src/protocol/v2 and its fake agent", () => {
      for (const tree of ["src", "test"]) {
        for (const file of tsFiles(path.join(ROOT, tree))) {
          if (v2EntrypointAllowed(file)) continue;
          const text = readFileSync(file, "utf8");
          assert.ok(
            !RE_EXPERIMENTAL.test(text),
            `${path.relative(ROOT, file)} references an experimental SDK entrypoint`,
          );
          assert.ok(
            !RE_V2.test(text),
            `${path.relative(ROOT, file)} references a v2 SDK entrypoint`,
          );
        }
      }
      // Guard wired: the allowed layer is not silently empty.
      assert.ok(
        sdkSpecifiers(readFileSync(path.join(ROOT, "src/protocol/v2/initialize.ts"), "utf8")).includes(V2_ENTRYPOINT),
        "the v2 protocol layer must import the v2 entrypoint",
      );
    });
  });

  describe("bundle graph: extension config (A1 — peer not bundled)", function () {
    this.timeout(180000);
    it("bundles the /unstable SDK but never the stable root entrypoint or @modelcontextprotocol", async () => {
      const modules = await compileExtension();
      const resources = modules.map((m) => m.resource ?? "");
      assert.ok(
        resources.some((r) => /node_modules[\\/]@agentclientprotocol[\\/]sdk[\\/]dist[\\/]v1[\\/]unstable[\\/]/.test(r)),
        "guard wired: the /unstable SDK must be in the extension graph",
      );
      for (const banned of [
        /node_modules[\\/]@agentclientprotocol[\\/]sdk[\\/]dist[\\/]v1[\\/]stable[\\/]/,
        /node_modules[\\/]@modelcontextprotocol[\\/]/,
      ]) {
        const offender = resources.find((r) => banned.test(r));
        assert.ok(!offender, `module entered the extension graph: ${offender}`);
      }
    });
  });
});
