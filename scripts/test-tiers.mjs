#!/usr/bin/env node
// Test tier tooling: maintain the test tier manifest, install the mocha
// tier filter and npm scripts, and archive removed test files.
//
// Usage:
//   node scripts/test-tiers.mjs report             # stats + match report, no writes
//   node scripts/test-tiers.mjs manifest           # write test/test-tiers.json
//   node scripts/test-tiers.mjs manifest --check   # fail if the manifest is stale
//   node scripts/test-tiers.mjs install            # write mocharc, plugin, npm scripts
//   node scripts/test-tiers.mjs verify             # run the tier scripts and compare counts
//   node scripts/test-tiers.mjs archive            # dry-run: list pure-R files that can be archived
//   node scripts/test-tiers.mjs archive --apply    # move them to removed/
//   node scripts/extract-r-tests.mjs               # split R tests out of mixed files so archive can take them
//   node scripts/test-tiers.mjs all                # manifest + install
//
// Options: --root <dir>, --no-build, --report <file>, --apply,
//          --archive-dir <dir>, --bucket <P,E,R> (archive; default R).
import { createRequire } from "node:module";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, globSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { glob } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const opts = { mode: "report", root: null, build: true, apply: false, check: false, report: null, archiveDir: "removed", buckets: "R", files: [] };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-build") opts.build = false;
    else if (a === "--check") opts.check = true;
    else if (a === "--apply") opts.apply = true;
    else if (a === "--root") opts.root = path.resolve(argv[++i]);
    else if (a === "--report") opts.report = path.resolve(argv[++i]);
    else if (a === "--archive-dir") opts.archiveDir = argv[++i];
    else if (a === "--bucket") opts.buckets = argv[++i];
    else if (a.startsWith("--")) throw new Error(`unknown option: ${a}`);
    else positional.push(a);
  }
  if (positional.length > 0) opts.mode = positional.shift();
  opts.files = positional;
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const ROOT = opts.root ?? (process.env.ACP_TIERS_ROOT ? path.resolve(process.env.ACP_TIERS_ROOT) : path.resolve(HERE, ".."));
const repoPath = (...p) => path.join(ROOT, ...p);
const posix = path.posix;
const MANIFEST_FILE = "test/test-tiers.json";

const AREA_NAMES = {
  browser: "test/browser Playwright",
  subagents: "test/subagents",
  timeline: "test/timeline",
  webview: "test/webview",
  soak: "test/soak",
  fixtures: "test/fixtures",
};

function areaOf(file) {
  if (!file.startsWith("test/")) return "other";
  const rest = file.slice("test/".length);
  if (!rest.includes("/")) return "root unit tests";
  const top = rest.split("/")[0];
  return AREA_NAMES[top] ?? `test/${top}`;
}

function keyOf(file, title) {
  return `${file}\u0000${title}`;
}

// ---------- runtime test enumeration ----------

function walkMochaSuite(suite, prefix, out) {
  for (const test of suite.tests) {
    out.push({ runner: "mocha", file: test.file, titlePath: [...prefix, test.title], pending: test.pending === true });
  }
  for (const child of suite.suites) {
    if (child.title === "") walkMochaSuite(child, prefix, out);
    else walkMochaSuite(child, [...prefix, child.title], out);
  }
}

async function enumerateMocha(kind) {
  const require = createRequire(repoPath("package.json"));
  const Mocha = require("mocha");
  const mocha = new Mocha({ timeout: kind === "soak" ? 300000 : 10000 });
  const pattern = kind === "soak" ? "dist-test/test/soak/**/*.soak.test.js" : "dist-test/**/*.test.js";
  const files = [];
  for await (const f of glob(pattern, { cwd: ROOT })) {
    const abs = path.join(ROOT, f);
    if (kind !== "soak" && abs.includes(`${path.sep}dist-test${path.sep}test${path.sep}soak${path.sep}`)) continue;
    files.push(abs);
  }
  files.sort();
  for (const f of files) mocha.addFile(f);
  await mocha.loadFilesAsync();
  const raw = [];
  walkMochaSuite(mocha.suite, [], raw);
  return raw.map((t) => ({ ...t, runner: kind === "soak" ? "soak" : "mocha", file: toSourceFile(t.file) }));
}

