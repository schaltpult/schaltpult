// Sanitized debug report builder. Pure module — vscode-free,
// never receives the raw env object or a settings agent definition object; everything is
// derived through the fixed allow-list projection below. Launch shapes are
// exactly {name, command, argCount, hasEnv, hasDisplayName} — no arg
// strings, no env keys or values, ever.

import { isPlainObject as isObject } from "./guards.js";
import { mapValid } from "./mapValid.js";
import { pathDirs } from "./pathDirs.js";
import { launchShapesOf, type LaunchShape } from "./launchShapes.js";
import {
  anyDefined,
  layerBooleans as projectLayerBooleans,
  negotiatedFacts,
  negotiationView,
  str,
  type ProtocolFacts,
} from "./reportProjection.js";
import { getOwnValue, setOwnValue } from "../storage/dictionary.js";

type DebugReport = {
  platform: string;
  arch: string;
  searchPath: string[];
  workspaceFolders: { name: string; path: string }[];
  configLayers: { global: boolean; workspace: boolean; workspaceFolder: boolean };
  agents: LaunchShape[];
  agentInfo: Record<string, DebugReportAgentInfo>;
};

/** Present whenever a negotiation was recorded; absent = no extra fields. */
type DebugReportAgentInfo = {
  name: string;
  version: string;
  protocolVersion?: 1 | 2;
  fellBackFromV2?: true;
};

export type DebugReportInputs = {
  platform: string;
  arch: string;
  /** PATH directory list (already split; directories only). */
  pathDirs: string[];
  workspaceFolders: { name: string; path: string }[];
  /** Raw `inspect()` result — only booleans survive. */
  configLayers: unknown;
  /** Catalog entries ({name, agent definition}) — projected to launch shapes. */
  catalogEntries: unknown;
  agentInfo: Record<string, { name: string; version: string }>;
  /** Optional negotiated-version facts (V8); absent = no extra fields. */
  protocolInfo?: unknown;
};

function workspaceFolders(raw: unknown): { name: string; path: string }[] {
  return mapValid(raw, (entry) => {
    if (!isObject(entry)) return undefined;
    if (typeof entry.name !== "string" || typeof entry.path !== "string") return undefined;
    return { name: entry.name, path: entry.path };
  });
}

function layerBooleans(raw: unknown): { global: boolean; workspace: boolean; workspaceFolder: boolean } {
  return projectLayerBooleans(raw, [
    { out: "global", key: "globalValue", present: anyDefined },
    { out: "workspace", key: "workspaceValue", present: anyDefined },
    { out: "workspaceFolder", key: "workspaceFolderValue", present: anyDefined },
  ]);
}

function protocolInfoOf(raw: unknown): Record<string, ProtocolFacts> {
  const out: Record<string, ProtocolFacts> = {};
  if (!isObject(raw)) return out;
  for (const [agentName, info] of Object.entries(raw)) {
    if (!isObject(info)) continue;
    const facts = negotiatedFacts(info.version, info.fellBackFromV2);
    if (facts === undefined) continue;
    setOwnValue(out, agentName, facts);
  }
  return out;
}

function agentInfoView(
  raw: unknown,
  protocolInfo: Record<string, ProtocolFacts>,
): Record<string, DebugReportAgentInfo> {
  const out: Record<string, DebugReportAgentInfo> = {};
  if (!isObject(raw)) return out;
  for (const [agentName, info] of Object.entries(raw)) {
    if (!isObject(info)) continue;
    if (typeof info.name !== "string" || typeof info.version !== "string") continue;
    const negotiated = getOwnValue(protocolInfo, agentName);
    setOwnValue(out, agentName, negotiated !== undefined
      ? { name: info.name, version: info.version, ...negotiationView(negotiated) }
      : { name: info.name, version: info.version });
  }
  return out;
}

export function buildDebugReport(inputs: DebugReportInputs): DebugReport {
  const protocolInfo = protocolInfoOf(inputs.protocolInfo);
  return {
    platform: str(inputs.platform),
    arch: str(inputs.arch),
    searchPath: pathDirs(inputs.pathDirs),
    workspaceFolders: workspaceFolders(inputs.workspaceFolders),
    configLayers: layerBooleans(inputs.configLayers),
    agents: launchShapesOf(inputs.catalogEntries),
    agentInfo: agentInfoView(inputs.agentInfo, protocolInfo),
  };
}
