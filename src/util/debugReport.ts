// Sanitized debug report builder. Pure module — vscode-free,
// never receives the raw env object or a settings agent definition object; everything is
// derived through the fixed allow-list projection below. Launch shapes are
// exactly {name, command, argCount, hasEnv, hasDisplayName} — no arg
// strings, no env keys or values, ever.

import { isPlainObject as isObject } from "./guards.js";
import { mapValid } from "./mapValid.js";
import { pathDirs } from "./pathDirs.js";
import { launchShapesOf, type LaunchShape } from "./launchShapes.js";

export type DebugReport = {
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

const str = (v: unknown): string => (typeof v === "string" ? v : "");

function workspaceFolders(raw: unknown): { name: string; path: string }[] {
  return mapValid(raw, (entry) => {
    if (!isObject(entry)) return undefined;
    if (typeof entry.name !== "string" || typeof entry.path !== "string") return undefined;
    return { name: entry.name, path: entry.path };
  });
}

function layerBooleans(raw: unknown): { global: boolean; workspace: boolean; workspaceFolder: boolean } {
  return {
    global: isObject(raw) && raw.globalValue !== undefined,
    workspace: isObject(raw) && raw.workspaceValue !== undefined,
    workspaceFolder: isObject(raw) && raw.workspaceFolderValue !== undefined,
  };
}

function protocolInfoOf(raw: unknown): Record<string, { version: 1 | 2; fellBackFromV2: boolean }> {
  const out: Record<string, { version: 1 | 2; fellBackFromV2: boolean }> = {};
  if (!isObject(raw)) return out;
  for (const [agentName, info] of Object.entries(raw)) {
    if (!isObject(info)) continue;
    if (info.version !== 1 && info.version !== 2) continue;
    out[agentName] = { version: info.version, fellBackFromV2: info.fellBackFromV2 === true };
  }
  return out;
}

function agentInfoView(
  raw: unknown,
  protocolInfo: Record<string, { version: 1 | 2; fellBackFromV2: boolean }>,
): Record<string, DebugReportAgentInfo> {
  const out: Record<string, DebugReportAgentInfo> = {};
  if (!isObject(raw)) return out;
  for (const [agentName, info] of Object.entries(raw)) {
    if (!isObject(info)) continue;
    if (typeof info.name !== "string" || typeof info.version !== "string") continue;
    const negotiated = protocolInfo[agentName];
    out[agentName] = negotiated !== undefined
      ? {
          name: info.name,
          version: info.version,
          protocolVersion: negotiated.version,
          ...(negotiated.fellBackFromV2 ? { fellBackFromV2: true as const } : {}),
        }
      : { name: info.name, version: info.version };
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
