#!/usr/bin/env node
// 40-16-02 (T-40-35): revision-bound phase-40 evidence runner.
//
// Runs the exact final sequence, keeps every status and complete log in the
// evidence directory, and fails closed on: a nonzero subprocess, zero executed
// cases, a skipped package suite, a missing browser report, or a revision
// change during the run. Linux/Chromium results are never promoted to native
// editor/Windows evidence; the planned/executed/unperformed split stays
// explicit per gate.
//
// `--fixture <json>` is a test seam: it evaluates an injected report instead of
// executing the feature suites. The evaluation is the same code path.

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPORTER = join(ROOT, "test/support/phase40Reporter.cjs");
const CONFORMANCE = "test/browser/webapp/conformance.spec.ts";

const GATE_PLAN = {
  "G-SHARED": {
    planned: ["shared composition/facts/presenter/mount consumed by native and standalone", "parity corpus over both adapters"],
    unperformed: [],
  },
  "G-VSIX": {
    planned: ["fresh archive byte equality and native-only assets", "installed existing-editor smoke"],
    unperformed: ["actual installed VSIX smoke in the owner's existing editor (40-17)", "native Windows package/timing evidence"],
  },
  "G-BROWSER": {
    planned: ["real HTTP/WS/Chromium delivered workflow", "phase-sized 500-item image workload"],
    unperformed: ["editor/Windows/assistive-technology browser evidence"],
  },
  "G-LOCAL": {
    planned: ["HTTP/WS negative authorization matrix", "explicit project consent before spawn"],
    unperformed: [],
  },
  "G-OWNERSHIP": {
    planned: ["every acquired owner retired", "captured cancel and retained stop text"],
    unperformed: [],
  },
  "G-PARITY": {
    planned: ["native/web semantic corpus", "approved initialize-profile difference"],
    unperformed: [],
  },
  "G-NORMATIVE": {
    planned: ["accepted AM dispositions exercised by 16/17"],
    unperformed: ["AM-04/09/13/14 remain due before their first consuming phases"],
  },
  "G-WORKFLOW": {
    planned: ["typecheck/unit/build/build:web/final-revision gates"],
    unperformed: ["final security/API/Nyquist/review/UAT/verifier results (40-17)"],
  },
  "G-CLOSEOUT": {
    planned: ["phase-sized image/500-item ordinary and forced-HC workload"],
    unperformed: ["full EVID-03 five-root/two-project/children/forms/queues soak — due only after all 40–57 branches"],
  },
};

const COMMAND_GATES = {
  typecheck: ["G-SHARED", "G-WORKFLOW"],
  unit: ["G-SHARED", "G-PARITY", "G-LOCAL", "G-OWNERSHIP", "G-WORKFLOW"],
  build: ["G-SHARED", "G-WORKFLOW"],
  "build:web": ["G-SHARED", "G-BROWSER", "G-WORKFLOW"],
  browser: ["G-BROWSER", "G-CLOSEOUT"],
  package: ["G-VSIX", "G-WORKFLOW"],
  "package-units": ["G-VSIX", "G-PARITY"],
};

const COMMANDS = [
  { name: "typecheck", command: "npm run typecheck" },
  { name: "unit", command: `npm run test:unit:all -- --reporter ${REPORTER}`, envFiles: { PHASE40_RESULT: "unit.json" } },
  { name: "build", command: "npm run build" },
  { name: "build:web", command: "npm run build:web" },
  {
    name: "browser",
    command: `npm run test:webapp -- ${CONFORMANCE} --reporter=json`,
    envFiles: { PLAYWRIGHT_JSON_OUTPUT_NAME: "browser.json" },
  },
  { name: "package", command: "npm run package" },
  {
    name: "package-units",
    command: `node scripts/tsc-test.mjs && ./node_modules/.bin/mocha --no-config --fail-zero --reporter ${REPORTER} dist-test/test/packageFreshness.test.js`,
    env: { ACP_VERIFY_PACKAGE: "1" },
    envFiles: { PHASE40_RESULT: "package.json" },
  },
];

function parseArgs(argv) {
  const args = { phase: "40", evidence: undefined, fixture: undefined };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split("=", 2);
    const value = inline ?? argv[++i];
    if (flag === "--phase") args.phase = value;
    else if (flag === "--evidence") args.evidence = value;
    else if (flag === "--fixture") args.fixture = value;
  }
  return args;
}