function toSourceFile(abs) {
  const marker = `${path.sep}dist-test${path.sep}`;
  const i = abs.lastIndexOf(marker);
  if (i === -1) return abs;
  return abs.slice(i + marker.length).replace(/\.js$/, ".ts");
}

const PLAYWRIGHT_CONFIGS = [
  { config: "config/playwright.config.ts", dir: "test/browser", suite: "browser" },
  { config: "config/playwright.webapp.config.ts", dir: "test/browser/webapp", suite: "webapp" },
  { config: "config/playwright.proof.config.ts", dir: "test/browser/proof", suite: "proof" },
  {
    config: "config/playwright.harnessProof.config.ts",
    dir: "test/browser/harnessProof",
    suite: "harnessProof",
    env: { HARNESS_CLEANUP_EVIDENCE: path.join(os.tmpdir(), "acp-tiers-harness-evidence.json") },
  },
];

function collectPlaywrightSpecs(suite, prefix, file, out, pwSuite) {
  for (const spec of suite.specs ?? []) {
    out.push({ file, titlePath: [...prefix, spec.title], pending: false, suite: pwSuite });
  }
  for (const child of suite.suites ?? []) {
    collectPlaywrightSpecs(child, child.title ? [...prefix, child.title] : prefix, file, out, pwSuite);
  }
}

function listPlaywright(cfg) {
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      [repoPath("node_modules/playwright/cli.js"), "test", "--config", cfg.config, "--list", "--reporter", "json"],
      { cwd: ROOT, env: { ...process.env, ...(cfg.env ?? {}) }, stdio: ["ignore", "pipe", "pipe"] },
    );
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (d) => stdout.push(d));
    child.stderr.on("data", (d) => stderr.push(d));
    child.on("error", (err) => resolve({ status: -1, stdout: "", stderr: String(err) }));
    child.on("close", (status) => resolve({ status, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") }));
  });
}

// The four --list invocations are independent and read-only, so run them
// concurrently; results are merged in PLAYWRIGHT_CONFIGS order so output is stable.
async function enumeratePlaywright() {
  const out = [];
  const warnings = [];
  const results = await Promise.all(PLAYWRIGHT_CONFIGS.map(listPlaywright));
  PLAYWRIGHT_CONFIGS.forEach((cfg, i) => {
    const res = results[i];
    if (res.status !== 0) {
      warnings.push(`${cfg.config}: playwright --list failed (${res.status}): ${(res.stderr || res.stdout || "").slice(0, 2000)}`);
      return;
    }
    let data;
    try {
      data = JSON.parse(res.stdout);
    } catch (err) {
      warnings.push(`${cfg.config}: could not parse --list JSON: ${err.message}`);
      return;
    }
    for (const suite of data.suites ?? []) {
      const base = posix.basename(suite.title ?? "");
      const specFile = posix.join(cfg.dir, suite.file ?? base);
      const prefix = suite.title === base || suite.title === suite.file ? [] : [suite.title];
      collectPlaywrightSpecs(suite, prefix, specFile, out, cfg.suite);
    }
  });
  return { tests: out.map((t) => ({ runner: "playwright", ...t })), warnings };
}

function bucketCounts(list) {
  const c = { P: 0, E: 0, R: 0 };
  for (const b of list) c[b]++;
  return c;
}

