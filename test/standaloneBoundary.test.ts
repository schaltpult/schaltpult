// 40-16-01: shared-adapter graph proof. Compiles the real webpack targets and
// inspects module metadata — no bundle substring bans and no source-similarity
// claim. Both host graphs must consume the shared application/facts/presenter
// exactly once, and both delivered presentation graphs must consume the one
// shared mount. Forbidden imports must still abort the build.

import assert from "node:assert/strict";
import path from "node:path";
import webpack from "webpack";

type ModuleInfo = { request: string; resource: string | null };

const ROOT = process.cwd();

function compileNamed(name: string, entryOverride?: string): Promise<{ modules: ModuleInfo[]; errors: Error[] }> {
  const configs: webpack.Configuration[] = require(path.join(ROOT, "webpack.config.js"));
  const config = configs.find((c) => c.name === name);
  assert.ok(config, `webpack.config.js must keep the named '${name}' config`);
  const cfg: webpack.Configuration = {
    ...config,
    ...(entryOverride !== undefined ? { entry: { main: entryOverride } } : {}),
    output: { ...config.output, path: "/" },
  };
  const compiler = webpack(cfg);
  const mem = new Map<string, string>();
  compiler.outputFileSystem = {
    join: path.join,
    mkdir: (_p: string, cb?: ((e?: Error | null) => void) | unknown) => { if (typeof cb === "function") cb(); },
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
        modules.push({ request: anyM.rawRequest ?? anyM.userRequest ?? "", resource: anyM.resource ?? null });
      }
      resolve({ modules, errors: stats!.compilation.getErrors() });
    });
  });
}

/** Count modules with a normalised resource suffix; must be exactly one. */
function countResource(modules: ModuleInfo[], suffix: string): number {
  return modules.filter((m) => m.resource !== null && m.resource.replace(/\\/g, "/").endsWith(suffix)).length;
}

function resources(modules: ModuleInfo[]): string {
  return modules.map((m) => (m.resource ?? "").replace(/\\/g, "/")).join("\n");
}

describe("standalone build boundaries", function () {
  this.timeout(240000);
  it("rejects a host-only browser entry", async () => {
    const configs: webpack.Configuration[] = require(path.join(process.cwd(), "webpack.config.js"));
    const config = configs.find(c => c.name === "webapp")!;
    const compiler = webpack({ ...config, entry: { main: path.join(process.cwd(), "test/fixtures/browserLeakEntry.ts") }, output: { ...config.output, path: path.join(process.cwd(), "dist-test/boundary") } });
    const result = await new Promise<Error | undefined>(resolve => compiler.run((error, stats) => { compiler.close(() => resolve(error ?? (stats?.hasErrors() ? new Error(stats.toString({ all: false, errors: true })) : undefined))); }));
    assert.ok(result, "forbidden host module must fail compilation");
  });

  it("both host graphs consume the shared application/facts/presenter exactly once", async () => {
    const native = await compileNamed("extension");
    const server = await compileNamed("server");
    for (const [label, graph] of [["native", native], ["standalone server", server]] as const) {
      assert.deepEqual(graph.errors.map(String), [], `${label} graph must compile without errors`);
      for (const shared of ["src/application/chatApplication.ts", "src/application/projectFacts.ts", "src/presentation/chatViewPresenter.ts"]) {
        assert.equal(countResource(graph.modules, shared), 1, `${label} must consume exactly one ${shared}`);
      }
    }
  });

  it("both presentation graphs consume the single shared Chat mount", async () => {
    const nativeView = await compileNamed("webview");
    const webapp = await compileNamed("webapp");
    for (const [label, graph] of [["native renderer", nativeView], ["browser app", webapp]] as const) {
      assert.deepEqual(graph.errors.map(String), [], `${label} graph must compile without errors`);
      assert.equal(countResource(graph.modules, "src/webview/chatMount.ts"), 1, `${label} must mount the shared Chat view exactly once`);
    }
  });

  it("the browser app graph carries no standalone server, SDK, ws or vscode construction", async () => {
    const webapp = await compileNamed("webapp");
    const all = resources(webapp.modules);
    for (const forbidden of ["src/server/", "src/processTree/", "node_modules/ws/", "node_modules/@agentclientprotocol/"]) {
      assert.ok(!all.includes(forbidden), `browser app graph must exclude ${forbidden}`);
    }
    for (const m of webapp.modules) {
      assert.notEqual(m.request, "vscode", "browser app must not import vscode");
      assert.ok(!m.request.startsWith("node:"), `browser app must not import ${m.request}`);
    }
  });
});
