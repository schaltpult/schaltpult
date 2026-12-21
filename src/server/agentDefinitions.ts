// The one live effective agent definition seam. The user's global
// file + one project's overrides are resolved at call time; nothing is cached
// per connection. Mutations route by scope to the layer that owns the entry.

import {
  resolveEffectiveAgentDefinitions,
  toCatalogEntry,
  type CatalogEntry,
  type EffectiveAgentDefinition,
  type AgentDefinitionScope,
} from "../discovery/catalog.js";
import type { Log } from "../util/log.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import { createAgentDefinitionFile, type AgentDefinitionFile } from "./config.js";
import type { ConfigurationStore } from "./configurationStore.js";
import type { MutationResult } from "./agentDefinitionStoreSupport.js";

export type AgentDefinitionResolverOptions = {
  configPath: string;
  configuration: ConfigurationStore;
  log: Log;
};

export type AgentDefinitionSaveRequest = {
  projectId: string;
  scope: AgentDefinitionScope;
  name: string;
  agentDefinition: AgentDefinition;
  expectedRevision: string | null;
};

export type AgentDefinitionRemoveRequest = {
  projectId: string;
  scope: AgentDefinitionScope;
  name: string;
  expectedRevision: string | null;
};

/** The readable state of the store behind the effective projection. */
export type AgentDefinitionStoreStatus = {
  state: "ready" | "error";
  diagnostics: string[];
  source:
    | { kind: "config-file"; path: string }
    | { kind: "config-error"; path: string; diagnostics: string[] };
};

export type AgentDefinitionResolver = {
  /** Load both layers once; idempotent. Composition roots await this. */
  load(): Promise<void>;
  /** Ordinary browser projection (env omitted). Undefined project = global only. */
  effective(projectId: string | undefined): CatalogEntry[];
  /** Internal spawn catalog; env is carried verbatim. Never send to a browser. */
  forSpawn(projectId: string | undefined): CatalogEntry[];
  /** Management projection: env, defining scope and per-layer revisions. */
  snapshot(projectId: string | undefined): Promise<EffectiveAgentDefinition[]>;
  /** Explicit error/raw-record diagnostics for the routes and panel. */
  diagnostics(): Promise<AgentDefinitionStoreStatus>;
  save(request: AgentDefinitionSaveRequest): Promise<MutationResult>;
  remove(request: AgentDefinitionRemoveRequest): Promise<MutationResult>;
  readonly configuration: ConfigurationStore;
  readonly agentDefinitionFile: AgentDefinitionFile;
};

export function createAgentDefinitionResolver(options: AgentDefinitionResolverOptions): AgentDefinitionResolver {
  const agentDefinitionFile = createAgentDefinitionFile({ path: options.configPath, log: options.log });
  let loading: Promise<void> | undefined;

  function load(): Promise<void> {
    if (loading === undefined) {
      loading = Promise.all([agentDefinitionFile.load(), options.configuration.load()]).then(() => undefined);
    }
    return loading;
  }

  function resolve(projectId: string | undefined): EffectiveAgentDefinition[] {
    return resolveEffectiveAgentDefinitions({
      global: agentDefinitionFile.current(),
      project: projectId === undefined ? {} : options.configuration.agentDefinitionsFor(projectId),
    });
  }

  return {
    load,
    effective(projectId) {
      return resolve(projectId).map(toCatalogEntry);
    },
    forSpawn(projectId) {
      return resolve(projectId).map(entry => ({ name: entry.name, agentDefinition: { ...entry.agentDefinition }, scope: entry.scope }));
    },
    async snapshot(projectId) {
      await load();
      return resolve(projectId);
    },
    async diagnostics() {
      await load();
      const global = await agentDefinitionFile.load();
      const configuration = await options.configuration.load();
      const diagnostics: string[] = [];
      let failed = false;
      if (global.state === "error") failed = true;
      diagnostics.push(...global.diagnostics);
      if (configuration.state === "error") failed = true;
      diagnostics.push(...configuration.diagnostics);
      return {
        state: failed ? "error" : "ready",
        diagnostics,
        source: failed
          ? { kind: "config-error", path: options.configPath, diagnostics: [...diagnostics] }
          : { kind: "config-file", path: options.configPath },
      };
    },
    save(request) {
      return request.scope === "global"
        ? agentDefinitionFile.saveAgentDefinition({ name: request.name, agentDefinition: request.agentDefinition, expectedRevision: request.expectedRevision })
        : options.configuration.saveAgentDefinition({
            projectId: request.projectId,
            name: request.name,
            agentDefinition: request.agentDefinition,
            expectedRevision: request.expectedRevision,
          });
    },
    remove(request) {
      return request.scope === "global"
        ? agentDefinitionFile.removeAgentDefinition({ name: request.name, expectedRevision: request.expectedRevision })
        : options.configuration.removeAgentDefinition({
            projectId: request.projectId,
            name: request.name,
            expectedRevision: request.expectedRevision,
          });
    },
    configuration: options.configuration,
    agentDefinitionFile,
  };
}