async function collect() {
  if (opts.build) {
    const res = spawnSync(process.execPath, [repoPath("scripts/tsc-test.mjs")], { cwd: ROOT, stdio: "inherit" });
    if (res.status !== 0) throw new Error(`tsc failed with status ${res.status}`);
  }
  const pwPromise = enumeratePlaywright();
  const mocha = await enumerateMocha("unit");
  const soak = await enumerateMocha("soak");
  const pw = await pwPromise;
  const runtime = [...mocha, ...soak, ...pw.tests].map((t) => {
    const title = t.titlePath.filter(Boolean).join(" > ");
    return { ...t, title, key: keyOf(t.file, title) };
  });
  const runtimeByFile = new Map();
  for (const t of runtime) {
    if (!runtimeByFile.has(t.file)) runtimeByFile.set(t.file, []);
    runtimeByFile.get(t.file).push(t);
  }
  const manifestPath = repoPath(MANIFEST_FILE);
  if (!existsSync(manifestPath)) throw new Error(`missing ${MANIFEST_FILE}; classify tests first`);
  const existing = JSON.parse(readFileSync(manifestPath, "utf8"));
  const known = new Map();
  for (const [file, titles] of Object.entries(existing.tests ?? {})) {
    for (const [title, bucket] of Object.entries(titles)) known.set(keyOf(file, title), bucket);
  }
  const buckets = new Map();
  const defaulted = [];
  const items = [];
  for (const t of runtime) {
    const bucket = known.get(t.key);
    if (bucket !== undefined) buckets.set(t.key, bucket);
    else {
      buckets.set(t.key, "E");
      defaulted.push({ file: t.file, title: t.title, runner: t.runner });
    }
    items.push({ file: t.file, title: t.title, bucket: buckets.get(t.key), reason: "manifest", source: MANIFEST_FILE, origin: "manifest" });
  }
  return { mocha, soak, pw, runtime, runtimeByFile, items, buckets, defaulted };
}

function statsForRuntime(runtime) {
  const byArea = new Map();
  for (const t of runtime) {
    const a = areaOf(t.file);
    if (!byArea.has(a)) byArea.set(a, { total: 0 });
    byArea.get(a).total++;
  }
  return byArea;
}

function expectedCounts(runtime, buckets) {
  const out = {};
  for (const runner of ["mocha", "playwright", "soak"]) {
    const row = { P: 0, E: 0, R: 0, pending: 0 };
    for (const t of runtime) {
      if (t.runner !== runner) continue;
      const b = buckets.get(t.key);
      row[b]++;
      if (t.pending) {
        row.pending++;
        if (b === "P") row.pendingP = (row.pendingP ?? 0) + 1;
      }
    }
    out[runner] = row;
  }
  const suites = {};
  for (const t of runtime) {
    if (t.runner !== "playwright") continue;
    const name = t.suite ?? "unknown";
    if (!suites[name]) suites[name] = { P: 0, E: 0, R: 0, total: 0 };
    const b = buckets.get(t.key);
    suites[name][b]++;
    suites[name].total++;
  }
  const mocha = out.mocha;
  const webapp = suites.webapp ?? { P: 0, E: 0, R: 0, total: 0 };
  return {
    ...out,
    playwrightSuites: suites,
    priority: { passing: mocha.P - (mocha.pendingP ?? 0), pending: mocha.pendingP ?? 0 },
    exhaustive: {
      mochaPassing: mocha.P + mocha.E - mocha.pending,
      mochaPending: mocha.pending,
      // test:webapp runs the whole webapp config, including the few R-tagged specs.
      webPassing: webapp.total,
      webPending: 0,
    },
  };
}

function buildReport(data) {
  const { runtime, items, buckets, defaulted, mocha, soak, pw } = data;
  const counts = bucketCounts([...buckets.values()]);
  const runtimeCounts = bucketCounts(runtime.map((t) => buckets.get(t.key)));
  const actualByArea = {};
  for (const [area, c] of [...statsForRuntime(runtime).entries()].sort((a, b) => b[1].total - a[1].total)) actualByArea[area] = c;
  const defaultedByArea = {};
  for (const d of defaulted) defaultedByArea[areaOf(d.file)] = (defaultedByArea[areaOf(d.file)] ?? 0) + 1;
  return {
    root: ROOT,
    actual: {
      mocha: mocha.length,
      playwright: pw.tests.length,
      soak: soak.length,
      total: runtime.length,
      byArea: actualByArea,
      playwrightWarnings: pw.warnings,
    },
    expected: expectedCounts(runtime, buckets),
    manifest: {
      counts,
      runtimeCounts,
      entries: items.length,
      uniqueEntries: new Set(items.map((i) => keyOf(i.file, i.title))).size,
      defaulted: defaulted.length,
      defaultedByArea,
    },
    defaulted,
  };
}

