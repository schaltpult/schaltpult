// 06.2-18 (R04/A07): the browser runtime dependency boundary — a real webpack
// compilation of the webview entry, inspected via module metadata (not
// substring bans on bundle bytes). The graph must contain the pure shared
// modules and must never contain host/SDK/Node/VS Code construction code;
// erased type-only imports produce no module, which is exactly the
// classification this test pins.

import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import webpack from "webpack";
import { parseElicitationSchema, validateFormAnswer } from "../src/presentation/elicitationForm.js";
import { isSafePattern } from "../src/presentation/patternSafety.js";

// Mocha runs from the repo root; dist-test output has no webpack.config.js.
const ROOT = process.cwd();

/** Host-only modules that must never appear in the webview runtime graph. */
const HOST_ONLY = [
  /src[\\/]connection[\\/]/,
  /src[\\/]chat[\\/]chatAggregate\.ts$/,
  /src[\\/]extension\.ts$/,
  /src[\\/]protocol[\\/]/,
  /src[\\/]processTree[\\/]/,
  /node_modules[\\/]@agentclientprotocol/,
];
/** Node-only builtins (web target must not gain runtime construction code). */
const NODE_ONLY_REQUESTS = /^(node:|child_process|fs|net|os|path|worker_threads|process)$/;

type ModuleInfo = { request: string; resource: string | null };

function compileWebview(entryOverride?: string): Promise<{ modules: ModuleInfo[]; errors: Error[] }> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const configs = require(path.join(ROOT, "webpack.config.js"));
  const config = (configs as webpack.Configuration[]).find((c) => c.name === "webview");
  assert.ok(config, "webpack.config.js must keep the named 'webview' config");
  const cfg: webpack.Configuration = {
    ...config,
    ...(entryOverride !== undefined ? { entry: { webview: entryOverride } } : {}),
    output: { ...config.output, path: "/" },
    // The shipped config's persistent cache, under names of our own: the real
    // graph and the planted-leak graph each keep a warm pack, and neither
    // shares a pack with a real build running alongside. WebviewBoundaryGate
    // walks every module at finishModules, cached ones included.
    cache: config.cache && { ...(config.cache as object), name: entryOverride === undefined ? "boundary-test-webview" : "boundary-test-leak" } as webpack.Configuration["cache"],
  };
  const compiler = webpack(cfg);
  // In-memory output: nothing is written to the real dist/.
  const mem = new Map<string, string>();
  compiler.outputFileSystem = {
    join: path.join,
    mkdir: (_p: string, cb?: ((e?: Error | null) => void) | unknown) => {
      if (typeof cb === "function") cb();
    },
    mkdirp: (_p: string, cb: (e?: Error | null) => void) => cb(),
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
  return new Promise((resolve, reject) => {
    compiler.run((err, stats) => {
      compiler.close(() => {});
      if (err) return reject(err);
      const modules: ModuleInfo[] = [];
      for (const m of stats!.compilation.modules) {
        const anyM = m as unknown as { rawRequest?: string; userRequest?: string; resource?: string };
        modules.push({
          request: anyM.rawRequest ?? anyM.userRequest ?? "",
          resource: anyM.resource ?? null,
        });
      }
      resolve({ modules, errors: stats!.compilation.getErrors() });
    });
  });
}

