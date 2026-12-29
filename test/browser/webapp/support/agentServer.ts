// The real standalone server behind the webapp server fixtures: one temp config
// dir with one agents.json, one realpath'd temp project dir, one started server.
// Each family passes the values it hard-codes; the returned object carries only
// the fields that family used to return, so no spec's fixture surface changes.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { registerTempDir, startServerWith } from "./serverHarness";
import { createMarkerReader } from "../../../support/serverWaits.js";

type Server = Awaited<ReturnType<typeof startServerWith>>;

export type AgentSpec = {
  key: string;
  displayName: string;
  args: string[];
  /** Executable (defaults to the running Node binary). */
  command?: string;
  protocol?: string;
  /** Extra agent env, merged after the marker and gate entries. */
  env?: Record<string, string>;
  /** Extra definition fields (e.g. `hiddenOptions`) merged after the standard ones. */
  extra?: Record<string, unknown>;
};

export type MarkerOptions = { fileName: string; envName: string };
/** A file the agent waits for (`envName` holds its path): `release` writes it, `hold` removes it. */
export type GateOptions = { fileName: string; envName: string; hold?: true };

export type AgentServerOptions = {
  configPrefix?: string;
  projectPrefix?: string;
  /** Agent definitions; ignored when `rawAgents` is given. */
  agents?: AgentSpec[];
  /** Raw agents.json body (or builder from the created config dir) for definitions the typed spec cannot express. */
  rawAgents?: Record<string, unknown> | ((configDir: string) => Record<string, unknown>);
  marker?: MarkerOptions;
  /** Additional named marker files; returned as `markerReaders`. */
  markers?: Record<string, MarkerOptions>;
  gate?: GateOptions;
  /** Additional named gate files; returned as `gates`. */
  gates?: Record<string, GateOptions>;
  /** Return `configDir` too (uploads assert the opaque wire never carries a path). */
  exposeConfigDir?: true;
  /** Remove the config and project dirs in dispose (default true). */
  cleanup?: boolean;
  /** Global settings written to settings.json beside agents.json. */
  settings?: Record<string, unknown>;
  /** Raw settings.json body; overrides `settings`. */
  settingsFile?: Record<string, unknown>;
  /** Alternate server entry script (e.g. a probe seam). */
  script?: string;
  scriptArgs?: string[];
  /** Extra server process env (or builder from the created config dir). */
  env?: Record<string, string> | ((configDir: string) => Record<string, string>);
  /** Caller-owned state root; survives dispose. */
  stateDir?: string;
  /** Seed the (created or supplied) state root before the server starts. */
  prepareState?: (stateDir: string, project: string) => Promise<void>;
  /** Relative path → file content, written into the project dir before start. */
  projectFiles?: Record<string, string>;
  prepareProject?: (project: string) => Promise<void>;
  /** Reuse an existing config dir instead of creating one (never removed). */
  configDir?: string;
  /** Reuse an existing project dir instead of creating one (never removed). */
  project?: string;
};

type AgentServer = {
  server: Server;
  project: string;
  configDir: string;
  configPath: string;
  stateDir: string;
  dispose(): Promise<void>;
};

type NamedGate = { release(): Promise<void>; hold(): Promise<void> };

// Keep each option literal inline so this stays exact; a widened variable would
// lose the conditional fields in the type.
type AgentServerOf<O extends AgentServerOptions> = AgentServer
  & (O extends { marker: MarkerOptions } ? { markerLines(): Promise<string[]> } : unknown)
  & (O extends { markers: Record<string, MarkerOptions> }
    ? { markerReaders: { [K in keyof O["markers"]]: () => Promise<string[]> } }
    : unknown)
  & (O extends { gate: GateOptions } ? { release(): Promise<void> } : unknown)
  & (O extends { gate: { hold: true } } ? { hold(): Promise<void> } : unknown)
  & (O extends { gates: Record<string, GateOptions> }
    ? { gates: { [K in keyof O["gates"]]: NamedGate } }
    : unknown);