function printReport(report) {
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`repo: ${report.root}`);
  console.log("\nActual tests enumerated:");
  for (const [area, c] of Object.entries(report.actual.byArea)) console.log(`  ${pad(area, 26)} ${String(c.total).padStart(5)}`);
  console.log(`  ${pad("TOTAL", 26)} ${String(report.actual.total).padStart(5)} (mocha ${report.actual.mocha}, playwright ${report.actual.playwright}, soak ${report.actual.soak})`);
  if (report.actual.playwrightWarnings.length) {
    console.log("\nPlaywright enumeration warnings:");
    for (const w of report.actual.playwrightWarnings) console.log("  " + w.split("\n")[0]);
  }
  console.log("\nManifest coverage (unique keys):", JSON.stringify(report.manifest.counts), `runtime=${JSON.stringify(report.manifest.runtimeCounts)} defaulted=${report.manifest.defaulted}`);
  console.log("expected priority:", JSON.stringify(report.expected.priority), "exhaustive:", JSON.stringify(report.expected.exhaustive));
  console.log("expected by runner:", JSON.stringify({ mocha: report.expected.mocha, playwright: report.expected.playwright, soak: report.expected.soak }));
  console.log("playwright suites:", JSON.stringify(report.expected.playwrightSuites));
  if (report.manifest.defaulted > 0) {
    console.log("defaulted by area:", JSON.stringify(report.manifest.defaultedByArea));
    for (const d of report.defaulted) console.log(`  [default E] ${d.file} | ${d.title}`);
  }
}

function buildManifest(data) {
  const tests = {};
  for (const [key, bucket] of data.buckets) {
    const [file, title] = key.split("\u0000");
    if (!tests[file]) tests[file] = {};
    tests[file][title] = bucket;
  }
  const sorted = {};
  for (const file of Object.keys(tests).sort()) {
    sorted[file] = {};
    for (const title of Object.keys(tests[file]).sort()) sorted[file][title] = tests[file][title];
  }
  const counts = bucketCounts([...data.buckets.values()]);
  const defaulted = data.defaulted
    .map((d) => [d.file, d.title])
    .sort((a, b) => (a[0] + "\u0000" + a[1]).localeCompare(b[0] + "\u0000" + b[1]));
  return {
    schema: 1,
    generatedBy: "scripts/test-tiers.mjs manifest",
    buckets: ["P", "E", "R"],
    counts,
    defaulted,
    tests: sorted,
  };
}

// ---------- install ----------

const PLUGIN = `'use strict';
// Mocha root hook: run only tests whose manifest bucket is selected.
// Loaded by config/.mocharc.tiers.json (via config/.mocharc.tiers.cjs, which also limits the
// spec to files holding a selected key); the full test:unit:all run does not use it.
const { readFileSync } = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(process.env.ACP_TIERS_ROOT || path.join(__dirname, '..'));
const MANIFEST = process.env.ACP_TEST_MANIFEST || path.join(ROOT, 'test', 'test-tiers.json');
const BUCKETS = new Set(
  String(process.env.ACP_TEST_BUCKETS || 'P')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));

function sourceFile(file) {
  const marker = path.sep + 'dist-test' + path.sep;
  const i = String(file).lastIndexOf(marker);
  if (i === -1) return String(file);
  return String(file).slice(i + marker.length).replace(/\\.js$/, '.ts');
}

function bucketOf(test) {
  const file = sourceFile(test.file || '');
  const title = test.titlePath().filter(Boolean).join(' > ');
  return manifest.tests[file]?.[title];
}

function walk(suite, visit) {
  for (const test of suite.tests) visit(test);
  for (const child of suite.suites) walk(child, visit);
}

exports.mochaHooks = {
  beforeAll() {
    const root = this.test.parent;
    walk(root, (test) => {
      const bucket = bucketOf(test);
      if (bucket !== undefined && BUCKETS.has(bucket)) return;
      if (bucket === undefined) {
        process.stderr.write('[test-tiers] unclassified test treated as E: ' + (test.file || '?') + ' | ' + test.titlePath().join(' > ') + '\\n');
      }
      test.pending = true;
    });
  },
};
`;

const TIERS_CONFIG = {
  spec: ["dist-test/**/*.test.js"],
  ignore: ["dist-test/test/soak/**"],
  timeout: 10000,
  parallel: true,
  jobs: 4,
  require: ["dist-test/test/support/processGuard.js", "./scripts/mocha-test-tiers.cjs"],
};

