// The real built server behind the child-subagent specs: one `smoke` agent
// (the nested-child fixture) whose marker log the spec reads back. Each spec
// passes its own tmp-dir prefix, optional seeded project files, extra agent env
// and whether the fixture parks its requests on a release token.
import { SUBAGENT_AGENT_NAME } from "../../support/agents.js";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { registerTempDir, startServerWith } from "./serverHarness";
import { createMarkerReader, createWaitForMarker } from "../../../support/serverWaits.js";

const SUBAGENT_AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

export type SubagentServerOptions = {
  /** tmp-dir prefix; the project directory is `${prefix}-project-*`. */
  prefix: string;
  /** Extra env for the agent. */
  env?: Record<string, string>;
  /** Park the fixture's requests on a release token (`release()` settles them). */
  release?: boolean;
  /** Relative path → file content, written into the project dir before start. */
  projectFiles?: Record<string, string>;
  /** Marker wait timeout (default 30 s). */
  markerTimeoutMs?: number;
  /** Remove the config and project dirs in dispose (default true). */
  cleanup?: boolean;
};

export async function startSubagentServer(options: SubagentServerOptions) {
  const configDir = await mkdtemp(join(tmpdir(), `${options.prefix}-`));
  registerTempDir(configDir);
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "subagent-marker.log");
  const releasePath = join(configDir, "subagent-release");
  const project = await realpath(await mkdtemp(join(tmpdir(), `${options.prefix}-project-`)));
  registerTempDir(project);
  let server: Awaited<ReturnType<typeof startServerWith>> | undefined;
  try {
    for (const [relative, content] of Object.entries(options.projectFiles ?? {})) {
      const path = join(project, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    await writeFile(configPath, JSON.stringify({
      smoke: {
        command: process.execPath,
        args: [SUBAGENT_AGENT],
        displayName: SUBAGENT_AGENT_NAME,
        env: {
          SUB_MARKER: markerPath,
          UPLOAD_MARKER: markerPath,
          ...(options.release === true ? { UPLOAD_RELEASE: releasePath } : {}),
          ...options.env,
        },
      },
    }));
    server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  } catch (error) {
    await server?.dispose().catch(() => {});
    await rm(configDir, { recursive: true, force: true }).catch(() => {});
    await rm(project, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  const markerLines = createMarkerReader(markerPath);
  const waitForMarkerFor = createWaitForMarker(markerLines, options.markerTimeoutMs ?? 30_000);
  const release = (): Promise<void> => writeFile(releasePath, "go");
  return {
    server,
    project,
    markerLines,
    release,
    /** Poll (every 25 ms) until `minCount` marker lines start with `prefix`. */
    waitForMarker: (prefix: string, minCount = 1, timeoutMs = options.markerTimeoutMs ?? 30_000): Promise<void> =>
      waitForMarkerFor(lines => lines.filter(line => line.startsWith(prefix)).length >= minCount, `marker ${prefix} x${minCount}`, timeoutMs),
    dispose: async (): Promise<void> => {
      await server.dispose();
      if (options.cleanup === false) return;
      await rm(configDir, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    },
  };
}
