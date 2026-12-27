// The authorized sanitized configuration report builder.
// Pure, deny-by-construction projection copied from the debugReport primitives:
// input objects are never echoed. Launch shapes are exactly
// {name, command, argCount, hasEnv, hasDisplayName} — no arg strings, no env
// keys or values, no raw settings, never the full environment.

import { isPlainObject } from "../util/guards.js";
import { launchShapesOf } from "../util/launchShapes.js";
import { pathDirs } from "../util/pathDirs.js";
import type { StandaloneAgentInfo, StandaloneLayers, StandaloneReport, StandaloneServerFacts } from "../wire/standaloneFrames.js";

export type { StandaloneReport };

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