const NPM_SCRIPTS = {
  "test:unit:all": "node scripts/tsc-test.mjs && mocha --config config/.mocharc.json",
  "test:unit:priority": "node scripts/tsc-test.mjs && ACP_TEST_BUCKETS=P mocha --config config/.mocharc.tiers.cjs",
  "test:unit:exhaustive": "node scripts/tsc-test.mjs && ACP_TEST_BUCKETS=P,E mocha --config config/.mocharc.tiers.cjs",
  "test:unit:removable": "node scripts/tsc-test.mjs && ACP_TEST_BUCKETS=R mocha --config config/.mocharc.tiers.cjs --reporter list",
  "test:webapp": "playwright test --config config/playwright.webapp.config.ts --fail-on-flaky-tests",
  "pretest:webapp": "node scripts/tsc-test.mjs && npm run build:webapp",
  "pretest:vscode": "npm run build:vscode",
  "test:vscode":
    "playwright test --config config/playwright.soakBudgets.config.ts --fail-on-flaky-tests && playwright test --config config/playwright.config.ts --fail-on-flaky-tests",
  "test:exhaustive": "npm run test:unit:exhaustive && npm run test:webapp",
  "test:full": "npm run build:vscode && npm run test:unit:all && npm run test:vscode && npm run test:webapp && npm run test:soak",
  "test:manifest:check": "node scripts/tsc-test.mjs && node scripts/test-tiers.mjs manifest --check --no-build",
};

// Replaced by the clearer names above; install removes them so no aliases linger.
const REMOVED_SCRIPTS = [
  "test:unit",
  "test:priority",
  "test:all-unit-tests",
  "test:vscode-webview",
  "test:removable",
  "test:web",
  "pretest:web",
  "test:playwright",
  "test:renderer",
];

function writeJson(file, value) {
  writeFileSync(repoPath(file), JSON.stringify(value, null, 2) + "\n");
}

function cmdManifest(data) {
  const next = buildManifest(data);
  const existingPath = repoPath(MANIFEST_FILE);
  if (opts.check) {
    const existing = existsSync(existingPath) ? JSON.parse(readFileSync(existingPath, "utf8")) : null;
    if (JSON.stringify(existing) !== JSON.stringify(next)) {
      console.error("manifest is stale; run: node scripts/test-tiers.mjs manifest");
      const oldTests = existing?.tests ?? {};
      const newTests = next.tests ?? {};
      for (const file of new Set([...Object.keys(oldTests), ...Object.keys(newTests)])) {
        const oldTitles = oldTests[file] ?? {};
        const newTitles = newTests[file] ?? {};
        for (const title of new Set([...Object.keys(oldTitles), ...Object.keys(newTitles)])) {
          if (oldTitles[title] !== newTitles[title]) console.error(`  ${file} | ${title}: ${oldTitles[title] ?? "missing"} -> ${newTitles[title] ?? "missing"}`);
        }
      }
      process.exitCode = 1;
    } else {
      console.log("manifest is up to date");
    }
    return;
  }
  writeJson(MANIFEST_FILE, next);
  console.log(`wrote ${MANIFEST_FILE} (${JSON.stringify(next.counts)})`);
}

function cmdInstall() {
  writeJson("config/.mocharc.tiers.json", TIERS_CONFIG);
  writeFileSync(repoPath("scripts/mocha-test-tiers.cjs"), PLUGIN);
  const pkg = JSON.parse(readFileSync(repoPath("package.json"), "utf8"));
  for (const name of REMOVED_SCRIPTS) delete pkg.scripts[name];
  for (const [name, command] of Object.entries(NPM_SCRIPTS)) pkg.scripts[name] = command;
  writeFileSync(repoPath("package.json"), JSON.stringify(pkg, null, 2) + "\n");
  console.log("wrote config/.mocharc.tiers.json, scripts/mocha-test-tiers.cjs and package.json scripts");
}

// ---------- archive ----------

