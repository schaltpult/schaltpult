// The view channel's dependency port types. Extracted from channel.ts so the
// per-connection modules that receive slices of the port do not import the
// 1,600-line channel module back.

import type { RefusedAddressLog } from "./refusedAddressLog.js";
import type { CatalogEntry, EffectiveAgentDefinition } from "../discovery/catalog.js";
import type { CapturedBodyStore } from "../host/capturedBodyStore.js";
import type { Log } from "../util/log.js";
import type { AttachmentDescriptor, SubmissionAcceptanceRecord, SubmissionIdentity } from "../application/submissionAcceptance.js";
import type { ReceiptView } from "../application/submissionReceipts.js";
import type { RetainedDraft } from "../application/stoppedWork.js";
import type { ChatApplication } from "../application/chatApplication.js";
import type { AttachmentDraft } from "../attachments/attachmentDraft.js";
import type { ChildRowSummary } from "../agentOverview/contract.js";
import type { ExpansionState, IdleGroupExpansionState } from "../agentOverview/expansion.js";
import type { ChatRegistryEntry } from "../chat/chatRegistry.js";
import type { ConversationRecovery } from "../host/conversationRecovery.js";
import type { HostMessage } from "../wire/protocol.js";
import type { ServerFrame } from "../wire/standaloneFrames.js";
import type { AgentsSession } from "./agentsSession.js";
import type { ConnectionAccess } from "./connectionAccess.js";
import type { ConnectionState } from "./connectionState.js";
import type { ConsentPending } from "./handlers/launchConsent.js";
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
import type { ActivationPorts, ProjectRuntime, StopOutcome } from "./projectTypes.js";
import type { ServerReset } from "./resetAll.js";
import type { EffectiveSettings, SettingsKey, SettingsProjection } from "./settings.js";
import type { SettingsMutationResult } from "./settingsStore.js";
import type { StandalonePorts } from "./standalonePorts.js";
import type { StandaloneReport } from "./standaloneReport.js";
import type { StandaloneAuthDescription } from "./standaloneAuth.js";
import type { ConsentPurpose, TabContext, TabLaunch } from "./tabContext.js";
import type { ContinuePayload } from "../application/continueWith.js";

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
  /** The https addresses of a proxy in front, from auth.json. */
  publicOrigins?: readonly string[];
  /** Logs a refused upgrade, in one limit with the refused requests. */
  refusedAddress?: RefusedAddressLog;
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

/** The flat per-connection port `attachView` hands to its handler families:
 * `ViewChannelDeps` plus the shared connection facts, its access helpers and
 * the presentation/consent/broadcast helpers. Family contexts pick only the
 * slice they read, so a field added here is still checked against the real
 * port at the call site. */
export type ViewPort = {
  readonly deps: ViewChannelDeps;
  readonly state: ConnectionState;
  readonly conn: ConnectionState;
  readonly log: Log;
  readonly tabId: string;
  readonly projects: ProjectRuntimes;
  readonly projectEvents: ProjectEvents;
  readonly agentsSession: AgentsSession;
  readonly recoveryCtl: ConversationRecovery;
  readonly loadOverlays: Map<string, string>;
  readonly seenOpenInFlight: Set<string>;
  readonly childExpansion: ExpansionState;
  readonly idleGroupExpansion: IdleGroupExpansionState;
  readonly send: (message: ServerFrame) => void;
  readonly post: (message: HostMessage) => void;
  publishRoots(): void;
  scheduleRoots(): void;
  postAgents(force?: boolean): void;
  bindProject(projectId: string): { resumed: boolean } | undefined;
  unbindProject(): void;
  holdsNoProjectState(): boolean;
  activationPorts(runtime: ProjectRuntime): ActivationPorts;
  ensureFactsSubscribed(runtime: ProjectRuntime, application: ChatApplication): void;
  ensureAuthSubscribed(runtime: ProjectRuntime): void;
  postAuthCard(chatId: string, description: StandaloneAuthDescription | undefined): void;
  postWelcome(): void;
  presentLiveChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  presentResumedChat(runtime: ProjectRuntime, application: ChatApplication, chatId: string): void;
  presentChild(
    runtime: ProjectRuntime,
    application: ChatApplication,
    chatId: string,
    childId: string,
    recovery?: "auto" | "defer",
    restored?: boolean,
  ): void;
  postChildStaleNotice(chatId: string, childId: string | undefined): void;
  postInteractions(chatId: string, childId?: string): void;
  postAttachments(chatId: string): void;
  postTurnHealthNow(chatId: string): void;
  postRecovery(chatId: string): void;
  postRestart(chatId: string): void;
  postReceipts(): void;
  draftOfChat(chatId: string): RetainedDraft;
  applyStopOutcome(chatId: string, outcome: StopOutcome): void;
  setLoadOverlayState(chatId: string, up: boolean, label?: string): void;
  recordLaunchOutcome(launch: TabLaunch, outcome: NonNullable<TabLaunch["outcome"]>): boolean;
  requestReconnectConsent(runtime: ProjectRuntime, entry: CatalogEntry, chatId: string): Promise<boolean>;
  consentPending(): ConsentPending | undefined;
  consentMessage(runtime: ProjectRuntime, pending: ConsentPending): HostMessage & { t: "view"; view: "consent" };
  showConsentCard(runtime: ProjectRuntime, entry: CatalogEntry, purpose: ConsentPurpose): void;
  startGranted(runtime: ProjectRuntime, entry: CatalogEntry, startId?: string, continuation?: ContinuePayload): Promise<void>;
  consentIsDurable(runtime: ProjectRuntime, granted?: CatalogEntry): Promise<boolean>;
  answerConsent(consentChatId: string, granted: boolean): boolean;
  restoreChatView(runtime: ProjectRuntime, chatId: string): void;
  reconnectChatAfterConsent(runtime: ProjectRuntime, chatId: string): void;
  publishEffective(projectId: string, changed: string[]): void;
  publishEffectiveEverywhere(changed: string[]): void;
  settingsProjectionFor(projectId: string | undefined): { revision: string; settings: SettingsProjection } | undefined;
  publishSettingsEverywhere(changed: SettingsKey[]): void;
  publishSettingsScoped(projectId: string, changed: SettingsKey[]): void;
  childRowsOf(chatId: string, unreadOf?: (childId: string) => boolean): readonly ChildRowSummary[];
  favoritesFor(runtime: ProjectRuntime, entry: ChatRegistryEntry): Record<string, readonly string[]>;
  descriptorOf(draft: AttachmentDraft): AttachmentDescriptor;
  deliverSettledReceipt(tabContext: TabContext, receipt: ReceiptView): void;
  receiptOf(record: SubmissionAcceptanceRecord): ReceiptView;
  submissionIdentity(runtime: ProjectRuntime, chatId: string): SubmissionIdentity | undefined;
  resumeSurface(runtime: ProjectRuntime, application: ChatApplication | undefined, mountedChatId: string | undefined): void;
  restoreChild(runtime: ProjectRuntime, application: ChatApplication, chatId: string, childId: string): void;
} & ConnectionAccess;
