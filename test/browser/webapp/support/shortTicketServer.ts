// 48-19 (TAB-03) test-only construction seam. It starts the REAL standalone
// server from dist-test with an explicit clone-ticket TTL, so the expiry and
// reuse cases can be observed without waiting a minute. `test/browser` is
// excluded from tsconfig.test.json and webpack: this file is never built into
// the shipped server.
import { join } from "node:path";
import { startStandalone } from "../../../../dist-test/src/server/server.js";
import { resolveStandaloneClientVersion } from "../../../../dist-test/src/server/standalonePorts.js";

const ttl = Number(process.env.ACP_CLONE_TTL_MS ?? "60000");
if (!Number.isFinite(ttl) || ttl <= 0) throw new Error("ACP_CLONE_TTL_MS must be a positive number");

// Mirrors main.ts's evidence flag so the elicitation form path is available in
// this composition without changing the shipped support literal.
let support: { form: boolean; url: boolean } | undefined;
const args = process.argv.slice(2);
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--elicit" && args[i + 1] !== undefined) {
    const modes = new Set(args[++i]!.split(","));
    support = { form: modes.has("form"), url: modes.has("url") };
  }
}

const runtime = await startStandalone({
  port: 0,
  config: process.env.SCHALTPULT_CONFIG ? { kind: "path", path: process.env.SCHALTPULT_CONFIG } : { kind: "default" },
  clientVersion: await resolveStandaloneClientVersion(),
  // dist-test serves its own CommonJS build; the browser needs the built bundle.
  webappMainPath: join(process.cwd(), "dist/webapp/main.js"),
  cloneTicketTtlMs: ttl,
  ...(support === undefined ? {} : { support }),
});
// 49.1: the harness now sends SIGTERM (and closes its IPC channel) instead of
// SIGKILL. Retire every acquired agent through the real shutdown coordinator:
// each agent lives in its own detached group, so the seam dying alone leaves
// them behind.
let stopping = false;
const stop = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  const result = await runtime.server.shutdown();
  console.error(`shutdown: ${JSON.stringify(result)}`);
  try {
    await runtime.dispose();
  } catch (error) {
    console.error(`shutdown: listener close failed: ${String(error)}`);
    process.exitCode = 1;
    return;
  }
  process.exitCode = result.confirmed ? 0 : 1;
};
process.on("SIGINT", () => { void stop(); });
process.on("SIGTERM", () => { void stop(); });
if (process.send !== undefined) {
  process.channel?.unref();
  process.on("disconnect", () => { void stop(); });
}
console.log(runtime.url);
