// 45-05 (LOG-02, T-45-15) test-only composition probe. It runs as `.ts` source
// under Node's type stripping (the browser harness spawns `process.execPath`)
// and imports ALREADY-COMPILED test output, because a `.ts` module cannot
// resolve the repo's `.js` specifiers. `test/browser` is excluded from
// `tsconfig.test.json` and webpack, so this file is never built into the
// shipped server: it is only a local evidence seam.
//
// It starts the real standalone server, then polls `${ACP_PROBE_DIR}/action.json`
// (written atomically by the spec) and drives `ProjectRuntime.discovery.start`
// after seeding the REAL consent store. The consent gate is never bypassed.
import { writeFileSync } from "node:fs";
import { readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startStandalone } from "../../../../dist-test/src/server/server.js";
import { resolveStandaloneClientVersion } from "../../../../dist-test/src/server/standalonePorts.js";

const PROBE_DIR = process.env.ACP_PROBE_DIR;
if (!PROBE_DIR) throw new Error("ACP_PROBE_DIR is required");
const ACTION = join(PROBE_DIR, "action.json");
const RESULT = join(PROBE_DIR, "result.json");

type Action = { dir: string; agentName: string; seedConsent: boolean; closeDiscovery?: boolean };

async function writeAtomic(path: string, text: string): Promise<void> {
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, path);
}

async function readAction(): Promise<Action | undefined> {
  let text: string;
  try {
    text = await readFile(ACTION, "utf8");
  } catch {
    return undefined;
  }
  // Unlink first: one action runs once, and a malformed action cannot wedge
  // the probe by being retried forever.
  await unlink(ACTION).catch(() => undefined);
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.dir !== "string" || typeof parsed.agentName !== "string") return undefined;
    return {
      dir: parsed.dir,
      agentName: parsed.agentName,
      seedConsent: parsed.seedConsent === true,
      ...(parsed.closeDiscovery === true ? { closeDiscovery: true } : {}),
    };
  } catch {
    return undefined;
  }
}

async function runAction(server: Awaited<ReturnType<typeof startStandalone>>, action: Action): Promise<Record<string, unknown> | undefined> {
  const runtime = server.server.projects.all().find(candidate => candidate.canonicalDir === action.dir);
  if (runtime === undefined) return { ok: false, error: "unknown project" };
  const entry = runtime.catalog().find(candidate => candidate.name === action.agentName);
  if (action.seedConsent) {
    if (entry === undefined) return { ok: false, error: "unknown agent" };
    // The same store an accepted consent card writes; the spawn path still
    // evaluates `hasConsent` (AM-02 exact tuple).
    runtime.consent.grant(action.agentName, entry.agentDefinition);
    await runtime.consent.flush();
  }
  // WR-05: the consent flush is an await before the spawn. A tick that was in
  // flight when shutdown began must not acquire an agent after the sweep.
  if (stopping) return undefined;
  if (action.closeDiscovery === true) await runtime.discovery.shutdown();
  // No short-circuit for an unknown name: the registry records its own
  // sanitized `unknown-agent` setup entry, which the hostile-name case asserts.
  const result = await runtime.discovery.start(action.agentName);
  return { ok: true, operationId: result.operationId, status: result.outcome.status };
}

const runtime = await startStandalone({
  port: 0,
  config: process.env.SCHALTPULT_CONFIG ? { kind: "path", path: process.env.SCHALTPULT_CONFIG } : { kind: "default" },
  clientVersion: await resolveStandaloneClientVersion(),
  // dist-test serves its own CommonJS build; the browser needs the built bundle.
  webappMainPath: join(process.cwd(), "dist/webapp/main.js"),
});
// 49.1: the harness now sends SIGTERM (and closes its IPC channel) instead of
// SIGKILL, so the seam must retire its agents itself. The referenced poll keeps
// the process alive, so it is cleared before the first await: a tick during the
// coordinator's sweep could otherwise acquire an agent after the sweep.
let stopping = false;
let polling = false;
// Test-only deterministic in-flight window: publish that a tick consumed an
// action, then suspend before the spawn so a spec can start shutdown while the
// tick is provably mid-flight.
const tickHoldRaw = Number(process.env.ACP_PROBE_TICK_HOLD_MS ?? "0");
const tickHoldMs = Number.isInteger(tickHoldRaw) && tickHoldRaw > 0 ? tickHoldRaw : 0;
const holdTickForTest = async (): Promise<void> => {
  if (tickHoldMs === 0) return;
  writeFileSync(join(PROBE_DIR, "tick-read"), "");
  await new Promise<void>(resolve => setTimeout(resolve, tickHoldMs));
};
const poll = setInterval(() => {
  // 49.1-06 (WR-02): once shutdown starts, no tick may acquire a new agent.
  if (stopping) return;
  if (polling) return;
  polling = true;
  void (async () => {
    try {
      const action = await readAction();
      if (action === undefined) return;
      // WR-05: re-check after the read await and after the test hold; either
      // can span the moment the coordinator begins its sweep.
      if (stopping) return;
      await holdTickForTest();
      if (stopping) return;
      let result: Record<string, unknown> | undefined;
      try {
        result = await runAction(runtime, action);
      } catch (error) {
        result = { ok: false, error: error instanceof Error ? error.message : String(error) };
      }
      if (result === undefined) return;
      await writeAtomic(RESULT, JSON.stringify(result));
    } finally {
      polling = false;
    }
  })();
}, 50);

// Test-only observation window: widens the interval between "poll is dead" and
// "shutdown begins" so the spec can prove no post-shutdown acquisition happens.
const holdRaw = Number(process.env.ACP_PROBE_SHUTDOWN_HOLD_MS ?? "0");
const shutdownHoldMs = Number.isInteger(holdRaw) && holdRaw > 0 ? holdRaw : 0;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  clearInterval(poll);
  writeFileSync(join(PROBE_DIR, "shutdown-start"), "");
  if (shutdownHoldMs > 0) await new Promise<void>(resolve => setTimeout(resolve, shutdownHoldMs));
  try {
    const result = await runtime.server.shutdown();
    console.error(`shutdown: ${JSON.stringify(result)}`);
    process.exitCode = result.confirmed ? 0 : 1;
  } catch (error) {
    console.error(`shutdown: coordinator failed: ${String(error)}`);
    process.exitCode = 1;
  } finally {
    try {
      await runtime.dispose();
    } catch (error) {
      console.error(`shutdown: listener close failed: ${String(error)}`);
      process.exitCode = 1;
    }
  }
};
process.on("SIGINT", () => { void stop(); });
process.on("SIGTERM", () => { void stop(); });
if (process.send !== undefined) {
  process.channel?.unref();
  process.on("disconnect", () => { void stop(); });
}
console.log(runtime.url);
