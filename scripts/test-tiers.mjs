#!/usr/bin/env node
// Test tier tooling: report on and maintain the test tier manifest.
//
// Usage:
//   node scripts/test-tiers.mjs report             # stats + match report, no writes
//   node scripts/test-tiers.mjs manifest           # write test/test-tiers.json
//   node scripts/test-tiers.mjs manifest --check   # fail if the manifest is stale
//
// Options: --root <dir>, --no-build, --report <file>.
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { glob } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { MANIFEST_FILE, repoRoot, toSourceFile as toSource } from "./lib/mochaPaths.cjs";
import { spawnPlaywright } from "./lib/evidenceRunner.mjs";
import { PLAYWRIGHT_SUITES } from "../config/playwrightSuites.mjs";

function parseArgs(argv) {
  const opts = { mode: "report", root: null, build: true, check: false, report: null };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-build") opts.build = false;
    else if (a === "--check") opts.check = true;
    else if (a === "--root") opts.root = path.resolve(argv[++i]);
    else if (a === "--report") opts.report = path.resolve(argv[++i]);
    else if (a.startsWith("--")) throw new Error(`unknown option: ${a}`);
    else positional.push(a);
  }
  if (positional.length > 0) opts.mode = positional.shift();
  if (positional.length > 0) throw new Error(`unexpected argument: ${positional[0]}`);
  return opts;
}

const opts = parseArgs(process.argv.slice(2));
const ROOT = opts.root ?? repoRoot();
const repoPath = (...p) => path.join(ROOT, ...p);
const posix = path.posix;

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
  const mochaModule = require("mocha");
  const Mocha = mochaModule.default ?? mochaModule;
  const base = require(repoPath("config/mochaBase.cjs"));
  const soak = require(repoPath("config/.mocharc.soak.cjs"));
  const config = kind === "soak" ? soak : base;
  const mocha = new Mocha({ timeout: config.timeout });
  const exclude = kind === "soak" ? [] : base.ignore;
  const files = [];
  for await (const f of glob(config.spec, { cwd: ROOT, exclude })) {
    files.push(path.join(ROOT, f));
  }
  files.sort();
  for (const f of files) mocha.addFile(f);
  await mocha.loadFilesAsync();
  const raw = [];
  walkMochaSuite(mocha.suite, [], raw);
  return raw.map((t) => ({ ...t, runner: kind === "soak" ? "soak" : "mocha", file: toSource(t.file) }));
}

const PLAYWRIGHT_CONFIGS = PLAYWRIGHT_SUITES.map((suite) => suite.suite === "harnessProof"
  ? { ...suite, env: { HARNESS_CLEANUP_EVIDENCE: path.join(os.tmpdir(), "acp-tiers-harness-evidence.json") } }
  : suite);

function collectPlaywrightSpecs(suite, prefix, file, out, pwSuite) {
  for (const spec of suite.specs ?? []) {
    out.push({ file, titlePath: [...prefix, spec.title], pending: false, suite: pwSuite });
  }
  for (const child of suite.suites ?? []) {
    collectPlaywrightSpecs(child, child.title ? [...prefix, child.title] : prefix, file, out, pwSuite);
  }
}

function listPlaywright(cfg) {
  return spawnPlaywright(
    ["test", "--config", cfg.config, "--list", "--reporter", "json"],
    { cwd: ROOT, env: { ...process.env, ...(cfg.env ?? {}) } },
  ).done;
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

// ---------- manifest ----------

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

// ---------- main ----------

async function main() {
  const mode = opts.mode;
  const needsData = ["report", "manifest"].includes(mode);
  if (!needsData) throw new Error(`unknown mode: ${mode}`);
  const data = await collect();
  const report = buildReport(data);
  if (mode === "report") {
    printReport(report);
    if (opts.report) writeFileSync(opts.report, JSON.stringify(report, null, 2) + "\n");
    return;
  }
  if (mode === "manifest") {
    if (!opts.check) printReport(report);
    cmdManifest(data);
  }
}

main().catch((err) => {
  console.error(err.stack || String(err));
  process.exitCode = 1;
});