export async function agentServer<O extends AgentServerOptions>(options: O): Promise<AgentServerOf<O>> {
  const configDir = options.configDir ?? await mkdtemp(join(tmpdir(), options.configPrefix ?? "acp-config-"));
  const ownedConfigDir = options.configDir === undefined;
  if (ownedConfigDir) registerTempDir(configDir);
  const configPath = join(configDir, "agents.json");
  const project = options.project ?? await realpath(await mkdtemp(join(tmpdir(), options.projectPrefix ?? "acp-project-")));
  const ownedProject = options.project === undefined;
  if (ownedProject) registerTempDir(project);
  const ownedStateDir = options.stateDir === undefined && options.prepareState !== undefined
    ? await mkdtemp(join(tmpdir(), "acp-state-"))
    : undefined;
  if (ownedStateDir !== undefined) registerTempDir(ownedStateDir);
  const stateDir = options.stateDir ?? ownedStateDir;

  const markerPath = (marker: MarkerOptions): string => join(configDir, marker.fileName);
  const gatePath = (gate: GateOptions): string => join(configDir, gate.fileName);
  let server: Server;
  try {
    const fileEnv: Record<string, string> = {};
    if (options.marker !== undefined) fileEnv[options.marker.envName] = markerPath(options.marker);
    for (const marker of Object.values(options.markers ?? {})) fileEnv[marker.envName] = markerPath(marker);
    if (options.gate !== undefined) fileEnv[options.gate.envName] = gatePath(options.gate);
    for (const gate of Object.values(options.gates ?? {})) fileEnv[gate.envName] = gatePath(gate);
    const rawAgents = typeof options.rawAgents === "function" ? options.rawAgents(configDir) : options.rawAgents;
    const agents = rawAgents ?? Object.fromEntries((options.agents ?? []).map(spec => {
      const env = { ...fileEnv, ...spec.env };
      return [spec.key, {
        command: spec.command ?? process.execPath,
        args: spec.args,
        displayName: spec.displayName,
        ...(spec.protocol === undefined ? {} : { protocol: spec.protocol }),
        ...spec.extra,
        ...(Object.keys(env).length === 0 ? {} : { env }),
      }];
    }));
    await writeFile(configPath, JSON.stringify(agents));
    if (options.settingsFile !== undefined) {
      await writeFile(join(configDir, "settings.json"), JSON.stringify(options.settingsFile));
    } else if (options.settings !== undefined) {
      await writeFile(join(configDir, "settings.json"), JSON.stringify({ version: 1, settings: options.settings }));
    }
    for (const [relative, content] of Object.entries(options.projectFiles ?? {})) {
      const path = join(project, relative);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, content);
    }
    await options.prepareProject?.(project);
    if (stateDir !== undefined) {
      await mkdir(stateDir, { recursive: true });
      await options.prepareState?.(stateDir, project);
    }
    const extraEnv = typeof options.env === "function" ? options.env(configDir) : options.env;
    server = await startServerWith({
      env: { SCHALTPULT_CONFIG: configPath, ...extraEnv },
      ...(stateDir === undefined ? {} : { stateDir }),
      ...(options.script === undefined ? {} : { script: options.script }),
      ...(options.scriptArgs === undefined ? {} : { scriptArgs: options.scriptArgs }),
    });
  } catch (error) {
    if (ownedConfigDir) await rm(configDir, { recursive: true, force: true }).catch(() => {});
    if (ownedProject) await rm(project, { recursive: true, force: true }).catch(() => {});
    if (ownedStateDir !== undefined) await rm(ownedStateDir, { recursive: true, force: true }).catch(() => {});
    throw error;
  }

  const marker = options.marker;
  const markerLines = marker === undefined ? undefined : createMarkerReader(markerPath(marker));
  const markerReaders = options.markers === undefined
    ? undefined
    : Object.fromEntries(Object.entries(options.markers).map(([key, entry]) => [key, createMarkerReader(markerPath(entry))])) as
        Record<keyof O["markers"], () => Promise<string[]>>;
  const releaseOf = (path: string) => async (): Promise<void> => { await writeFile(path, "go"); };
  const holdOf = (path: string) => async (): Promise<void> => { await rm(path, { force: true }); };
  const gate = options.gate;
  const release = gate === undefined ? undefined : releaseOf(gatePath(gate));
  const hold = gate?.hold === undefined ? undefined : holdOf(gatePath(gate));
  const gates = options.gates === undefined
    ? undefined
    : Object.fromEntries(Object.entries(options.gates).map(([key, entry]) => [key, {
        release: releaseOf(gatePath(entry)),
        hold: holdOf(gatePath(entry)),
      }])) as Record<keyof O["gates"], NamedGate>;
  const performDispose = async (): Promise<void> => {
    await server.dispose();
    if (options.cleanup === false) return;
    if (ownedConfigDir) await rm(configDir, { recursive: true, force: true });
    if (ownedProject) await rm(project, { recursive: true, force: true });
    if (ownedStateDir !== undefined) await rm(ownedStateDir, { recursive: true, force: true });
  };
  let disposing: Promise<void> | undefined;
  const dispose = (): Promise<void> => (disposing ??= performDispose());
  return {
    server,
    project,
    configDir,
    configPath,
    stateDir: server.stateDir,
    dispose,
    ...(markerLines === undefined ? {} : { markerLines }),
    ...(markerReaders === undefined ? {} : { markerReaders }),
    ...(release === undefined ? {} : { release }),
    ...(hold === undefined ? {} : { hold }),
    ...(gates === undefined ? {} : { gates }),
  } as AgentServerOf<O>;
}
