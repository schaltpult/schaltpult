// Run a command with a temporary directory of its own and delete it afterwards:
//   node scripts/with-tmp.mjs mocha --config config/.mocharc.cjs
// Many tests leave directories behind, and where /tmp is in memory these use up
// the RAM. The name holds the pid, so the next run can remove what a killed run
// left. Playwright's compiled files are worth keeping and go to node_modules/.cache.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toolInvocation } from "./lib/exec.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// Short: a Unix socket path below it has to stay under 108 characters.
const PREFIX = "acp-run-";
const base = tmpdir();
const [command, ...args] = process.argv.slice(2);
if (command === undefined) {
  console.error("usage: node scripts/with-tmp.mjs <command> [arguments]");
  process.exit(2);
}

function isRunning(pid) {
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === "EPERM"; }
}

function remove(directory) {
  try {
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch (error) {
    console.error(`with-tmp: ${directory} could not be removed: ${error.message}`);
  }
}

for (const name of readdirSync(base)) {
  const pid = /^acp-run-(\d+)-[A-Za-z0-9]{6}$/.exec(name)?.[1];
  if (pid !== undefined && !isRunning(Number(pid))) remove(join(base, name));
}

const directory = mkdtempSync(join(base, `${PREFIX}${process.pid}-`));
const cache = join(dirname(fileURLToPath(import.meta.url)), "..", "node_modules", ".cache", "playwright-transform");
mkdirSync(cache, { recursive: true });

// workerpool (mocha --parallel) needs the browser globals Bun defines removed;
// the preload reaches forked mocha workers through process.execArgv.
const invocation = command === "mocha" && process.versions.bun !== undefined
  ? { command: process.execPath, args: ["--preload", join(ROOT, "config/bunMochaPreload.cjs"), join(ROOT, "node_modules/mocha/bin/mocha.js"), ...args] }
  : toolInvocation(command, args, { root: ROOT });
const child = spawn(invocation.command, invocation.args, {
  stdio: "inherit",
  ...(invocation.shell !== undefined ? { shell: invocation.shell } : {}),
  env: {
    PWTEST_CACHE_DIR: cache, ...process.env, TMPDIR: directory, TMP: directory, TEMP: directory,
    // A server that a test starts without an agents file would use the one of
    // the developer, and a reset would delete it.
    SCHALTPULT_CONFIG: join(directory, "agents.json"),
  },
});
// The terminal sends Ctrl+C to the command as well; wait for it to end.
process.on("SIGINT", () => {});
for (const signal of ["SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill(signal));
child.on("error", error => {
  console.error(`with-tmp: ${command} did not start: ${error.message}`);
  remove(directory);
  process.exit(127);
});
child.on("exit", (code, signal) => {
  remove(directory);
  process.exit(code ?? 128 + (constants.signals[signal] ?? 0));
});
