// Shared bootstrap and graceful-stop contract for the test-only probe seams.
// Run as `.ts` source under Node's type stripping: the dist-test imports are
// already-compiled CommonJS, so their `.js` specifiers resolve.
import { join } from "node:path";
import { startStandalone } from "../../../../dist-test/src/server/server.js";
import { resolveStandaloneClientVersion } from "../../../../dist-test/src/server/standalonePorts.js";

type ProbeRuntime = Awaited<ReturnType<typeof startStandalone>>;

/** Mirrors main.ts's evidence flag so the elicitation form path is available in this composition. */
export function parseSupportFlag(args: readonly string[]): { form: boolean; url: boolean } | undefined {
  let support: { form: boolean; url: boolean } | undefined;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--elicit" && args[i + 1] !== undefined) {
      const modes = new Set(args[++i]!.split(","));
      support = { form: modes.has("form"), url: modes.has("url") };
    }
  }
  return support;
}

export async function startProbeServer(options: {
  cloneTicketTtlMs?: number;
  support?: { form: boolean; url: boolean };
} = {}): Promise<ProbeRuntime> {
  return startStandalone({
    port: 0,
    config: process.env.SCHALTPULT_CONFIG ? { kind: "path", path: process.env.SCHALTPULT_CONFIG } : { kind: "default" },
    clientVersion: await resolveStandaloneClientVersion(),
    // dist-test serves its own CommonJS build; the browser needs the built bundle.
    webappMainPath: join(process.cwd(), "dist/webapp/main.js"),
    ...(options.cloneTicketTtlMs === undefined ? {} : { cloneTicketTtlMs: options.cloneTicketTtlMs }),
    ...(options.support === undefined ? {} : { support: options.support }),
  });
}

/**
 * 49.1: the harness sends SIGTERM (and closes its IPC channel) instead of
 * SIGKILL. Retire every acquired agent through the real shutdown coordinator:
 * each agent lives in its own detached group, so the seam dying alone leaves
 * them behind.
 */
export function installGracefulStop(runtime: ProbeRuntime, hooks: {
  beforeShutdown?: () => void | Promise<void>;
} = {}): { isStopping(): boolean; stop(): Promise<void> } {
  let stopping = false;
  const stop = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      await hooks.beforeShutdown?.();
    } catch (error) {
      console.error(`shutdown: beforeShutdown failed: ${String(error)}`);
      process.exitCode = 1;
    }
    let confirmed = false;
    try {
      const result = await runtime.server.shutdown();
      console.error(`shutdown: ${JSON.stringify(result)}`);
      confirmed = result.confirmed === true;
    } catch (error) {
      console.error(`shutdown: coordinator failed: ${String(error)}`);
      process.exitCode = 1;
    }
    try {
      await runtime.dispose();
    } catch (error) {
      console.error(`shutdown: listener close failed: ${String(error)}`);
      process.exitCode = 1;
    }
    if (confirmed) process.exitCode = 0;
    else if (process.exitCode !== 1) process.exitCode = 1;
  };
  process.on("SIGINT", () => { void stop(); });
  process.on("SIGTERM", () => { void stop(); });
  if (process.send !== undefined) {
    process.channel?.unref();
    process.on("disconnect", () => { void stop(); });
  }
  return { isStopping: () => stopping, stop };
}
