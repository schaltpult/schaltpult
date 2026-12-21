// Drives support/discoveryProbeServer.ts: one action file in, one result file out.
import { expect } from "@playwright/test";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** One action, one result file. The action is written atomically: the probe polls every 50 ms and must never read half. */
export async function probeAction(
  ctx: { probeDir: string; project: string },
  agentName: string,
  seedConsent: boolean,
  opts: { closeDiscovery?: boolean } = {},
): Promise<Record<string, unknown>> {
  const action = join(ctx.probeDir, "action.json");
  const staged = join(ctx.probeDir, "action.tmp");
  const result = join(ctx.probeDir, "result.json");
  await rm(result, { force: true });
  await writeFile(staged, JSON.stringify({
    dir: ctx.project,
    agentName,
    seedConsent,
    ...(opts.closeDiscovery === true ? { closeDiscovery: true } : {}),
  }));
  await rename(staged, action);
  let body: Record<string, unknown> | undefined;
  await expect(async () => {
    try {
      body = JSON.parse(await readFile(result, "utf8")) as Record<string, unknown>;
    } catch {
      throw new Error("no discovery result yet");
    }
  }).toPass({ timeout: 20_000 });
  await rm(result, { force: true });
  return body!;
}
