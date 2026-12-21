// The real built server behind the child-subagent specs: one `smoke` agent
// (the nested-child fixture) whose marker log the spec reads back. Each spec
// passes its own tmp-dir prefix, extra agent env and whether the fixture parks
// its requests on a release token.
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith } from "./serverHarness";
import { waitForMarkerCount } from "./markers";
import { createMarkerReader } from "../../../support/serverWaits.js";

const SUBAGENT_AGENT = join(process.cwd(), "test/browser/webapp/support/subagentSmokeAgent.ts");

export async function startSubagentServer(options: {
  /** tmp-dir prefix; the project directory is `${prefix}-project-*`. */
  prefix: string;
  /** Extra env for the agent. */
  env?: Record<string, string>;
  /** Park the fixture's requests on a release token (`release()` settles them). */
  release?: boolean;
}) {
  const configDir = await mkdtemp(join(tmpdir(), `${options.prefix}-`));
  const configPath = join(configDir, "agents.json");
  const markerPath = join(configDir, "subagent-marker.log");
  const releasePath = join(configDir, "subagent-release");
  const project = await mkdtemp(join(tmpdir(), `${options.prefix}-project-`));
  await writeFile(configPath, JSON.stringify({
    smoke: {
      command: process.execPath,
      args: [SUBAGENT_AGENT],
      displayName: "Subagent Agent",
      env: {
        SUB_MARKER: markerPath,
        UPLOAD_MARKER: markerPath,
        ...(options.release === true ? { UPLOAD_RELEASE: releasePath } : {}),
        ...options.env,
      },
    },
  }));
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });
  const markerLines = createMarkerReader(markerPath);
  return {
    server,
    project,
    markerLines,
    release: () => writeFile(releasePath, "go"),
    /** Poll (every 25 ms) until `minCount` marker lines start with `prefix`. */
    waitForMarker: (prefix: string, minCount = 1, timeoutMs = 30_000): Promise<void> => waitForMarkerCount(markerLines, prefix, minCount, timeoutMs),
    dispose: () => server.dispose(),
  };
}
