// The authorized sanitized configuration report builder.
// Pure, deny-by-construction projection copied from the debugReport primitives:
// input objects are never echoed. Launch shapes are exactly
// {name, command, argCount, hasEnv, hasDisplayName} — no arg strings, no env
// keys or values, no raw settings, never the full environment.

import { isPlainObject } from "../util/guards.js";
import { launchShapesOf, type LaunchShape } from "../util/launchShapes.js";
import { pathDirs } from "../util/pathDirs.js";

export type StandaloneServerFacts = {
  platform: string;
  arch: string;
  pathDirs: string[];
  clientVersion: string;
};

export type StandaloneLaunchShape = LaunchShape;

export type StandaloneLayers = {
  global: boolean;
  project: boolean;
};

export type StandaloneAgentInfo = {
  agentName: string;
  name: string;
  version: string;
  /** Present whenever a negotiation was recorded for the current launch definition. */
  protocolVersion?: 1 | 2;
  fellBackFromV2?: true;
};

export type StandaloneProjectFacts = {
  projectId: string;
  layers: StandaloneLayers;
  launchShapes: StandaloneLaunchShape[];
  agentInfo: StandaloneAgentInfo[];
};

export type StandaloneReport = {
  server: StandaloneServerFacts;
  project?: StandaloneProjectFacts;
  /** The project tier could not be produced; server facts are still valid. */
  failed?: true;
};

export type StandaloneServerInputs = {
  platform: unknown;
  arch: unknown;
  /** PATH directory list (already split; directories only). */
  pathDirs: unknown;
  clientVersion: unknown;
};

export type StandaloneProjectInputs = {
  projectId: unknown;
  /** Layer presence facts — projected to booleans only. */
  layers: unknown;
  /** Effective catalog entries ({name, agent definition}) — projected to launch shapes. */
  catalogEntries: unknown;
  /** AgentInfoStore snapshot — projected to {agentName, name, version}. */
  agentInfo: unknown;
};

export type StandaloneReportInputs = {
  server: StandaloneServerInputs;
  project?: StandaloneProjectInputs;
};

const str = (v: unknown): string => (typeof v === "string" ? v : "");

function layerBooleans(raw: unknown): StandaloneLayers {
  return {
    global: isPlainObject(raw) && raw.global === true,
    project: isPlainObject(raw) && raw.project === true,
  };
}

function agentInfoList(raw: unknown): StandaloneAgentInfo[] {
  if (!isPlainObject(raw)) return [];
  const out: StandaloneAgentInfo[] = [];
  for (const [agentName, info] of Object.entries(raw)) {
    if (!isPlainObject(info) || typeof info.name !== "string" || typeof info.version !== "string") continue;
    const negotiated = info.protocolVersion === 1 || info.protocolVersion === 2
      ? info.protocolVersion
      : undefined;
    const fellBackFromV2 = info.fellBackFromV2 === true;
    out.push({
      agentName,
      name: info.name,
      version: info.version,
      ...(negotiated === undefined
        ? {}
        : { protocolVersion: negotiated, ...(fellBackFromV2 ? { fellBackFromV2: true as const } : {}) }),
    });
  }
  return out.sort((a, b) => a.agentName.localeCompare(b.agentName));
}

export function buildStandaloneReport(inputs: StandaloneReportInputs): StandaloneReport {
  const server: StandaloneServerFacts = {
    platform: str(inputs.server.platform),
    arch: str(inputs.server.arch),
    pathDirs: pathDirs(inputs.server.pathDirs),
    clientVersion: str(inputs.server.clientVersion),
  };
  if (inputs.project === undefined) return { server };
  return {
    server,
    project: {
      projectId: str(inputs.project.projectId),
      layers: layerBooleans(inputs.project.layers),
      launchShapes: launchShapesOf(inputs.project.catalogEntries),
      agentInfo: agentInfoList(inputs.project.agentInfo),
    },
  };
}
