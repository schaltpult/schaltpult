// Per-project configuration broadcast hub. A tab subscribes
// once its connection binds a project; an accepted mutation publishes a
// versioned effective snapshot to every subscribed connection of that project
// and to no other project. Snapshots are facts only — env never crosses here.

import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { EffectiveAgentDefinition, AgentDefinitionScope } from "../discovery/catalog.js";
import type { AdvertisedSessionOption } from "../domain/acpProjection.js";
import { documentRevision } from "./agentDefinitionStoreSupport.js";
import type { SettingsKey, SettingsProjection } from "./settings.js";
import type { MessageFrame } from "../messages/messageCenter.js";

export type ConfigurationLayer = {
  agentDefinition: AgentDefinition;
  revision: string;
};

export type ConfigurationSnapshotEntry = {
  name: string;
  scope: AgentDefinitionScope;
  entryRevision: string;
  /** Whole agent definition from the defining layer; env omitted. */
  agentDefinition: AgentDefinition;
  layers: { global?: ConfigurationLayer; project?: ConfigurationLayer };
};

export type ProjectConfigurationEvent = {
  t: "configuration/effective";
  projectId: string;
  /** Content revision of the snapshot — identical for read and broadcast. */
  revision: string;
  entries: ConfigurationSnapshotEntry[];
  changed: string[];
  /** Each agent's last advertised session options (ids and names) for the
   * settings editor's hidden-options checkboxes; omitted when none. */
  advertisedOptions?: Record<string, AdvertisedSessionOption[]>;
};

/** The scoped settings snapshot. A project override shields a
 * project from a global write, so this event is only published to projects
 * whose defining scope for the changed key is the one that was written. */
export type ProjectSettingsEvent = {
  t: "settings/effective";
  projectId: string;
  revision: string;
  settings: SettingsProjection;
  changed: SettingsKey[];
};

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
  return {
    command: agentDefinition.command,
    ...(agentDefinition.args !== undefined ? { args: [...agentDefinition.args] } : {}),
    ...(agentDefinition.displayName !== undefined ? { displayName: agentDefinition.displayName } : {}),
    ...(agentDefinition.hiddenOptions !== undefined ? { hiddenOptions: [...agentDefinition.hiddenOptions] } : {}),
  };
}

function layerWithoutEnv(layer: { agentDefinition: AgentDefinition; revision: string }): ConfigurationLayer {
  return { agentDefinition: withoutEnv(layer.agentDefinition), revision: layer.revision };
}

/** The broadcast/read projection — env is never serialized. */
export function toConfigurationSnapshot(entries: readonly EffectiveAgentDefinition[]): ConfigurationSnapshotEntry[] {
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
export function toManagementSnapshot(entries: readonly EffectiveAgentDefinition[]): ConfigurationSnapshotEntry[] {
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
