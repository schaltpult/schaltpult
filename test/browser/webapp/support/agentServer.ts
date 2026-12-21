// The real standalone server behind the webapp server fixtures: one temp config
// dir with one agents.json, one realpath'd temp project dir, one started server.
// Each family passes the values it hard-codes; the returned object carries only
// the fields that family used to return, so no spec's fixture surface changes.
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startServerWith } from "./serverHarness";

type Server = Awaited<ReturnType<typeof startServerWith>>;

export type AgentSpec = {
  key: string;
  displayName: string;
  args: string[];
  protocol?: string;
  /** Extra agent env, merged after the marker and gate entries. */
  env?: Record<string, string>;
};

type MarkerOptions = { fileName: string; envName: string };
/** A file the agent waits for (`envName` holds its path): `release` writes it, `hold` removes it. */
type GateOptions = { fileName: string; envName: string; hold?: true };

export type AgentServerOptions = {
  configPrefix: string;
  projectPrefix: string;
  agents: AgentSpec[];
  marker?: MarkerOptions;
  gate?: GateOptions;
  /** Return `configDir` too (uploads assert the opaque wire never carries a path). */
  exposeConfigDir?: true;
  /** Remove the config and project dirs in dispose. */
  cleanup: boolean;
  /** Global settings written to settings.json beside agents.json. */
  settings?: Record<string, unknown>;
};

type AgentServer = { server: Server; project: string; dispose(): Promise<void> };

// Keep each option literal inline so this stays exact; a widened variable would
// lose the conditional fields in the type.
type AgentServerOf<O extends AgentServerOptions> = AgentServer
  & (O extends { marker: MarkerOptions } ? { markerLines(): Promise<string[]> } : unknown)
  & (O extends { gate: GateOptions } ? { release(): Promise<void> } : unknown)
  & (O extends { gate: { hold: true } } ? { hold(): Promise<void> } : unknown)
  & (O extends { exposeConfigDir: true } ? { configDir: string } : unknown);

export async function agentServer<O extends AgentServerOptions>(options: O): Promise<AgentServerOf<O>> {
  const configDir = await mkdtemp(join(tmpdir(), options.configPrefix));
  const configPath = join(configDir, "agents.json");
  const project = await realpath(await mkdtemp(join(tmpdir(), options.projectPrefix)));
  const fileEnv: Record<string, string> = {};
  if (options.marker !== undefined) fileEnv[options.marker.envName] = join(configDir, options.marker.fileName);
  if (options.gate !== undefined) fileEnv[options.gate.envName] = join(configDir, options.gate.fileName);
  const agents = Object.fromEntries(options.agents.map(spec => [spec.key, {
    command: process.execPath,
    args: spec.args,
    displayName: spec.displayName,
    ...(spec.protocol === undefined ? {} : { protocol: spec.protocol }),
    ...(Object.keys(fileEnv).length === 0 && spec.env === undefined ? {} : { env: { ...fileEnv, ...spec.env } }),
  }]));
  await writeFile(configPath, JSON.stringify(agents));
  if (options.settings !== undefined) {
    await writeFile(join(configDir, "settings.json"), JSON.stringify({ version: 1, settings: options.settings }));
  }
  const server = await startServerWith({ env: { SCHALTPULT_CONFIG: configPath } });

  const marker = options.marker;
  const markerLines = marker === undefined ? undefined : async (): Promise<string[]> => {
    try { return (await readFile(join(configDir, marker.fileName), "utf8")).split("\n").filter(line => line.length > 0); } catch { return []; }
  };
  const gate = options.gate;
  const release = gate === undefined ? undefined : async (): Promise<void> => { await writeFile(join(configDir, gate.fileName), "go"); };
  const hold = gate?.hold === undefined ? undefined : async (): Promise<void> => { await rm(join(configDir, gate.fileName), { force: true }); };
  const dispose = async (): Promise<void> => {
    await server.dispose();
    if (!options.cleanup) return;
    await rm(configDir, { recursive: true, force: true });
    await rm(project, { recursive: true, force: true });
  };
  return {
    server,
    project,
    dispose,
    ...(markerLines === undefined ? {} : { markerLines }),
    ...(release === undefined ? {} : { release }),
    ...(hold === undefined ? {} : { hold }),
    ...(options.exposeConfigDir === true ? { configDir } : {}),
  } as AgentServerOf<O>;
}
