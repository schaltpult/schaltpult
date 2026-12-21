// The standalone report builder out of createStandaloneServer: server facts
// always, project facts only when named. The composition root supplies the
// six read ports explicitly.

import { captureShellEnv } from "../connection/spawn.js";
import type { AgentInfoStore } from "../discovery/agentInfoStore.js";
import { agentProtocolFingerprint } from "../protocol/negotiate.js";
import { delimiter } from "node:path";
import type { Log } from "../util/log.js";
import type { AgentDefinitionResolver } from "./agentDefinitions.js";
import type { ConfigurationStore } from "./configurationStore.js";
import type { HistoryDocuments } from "./historyDocuments.js";
import { buildStandaloneReport, type StandaloneReport } from "./standaloneReport.js";

export type StandaloneReportForDeps = {
  readonly log: Log;
  readonly clientVersion: string;
  readonly agentDefinitions: Pick<AgentDefinitionResolver, "snapshot" | "agentDefinitionFile">;
  readonly historyDocuments: Pick<HistoryDocuments, "forProject">;
  readonly configuration: Pick<ConfigurationStore, "agentDefinitionsFor">;
  readonly agentInfo: Pick<AgentInfoStore, "snapshot">;
};

export function createStandaloneReportFor(deps: StandaloneReportForDeps): (projectId: string | undefined) => Promise<StandaloneReport> {
  const { log, clientVersion, agentDefinitions, historyDocuments, configuration, agentInfo } = deps;
  /** Server facts always; project facts only when named. */
  return async (projectId: string | undefined): Promise<StandaloneReport> => {
    // Best-effort facts — a failed PATH probe must not discard the
    // platform/client facts along with the project tier.
    let pathDirs: string[] = [];
    try {
      pathDirs = (captureShellEnv(log).PATH ?? "").split(delimiter);
    } catch (error) {
      log.warn(`reportFor: PATH probe failed (${error instanceof Error ? error.message : String(error)})`);
    }
    const server = { platform: process.platform, arch: process.arch, pathDirs, clientVersion };
    if (projectId === undefined) return buildStandaloneReport({ server });
    try {
      const catalogEntries = await agentDefinitions.snapshot(projectId);
      // AgentInfo is server-wide (keyed by agentName); a project report
      // must only disclose the agents in this project's effective catalog.
      // A same-name agent definition in two projects still shares one entry,
      // so this is a name filter, not provenance.
      const projectAgentNames = new Set(catalogEntries.map(entry => entry.name));
      // Merge the negotiated version for every recorded agent, v1 included.
      // The capability document is the durable owner, so the fact survives a
      // restart.
      const capabilities = historyDocuments.forProject(projectId).capabilities;
      const protocolInfo: Record<string, { version: 1 | 2; fellBackFromV2: boolean }> = {};
      for (const entry of catalogEntries) {
        const record = capabilities.negotiatedVersion(
          entry.name,
          agentProtocolFingerprint(entry.agentDefinition),
        );
        if (record !== undefined) protocolInfo[entry.name] = record;
      }
      return buildStandaloneReport({
        server,
        project: {
          projectId,
          layers: {
            global: Object.keys(agentDefinitions.agentDefinitionFile.current()).length > 0,
            project: Object.keys(configuration.agentDefinitionsFor(projectId)).length > 0,
          },
          catalogEntries,
          agentInfo: Object.fromEntries(
            Object.entries(agentInfo.snapshot())
              .filter(([name]) => projectAgentNames.has(name))
              .map(([name, info]) => {
                const negotiated = protocolInfo[name];
                return [name, negotiated === undefined
                  ? info
                  : {
                      ...info,
                      protocolVersion: negotiated.version,
                      ...(negotiated.fellBackFromV2 ? { fellBackFromV2: true } : {}),
                    }];
              }),
          ),
        },
      });
    } catch (error) {
      // The failure tier still carries the already-computed server facts.
      log.error(`reportFor: project report failed (${error instanceof Error ? error.message : String(error)})`);
      return { ...buildStandaloneReport({ server }), failed: true };
    }
  };
}