function readJson(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function revision() {
  const result = spawnSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" });
  return result.status === 0 ? result.stdout.trim() : "";
}

function gateReport(commands) {
  const successful = new Set(commands.filter((command) => command.exit === 0).map((command) => command.name));
  const gates = {};
  for (const [gate, plan] of Object.entries(GATE_PLAN)) {
    const executed = Object.entries(COMMAND_GATES)
      .filter(([name, mapped]) => successful.has(name) && mapped.includes(gate))
      .map(([name]) => name);
    gates[gate] = { planned: [...plan.planned], executed, unperformed: [...plan.unperformed] };
  }
  return gates;
}

function evaluate(evidence) {
  const errors = [];
  for (const command of evidence.commands) {
    if (command.exit !== 0) errors.push(`command '${command.name}' exited ${command.exit}`);
  }
  const units = evidence.units;
  if (!units || !units.total) errors.push("zero executed unit cases — refusing a false green");
  else {
    if (units.failed > 0) errors.push(`${units.failed} failing unit case(s)`);
  }
  const pkg = evidence.package;
  if (!pkg || !pkg.total) errors.push("package suite skipped — zero executed package cases");
  else {
    if (pkg.failed > 0) errors.push(`${pkg.failed} failing package case(s)`);
    if (!pkg.packageAssertions) errors.push("package suite skipped — zero named package assertions executed");
    if (pkg.pending > 0) errors.push(`${pkg.pending} pending package assertion(s) — package suite did not run`);
  }
  const browser = evidence.browser;
  if (!browser) errors.push("browser report missing — cannot prove real Chromium conformance");
  else {
    const stats = browser.stats ?? {};
    if (!stats.expected) errors.push("browser report contains zero executed cases");
    if (stats.unexpected > 0) errors.push(`${stats.unexpected} unexpected browser failure(s)`);
    if (stats.skipped > 0) errors.push(`${stats.skipped} skipped browser case(s)`);
  }
  if (!evidence.revisionBefore || !evidence.revisionAfter) errors.push("revision could not be recorded");
  else if (evidence.revisionBefore !== evidence.revisionAfter) {
    errors.push(`revision changed during the run (${evidence.revisionBefore} → ${evidence.revisionAfter}); rerun the affected gates against the final revision`);
  }
  return errors;
}

function fromFixture(fixture) {
  return {
    commands: fixture.commands ?? [],
    units: fixture.units,
    package: fixture.package,
    browser: fixture.browser,
    revisionBefore: fixture.revisionBefore ?? "",
    revisionAfter: fixture.revisionAfter ?? "",
  };
}

function execute(evidenceDir) {
  mkdirSync(join(evidenceDir, "logs"), { recursive: true });
  const commands = [];
  for (const entry of COMMANDS) {
    const env = { ...process.env, ...(entry.env ?? {}) };
    for (const [key, file] of Object.entries(entry.envFiles ?? {})) env[key] = join(evidenceDir, file);
    const result = spawnSync(entry.command, { cwd: ROOT, env, shell: true, encoding: "utf8", maxBuffer: 128 * 1024 * 1024 });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    writeFileSync(join(evidenceDir, "logs", `${entry.name}.log`), output);
    commands.push({ name: entry.name, exit: result.status ?? 1, output });
  }
  const unitResult = readJson(join(evidenceDir, "unit.json")) ?? {};
  const packageResult = readJson(join(evidenceDir, "package.json")) ?? {};
  const browserReport = readJson(join(evidenceDir, "browser.json"));
  return {
    commands,
    units: { total: unitResult.total ?? 0, passed: unitResult.passed ?? 0, failed: unitResult.failed ?? 0, pending: unitResult.pending ?? 0, packageAssertions: unitResult.packageAssertions ?? 0 },
    package: { total: packageResult.total ?? 0, passed: packageResult.passed ?? 0, failed: packageResult.failed ?? 0, pending: packageResult.pending ?? 0, packageAssertions: packageResult.packageAssertions ?? 0 },
    browser: browserReport ?? undefined,
  };
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const evidencePath = resolve(args.evidence ?? join(".planning", "phases", "40-authorized-local-streaming-and-mandatory-permissions", "40-EVIDENCE.json"));
  const evidenceDir = dirname(evidencePath);
  mkdirSync(evidenceDir, { recursive: true });

  let collected;
  const revisionBefore = args.fixture ? undefined : revision();
  if (args.fixture) {
    const fixture = readJson(resolve(args.fixture));
    if (!fixture) {
      writeFileSync(evidencePath, JSON.stringify({ ok: false, errors: ["fixture missing or unreadable"] }, null, 2));
      process.exitCode = 1;
      return;
    }
    collected = fromFixture(fixture);
    mkdirSync(join(evidenceDir, "logs"), { recursive: true });
    // Preserve injected logs when provided.
    for (const command of collected.commands) {
      writeFileSync(join(evidenceDir, "logs", `${command.name}.log`), String(command.output ?? ""));
    }
  } else {
    collected = execute(evidenceDir);
    collected.revisionBefore = revisionBefore;
    collected.revisionAfter = revision();
  }

  const evidence = {
    phase: args.phase,
    generatedAt: new Date().toISOString(),
    revision: collected.revisionBefore || collected.revisionAfter || "",
    revisionBefore: collected.revisionBefore,
    revisionAfter: collected.revisionAfter,
    commands: collected.commands.map((command) => ({ name: command.name, exit: command.exit, log: `logs/${command.name}.log` })),
    units: collected.units,
    package: collected.package,
    browser: collected.browser,
    gates: gateReport(collected.commands),
  };
  evidence.errors = evaluate(evidence);
  evidence.ok = evidence.errors.length === 0;
  writeFileSync(evidencePath, JSON.stringify(evidence, null, 2));
  process.stdout.write(`${JSON.stringify({ ok: evidence.ok, errors: evidence.errors, revision: evidence.revision, evidence: evidencePath }, null, 2)}\n`);
  process.exitCode = evidence.ok ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();

export { evaluate, gateReport, parseArgs };
