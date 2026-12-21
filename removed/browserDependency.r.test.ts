// Extracted from ./browserDependency.test.ts by scripts/extract-r-tests.mjs — R-bucket tests only.
// Review, then: node scripts/test-tiers.mjs archive --bucket R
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

// Mocha runs from the repo root; dist-test output has no webpack.config.js.
const ROOT = process.cwd();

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

  it("type-only imports are erased — protocol.ts type surface costs no runtime module", async () => {
    const modules = await webviewModules();
    // src/wire/protocol.ts is type-imported by main.ts; if that import
    // were runtime, its own transitive host imports would appear above.
    const hasConnection = modules.some((m) => m.resource !== null && /src[\\/]connection[\\/]/.test(m.resource));
    assert.ok(!hasConnection, "connection.ts in the graph means a runtime (non-type) import leaked");
  });

  it("webview/protocol type surface no longer traces to connection.ts (provenance)", async () => {
    const source = await readFile(path.join(ROOT, "src", "wire", "protocol.ts"), "utf8");
    assert.ok(!/from "\.\.\/connection\.js"/.test(source),
      "protocol.ts must type-import from the pure domain module, not connection.ts");
  });
});