describe("browser dependency boundary (R04/A07)", function () {
  this.timeout(120000);
  // Compiled once, on first use: the form-rules tests below do not need the
  // graph, so a run that selects only them (the P tier) skips the compile.
  let graph: Promise<ModuleInfo[]> | undefined;
  const webviewModules = (): Promise<ModuleInfo[]> => (graph ??= compileWebview().then((r) => r.modules));

  it("the real webview graph contains the pure shared modules", async () => {
    const modules = await webviewModules();
    const resources = modules.map((m) => m.resource ?? "").join("\n");
    for (const pure of [
      "src/presentation/sessionOptions.ts",
      "src/webview/statusBar.ts",
      "src/webview/timelineView.ts",
      "src/webview/toolRow.ts",
      "src/storage/dictionary.ts",
    ]) {
      assert.ok(resources.includes(pure), `expected pure shared module in the graph: ${pure}`);
    }
  });

  it("the real webview graph excludes host connection/SDK/Node/VS Code construction code", async () => {
    const modules = await webviewModules();
    for (const m of modules) {
      for (const banned of HOST_ONLY) {
        assert.ok(m.resource === null || !banned.test(m.resource),
          `host-only module entered the browser graph: ${m.resource}`);
      }
      assert.ok(!NODE_ONLY_REQUESTS.test(m.request),
        `node-only runtime import in the browser graph: ${m.request}`);
      assert.ok(m.request !== "vscode", "vscode must be external to the extension config only");
    }
  });

  it("boundary gate is enforced at build time — a planted runtime connection import fails the webview build", async () => {
    await assert.rejects(
      () => compileWebview(path.join(ROOT, "test/fixtures/browserLeakEntry.ts")),
      /WebviewBoundary|connection|host-only/i,
      "webpack must reject host-only modules entering the webview graph",
    );
  });

  describe("shared form rules parity (host revalidation is the shared module)", () => {
    const schema = {
      type: "object",
      properties: {
        name: { type: "string", minLength: 2, pattern: "^[a-z]+$" },
        level: { type: "string", enum: ["low", "high"], default: "low" },
        count: { type: "integer", minimum: 0, maximum: 10 },
        flags: { type: "boolean" },
        weird: { type: "quux" },
        tags: { type: "array", items: { enum: ["a", "b"] }, maxItems: 2 },
      },
      required: ["name"],
    };

    it("required/default/empty: missing required rejected, defaults preserved, empty optional skipped", () => {
      const { fields, required } = parseElicitationSchema(schema);
      assert.deepEqual(required, ["name"]);
      const missing = validateFormAnswer(fields, required, {});
      assert.ok(!missing.ok && missing.ok === false && "name" in missing.errors);
      const ok = validateFormAnswer(fields, required, { name: "ab" });
      assert.ok(ok.ok);
      assert.ok(ok.ok && !("level" in ok.values), "unset default is omitted (agent-side default applies)");
      const empty = validateFormAnswer(fields, required, { name: "ab", level: "" });
      assert.ok(empty.ok, "empty optional string is skipped, not an error");
    });

    it("unsupported property types are dropped at parse time, never fatal", () => {
      const { fields } = parseElicitationSchema(schema);
      assert.ok(!fields.some((f) => f.name === "weird"));
      const forged = validateFormAnswer(fields, ["name"], { name: "ab", weird: "x" });
      assert.ok(forged.ok && !("weird" in forged.values), "forged keys for dropped fields never cross revalidation");
    });

    it("constraint violations and malicious strings are rejected host-side", () => {
      const { fields, required } = parseElicitationSchema(schema);
      const bad = [
        { name: 42 }, { name: "A!" }, { count: 11 }, { count: 1.5 },
        { level: "nope" }, { tags: ["a", "b", "a"] }, { tags: ["zzz"] },
      ];
      for (const payload of bad) {
        const v = validateFormAnswer(fields, required, { name: "ab", ...payload } as Record<string, unknown>);
        assert.ok(!v.ok, `expected rejection for ${JSON.stringify(payload)}`);
      }
    });

    it("catastrophic-backtracking patterns are dropped (WR-03) — malicious pattern strings degrade to text", () => {
      assert.ok(!isSafePattern("(a+)+"));
      assert.ok(!isSafePattern("(a|a)*"));
      assert.ok(isSafePattern("^[a-z]+$"));
      const { fields } = parseElicitationSchema({
        type: "object",
        properties: { evil: { type: "string", pattern: "(a+)+$" } },
      });
      const evil = fields.find((f) => f.name === "evil");
      assert.ok(evil !== undefined && evil.control === "text" && evil.pattern === undefined,
        "risky pattern must be dropped, field stays renderable");
    });
  });
});
