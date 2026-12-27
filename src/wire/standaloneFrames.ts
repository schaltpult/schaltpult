// The frames only the standalone server sends, on top of the `HostMessage`
// family it shares with the VS Code panel. The server builds them and both of
// its clients read them through these types.

import type { AdvertisedSessionOption } from "../domain/acpProjection.js";
import type { BusySendMode } from "../domain/busySendMode.js";
import type { KeepUnsentMode, PromptHistoryMode } from "../domain/promptHistoryMode.js";
import type { SettingsKey } from "../domain/settingsCatalog.js";
import type { AgentDefinition } from "../connection/spawnTypes.js";
import type { EffectiveAgentDefinition } from "../discovery/catalog.js";
import type { LaunchShape } from "../util/launchShapes.js";
import type { LogLevel } from "../util/log.js";
import type { TrafficDirection } from "../util/logging.js";
import type { ConfigLayer } from "./browserCommands.js";
import type { HostMessage } from "./protocol.js";

// --- Agent definitions -----------------------------------------------------

/**
 * The removal plan a user confirms. Only the target entry's
 * revision and the current affected project/chat set are stated — never a
 * count computed from the agent name alone.
 */
export type AgentRemovalPlan = {
  name: string;
  scope: ConfigLayer;
  /** Present only for a project-scope (override) removal. */
  projectId?: string;
  entryRevision: string;
  /** Content revision of the resolving management snapshot. */
  revision: string;
  /** Sorted project ids, each with sorted live chat ids. */
  affected: Array<{ projectId: string; chatIds: string[] }>;
  /** The layer that becomes effective after the removal. */
  reveals: "global" | "none";
};

/** The readable state of the store behind the effective projection. */
export type AgentDefinitionSource =
  | { kind: "config-file"; path: string }
  | { kind: "config-error"; path: string; diagnostics: string[] };

/** Why a save or removal was refused: another revision, or a store problem. */
export type StoreRejectionReason = "stale" | "not-found" | "invalid" | "write-failed" | "config-error";

/** A project whose durable grant write failed. */
export type RevokeFailure = { projectId: string; reason: string };

type AdvertisedOptions = {
  /** Each agent's last advertised session options (ids and names) for the
   * settings editor's hidden-options checkboxes; omitted when none. */
  advertisedOptions?: Record<string, AdvertisedSessionOption[]>;
};

export type ConfigurationFrame =
  /** The answer to a read; environment values included. */
  | ({
      t: "configuration/management";
      projectId: string | null;
      revision: string;
      entries: EffectiveAgentDefinition[];
      source?: AgentDefinitionSource;
      store?: { state: "ready" | "error" };
      diagnostics?: string[];
    } & AdvertisedOptions)
  /** The broadcast after a change; it never carries environment values. */
  | ({
      t: "configuration/effective";
      projectId: string;
      /** Content revision of the snapshot — identical for read and broadcast. */
      revision: string;
      entries: EffectiveAgentDefinition[];
      changed: string[];
    } & AdvertisedOptions)
  | { t: "configuration/saved"; name: string; scope: ConfigLayer; entryRevision: string | null; revision: string }
  | {
      t: "configuration/rejected";
      operation: "save" | "remove";
      name: string;
      reason: StoreRejectionReason;
      scope: ConfigLayer;
      entryRevision: string | null;
      revision: string | null;
      /** The stored definition, environment included; null when absent. */
      current: AgentDefinition | null;
      diagnostic?: string;
    }
  /** A project override was deleted; every live process keeps running. */
  | {
      t: "configuration/removed";
      name: string;
      scope: "project";
      entryRevision: string | null;
      revision: string;
      revealed: "global" | "none";
      grantsRevoked: boolean;
      revokeFailures?: RevokeFailure[];
    }
  | { t: "configuration/removal-plan"; projectId: string; plan: AgentRemovalPlan }
  | { t: "configuration/removal-renewed"; name: string; plan: AgentRemovalPlan }
  | { t: "configuration/removal-refused"; projectId: string | null; name: string; scope: ConfigLayer; reason: "not-found" | "config-error" }
  | { t: "configuration/removal-inert"; name: string }
  | { t: "configuration/removal-cancelled" }
  | {
      t: "configuration/removal-partial";
      name: string;
      scope: ConfigLayer;
      stage: "retirement" | "write";
      reason: string;
      /** Chats that could not be stopped. */
      survivors: string[];
      closed: string[];
      entryRemoved: false;
      grantsRevoked: false;
      processesStopped?: number;
    }
  | {
      t: "configuration/removal-complete";
      name: string;
      scope: ConfigLayer;
      closed: string[];
      revealed: "global" | "none";
      revoked: string[];
      revokeFailures?: RevokeFailure[];
    }
  /** A launch click named an agent that is no longer defined. */
  | { t: "configuration/missing-agent-definition"; projectId: string; name: string; reason: string; hint: string };

// --- Settings --------------------------------------------------------------

export type AutoApprovePermissions = "ask" | "allowAll";

/** One resolved layer for the wire (validated forms only — never raw stored). */
export type SettingsLayerProjection<T> = {
  value: T;
  /** Content hash of this layer's stored entry — the CAS basis. */
  revision: string;
};

export type SettingsValueProjection<T> = {
  value: T;
  scope: "default" | ConfigLayer;
  entryRevision: string | null;
  layers: { global?: SettingsLayerProjection<T>; project?: SettingsLayerProjection<T> };
};

