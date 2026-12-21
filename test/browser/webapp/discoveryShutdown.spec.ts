// 49.1-06 (VERIFICATION truth 13 / REVIEW WR-02): the discovery probe seam
// must stop polling BEFORE it awaits the shutdown coordinator. Otherwise a poll
// tick can acquire a detached agent after the coordinator's sweep, and that
// agent's own process group puts it beyond the harness's fallback kill.
// The seam writes `shutdown-start` synchronously after `clearInterval`, so the
// action written here provably lands on a live seam with a dead poll.
import { expect } from "@playwright/test";
import { access, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith, test } from "./support/serverHarness";
import { openProject } from "./support/openChat";
import { probeAction } from "./support/discoveryProbe";
import { SMOKE_AGENT } from "../../support/smokeAgents.js";

const DISCOVERY_PROBE = join(process.cwd(), "test/browser/webapp/support/discoveryProbeServer.ts");

async function discoveryShutdownServer(extraEnv: Record<string, string> = {}) {
  const configDir = await mkdtemp(join(tmpdir(), "acp-discovery-shutdown-"));
  const configPath = join(configDir, "agents.json");
  const probeDir = await mkdtemp(join(tmpdir(), "acp-discovery-shutdown-probe-"));
  const project = await realpath(await mkdtemp(join(tmpdir(), "acp-discovery-shutdown-project-")));
  const markers = { smokeA: join(configDir, "smokeA-marker.log"), smokeB: join(configDir, "smokeB-marker.log") };
  const agentDefinition = (marker: string) => ({
    command: process.execPath,
    args: [SMOKE_AGENT],
    displayName: "Smoke Agent",
    env: { SMOKE_MARKER: marker },
  });
  await writeFile(configPath, JSON.stringify({ smokeA: agentDefinition(markers.smokeA), smokeB: agentDefinition(markers.smokeB) }));
  const server = await startServerWith({
    script: DISCOVERY_PROBE,
    scriptArgs: ["--port", "0"],
    // The observation window widens the real shutdown interval for the proof.
    env: { SCHALTPULT_CONFIG: configPath, ACP_PROBE_DIR: probeDir, ACP_PROBE_SHUTDOWN_HOLD_MS: "400", ...extraEnv },
  });
  return {
    server,
    project,
    probeDir,
    markers,
    dispose: async () => {
      await server.dispose();
      await rm(configDir, { recursive: true, force: true });
      await rm(probeDir, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    },
  };
}

type Ctx = Awaited<ReturnType<typeof discoveryShutdownServer>>;

const exists = (path: string): Promise<boolean> => access(path).then(() => true, () => false);

async function markerLines(markerPath: string): Promise<string[]> {
  try { return (await readFile(markerPath, "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
}

/** The pid the agent published as its own `pid:<pid>` line. */
async function agentPid(markerPath: string): Promise<number> {
  await expect.poll(async () => (await markerLines(markerPath)).some(line => /^pid:\d+$/.test(line))).toBe(true);
  const line = (await markerLines(markerPath)).find(candidate => /^pid:\d+$/.test(candidate));
  expect(line).toBeDefined();
  return Number(line!.slice("pid:".length));
}

/** A retired pid answers `kill(pid, 0)` with ESRCH; anything else means alive. */
async function expectRetired(pid: number): Promise<void> {
  await expect.poll(() => {
    try { process.kill(pid, 0); return "alive"; } catch (error) { return (error as NodeJS.ErrnoException).code; }
  }, { timeout: 10000 }).toBe("ESRCH");
}

/**
 * 49.1-09: `dispose()` drains the child stderr stream, so this observes the
 * server's own report rather than the harness's delivery timing.
 */
async function expectShutdownReported(stderr: () => string[]): Promise<void> {
  // WR-08: the seam prints this line on success AND on failure, so require the
  // printed result to confirm the coordinator retired everything.
  await expect.poll(() => {
    const line = stderr().find(candidate => candidate.startsWith("shutdown: "));
    if (line === undefined) return false;
    try {
      return (JSON.parse(line.slice("shutdown: ".length)) as { confirmed?: boolean }).confirmed === true;
    } catch {
      return false;
    }
  }, { timeout: 1000 }).toBe(true);
}

test("SIGTERM during an active poll retires every acquired agent and stops acquiring", async ({ page }) => {
  const ctx = await discoveryShutdownServer();
  try {
    // The probe acts on projects the webapp has registered, so open one first.
    await openProject(page, ctx.server.url, ctx.project);
    const first = await probeAction(ctx, "smokeA", true);
    expect(first.ok).toBe(true);
    const pid = await agentPid(ctx.markers.smokeA);

    const started = Date.now();
    const disposing = ctx.server.dispose();
    // The shutdown-start file is written after `clearInterval(poll)` and before
    // the hold: observing it means no poll tick can run from here on.
    await expect.poll(() => exists(join(ctx.probeDir, "shutdown-start")), { timeout: 2000 }).toBe(true);

    const secondAction = join(ctx.probeDir, "action.json");
    await writeFile(secondAction, JSON.stringify({ dir: ctx.project, agentName: "smokeB", seedConsent: true }));
    await disposing;
    const elapsed = Date.now() - started;

    // Graceful path, not the harness's 5 s group SIGKILL fallback.
    expect(elapsed).toBeLessThan(4000);
    await expectShutdownReported(ctx.server.stderr);
    await expectRetired(pid);

    // The action was never executed: no result, no second agent.
    expect(await exists(join(ctx.probeDir, "result.json"))).toBe(false);
    expect(await markerLines(ctx.markers.smokeB)).toEqual([]);
    // Nor even read: the poll unlinks the action file when it consumes it.
    expect(await exists(secondAction)).toBe(true);
  } finally { await ctx.dispose(); }
});

test("a poll with nothing to do still shuts down gracefully on SIGTERM", async () => {
  const ctx = await discoveryShutdownServer();
  try {
    const started = Date.now();
    await ctx.server.dispose();
    expect(Date.now() - started).toBeLessThan(4000);
    await expectShutdownReported(ctx.server.stderr);
    expect(await exists(join(ctx.probeDir, "result.json"))).toBe(false);
  } finally { await ctx.dispose(); }
});

test("a tick in flight when SIGTERM arrives does not acquire an agent", async ({ page }) => {
  // WR-05: the probe holds a consumed tick across an await before its spawn,
  // so shutdown provably begins while that tick is still in flight.
  const ctx = await discoveryShutdownServer({ ACP_PROBE_TICK_HOLD_MS: "300" });
  try {
    await openProject(page, ctx.server.url, ctx.project);
    const action = join(ctx.probeDir, "action.json");
    await writeFile(action, JSON.stringify({ dir: ctx.project, agentName: "smokeB", seedConsent: true }));
    await expect.poll(() => exists(join(ctx.probeDir, "tick-read")), { timeout: 5000 }).toBe(true);

    const started = Date.now();
    await ctx.server.dispose();
    expect(Date.now() - started).toBeLessThan(4000);
    await expectShutdownReported(ctx.server.stderr);

    // The in-flight tick bailed on the stop check instead of acquiring smokeB.
    expect(await exists(join(ctx.probeDir, "result.json"))).toBe(false);
    expect(await markerLines(ctx.markers.smokeB)).toEqual([]);
  } finally { await ctx.dispose(); }
});
