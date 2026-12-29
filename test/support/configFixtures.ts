// Temp configuration fixtures: the configuration-store and agent-file wiring
// the configuration suites repeated inline, backed by a tracked temp-dir
// registry so every root is removed after the test.

import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createConfigurationStore } from "../../src/server/configurationStore.js";
import { createAgentDefinitionFile } from "../../src/server/config.js";
import { noopLog, type Log } from "../../src/util/log.js";
import type { TempDirs } from "./tempDir.js";

export type TempConfigurationStore = {
  stateDir: string;
  path: string;
  store: ReturnType<typeof createConfigurationStore>;
};

/** A configuration store on a fresh tracked state directory. */
export async function tempConfigurationStore(
  dirs: TempDirs,
  options: { prefix?: string; log?: Log; initial?: string | Record<string, unknown> } = {},
): Promise<TempConfigurationStore> {
  const stateDir = await dirs.dir(options.prefix ?? "acp-config-state-");
  const path = join(stateDir, "configuration.json");
  if (options.initial !== undefined) {
    await writeFile(path, typeof options.initial === "string" ? options.initial : JSON.stringify(options.initial), "utf8");
  }
  const store = createConfigurationStore({ stateDir, log: options.log ?? noopLog });
  return { stateDir, path, store };
}

export type TempAgentFile = {
  dir: string;
  path: string;
  file: ReturnType<typeof createAgentDefinitionFile>;
};

/** A raw-preserving agent definition file in a fresh tracked directory. */
export async function tempAgentFile(
  dirs: TempDirs,
  options: { prefix?: string; log?: Log; initial?: string | Record<string, unknown> } = {},
): Promise<TempAgentFile> {
  const dir = await dirs.dir(options.prefix ?? "acp-config-home-");
  const path = join(dir, "agents.json");
  if (options.initial !== undefined) {
    await writeFile(path, typeof options.initial === "string" ? options.initial : JSON.stringify(options.initial), "utf8");
  }
  const file = createAgentDefinitionFile({ path, log: options.log ?? noopLog });
  return { dir, path, file };
}
