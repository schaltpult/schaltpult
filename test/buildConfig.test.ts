// Tooling contract for the build and test configuration: npm script
// cross-references, shared mocha settings (no duplicated globs/timeouts),
// manifest schema and tsconfig emit flags. Guards against config drift
// between the checked-in files.
import assert from "node:assert/strict";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(__dirname, "..", "..");
const requireFromTest = createRequire(__filename);

interface MochaConfig {
  spec: string[];
  ignore?: string[];
  timeout: number;
  parallel?: boolean;
  jobs?: number;
  require: string[];
}

function readJsonc(file: string): unknown {
  const text = readFileSync(file, "utf8").replace(/"(?:\\.|[^"\\])*"|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m) => (m[0] === '"' ? m : ""));
  return JSON.parse(text);
}

// Require a config module with a temporary environment; config modules read
// env (root, buckets) at load time, so the cache entry is dropped around it.
function loadFresh<T>(file: string, env: Record<string, string | undefined> = {}): T {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  delete requireFromTest.cache[file];
  try {
    return requireFromTest(file) as T;
  } finally {
    delete requireFromTest.cache[file];
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const basePath = join(ROOT, "config/mochaBase.cjs");
const base = loadFresh<MochaConfig>(basePath);
const tiersPath = join(ROOT, "config/.mocharc.tiers.cjs");
const soakPath = join(ROOT, "config/.mocharc.soak.cjs");
const tuiPath = join(ROOT, "config/.mocharc.tui.cjs");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as { scripts: Record<string, string> };
const manifest = JSON.parse(readFileSync(join(ROOT, "test/test-tiers.json"), "utf8")) as {
  schema: number;
  buckets: string[];
  tests: Record<string, Record<string, string>>;
};

describe("build config", () => {
  describe("package.json", () => {
    it("references only npm scripts that exist", () => {
      const missing: string[] = [];
      for (const [script, command] of Object.entries(pkg.scripts)) {
        for (const match of command.matchAll(/\bnpm run ([\w:.-]+)/g)) {
          if (!(match[1] in pkg.scripts)) missing.push(`${script} -> ${match[1]}`);
        }
      }
      assert.deepEqual(missing, []);
    });

    it("points every --config flag at a checked-in config and keeps mocha settings out of scripts", () => {
      for (const [script, command] of Object.entries(pkg.scripts)) {
        for (const match of command.matchAll(/--config (\S+)/g)) {
          assert.ok(existsSync(join(ROOT, match[1])), `${script}: missing ${match[1]}`);
        }
        if (!/\bmocha\b/.test(command)) continue;
        assert.match(command, /--config config\/\.mocharc/, `${script} must use a checked-in mocha config`);
        assert.doesNotMatch(command, /--no-config|--timeout|--require|dist-test/, `${script} must not inline mocha settings`);
      }
    });
  });

  describe("mocha configs", () => {
    it("the full run is the shared base config unchanged", () => {
      const full = loadFresh<MochaConfig>(join(ROOT, "config/.mocharc.cjs"));
      assert.deepEqual(full, base);
      assert.deepEqual(base.spec, ["dist-test/**/*.test.js"]);
      assert.deepEqual(base.ignore, ["dist-test/test/soak/**"]);
    });

    it("the tier config spreads the base settings and loads the manifest-selected files", () => {
      const tiers = loadFresh<MochaConfig>(tiersPath, { ACP_TEST_BUCKETS: "P", ACP_TIERS_ROOT: undefined, ACP_TEST_MANIFEST: undefined });
      assert.equal(tiers.timeout, base.timeout);
      assert.equal(tiers.parallel, base.parallel);
      assert.equal(tiers.jobs, base.jobs);
      assert.deepEqual(tiers.ignore, base.ignore);
      assert.deepEqual(tiers.require.slice(0, -1), base.require.map((mod) => resolve(ROOT, mod)));
      assert.equal(tiers.require.at(-1), join(ROOT, "scripts/mocha-test-tiers.cjs"));

      const unit = new Set(globSync(base.spec, { cwd: ROOT, exclude: base.ignore }).map((f) => resolve(ROOT, f)));
      assert.ok(tiers.spec.length > 0);
      for (const file of tiers.spec) {
        assert.ok(unit.has(file), `${file} is not in the base unit spec`);
        const source = file.slice(join(ROOT, "dist-test/").length).replace(/\.js$/, ".ts");
        const buckets = manifest.tests[source];
        if (buckets !== undefined) assert.ok(Object.values(buckets).includes("P"), `${source} has no P test`);
      }
      const eOnly = Object.entries(manifest.tests).find(([, titles]) => !Object.values(titles).includes("P"));
      assert.ok(eOnly, "manifest should contain an E-only file to prove filtering");
      assert.ok(!tiers.spec.includes(join(ROOT, "dist-test", eOnly[0].replace(/\.ts$/, ".js"))));
    });

    it("the tier config honours ACP_TIERS_ROOT and reuses the base ignore", () => {
      const root = mkdtempSync(join(tmpdir(), "schaltpult-tiers-root-"));
      try {
        mkdirSync(join(root, "test"), { recursive: true });
        mkdirSync(join(root, "dist-test/test/soak"), { recursive: true });
        for (const file of ["a.test.js", "b.test.js", "c.test.js", "soak/s.soak.test.js"]) {
          writeFileSync(join(root, "dist-test/test", file), "");
        }
        writeFileSync(
          join(root, "test/test-tiers.json"),
          JSON.stringify({
            tests: {
              "test/a.test.ts": { "a > p": "P" },
              "test/b.test.ts": { "b > e": "E" },
              "test/soak/s.soak.test.ts": { "s > p": "P" },
            },
          }),
        );
        const tiers = loadFresh<MochaConfig>(tiersPath, { ACP_TIERS_ROOT: root, ACP_TEST_BUCKETS: "P", ACP_TEST_MANIFEST: undefined });
        assert.deepEqual(tiers.spec, [join(root, "dist-test/test/a.test.js"), join(root, "dist-test/test/c.test.js")]);
        assert.deepEqual(tiers.require, [
          ...base.require.map((mod) => join(root, mod)),
          join(ROOT, "scripts/mocha-test-tiers.cjs"),
        ]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("the soak and tui configs derive their require and timeouts from the base", () => {
      const soak = loadFresh<MochaConfig>(soakPath);
      assert.deepEqual(soak.spec, ["dist-test/test/soak/**/*.soak.test.js"]);
      assert.equal(soak.timeout, 300000);
      assert.deepEqual(soak.require, base.require);
      assert.equal(soak.parallel, undefined);

      const tui = loadFresh<MochaConfig>(tuiPath);
      assert.deepEqual(tui.spec, ["dist-test/test/tui*.test.js"]);
      assert.equal(tui.timeout, base.timeout);
      assert.deepEqual(tui.require, base.require);
      assert.equal(tui.parallel, undefined);
    });

    it("test-tiers.mjs and tsc-test.mjs do not re-declare the configs they read", () => {
      const tiersSource = readFileSync(join(ROOT, "scripts/test-tiers.mjs"), "utf8");
      assert.ok(!tiersSource.includes("dist-test/**"), "test-tiers.mjs must read the base spec/ignore");
      assert.doesNotMatch(tiersSource, /\b(10000|300000)\b/, "test-tiers.mjs must read the timeouts from the configs");
      const tscSource = readFileSync(join(ROOT, "scripts/tsc-test.mjs"), "utf8");
      assert.ok(!tscSource.includes("src/**/*.ts"), "tsc-test.mjs must read include from tsconfig.test.json");
      assert.ok(!tscSource.includes("test/**/*.ts"), "tsc-test.mjs must read include from tsconfig.test.json");
      assert.ok(!tscSource.includes("test/browser"), "tsc-test.mjs must read exclude from tsconfig.test.json");
    });
  });

  describe("test tier manifest", () => {
    it("keeps P, E and R as valid buckets", () => {
      assert.equal(manifest.schema, 1);
      assert.deepEqual(manifest.buckets, ["P", "E", "R"]);
    });
  });

  describe("tsconfig", () => {
    it("the root config never emits and the test config emits into dist-test", () => {
      const root = readJsonc(join(ROOT, "tsconfig.json")) as { compilerOptions: { noEmit?: boolean } };
      assert.equal(root.compilerOptions.noEmit, true);
      const test = readJsonc(join(ROOT, "tsconfig.test.json")) as { compilerOptions: { noEmit?: boolean; outDir: string } };
      assert.equal(test.compilerOptions.noEmit, false);
      assert.equal(test.compilerOptions.outDir, "dist-test");
      assert.ok(!existsSync(join(ROOT, "tsconfig.build.json")), "tsconfig.build.json is dead configuration");
    });
  });
});