function cmdArchive(data) {
  const archiveRoot = opts.archiveDir;
  const selected = new Set(String(opts.buckets).split(",").map((s) => s.trim()).filter(Boolean));
  const testsByFile = new Map();
  for (const [key, bucket] of data.buckets) {
    const [file] = key.split("\u0000");
    if (!testsByFile.has(file)) testsByFile.set(file, []);
    testsByFile.get(file).push(bucket);
  }
  let candidates;
  if (opts.files.length > 0) {
    candidates = opts.files.map((f) => f.replace(/\\/g, "/"));
  } else {
    candidates = [...testsByFile.entries()]
      .filter(([, list]) => list.length > 0 && list.every((b) => selected.has(b)))
      .map(([file]) => file)
      .sort();
  }
  if (candidates.length === 0) {
    console.log(`no files entirely in bucket ${[...selected].join(",")}; nothing to archive`);
    return;
  }
  const moves = [];
  for (const file of candidates) {
    if (!/^test\/.+\.(test|spec)\.ts$/.test(file)) {
      console.error(`skip (not a test file): ${file}`);
      continue;
    }
    if (!existsSync(repoPath(file))) {
      console.error(`skip (missing): ${file}`);
      continue;
    }
    const dest = posix.join(archiveRoot, file.slice("test/".length));
    if (existsSync(repoPath(dest))) {
      console.error(`skip (archive exists): ${file} -> ${dest}`);
      continue;
    }
    const buckets = [...new Set(testsByFile.get(file) ?? [])].sort();
    if (buckets.some((b) => !selected.has(b))) console.error(`warning: ${file} also contains ${buckets.filter((b) => !selected.has(b)).join(",")} tests`);
    moves.push({ file, dest });
  }
  for (const m of moves) console.log(`${opts.apply ? "move" : "would move"} ${m.file} -> ${m.dest}`);
  if (!opts.apply) {
    console.log(`\ndry run: ${moves.length} file(s); pass --apply to move them to ${archiveRoot}/`);
    return;
  }
  for (const m of moves) {
    mkdirSync(path.dirname(repoPath(m.dest)), { recursive: true });
    renameSync(repoPath(m.file), repoPath(m.dest));
    const compiled = repoPath("dist-test", m.file.replace(/\.ts$/, ".js"));
    if (existsSync(compiled)) rmSync(compiled);
  }
  const readme = repoPath(archiveRoot, "README.md");
  if (!existsSync(readme)) {
    mkdirSync(repoPath(archiveRoot), { recursive: true });
    writeFileSync(
      readme,
      "# Removed tests\n\nFiles here were removed from the active suite. The directory mirrors `test/` without the `test/` prefix.\nRestore by moving a file back to `test/<path>` (relative imports in the file assume the original location).\nRun `node scripts/test-tiers.mjs manifest` after moving files in or out.\n",
    );
  }
  console.log(`moved ${moves.length} file(s); run: node scripts/test-tiers.mjs manifest`);
}

// ---------- verify ----------

function runNpm(script) {
  const started = Date.now();
  const res = spawnSync("npm", ["run", script], { cwd: ROOT, stdio: "inherit" });
  return { status: res.status, ms: Date.now() - started };
}

async function cmdVerify(data) {
  const expected = bucketCounts([...data.buckets.values()]);
  const runs = [];
  for (const script of ["test:priority", "test:exhaustive"]) {
    runs.push({ script, ...runNpm(script) });
  }
  console.log(`expected runtime counts: ${JSON.stringify(expected)}`);
  for (const r of runs) console.log(`${r.script}: exit ${r.status} in ${(r.ms / 1000).toFixed(1)}s`);
}

// ---------- main ----------

async function main() {
  const mode = opts.mode;
  if (mode === "install") {
    cmdInstall();
    return;
  }
  const needsData = ["report", "manifest", "all", "verify", "archive"].includes(mode);
  if (!needsData) throw new Error(`unknown mode: ${mode}`);
  const data = await collect();
  const report = buildReport(data);
  if (mode === "report") {
    printReport(report);
    if (opts.report) writeFileSync(opts.report, JSON.stringify(report, null, 2) + "\n");
    return;
  }
  if (mode === "manifest" || mode === "all") {
    if (!opts.check) printReport(report);
    cmdManifest(data);
    if (mode === "all") cmdInstall();
    return;
  }
  if (mode === "archive") {
    cmdArchive(data);
    return;
  }
  if (mode === "verify") {
    printReport(report);
    await cmdVerify(data);
  }
}

main().catch((err) => {
  console.error(err.stack || String(err));
  process.exitCode = 1;
});
