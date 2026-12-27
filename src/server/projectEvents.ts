// Per-project configuration broadcast hub. A tab subscribes
// once its connection binds a project; an accepted mutation publishes a
// versioned effective snapshot to every subscribed connection of that project
// and to no other project. Snapshots are facts only — env never crosses here.

import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { AgentDefinitionLayer, EffectiveAgentDefinition } from "../discovery/catalog.js";
import { documentRevision } from "./agentDefinitionStoreSupport.js";
import type { ServerFrameOf } from "../wire/standaloneFrames.js";
import type { MessageFrame } from "../messages/messageCenter.js";

export type ProjectConfigurationEvent = ServerFrameOf<"configuration/effective">;
export type ProjectSettingsEvent = ServerFrameOf<"settings/effective">;

/** Another connection acted on a shared root. Internal — the acting
 * connection's subscription turns it into one project-scoped message for every
 * other tab; it is never forwarded to a socket as-is. `originTabId` is stamped
 * by the acting connection's own closure, never by a client field. */
export type ProjectTabOriginEvent = {
  t: "tab/origin";
  projectId: string;
  kind: "created" | "renamed" | "answered" | "stopped";
  chatId: string;
  originTabId: string;
  /** `answered` elicitations only: the settled card's typed owner. */
  form?: { interactionId: string; childId?: string };
};

/** One project's stored model favorites for one agent
 * changed. Internal — a bound connection's subscription re-projects it as a
 * `model-favorites` patch for its focused chat; it never reaches a socket raw. */
export type ProjectModelFavoritesEvent = {
  t: "model-favorites/effective";
  projectId: string;
  agentName: string;
  favorites: Record<string, readonly string[]>;
};

/** A project-scoped fact behind the browser Agents snapshot
 * changed (local metadata, capabilities or discovery consent). Internal — a
 * bound connection re-projects its own snapshot; it never reaches a socket. */
export type ProjectAgentsEvent = {
  t: "agents/changed";
  projectId: string;
};

/** A MessageCenter frame for this project's tabs (3A). Internal — a bound
 * connection turns it into the `message/*` frame for its own socket, honouring
 * the acting-tab (`targetTabId`) and origin (`originTabId`) rules. */
export type ProjectMessageEvent = {
  t: "messages/frame";
  projectId: string;
  frame: MessageFrame;
  targetTabId?: string;
  originTabId?: string;
};

export type ProjectEvent =
  | ProjectConfigurationEvent
  | ProjectSettingsEvent
  | ProjectTabOriginEvent
  | ProjectModelFavoritesEvent
  | ProjectAgentsEvent
  | ProjectMessageEvent;

export type ProjectEventListener = (event: ProjectEvent) => void;

export type ProjectEvents = {
  subscribe(projectId: string, listener: ProjectEventListener): () => void;
  publish(projectId: string, event: ProjectEvent): void;
  /** Projects with at least one subscribed connection. */
  projectIds(): string[];
};

export function createProjectEvents(): ProjectEvents {
  const listeners = new Map<string, Set<ProjectEventListener>>();
  return {
    subscribe(projectId, listener) {
      let set = listeners.get(projectId);
      if (set === undefined) {
        set = new Set();
        listeners.set(projectId, set);
      }
      set.add(listener);
      return () => {
        const current = listeners.get(projectId);
        if (current === undefined) return;
        current.delete(listener);
        if (current.size === 0) listeners.delete(projectId);
      };
    },
    publish(projectId, event) {
      const set = listeners.get(projectId);
      if (set === undefined) return;
      // One tab's delivery defect never blocks the remaining tabs.
      for (const listener of [...set]) {
        try {
          listener(event);
        } catch {
          // ignored: the channel logs its own delivery failures
        }
      }
    },
    projectIds() {
      return [...listeners.keys()];
    },
  };
}

function withoutEnv(agentDefinition: AgentDefinition): AgentDefinition {
  const { env: _env, ...rest } = agentDefinition;
  return rest;
}

function layerWithoutEnv(layer: { agentDefinition: AgentDefinition; revision: string }): AgentDefinitionLayer {
  return { agentDefinition: withoutEnv(layer.agentDefinition), revision: layer.revision };
}

/** The broadcast/read projection — env is never serialized. */
export function toConfigurationSnapshot(entries: readonly EffectiveAgentDefinition[]): EffectiveAgentDefinition[] {
  return entries.map(entry => ({
    name: entry.name,
    scope: entry.scope,
    entryRevision: entry.entryRevision,
    agentDefinition: withoutEnv(entry.agentDefinition),
    layers: {
      ...(entry.layers.global !== undefined ? { global: layerWithoutEnv(entry.layers.global) } : {}),
      ...(entry.layers.project !== undefined ? { project: layerWithoutEnv(entry.layers.project) } : {}),
    },
  }));
}

/** Management read: env included, still under the pre-rename wire key. */
export function toManagementSnapshot(entries: readonly EffectiveAgentDefinition[]): EffectiveAgentDefinition[] {
  return entries.map(entry => ({
    name: entry.name,
    scope: entry.scope,
    entryRevision: entry.entryRevision,
    agentDefinition: entry.agentDefinition,
    layers: {
      ...(entry.layers.global !== undefined ? { global: { agentDefinition: entry.layers.global.agentDefinition, revision: entry.layers.global.revision } } : {}),
      ...(entry.layers.project !== undefined ? { project: { agentDefinition: entry.layers.project.agentDefinition, revision: entry.layers.project.revision } } : {}),
    },
  }));
}

/** A tab proves it holds current facts by comparing this revision. */
export function configurationSnapshotRevision(entries: readonly EffectiveAgentDefinition[]): string {
  return documentRevision(toConfigurationSnapshot(entries));
}