/** The effective settings of one project. */
export type SettingsProjection = {
  autoApprovePermissions: SettingsValueProjection<AutoApprovePermissions>;
  busySendMode: SettingsValueProjection<BusySendMode>;
  inactivityWarningSeconds: SettingsValueProjection<number>;
  promptHistory: SettingsValueProjection<PromptHistoryMode>;
  keepUnsent: SettingsValueProjection<KeepUnsentMode>;
  logLevel: SettingsValueProjection<LogLevel>;
};

type SettingsWritten = { scope: ConfigLayer; key: SettingsKey; entryRevision: string | null; revision: string };

export type SettingsFrame =
  | { t: "settings/management"; projectId: string | null; revision: string; settings: SettingsProjection }
  /** The scoped broadcast after a change. A project override shields a
   * project from a global write, so it only reaches projects whose defining
   * scope for the changed key is the one that was written. */
  | { t: "settings/effective"; projectId: string; revision: string; settings: SettingsProjection; changed: SettingsKey[] }
  | ({ t: "settings/saved" } & SettingsWritten)
  | ({ t: "settings/removed" } & SettingsWritten)
  | {
      t: "settings/rejected";
      operation: "save" | "remove";
      scope: ConfigLayer;
      key: SettingsKey;
      reason: StoreRejectionReason;
      entryRevision: string | null;
      revision: string | null;
      /** The stored raw value (invalid values included); null when absent. */
      current: unknown;
      diagnostic?: string;
    };

// --- Diagnostics, traffic and the report -----------------------------------

export type DiagnosticEntryBase = {
  seq: number;
  at: string;
  projectId: string;
  chatId?: string;
  /** Discovery scope: never set together with chatId. */
  operationId?: string;
  agentName?: string;
};

export type DiagnosticEntry =
  | (DiagnosticEntryBase & { kind: "launch"; executable: string; argCount: number; cwd: string })
  | (DiagnosticEntryBase & { kind: "lifecycle"; outcome: string })
  | (DiagnosticEntryBase & { kind: "handshake"; outcome: string; detail: string })
  | (DiagnosticEntryBase & { kind: "error"; outcome: string; detail: string })
  | (DiagnosticEntryBase & { kind: "stderr"; text: string })
  | (DiagnosticEntryBase & { kind: "crash"; outcome: string; text: string })
  // Phase-specific discovery operations.
  | (DiagnosticEntryBase & { kind: "discovery-setup"; operationId: string; agentName: string; outcome: string; detail: string })
  | (DiagnosticEntryBase & { kind: "discovery-handshake"; operationId: string; agentName: string; outcome: string; detail: string })
  | (DiagnosticEntryBase & { kind: "discovery-listing"; operationId: string; agentName: string; outcome: string; detail: string });

export type TrafficClass = "request" | "response" | "notification" | "raw";

export type TrafficLine = {
  seq: number;
  at: string;
  connection: "chat" | "discovery";
  chatId?: string;
  generation?: number;
  agentName?: string;
  operationId?: string;
  /** Transport direction, kept separately: RAW text omits the direction. */
  direction: TrafficDirection;
  class: TrafficClass;
  /** Host-rendered, already-redacted line; the renderer adds nothing. */
  text: string;
};

export type StandaloneServerFacts = {
  platform: string;
  arch: string;
  pathDirs: string[];
  clientVersion: string;
};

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
  launchShapes: LaunchShape[];
  agentInfo: StandaloneAgentInfo[];
};

export type StandaloneReport = {
  server: StandaloneServerFacts;
  project?: StandaloneProjectFacts;
  /** The project tier could not be produced; server facts are still valid. */
  failed?: true;
};

export type DiagnosticsFrame = {
  t: "diagnostics";
  projectId: string | null;
  refused?: true;
  /** Why a read was refused. */
  reason?: "unbound" | "unknown" | "foreign";
  entries: DiagnosticEntry[];
  truncated: { project: number; chat: number };
  limits: { project: number; chat: number };
};

export type TrafficFrame = {
  t: "traffic";
  projectId: string | null;
  enabled: boolean;
  lines: TrafficLine[];
  dropped: number;
  bound: boolean;
  refused?: true;
};

/** Without server facts when the report could not be made at all. */
export type ReportFrame = { t: "report"; refused?: true } & (StandaloneReport | { server?: undefined; project?: undefined; failed: true });

// --- Stopping a chat -------------------------------------------------------

export type StopFrame =
  /** `consequences`: what stopping ends, one sentence each. */
  | { t: "stop/decision"; chatId: string; status: "confirmation" | "duplicate" | "renewed"; consequences: string[] }
  | { t: "stop/decision-expired"; chatId: string }
  | { t: "stop/unconfirmed"; chatId: string; reason: string }
  | { t: "stop/recovered"; recordId: string; text: string; revision: number }
  | { t: "stop/conflict"; recordId: string }
  | { t: "stop/bytes-unavailable"; recordId: string }
  | { t: "stop/no-work"; recordId: string }
  | { t: "stop/discarded"; recordId: string };

/** The first message on a socket, before any frame. */
export type SessionStatusMessage = { type: "session/status"; status: "authorized"; runtimeId: string; tabId: string; features: string[] };

/** Every frame the standalone server sends to its clients. */
export type ServerFrame =
  | HostMessage
  | ConfigurationFrame
  | SettingsFrame
  | DiagnosticsFrame
  | TrafficFrame
  | ReportFrame
  | StopFrame
  | { t: "chat/auto-approve"; chatId: string; enabled: boolean };

export type ServerFrameName = ServerFrame["t"];
export type ServerFrameOf<T extends ServerFrameName> = Extract<ServerFrame, { t: T }>;
