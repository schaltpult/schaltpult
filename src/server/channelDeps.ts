// The view channel's dependency port types. Extracted from channel.ts so the
// per-connection modules that receive slices of the port do not import the
// 1,600-line channel module back.

import type { CatalogEntry, EffectiveAgentDefinition } from "../discovery/catalog.js";
import type { CapturedBodyStore } from "../host/capturedBodyStore.js";
import type { Log } from "../util/log.js";
import type {
  AgentDefinitionRemoveRequest,
  AgentDefinitionSaveRequest,
  AgentDefinitionStoreStatus,
} from "./agentDefinitions.js";
import type { MutationResult } from "./agentDefinitionStoreSupport.js";
import type { ProjectConsentStore } from "./consentStore.js";
import type { ProjectMessageCenters } from "./messageCenters.js";
import type { ModelFavoritesStore } from "./modelFavoritesStore.js";
import type { ProjectFilesIo } from "../files/projectFiles.js";
import type { PermissionRules } from "../chat/permissionRules.js";
import type { SavedPrompts } from "../chat/savedPrompts.js";
import type { ProjectEvents } from "./projectEvents.js";
import type { ProjectRuntimes } from "./projects.js";
import type { ServerReset } from "./resetAll.js";
import type { EffectiveSettings, SettingsKey } from "./settings.js";
import type { SettingsMutationResult } from "./settingsStore.js";
import type { StandalonePorts } from "./standalonePorts.js";
import type { StandaloneReport } from "./standaloneReport.js";

/** Settings mutation routing. A global write goes to the settings.json
 * store; a project write goes to configuration.json's reserved settings
 * section. refreshInactivity is the live seam. */
export type SettingsChannelDeps = {
  resolve(projectId: string | undefined): EffectiveSettings;
  save(request: {
    projectId: string;
    scope: "global" | "project";
    key: SettingsKey;
    value: unknown;
    expectedRevision: string | null;
  }): Promise<SettingsMutationResult>;
  remove(request: {
    projectId: string;
    scope: "global" | "project";
    key: SettingsKey;
    expectedRevision: string | null;
  }): Promise<SettingsMutationResult>;
  /** Re-derive the effective inactivity threshold for one project's wiring. */
  refreshInactivity(projectId: string): void;
};

export type ViewChannelDeps = {
  projects: ProjectRuntimes;
  ports: StandalonePorts;
  /** Server-start-scoped runtime identity; never client-supplied. */
  runtimeId: string;
  /** Non-loopback bind: the Host check matches the port instead of a
   * loopback allowlist (see authorize). */
  networkExposed?: boolean;
  /** Exact Host allowlist for a network bind (replaces the port-only match). */
  allowedHosts?: readonly string[];
  /** The filesystem seam for the contained reader (tests count
   * opens/reads); production leaves it undefined and gets the default. */
  filesIo?: ProjectFilesIo;
  /** Server-owned captured-body store. One instance per server; never
   * supplied by a browser envelope. Tests inject a counting store. */
  capturedBodyStore?: CapturedBodyStore;
  /** The live effective catalog for one project (undefined = no
   * project yet: global only). Never a per-connection snapshot. */
  catalogFor(projectId: string | undefined): CatalogEntry[];
  /** Route a whole agent definition write to the layer named by its scope. */
  saveAgentDefinition(request: AgentDefinitionSaveRequest): Promise<MutationResult>;
  /** Route an override removal through the same CAS seam. */
  removeAgentDefinition(request: AgentDefinitionRemoveRequest): Promise<MutationResult>;
  /** The live management projection for one project. */
  snapshotFor(projectId: string | undefined): Promise<EffectiveAgentDefinition[]>;
  /** Store state/diagnostics for the routes and panel. */
  statusFor?(projectId: string | undefined): Promise<AgentDefinitionStoreStatus>;
  /** Every project that can hold a durable grant, not only runtimes. */
  allProjectIds?(): string[];
  consentFor?(projectId: string): ProjectConsentStore | undefined;
  /** Per-project accepted-mutation broadcast hub. */
  projectEvents: ProjectEvents;
  /** The per-project host MessageCenters (3A). Optional like `settings?`:
   * hand-built channels that never raise a message omit it and send no `message/*` frame. */
  messages?: ProjectMessageCenters;
  /** Durable settings routes and the live-refresh seam.
   * Absent only in hand-built channels that never expose the settings surface. */
  settings?: SettingsChannelDeps;
  /** The durable per-project model favorites. Optional like
   * `settings?` so hand-built fixtures keep compiling; the composition root
   * always supplies it and a favorite without it refuses loudly. */
  modelFavorites?: ModelFavoritesStore;
  /** The prompts kept under a name, for all projects. */
  savedPrompts?: SavedPrompts;
  /** The user's "always allow" rules, per project. */
  permissionRules?: PermissionRules;
  /** The deny-by-construction sanitized report. Undefined
   * project = server facts only; the handler decides whether project facts
   * may be served. */
  reportFor?(projectId: string | undefined): Promise<StandaloneReport>;
  /** Clone ticket lifetime; test/evidence seam, default 60 s. */
  cloneTicketTtlMs?: number;
  /** The exact session/prompt frame budget the send-time
   * preflight enforces; test/evidence seam like `cloneTicketTtlMs`. */
  maxPromptFrameBytes?: number;
  /** The one-turn host read between an attach command's pending
   * frame and its acceptance — a test/evidence seam like `cloneTicketTtlMs`. */
  uploadYield?: () => Promise<void>;
  /** Reset-all controller (web app). Absent in hand-built channels: the intent is refused. */
  reset?: Pick<ServerReset, "start" | "active">;
  log: Log;
};
