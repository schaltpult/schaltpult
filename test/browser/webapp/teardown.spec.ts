// 49.1 (WS3): a graceful dispose must retire the server's agents, not just the
// server. Both cases prove death by pid — a marker line the agents write — so a
// silent agent survivor fails even when the UI looks settled. The gated case is
// the EOF-resistant one: its prompt is held until dispose, never released.
import { expect } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test, tempDir } from "./support/serverHarness";
import { agentServer } from "./support/agentServer";
import { openChat } from "./support/openChat";
import { composer } from "./support/composer";
import { STANDARD } from "./support/timeouts";

const INSTALLED_AGENT = join(process.cwd(), "test/support/installedSmokeAgent.ts");
const RECEIPT_AGENT = join(process.cwd(), "test/browser/webapp/support/receiptSmokeAgent.ts");


/** One project, one smoking agent definition, one marker file. */
const smokeServer = (agent: string, env: Record<string, string> = {}) => agentServer({
  configPrefix: "acp-teardown-",
  projectPrefix: "acp-teardown-project-",
  marker: { fileName: "smoke-marker.log", envName: "SMOKE_MARKER" },
  agents: [{ key: "smoke", displayName: "Teardown Agent", args: [agent], env }],
});

type Ctx = Awaited<ReturnType<typeof smokeServer>>;

/** The pid the agent published as its own `pid:<pid>` line. */
async function agentPid(ctx: Ctx): Promise<number> {
  // Tolerate a marker that the agent has not written yet.
  await expect.poll(async () => (await ctx.markerLines()).some(line => /^pid:\d+$/.test(line))).toBe(true);
  const line = (await ctx.markerLines()).find(candidate => /^pid:\d+$/.test(candidate));
  expect(line).toBeDefined();
  return Number(line!.slice("pid:".length));
}

/** A retired pid answers `kill(pid, 0)` with ESRCH; anything else means alive. */
async function expectRetired(pid: number): Promise<void> {
  await expect.poll(() => {
    try { process.kill(pid, 0); return "alive"; } catch (error) { return (error as NodeJS.ErrnoException).code; }
  }, { timeout: 10000 }).toBe("ESRCH");
}

test("graceful dispose retires the installed smoke agent", async ({ page }) => {
  const ctx = await smokeServer(INSTALLED_AGENT);
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await expect(composer(page)).toBeEnabled();
    const pid = await agentPid(ctx);
    expect(() => process.kill(pid, 0)).not.toThrow();

    await ctx.dispose();
    await ctx.server.exited;

    await expectRetired(pid);
    // WR-06: a coordinator-retired agent dies on its kill signal; only an agent
    // that saw its own transport close writes this marker.
    expect(await ctx.markerLines()).not.toContain("transport-closed");
  } finally { await ctx.dispose(); }
});

test("a gated receipt agent does not survive dispose", async ({ page }) => {
  // The release file is never written, so the prompt stays gated in `hold` for
  // the whole test: only an explicit retirement can end this agent.
  const releasePath = join(await tempDir("acp-teardown-release-"), "release");
  const ctx = await smokeServer(RECEIPT_AGENT, { SMOKE_RELEASE: releasePath });
  try {
    await openChat(page, ctx.server.url, ctx.project);
    await composer(page).fill("hold until the server is disposed");
    await composer(page).press("Enter");
    await expect.poll(async () => (await ctx.markerLines()).some(line => line.startsWith("prompt-start:hold"))).toBe(true);
    const pid = await agentPid(ctx);
    expect(() => process.kill(pid, 0)).not.toThrow();

    await ctx.dispose();
    await ctx.server.exited;

    await expectRetired(pid);
    // WR-06: the same discrimination for the gated agent — the coordinator's
    // retirement, not a transport-close self-exit, ends it.
    expect(await ctx.markerLines()).not.toContain("transport-closed");
  } finally { await ctx.dispose(); }
});

test("worker death leaves no server or agent", async ({ page }) => {
  // Opt-in only: `node scripts/verify-worker-death.mjs` starts this case,
  // reads the evidence below, then SIGKILLs this very worker. There is
  // deliberately no dispose here — the IPC lease, not this spec, must clean up.
  test.skip(process.env.WEBAPP_WORKER_DEATH !== "1", "opt-in: node scripts/verify-worker-death.mjs");
  test.setTimeout(STANDARD);
  const evidencePath = process.env.WEBAPP_EVIDENCE_FILE;
  if (evidencePath === undefined) throw new Error("WEBAPP_EVIDENCE_FILE is required when WEBAPP_WORKER_DEATH=1");

  const ctx = await smokeServer(INSTALLED_AGENT);
  await openChat(page, ctx.server.url, ctx.project);
  const pid = await agentPid(ctx);
  await writeFile(evidencePath, JSON.stringify({
    worker: process.pid,
    serverPid: ctx.server.pid,
    agentPid: pid,
    stateDir: ctx.server.stateDir,
  }));

  // Wait to be SIGKILLed by the host script; a live worker must not self-clean.
  await new Promise<void>(resolve => setTimeout(resolve, 60_000));
});
